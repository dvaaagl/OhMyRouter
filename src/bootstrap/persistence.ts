import { contextLimitsFor } from "../proxy/routing/context-limits.js";
import { createPostgresPool, ping, closePool } from "../persistence/pool.js";
import { setAdminNotifier } from "../runtime/admin-alerts.js";
import { runMigrations, getMigrationStatus } from "../persistence/migrate.js";
import { createCoordination } from "../persistence/coordination.js";
import { createTelemetryPipeline } from "../persistence/telemetry/pipeline.js";
import { createConfigRepositories } from "../persistence/persistence-api.js";
import { createIpBanRepository, createRateLimitRepository } from "../persistence/repositories/security.js";
import { createDrizzlePG } from "../persistence/db.js";
import { createCliToolsPort } from "../console/cli-tools/tooling-api.js";
import type { RuntimeConfig } from "../runtime/runtime.js";
import { createQuotaRuntime } from "./quota.js";
import { createPublicPorts } from "./public-ports.js";
import { rebrandingFor } from "../proxy/routing/rebranding.js";
import { loadProviderSwitch } from "../proxy/routing/provider-switch.js";
import { createConsoleServices } from "./console-wiring.js";
import { migrateLegacyApiKeySecrets } from "../console/services/api-keys.js";
import { clientIpForBan } from "../api/guard.js";
import type { PersistencePorts } from "./application.js";
import { createDefaultRegistry } from "../providers/default-registry.js";
import { initPrivacySnapshot } from "../runtime/privacy.js";
import { initPersonaSnapshot, startPersonaSnapshotRefresh } from "../persona/snapshot.js";
import { createTelegramRuntime } from "../telegram/bot.js";
import { createProxyHealth } from "./proxy-health.js";
import { createAbuseRepository } from "../persistence/repositories/abuse.js";
import { AbuseMonitor, type AbuseEvent } from "../runtime/abuse/monitor.js";
import { createAbuseService, type AbuseNotice } from "../console/services/abuse.js";
import { createAccountService } from "../api/account/service.js";
import { modelsForShare } from "../api/share.js";
import { createStoreRepository } from "../telegram/store.js";
import { rebrandModelTests } from "./model-tests.js";

// ── Real PostgreSQL-backed persistence factory ───────────────────────────────


