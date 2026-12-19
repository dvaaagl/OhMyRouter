import type { ModelCatalogEntry, PublicCatalogEntry, PublicCatalogPort, PublicDependencies } from "../api/v1.js";
import { rebrandingFor, type RebrandEntry } from "../proxy/routing/rebranding.js";
import { contextLimitsFor } from "../proxy/routing/context-limits.js";
import { disabledProviders, isProviderOff } from "../proxy/routing/provider-switch.js";

/** Drops rows of switched-off providers. Returns the same frozen list when every provider is on, so caches keep their identity. */
function withoutSwitchedOff<T>(rows: readonly T[], providerOf: (row: T) => string): readonly T[] {
  return disabledProviders().length === 0 ? rows : Object.freeze(rows.filter((row) => !isProviderOff(providerOf(row))));
}
import { createApiKeysServices, parseStringArray } from "../console/services/api-keys.js";
import { isRouteAllowed, type RouteAcl } from "../api/guard.js";
import type { ProviderRegistry } from "../providers/registry.js";
import type { PostgresPool } from "../persistence/pool.js";
import type { TelemetryPipeline } from "../persistence/telemetry/pipeline.js";

export interface PublicPorts {
  readonly apiKeys: PublicDependencies["apiKeys"];
  readonly models: PublicDependencies["models"];
  readonly publicCatalog: PublicCatalogPort;
  /** The real sellable models, ignoring rebranding; only the admin picker may use this. */
  readonly rawCatalog: () => Promise<readonly PublicCatalogEntry[]>;
  /** Rebrand entries that customers cannot see right now. */
  readonly hiddenRebrands: () => Promise<readonly string[]>;
  /** Rebranded model ids a key may call (same ACL as `/v1/models`), or null when rebranding is off. */
  readonly rebrandedModelsForKey: (apiKeyId: string) => Promise<RebrandedKeyModels | null>;
  readonly consoleApiKeys: ReturnType<typeof createApiKeysServices>["consoleApiKeys"];
  readonly invalidateModelCache: () => void;
  /** Drops one key from the 30 s auth cache so suspension and unban apply at once. */
  readonly invalidateApiKey: (apiKeyId: string) => void;
}

/** The customer-facing model names one key may call, under the store's brand. */
export interface RebrandedKeyModels {
  readonly brand: string;
  readonly models: readonly string[];
}

