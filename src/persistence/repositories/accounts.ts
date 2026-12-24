import { resolveEncryptionKey, encryptWithKey, decryptWithKey, toIso } from "../crypto.js";
import type { ConfigEncryptionOptions } from "../crypto.js";
import type { ProviderAccountPublic, RouteSnapshot } from "../types.js";
import type { CredentialKind } from "../../proxy/types/surface.js";
import type { ModelLockRecord } from "../../proxy/types/routing.js";
import { createDrizzlePG, type DrizzlePG } from "../db.js";
import {
  accountModelLocks,
  cliMappings,
  cliTools,
  combos,
  modelAliases,
  providerAccountHealth,
  providerAccounts,
  providerModels,
  proxies,
  proxyHealth,
  proxySettings,
} from "../schema/pg.js";
import { and, eq, gt, inArray, sql } from "drizzle-orm";

function toSnake<T extends Record<string, unknown>>(row: T): T & Record<string, unknown> {
  const out: Record<string, unknown> = { ...row };
  for (const [key, value] of Object.entries(row)) {
    const snake = key.replace(/[A-Z]/g, (char) => `_${char.toLowerCase()}`);
    if (!(snake in out)) out[snake] = value;
  }
  return out as T & Record<string, unknown>;
}

function parseAllowedApiKeyIds(raw: unknown): string[] | undefined {
  try {
    if (Array.isArray(raw)) return raw.filter((value): value is string => typeof value === "string");
    if (typeof raw === "string") {
      const parsed = JSON.parse(raw) as unknown;
      if (Array.isArray(parsed)) return parsed.filter((value): value is string => typeof value === "string");
    }
  } catch {}
  return undefined;
}

/** Creates the provider account repository over the canonical Drizzle PostgreSQL client. */
export function createAccountRepository(db: DrizzlePG = createDrizzlePG(), options?: ConfigEncryptionOptions & { readonly onMutation?: () => void }) {
  const key = resolveEncryptionKey(options);
  const encrypt = (value: string): string => encryptWithKey(value, key);
  const decrypt = (value: string): string => decryptWithKey(value, key);
  const snapshotCache: SnapshotCacheRef = { value: null, pending: null, accounts: new Map() };

  return {
    async list(provider?: string) {
      const rows = provider
        ? await db.select().from(providerAccounts).where(eq(providerAccounts.provider, provider)).orderBy(providerAccounts.priority, providerAccounts.name, providerAccounts.id)
        : await db.select().from(providerAccounts).orderBy(providerAccounts.provider, providerAccounts.priority, providerAccounts.name, providerAccounts.id);
      return rows.map((row) => toSnake(row as unknown as Record<string, unknown>));
    },
    async get(id: string) {
      const rows = await db.select().from(providerAccounts).where(eq(providerAccounts.id, id)).limit(1);
      const row = rows[0];
      return row ? toSnake(row as unknown as Record<string, unknown>) : null;
    },
    async getCredential(id: string): Promise<string | null> {
      const rows = await db.select({ credentialEncrypted: providerAccounts.credentialEncrypted }).from(providerAccounts).where(eq(providerAccounts.id, id)).limit(1);
      const row = rows[0];
      return row?.credentialEncrypted ? decrypt(row.credentialEncrypted) : null;
    },
    async create(input: { id: string; provider: string; name: string; credentialKind: string; credential: string; credentialHint?: string; priority?: number }) {
      const encrypted = encrypt(input.credential);
      await db.insert(providerAccounts).values({
        id: input.id,
        provider: input.provider,
        name: input.name,
        credentialKind: input.credentialKind as CredentialKind,
        credentialEncrypted: encrypted,
        credentialHint: input.credentialHint ?? "",
        priority: input.priority ?? 100,
      });
      options?.onMutation?.();
      const rows = await db.select({ id: providerAccounts.id, provider: providerAccounts.provider, name: providerAccounts.name }).from(providerAccounts).where(eq(providerAccounts.id, input.id)).limit(1);
      return rows[0] as unknown as Record<string, unknown>;
    },
    async update(id: string, patch: Record<string, unknown>) {
      const set: Record<string, unknown> = {};
      if (patch.credential !== undefined) set.credentialEncrypted = encrypt(String(patch.credential));
      if (patch.name !== undefined) set.name = String(patch.name);
      if (patch.active !== undefined) set.active = Boolean(patch.active);
      if (patch.priority !== undefined) set.priority = Number(patch.priority);
      if (Object.keys(set).length > 0) {
        await db.update(providerAccounts).set({ ...set, updatedAt: sql`now()` as unknown as string }).where(eq(providerAccounts.id, id));
      }
      options?.onMutation?.();
      const rows = await db.select({ id: providerAccounts.id }).from(providerAccounts).where(eq(providerAccounts.id, id)).limit(1);
      return (rows[0] as unknown as Record<string, unknown> | undefined) ?? null;
    },
    async remove(id: string) {
      await db.delete(providerAccounts).where(eq(providerAccounts.id, id));
      options?.onMutation?.();
    },
    getRouteSnapshot: () => loadRouteSnapshot(db, snapshotCache),
    invalidateRouteSnapshot(): void { snapshotCache.value = null; },
  };
}