export async function createPostgresPersistence(config: RuntimeConfig): Promise<PersistencePorts> {
  // Single Bun.SQL authority — validates postgres:// scheme.
  const pool = createPostgresPool({
    url: config.databaseUrl,
    maxConnections: config.dbPoolMax,
    statementTimeoutMs: config.dbStatementTimeoutMs,
    idleInTransactionSessionTimeoutMs: config.dbIdleInTransactionTimeoutMs,
  });

  // P0: Parallelize persistence — ping+migrations, telemetry (async mkdir), and coordination (redis)
  // run concurrently via Promise.all to avoid sequential startup blocking. Telemetry dir
  // creation is async (fs/promises mkdir) and starts in background while postgres migrates.
  const payloadDays = Number(Bun.env.CARTETHYIA_PAYLOAD_RETENTION_DAYS);
  const telemetryPromise = createTelemetryPipeline({
    ...(Number.isFinite(payloadDays) && payloadDays > 0 ? { payloadRetentionDays: payloadDays } : {}),
    sqlitePath: config.sqlitePath,
    d1Url: config.telemetryD1Url ?? undefined,
    d1Token: config.telemetryD1Token ?? undefined,
    redisUrl: config.redisUrl,
  });
  const coordinationPromise = createCoordination({ redisUrl: config.redisUrl });
  const migrationsPromise = (async () => {
    const health = await ping(pool);
    if (!health.ok) throw new Error(`postgres not ready: ${health.error ?? "ping failed"}`);
    await runMigrations(pool);
    await rebrandingFor(pool).load();
    await contextLimitsFor(pool).load();
    await loadProviderSwitch(pool);
    await migrateLegacyApiKeySecrets(pool);
  })();

  const [, telemetry, coordination, registry] = await Promise.all([
    migrationsPromise,
    telemetryPromise,
    coordinationPromise,
    createDefaultRegistry(),
  ]);

  const quotaRuntime = createQuotaRuntime(pool);
  const publicPorts = createPublicPorts(pool, registry, telemetry);
  const apiKeys = publicPorts.apiKeys;
  const models = publicPorts.models;

  const db = createDrizzlePG(pool);
  const ipBanRepo = createIpBanRepository(db);
  ipBanRepo.prune().catch(() => undefined);
  const rateLimitRepo = createRateLimitRepository(db);
  rateLimitRepo.pruneStale(5 * 60 * 1000).catch(() => undefined);
  let repositories: ReturnType<typeof createConfigRepositories>;
  const onRouteMutation = (): void => {
    repositories.invalidateRouteSnapshot();
    publicPorts.invalidateModelCache();
    void coordination.publishRevision("cartethyia:routes", Date.now()).catch(() => {});
  };
  repositories = createConfigRepositories(db, { onRouteMutation });
  await initPrivacySnapshot(pool);
  await initPersonaSnapshot(pool);
  const stopPersonaRefresh = startPersonaSnapshotRefresh(pool);
  // Fair use + abuse: one monitor in admission, one service shared by bot and console.
  // Listeners bind after the bot exists; events before that are only logged.
  let abuseListener: ((event: AbuseEvent | AbuseNotice) => void) | null = null;
  const abuseRepo = createAbuseRepository(pool);
  const abuseMonitor = new AbuseMonitor({
    repo: abuseRepo,
    onEvent: (event) => abuseListener?.(event),
    onKeyChanged: (apiKeyId) => publicPorts.invalidateApiKey(apiKeyId),
    history: async (apiKeyId, sinceMs) => {
      const page = await telemetry.query({ limit: 1000, apiKeyId, from: new Date(sinceMs).toISOString() });
      return page.rows.map((row) => ({ ip: row.clientIp, at: Date.parse(row.startedAt ?? row.createdAt) }));
    },
  });
  const abuse = createAbuseService({
    repo: abuseRepo,
    monitor: abuseMonitor,
    setSetting: async (key, value) => {
      if (value === null) await pool`DELETE FROM store_settings WHERE key = ${key}`;
      else await pool`INSERT INTO store_settings (key, value) VALUES (${key}, ${value}) ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value, updated_at = now()`;
    },
    onNotice: (notice) => abuseListener?.(notice),
  });
  abuseMonitor.start();

  const telegram = createTelegramRuntime({
    env: Bun.env,
    pool,
    apiKeys: publicPorts.consoleApiKeys,
    catalog: publicPorts.publicCatalog,
    telemetry,
    abuse,
    modelTests: rebrandModelTests(pool, registry, repositories.accounts.getCredential, telemetry),
  });
  await telegram.loadMaintenance();
  setAdminNotifier(telegram.enabled ? (text) => telegram.notifyAdmins(text) : null);
  abuseListener = (event) => void telegram.onAbuse(event).catch((error: unknown) => console.warn(`[abuse] notify failed: ${String(error)}`));

  const consoleServices = createConsoleServices({
    pool,
    telemetry,
    coordination: { mode: coordination.mode, degraded: coordination.degraded },
    quota: quotaRuntime,
    consoleApiKeys: publicPorts.consoleApiKeys,
    rawCatalog: publicPorts.rawCatalog,
    hiddenRebrands: publicPorts.hiddenRebrands,
    cliTools: createCliToolsPort(repositories.cliModelMappings),
    ipBan: ipBanRepo,
    rateLimit: rateLimitRepo,
    clientIpForBan,
    onRouteMutation,
    getAccountCredential: repositories.accounts.getCredential,
    registry,
    abuse,
    shop: telegram.shop,
  });

  const botUsername = Bun.env.TELEGRAM_BOT_USERNAME?.trim().replace(/^@/, "") || null;
  const account = createAccountService({
    pool,
    keys: publicPorts.consoleApiKeys,
    store: createStoreRepository(pool),
    telemetry,
    abuse,
    modelsForKey: async (row) => {
      const rebranded = await publicPorts.rebrandedModelsForKey(row.id).catch(() => null);
      if (rebranded !== null) return { brand: rebranded.brand, models: rebranded.models };
      return { brand: null, models: await modelsForShare(pool, { provider_allowlist: row.providerAllowlist, model_allowlist: row.modelAllowlist, model_denylist: row.modelDenylist }, registry) };
    },
    publicOrigin: Bun.env.PUBLIC_ORIGIN?.trim() || "http://127.0.0.1:12800",
    botUrl: botUsername === null ? null : `https://t.me/${botUsername}`,
  });

  const proxyHealth = createProxyHealth(pool, onRouteMutation, telegram.enabled ? (text) => telegram.notifyAdmins(text) : undefined, Bun.env);

  const readiness = async (): Promise<{ ok: boolean; reason?: string }> => {
    const status = await getMigrationStatus(pool);
    if (!status.ok) return { ok: false, reason: status.error ?? "migration_pending" };
    const h = await ping(pool);
    if (!h.ok) return { ok: false, reason: h.error ?? "postgres_unavailable" };
    return { ok: true };
  };

  const close = async (): Promise<void> => {
    proxyHealth.stop();
    await abuseMonitor.stop().catch(() => undefined);
    stopPersonaRefresh();
    quotaRuntime.tokenRefreshPool.stop();
    quotaRuntime.worker.stop();
    try { await telemetry.shutdown(); } catch {}
    try { await coordination.close(); } catch {}
    try { await closePool(); } catch {}
  };

  // Adapter: coordination kind reflects real Redis vs local fallback
  const coordinationPort: PersistencePorts["coordination"] = {
    get kind() { return coordination.mode as "redis" | "local"; },
    degraded: () => coordination.degraded(),
    close: () => coordination.close(),
  };

  return {
    pool,
    telemetry,
    close,
    readiness,
    apiKeys,
    models,
    publicCatalog: publicPorts.publicCatalog,
    rebrandedModelsForKey: publicPorts.rebrandedModelsForKey,
    telegram,
    proxyHealth,
    abuse,
    abuseMonitor,
    ipBan: ipBanRepo,
    rateLimit: rateLimitRepo,
    console: consoleServices,
    account,
    coordination: coordinationPort,
    routeRepositories: { ...repositories, leaseCredential: quotaRuntime.leaseCredential },
    registry,
  };
}