export function createPublicPorts(pool: PostgresPool, registry: ProviderRegistry, telemetry?: TelemetryPipeline): PublicPorts {
  const apiKeyServices = createApiKeysServices(pool, telemetry === undefined ? {} : { usage: telemetry });
  // 30-second merged model-list cache. Invalidated on mutation callback or after TTL.
  const MODEL_CACHE_TTL_MS = 30_000;
  let modelCache: { readonly data: ReadonlyArray<{ readonly id: string; readonly object: "model"; readonly owned_by: string }>; readonly expiresAt: number } | null = null;
  let modelCacheGeneration = 0;
  const limits = contextLimitsFor(pool);
  let modelPending: Promise<ReadonlyArray<{ readonly id: string; readonly object: "model"; readonly owned_by: string }>> | null = null;

  /** Invalidate the model cache immediately (called on provider/model mutation). */
  const invalidateModelCache = (): void => {
    modelCacheGeneration += 1;
    modelCache = null;
    publicCatalogCache = null;
  };

  let publicCatalogCache: { readonly data: readonly PublicCatalogEntry[]; readonly expiresAt: number } | null = null;

  const rawCatalog = async (): Promise<readonly PublicCatalogEntry[]> => {
      if (publicCatalogCache !== null && Date.now() < publicCatalogCache.expiresAt) return publicCatalogCache.data;
      const generation = modelCacheGeneration;
      const [accountRows, rawModelRows, customRows] = await Promise.all([
        pool`SELECT DISTINCT provider FROM provider_accounts WHERE active = true` as unknown as Promise<Array<{ provider: string }>>,
        pool`SELECT provider, model_id, enabled, metadata_json->'context'->>'inputTokens' AS context FROM provider_models` as unknown as Promise<Array<{ provider: string; model_id: string; enabled: boolean; context: string | null }>>,
        pool`SELECT id, slug, models_json FROM custom_providers` as unknown as Promise<Array<{ id: string; slug: string; models_json: unknown }>>,
      ]);
      // Custom provider models are keyed by provider id, but accounts and routing use the slug.
      const slugById = new Map(customRows.map((row) => [row.id, row.slug]));
      const modelRows = rawModelRows.map((row) => ({ ...row, provider: slugById.get(row.provider) ?? row.provider }));
      const activeProviders = new Set(accountRows.map((row) => row.provider));
      const disabled = new Set(modelRows.filter((row) => !row.enabled).map((row) => `${row.provider}/${row.model_id}`));
      const entries = new Map<string, PublicCatalogEntry>();
      const stored = new Map(modelRows.filter((row) => row.context !== null).map((row) => [`${row.provider}/${row.model_id}`, Number(row.context)]));
      const add = (provider: string, modelId: string, name: string | null, catalogContext: number | null): void => {
        if (!activeProviders.has(provider) || disabled.has(`${provider}/${modelId}`)) return;
        // An admin-set context wins, then a detected one, then the provider's catalog.
        const contextTokens = limits.get(provider, modelId).contextTokens ?? stored.get(`${provider}/${modelId}`) ?? catalogContext;
        // Some providers' own ids contain "/" (e.g. "deepseek-ai/DeepSeek-V4.1-Flash"); they still need the provider in front to route.
        const id = modelId.startsWith(`${provider}/`) ? modelId : `${provider}/${modelId}`;
        if (!entries.has(id)) entries.set(id, { id, provider, name, contextTokens });
      };
      for (const adapter of registry.list()) {
        for (const model of adapter.models.list) add(adapter.metadata.id, model.id, model.displayName ?? null, model.context?.inputTokens ?? null);
      }
      for (const row of modelRows) if (row.enabled) add(row.provider, row.model_id, null, row.context === null ? null : Number(row.context));
      for (const row of customRows) {
        for (const model of Array.isArray(row.models_json) ? row.models_json : []) {
          const modelId = typeof model === "string" ? model : (model as { id?: unknown } | null)?.id;
          if (typeof modelId === "string" && modelId !== "") add(row.slug, modelId, null, null);
        }
      }
      const data = Object.freeze([...entries.values()].sort((left, right) => left.id.localeCompare(right.id)));
      if (generation === modelCacheGeneration) publicCatalogCache = { data, expiresAt: Date.now() + MODEL_CACHE_TTL_MS };
      return data;
  };

  const rebranding = rebrandingFor(pool);

  /** Splits rebrand entries by whether their target can answer right now. */
  const partitionRebrands = async (): Promise<{ readonly visible: readonly RebrandEntry[]; readonly hidden: readonly RebrandEntry[] }> => {
    const [accountRows, modelRows, customRows] = await Promise.all([
      pool`SELECT DISTINCT provider FROM provider_accounts WHERE active = true` as unknown as Promise<Array<{ provider: string }>>,
      pool`SELECT provider, model_id, enabled FROM provider_models WHERE enabled = false` as unknown as Promise<Array<{ provider: string; model_id: string }>>,
      pool`SELECT id, slug FROM custom_providers` as unknown as Promise<Array<{ id: string; slug: string }>>,
    ]);
    const slugById = new Map(customRows.map((row) => [row.id, row.slug]));
    const active = new Set(accountRows.map((row) => row.provider));
    const disabled = new Set(modelRows.map((row) => `${slugById.get(row.provider) ?? row.provider}/${row.model_id}`));
    const visible: RebrandEntry[] = [];
    const hidden: RebrandEntry[] = [];
    const servable = (target: string): boolean => {
      const provider = target.slice(0, target.indexOf("/"));
      return (active.has(provider) || registry.get(provider)?.metadata.credentialKind === "none") && !disabled.has(target) && !isProviderOff(provider);
    };
    // A name stays listed while its target or any of its fallbacks can answer.
    for (const entry of rebranding.get().entries) {
      ([entry.target, ...(entry.fallbacks ?? [])].some(servable) ? visible : hidden).push(entry);
    }
    return { visible, hidden };
  };

  /** Context windows stored with discovered models (including probed ones), by `provider/model`. */
  const storedContexts = async (): Promise<ReadonlyMap<string, number>> => {
    const rows = (await pool`
      SELECT coalesce(c.slug, m.provider) AS provider, m.model_id, m.metadata_json->'context'->>'inputTokens' AS context
      FROM provider_models m LEFT JOIN custom_providers c ON c.id::text = m.provider
      WHERE m.metadata_json->'context'->>'inputTokens' IS NOT NULL`) as unknown as Array<{ provider: string; model_id: string; context: string }>;
    return new Map(rows.map((row) => [`${row.provider}/${row.model_id}`, Number(row.context)]));
  };

  /** The admin-set limits of a rebrand's target model. */
  const targetLimits = (entry: RebrandEntry) => {
    const separator = entry.target.indexOf("/");
    return separator > 0 ? limits.get(entry.target.slice(0, separator), entry.target.slice(separator + 1)) : { contextTokens: null, maxOutputTokens: null };
  };

  /** Advertised context: the rebrand's own value, then the target's admin-set, stored or catalog value. */
  const contextOf = (entry: RebrandEntry, stored: ReadonlyMap<string, number>): number | null => {
    if (entry.contextLength > 0) return entry.contextLength;
    const set = targetLimits(entry).contextTokens;
    if (set !== null) return set;
    const known = stored.get(entry.target);
    if (known !== undefined) return known;
    const separator = entry.target.indexOf("/");
    const model = registry.list().find((adapter) => adapter.metadata.id === entry.target.slice(0, separator))?.models.list.find((item) => item.id === entry.target.slice(separator + 1));
    return model?.context?.inputTokens ?? null;
  };

  const brandOf = (): string => rebranding.get().brand || "omop";
  const sortedVisible = async (): Promise<RebrandEntry[]> => [...(await partitionRebrands()).visible].sort((left, right) => left.id.localeCompare(right.id));

  const publicCatalog: PublicCatalogPort = {
    async list() {
      // Switched-off providers are filtered here, not in rawCatalog, so the admin rebrand picker still lists them.
      if (!rebranding.isActive()) return withoutSwitchedOff(await rawCatalog(), (entry) => entry.provider);
      const [visible, stored] = await Promise.all([sortedVisible(), storedContexts()]);
      return visible.map((entry) => ({ id: entry.id, provider: brandOf(), name: entry.name || null, contextTokens: contextOf(entry, stored) }));
    },
  };

  /**
   * The key's route ACL, or null when the key has no provider/model restrictions.
   * Listing fails open on a lookup error; routing still enforces the ACL on every request.
   */
  const aclOf = async (apiKeyId: string): Promise<RouteAcl | null> => {
    try {
      const rows = await (pool`SELECT provider_allowlist, model_allowlist, model_denylist FROM api_keys WHERE id = ${apiKeyId}` as unknown as Promise<Array<{ provider_allowlist: unknown; model_allowlist: unknown; model_denylist: unknown }>>);
      const row = rows[0];
      if (row === undefined) return null;
      const acl: RouteAcl = { providerAllowlist: parseStringArray(row.provider_allowlist), modelAllowlist: parseStringArray(row.model_allowlist), modelDenylist: parseStringArray(row.model_denylist) };
      return acl.providerAllowlist === null && acl.modelAllowlist === null && acl.modelDenylist === null ? null : acl;
    } catch {
      return null;
    }
  };

  /** Applies the same ACL the router enforces, using the rebrand target as the route. */
  const rebrandAllowed = (entry: RebrandEntry, acl: RouteAcl): boolean => {
    const separator = entry.target.indexOf("/");
    return separator > 0
      ? isRouteAllowed(entry.target.slice(0, separator), entry.target.slice(separator + 1), acl, entry.id)
      : isRouteAllowed("", entry.target, acl, entry.id);
  };

  const rawAllowed = (row: { readonly id: string; readonly owned_by: string }, acl: RouteAcl): boolean => {
    const separator = row.id.indexOf("/");
    return isRouteAllowed(row.owned_by, separator > 0 ? row.id.slice(separator + 1) : row.id, acl, row.id);
  };

  const models: PublicDependencies["models"] = {
    async list(authorized: { apiKeyId: string }) {
      const acl = await aclOf(authorized.apiKeyId);
      if (rebranding.isActive()) {
        const [visible, stored] = await Promise.all([sortedVisible(), storedContexts()]);
        return visible.filter((entry) => acl === null || rebrandAllowed(entry, acl)).map((entry): ModelCatalogEntry => {
          const context = contextOf(entry, stored);
          return {
            id: entry.id,
            object: "model",
            owned_by: brandOf(),
            ...(context === null ? {} : { context_length: context }),
            ...((): { max_output_tokens?: number } => {
              const output = entry.maxOutput > 0 ? entry.maxOutput : targetLimits(entry).maxOutputTokens;
              return output === null ? {} : { max_output_tokens: output };
            })(),
            capabilities: { vision: entry.vision },
          };
        });
      }
      const all = withoutSwitchedOff(await rawModels(), (row) => row.owned_by);
      const allowed = acl === null ? all : all.filter((row) => rawAllowed(row, acl));
      // Admin-set limits are told to clients, so they compact before hitting the router's check.
      // Without any, the shared cached (frozen) list goes out untouched.
      if (limits.list().length === 0) return allowed;
      return Object.freeze(allowed.map((row): ModelCatalogEntry => {
        const separator = row.id.indexOf("/");
        const set = limits.get(row.owned_by, separator > 0 && row.id.slice(0, separator) === row.owned_by ? row.id.slice(separator + 1) : row.id);
        return {
          ...row,
          ...(set.contextTokens === null ? {} : { context_length: set.contextTokens }),
          ...(set.maxOutputTokens === null ? {} : { max_output_tokens: set.maxOutputTokens }),
        };
      }));
    },
  };

  const rebrandedModelsForKey = async (apiKeyId: string): Promise<RebrandedKeyModels | null> => {
    if (!rebranding.isActive()) return null;
    const acl = await aclOf(apiKeyId);
    const models = (await sortedVisible()).filter((entry) => acl === null || rebrandAllowed(entry, acl)).map((entry) => entry.id);
    return { brand: brandOf(), models };
  };

  /** The merged raw model list, cached for 30 seconds and shared by every key. */
  async function rawModels(): Promise<ReadonlyArray<{ readonly id: string; readonly object: "model"; readonly owned_by: string }>> {
      const now = Date.now();
      if (modelCache !== null && now < modelCache.expiresAt) return modelCache.data;
      if (modelPending !== null) return modelPending;

      const generation = modelCacheGeneration;
      modelPending = (async () => {
        const [dbRows, registryModels] = await Promise.all([
          // Custom provider models are stored under the provider id, but requests route by its slug.
          pool`SELECT coalesce(c.slug, m.provider) AS provider, m.model_id FROM provider_models m LEFT JOIN custom_providers c ON c.id::text = m.provider WHERE m.enabled = true ORDER BY 1, 2` as unknown as Promise<Array<{ provider: string; model_id: string }>>,
          Promise.resolve([...registry.list()].flatMap((adapter) => adapter.models.list.map((model) => ({ provider: adapter.metadata.id, model_id: model.id })))),
        ]);
        const seen = new Set<string>();
        const merged: Array<{ id: string; object: "model"; owned_by: string }> = [];
        for (const row of [...dbRows, ...registryModels]) {
          const key = `${row.provider}/${row.model_id}`;
          if (seen.has(key)) continue;
          seen.add(key);
          merged.push({ id: row.model_id.includes("/") ? row.model_id : `${row.provider}/${row.model_id}`, object: "model", owned_by: row.provider });
          if (!row.model_id.includes("/") && !seen.has(row.model_id)) {
            seen.add(row.model_id);
            merged.push({ id: row.model_id, object: "model", owned_by: row.provider });
          }
        }
        const sorted = Object.freeze(merged.sort((left, right) => left.id.localeCompare(right.id)));
        if (generation === modelCacheGeneration) modelCache = { data: sorted, expiresAt: Date.now() + MODEL_CACHE_TTL_MS };
        return sorted;
      })().finally(() => {
        modelPending = null;
      });
      return modelPending;
  }

  return { apiKeys: apiKeyServices.publicApiKeys, models, publicCatalog, rawCatalog, hiddenRebrands: async () => (await partitionRebrands()).hidden.map((entry) => entry.id), rebrandedModelsForKey, consoleApiKeys: apiKeyServices.consoleApiKeys, invalidateModelCache, invalidateApiKey: (apiKeyId: string): void => {
    for (const [hash, cached] of apiKeyServices.cache) if (cached.record?.id === apiKeyId) apiKeyServices.cache.delete(hash);
  } };
}