interface SnapshotCacheRef {
  value: { data: RouteSnapshot; expiresAt: number } | null;
  pending: Promise<RouteSnapshot> | null;
  /** Active accounts per provider, reused until that provider's rows change. */
  accounts: ReadonlyMap<string, CachedProviderAccounts>;
}
interface CachedProviderAccounts { readonly revision: string; readonly rows: readonly ActiveAccountRow[] }
const SNAPSHOT_TTL_MS = 5000;

/** What routing needs from an account. The credential stays in the database until a request leases it. */
const activeAccountColumns = {
  id: providerAccounts.id,
  provider: providerAccounts.provider,
  name: providerAccounts.name,
  credentialKind: providerAccounts.credentialKind,
  credentialHint: providerAccounts.credentialHint,
  proxyId: providerAccounts.proxyId,
  priority: providerAccounts.priority,
  active: providerAccounts.active,
  cooldownUntil: providerAccounts.cooldownUntil,
  cooldownLevel: providerAccounts.cooldownLevel,
  consecutiveUseCount: providerAccounts.consecutiveUseCount,
  lastUsedAt: providerAccounts.lastUsedAt,
  createdAt: providerAccounts.createdAt,
  updatedAt: providerAccounts.updatedAt,
};
const selectActiveAccounts = (db: DrizzlePG, providers: string[]) =>
  db.select(activeAccountColumns).from(providerAccounts)
    .where(and(eq(providerAccounts.active, true), inArray(providerAccounts.provider, providers)))
    .orderBy(providerAccounts.provider, providerAccounts.priority, providerAccounts.createdAt, providerAccounts.id);
type ActiveAccountRow = Awaited<ReturnType<typeof selectActiveAccounts>>[number];

/**
 * Reads active accounts, fetching only the providers whose rows changed since the last read.
 * Every write gives a row a newer xmin, so count plus sum also catches edits made outside this app.
 */
async function loadActiveAccounts(db: DrizzlePG, cache: SnapshotCacheRef): Promise<ActiveAccountRow[]> {
  // Revisions are read before the rows: a write in between only causes one extra reload.
  const revisions = await db
    .select({ provider: providerAccounts.provider, revision: sql<string>`count(*) || ':' || sum(xmin::text::bigint)` })
    .from(providerAccounts).where(eq(providerAccounts.active, true))
    .groupBy(providerAccounts.provider).orderBy(providerAccounts.provider);
  const known = cache.accounts;
  const changed = revisions.filter((row) => known.get(row.provider)?.revision !== row.revision).map((row) => row.provider);
  const fresh = new Map<string, ActiveAccountRow[]>(changed.map((provider) => [provider, []]));
  if (changed.length > 0) for (const row of await selectActiveAccounts(db, changed)) fresh.get(row.provider)?.push(row);
  const next = new Map<string, CachedProviderAccounts>();
  for (const { provider, revision } of revisions) next.set(provider, { revision, rows: fresh.get(provider) ?? known.get(provider)?.rows ?? [] });
  cache.accounts = next;
  return [...next.values()].flatMap((entry) => entry.rows);
}

/** Accounts with no health record, lock or cooldown look the same in every snapshot, so they are built once. */
const idleAccounts = new WeakMap<ActiveAccountRow, ProviderAccountPublic>();

function toRouteAccount(row: ActiveAccountRow, healthRaw: Record<string, unknown> | undefined, locks: ReadonlyMap<string, ModelLockRecord> | undefined): ProviderAccountPublic {
  const idle = healthRaw === undefined && locks === undefined && row.cooldownUntil === null;
  const known = idle ? idleAccounts.get(row) : undefined;
  if (known !== undefined) return known;
  const status = (healthRaw?.status as string | undefined) ?? "healthy";
  const retryAt = (healthRaw?.retry_at as string | null | undefined) ?? row.cooldownUntil ?? null;
  const account = {
    id: row.id,
    accountId: row.id,
    provider: row.provider,
    providerId: row.provider,
    name: row.name,
    credentialKind: row.credentialKind ?? "api_key",
    credentialHint: row.credentialHint ?? "",
    proxyId: row.proxyId ?? null,
    priority: Number(row.priority ?? 100),
    active: true,
    enabled: true,
    healthy: status === "healthy" && !(retryAt && Date.parse(String(retryAt)) > Date.now()),
    health: healthRaw ? { status, retryAt: retryAt ? toIso(retryAt) : null, statusCode: (healthRaw.status_code as number | null) ?? null } : null,
    quotaAvailable: null,
    modelLocks: locks ?? null,
    cooldownUntil: toIso(row.cooldownUntil),
    cooldownLevel: Number(row.cooldownLevel ?? 0),
    consecutiveUseCount: Number(row.consecutiveUseCount ?? 0),
    lastUsedAt: toIso(row.lastUsedAt),
    createdAt: toIso(row.createdAt)!,
    updatedAt: toIso(row.updatedAt)!,
  } as unknown as ProviderAccountPublic;
  if (idle) idleAccounts.set(row, account);
  return account;
}

async function loadRouteSnapshot(db: DrizzlePG, cache: SnapshotCacheRef): Promise<RouteSnapshot> {
  if (cache.value !== null && Date.now() < cache.value.expiresAt) return cache.value.data;
  // An expired snapshot keeps serving during its refresh, so no request waits on these queries.
  // A mutation clears the value, so the next read after a change still waits for fresh data.
  const stale = cache.value?.data ?? null;
  if (cache.pending !== null) return stale ?? cache.pending;
  cache.pending = (async () => {
    const [accounts, models, aliases, combosRows, proxiesRows, accountHealth, proxyHealthRows, modelLocks, cliToolsRows, cliMappingsRows, proxySettingsRows] = await Promise.all([
      loadActiveAccounts(db, cache),
      db.select().from(providerModels).orderBy(providerModels.provider, providerModels.modelId),
      db.select().from(modelAliases).orderBy(modelAliases.alias),
      db.select().from(combos).orderBy(combos.name),
      db.select().from(proxies).where(eq(proxies.active, true)).orderBy(proxies.priority, proxies.name, proxies.id),
      db.select().from(providerAccountHealth),
      db.select().from(proxyHealth),
      db.select().from(accountModelLocks).where(gt(accountModelLocks.retryAt, sql`now()`)),
      db.select().from(cliTools),
      db.select().from(cliMappings),
      db.select().from(proxySettings).limit(1),
    ]);

  const modelsSnake = models.map((row) => toSnake(row as unknown as Record<string, unknown>));
  const aliasesSnake = aliases.map((row) => toSnake(row as unknown as Record<string, unknown>));
  const combosSnake = combosRows.map((row) => toSnake(row as unknown as Record<string, unknown>));
  const proxiesSnake = proxiesRows.map((row) => toSnake(row as unknown as Record<string, unknown>));
  const accountHealthSnake = accountHealth.map((row) => toSnake(row as unknown as Record<string, unknown>));
  const proxyHealthSnake = proxyHealthRows.map((row) => {
    const snake = toSnake(row as unknown as Record<string, unknown>);
    if (snake.proxy_id === undefined && snake.proxyId !== undefined) snake.account_id = snake.proxyId;
    if (snake.proxy_id !== undefined) snake.account_id = snake.proxy_id;
    return snake;
  });
  const modelLocksSnake = modelLocks.map((row) => toSnake(row as unknown as Record<string, unknown>));
  const cliToolsSnake = cliToolsRows.map((row) => toSnake(row as unknown as Record<string, unknown>));
  const cliMappingsSnake = cliMappingsRows.map((row) => toSnake(row as unknown as Record<string, unknown>));

  const healthMap = new Map<string, Record<string, unknown>>();
  for (const health of accountHealthSnake) healthMap.set(String(health.account_id), health);
  const proxyHealthMap = new Map<string, Record<string, unknown>>();
  for (const health of proxyHealthSnake) proxyHealthMap.set(String(health.account_id), health);

  const modelLockMap = new Map<string, Map<string, ModelLockRecord>>();
  for (const row of modelLocksSnake) {
    const accountId = String(row.account_id);
    const modelId = String(row.model_id);
    const locks = modelLockMap.get(accountId) ?? new Map<string, ModelLockRecord>();
    locks.set(modelId, {
      accountId,
      modelId,
      retryAt: toIso(row.retry_at) ?? new Date().toISOString(),
      errorKind: typeof row.error_kind === "string" ? row.error_kind : null,
      statusCode: typeof row.status_code === "number" ? row.status_code : null,
      safeMessage: typeof row.sanitized_message === "string" ? row.sanitized_message : null,
      failureCount: typeof row.failure_count === "number" ? row.failure_count : 0,
    });
    modelLockMap.set(accountId, locks);
  }

  const cliModelMappings = new Map<string, { enabled: boolean; entries: Array<{ sourceModel: string; targetModel: string; enabled: boolean }>; allowedApiKeyIds?: string[] }>();
  const cliToolsById = new Map<string, Record<string, unknown>>();
  for (const row of cliToolsSnake) cliToolsById.set(String(row.tool_id), row);
  const cliMappingsByTool = new Map<string, Array<Record<string, unknown>>>();
  for (const row of cliMappingsSnake) {
    const toolId = String(row.tool_id);
    const list = cliMappingsByTool.get(toolId) ?? [];
    list.push(row);
    cliMappingsByTool.set(toolId, list);
  }
  for (const [toolId, rows] of cliMappingsByTool) {
    const toolRow = cliToolsById.get(toolId);
    const enabled = toolRow ? Boolean(toolRow.enabled) : true;
    const allowed = parseAllowedApiKeyIds(toolRow?.allowed_api_key_ids);
    cliModelMappings.set(toolId, {
      enabled,
      entries: rows.map((row) => ({ sourceModel: String(row.source_model), targetModel: String(row.target_model), enabled: Boolean(row.enabled) })),
      ...(allowed ? { allowedApiKeyIds: allowed } : {}),
    });
  }
  for (const [toolId, row] of cliToolsById) {
    if (cliModelMappings.has(toolId)) continue;
    const allowed = parseAllowedApiKeyIds(row.allowed_api_key_ids);
    cliModelMappings.set(toolId, { enabled: Boolean(row.enabled), entries: [], ...(allowed ? { allowedApiKeyIds: allowed } : {}) });
  }

  const normalizedAccounts = accounts.map((row) => toRouteAccount(row, healthMap.get(row.id), modelLockMap.get(row.id)));
  const normalizedModels = modelsSnake.map((row) => ({
    provider: String(row.provider),
    providerId: String(row.provider),
    modelId: String(row.model_id),
    upstreamModelId: String(row.model_id),
    enabled: Boolean(row.enabled),
    source: String(row.source ?? "manual"),
    displayName: typeof row.display_name === "string" ? row.display_name : null,
    metadata: typeof row.metadata_json === "object" && row.metadata_json !== null && !Array.isArray(row.metadata_json) ? row.metadata_json as Record<string, unknown> : {},
    createdAt: toIso(row.created_at)!,
    updatedAt: toIso(row.updated_at)!,
  }));
  const normalizedProxies = proxiesSnake.map((row) => ({ ...row, cooldownUntil: toIso(row.cooldown_until), lastUsedAt: toIso(row.last_used_at), createdAt: toIso(row.created_at)!, updatedAt: toIso(row.updated_at)! }));
  const snapshot: RouteSnapshot = {
    accounts: normalizedAccounts,
    accountHealth: healthMap as unknown as RouteSnapshot["accountHealth"],
    modelLocks: modelLocksSnake as unknown as RouteSnapshot["modelLocks"],
    models: normalizedModels as unknown as RouteSnapshot["models"],
    aliases: aliasesSnake as unknown as RouteSnapshot["aliases"],
    combos: combosSnake as unknown as RouteSnapshot["combos"],
    proxies: normalizedProxies as unknown as RouteSnapshot["proxies"],
    proxyHealth: proxyHealthMap as unknown as RouteSnapshot["proxyHealth"],
    cliModelMappings: cliModelMappings as unknown as RouteSnapshot["cliModelMappings"],
    directProviders: Array.isArray(proxySettingsRows[0]?.excludedProvidersJson) ? (proxySettingsRows[0].excludedProvidersJson as string[]) : [],
    providerProxy: proxySettingsRows[0]?.providerProxyJson ?? {},
  };
    cache.value = { data: snapshot, expiresAt: Date.now() + SNAPSHOT_TTL_MS };
    return snapshot;
  })().finally(() => {
    cache.pending = null;
  });
  if (stale !== null) {
    void cache.pending.catch((error: unknown) => console.warn(`[routing] snapshot refresh failed: ${String(error)}`));
    return stale;
  }
  return cache.pending;
}

/** Loads a fresh route snapshot through the canonical Drizzle PostgreSQL client. */
export async function getRouteSnapshot(db: DrizzlePG = createDrizzlePG()): Promise<RouteSnapshot> {
  return loadRouteSnapshot(db, { value: null, pending: null, accounts: new Map() });
}
