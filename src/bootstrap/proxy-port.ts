import { contextLimitsFor } from "../proxy/routing/context-limits.js";
import { PROVIDER_EGRESS } from "../proxy/policy/profiles.js";
import { alertAdmins, alertedRecently } from "../runtime/admin-alerts.js";
import { isCreditFailure } from "../runtime/rate-limit.js";
import { resolveProviderProxy } from "../proxy/routing/account-proxy.js";
import { decryptProxyPassword, proxyUrl } from "../proxy/transport/proxy-entry.js";
import { rebrandingFor, withFallbackRoutes } from "../proxy/routing/rebranding.js";
import { providerRoutingFor } from "../proxy/routing/provider-routing.js";
import { resellerNoticeFor } from "../proxy/notice.js";
import { createConfigRepositories } from "../persistence/persistence-api.js";
import type { PostgresPool } from "../persistence/pool.js";
import type { TelemetryPipeline } from "../persistence/telemetry/pipeline.js";
import type { ProviderRegistry } from "../providers/registry.js";
import { syncCustomAdapters, type CustomProviderRecord } from "../providers/api-key/custom-provider.js";
import { executeProxyRequest } from "../proxy/request/execute.js";
import type { ProxyRequestLogEvent } from "../proxy/request/prepare.js";
import type { ProviderUsage } from "../proxy/types/telemetry.js";
import { createRoutePlan, orderAccountsForConversation } from "../proxy/routing/plan.js";
import { conversationAffinityKey } from "../proxy/translate/cache.js";
import { mediaEndpointsFor, mediaKindOf, reportedTokens } from "../proxy/media-endpoints.js";
import { modelPromptsFor } from "../proxy/model-prompts.js";
import { getPersonaSnapshot } from "../persona/snapshot.js";
import { applyGlobalPersonaToOpenAIPayload } from "../persona/persona.js";
import { isRouteAllowed } from "../api/guard.js";
import { admissionRejection, createInternalFailure } from "../proxy/errors.js";
import { getMontanaConfigRuntime, montanaKeyId, montanaPersonaSnapshot } from "../runtime/montana-config.js";
import { CredentialSelector, createAccountManager, deprioritizeCoolingCandidates, recordRouteCooldown } from "../proxy/routing/account.js";
import { ProviderCircuit, countsAgainstProvider, deprioritizeOpenProviders } from "../proxy/routing/provider-circuit.js";
import type { PublicDependencies } from "../api/v1.js";
import { levelFor, renderTraceLine, buildContext, renderMontanaLog } from "./request-log-format.js";
import type { Adapter } from "../proxy/types/request.js";
import type { AnthropicCompatibilityProfile, CompatibilityProfile, CompatibilityRequestRule } from "../proxy/types/provider.js";
import { mapWithConcurrency } from "../runtime/runtime.js";
import { runtimeMemoryLimits, upstreamTimeouts } from "../runtime/limits.js";
import { NetworkSelector } from "../proxy/transport/network.js";
import { RelayCircuitBreaker } from "../proxy/transport/relay-circuit.js";
import type { RuntimeConfig } from "../runtime/runtime.js";
import type { RouteRepositoryPort } from "./application.js";
import { compatibilityProfileFrom, anthropicProfileFrom, isPlainRecord } from "../providers/api-key/compatibility-profile.js";
import type { ProviderModelMeta } from "../proxy/types/provider.js";
import type { AccountCandidate, ModelLockRecord, ProxyCandidate, RoutingSnapshot } from "../proxy/types/routing.js";
import { resolveCliModelMapping } from "../proxy/routing/mapping.js";
import { deriveRequiredCapabilities, hasWebSearchCapability, isWebSearchTool } from "../proxy/routing/capability.js";
import { BoundedRouteSessionStore } from "../proxy/routing/plan.js";
import { ApiKeyAdmission, type AdmissionAbuseHooks } from "../runtime/key.js";
import type { ApiKeyPublic } from "../persistence/types.js";
import { createRelaySecretService } from "../relay/secret.js";

// ── Cached env: read once at module load ───────────────────────────────────
const CACHED_HEDGE_DELAY_MS = Math.min(
  5_000,
  Math.max(0, Number(Bun.env.CARTETHYIA_HEDGE_DELAY_MS ?? 300) || 0),
);

// ── Per-key authorization context ──────────────────────────────────────────

interface KeyAuthorizationContext {
  readonly apiKey?: ApiKeyPublic;
  readonly providerAllowlist?: readonly string[] | null;
  readonly modelAllowlist?: readonly string[] | null;
  readonly modelDenylist?: readonly string[] | null;
}

function toStringArray(value: unknown): readonly string[] | null {
  if (Array.isArray(value)) return value.filter((item): item is string => typeof item === "string");
  if (typeof value === "string") {
    const text = value.trim();
    if (text === "") return null;
    try {
      const parsed: unknown = JSON.parse(text);
      if (Array.isArray(parsed)) return parsed.filter((item): item is string => typeof item === "string");
    } catch {
      // fall through to comma-separated legacy form
    }
    const items = text.split(",").map((item) => item.trim()).filter((item) => item.length > 0);
    return items.length > 0 ? items : null;
  }
  return null;
}

function affinityKeyScope(affinity: import("../proxy/types/routing.js").AffinityKey): string {
  return `${affinity.namespace}:${affinity.value}`;
}

function toNullableNumber(value: unknown): number | null {
  return typeof value === "number" && Number.isFinite(value) ? value : null;
}

/**
 * Loads the live per-key authorization context for admission + route ACL.
 * Falls back to keyless behavior when the row is missing so proxy traffic
 * is never broken by a lookup failure. Auth itself stays in the guard layer.
 * @param pool - PostgreSQL authority pool.
 * @param apiKeyId - Authenticated API key id, or null for keyless traffic.
 * @returns Authorization context with limits and allowlists.
 */
export async function loadKeyAuthorization(pool: PostgresPool, apiKeyId: string | null): Promise<KeyAuthorizationContext> {
  if (apiKeyId === null) return {};
  const montana = getMontanaConfigRuntime();
  const montanaKey = montanaKeyId(apiKeyId) ? montana?.findKeyById(apiKeyId) ?? null : null;
  if (montanaKey !== null) {
    return {
      apiKey: {
        id: montanaKey.id,
        name: montanaKey.label ?? "Montana key",
        keyPrefix: montanaKey.key.slice(0, 8),
        active: true,
        rateLimitRpm: null,
        dailyTokenLimit: null,
        monthlyTokenLimit: null,
        oneTimeTokenLimit: montanaKey.quota,
        oneTimeTokensUsed: montanaKey.used,
        maxConcurrentRequests: null,
        providerAllowlist: null,
        modelAllowlist: null,
        modelDenylist: null,
        lastUsedAt: null,
        createdAt: "",
        revokedAt: null,
      },
      providerAllowlist: null,
      modelAllowlist: null,
      modelDenylist: null,
    };
  }
  let rows: Array<Record<string, unknown>>;
  try {
    rows = (await pool`
      SELECT id, name, key_prefix, active, rate_limit_rpm, daily_token_limit,
             monthly_token_limit, one_time_token_limit, one_time_tokens_used,
             max_concurrent_requests, max_ips, notice_exempt, provider_allowlist, model_allowlist,
             model_denylist, revoked_at, max_input_tokens
      FROM api_keys WHERE id = ${apiKeyId} LIMIT 1
    `) as unknown as Array<Record<string, unknown>>;
  } catch {
    return {};
  }
  const row = rows[0];
  if (row === undefined || row.active !== true || row.revoked_at !== null) return {};
  return {
    apiKey: {
      id: String(row.id),
      name: typeof row.name === "string" ? row.name : "",
      keyPrefix: typeof row.key_prefix === "string" ? row.key_prefix : "",
      active: true,
      rateLimitRpm: toNullableNumber(row.rate_limit_rpm),
      dailyTokenLimit: toNullableNumber(row.daily_token_limit),
      monthlyTokenLimit: toNullableNumber(row.monthly_token_limit),
      oneTimeTokenLimit: toNullableNumber(row.one_time_token_limit),
      oneTimeTokensUsed: typeof row.one_time_tokens_used === "number" ? row.one_time_tokens_used : 0,
      maxConcurrentRequests: toNullableNumber(row.max_concurrent_requests),
      maxIps: toNullableNumber(row.max_ips),
      maxInputTokens: toNullableNumber(row.max_input_tokens),
      noticeExempt: row.notice_exempt === true,
      providerAllowlist: null,
      modelAllowlist: null,
      modelDenylist: null,
      lastUsedAt: null,
      createdAt: "",
      revokedAt: null,
    },
    providerAllowlist: toStringArray(row.provider_allowlist),
    modelAllowlist: toStringArray(row.model_allowlist),
    modelDenylist: toStringArray(row.model_denylist),
  };
}

/** Reads a media answer into memory, up to 64 MB. */
async function readMediaBody(response: Response): Promise<Uint8Array<ArrayBuffer>> {
  const chunks: Uint8Array[] = [];
  let size = 0;
  for await (const chunk of (response.body ?? []) as AsyncIterable<Uint8Array>) {
    size += chunk.byteLength;
    if (size > 64 * 1024 * 1024) throw createInternalFailure({ kind: "provider_protocol_error", safeMessage: "The provider's answer is too large", statusCode: 502, retryable: false, routeScope: null });
    chunks.push(chunk);
  }
  const body = new Uint8Array(size);
  let offset = 0;
  for (const chunk of chunks) {
    body.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return body;
}

function responseWithRelease(response: Response, release: () => Promise<void>): Response {
  if (response.body === null) return response;
  const reader = response.body.getReader();
  let released = false;
  const finish = async (): Promise<void> => {
    if (released) return;
    released = true;
    await release();
  };
  const body = new ReadableStream<Uint8Array>({
    async pull(controller) {
      try {
        const result = await reader.read();
        if (result.done) {
          controller.close();
          await finish();
        } else if (result.value !== undefined) controller.enqueue(result.value);
      } catch (error) {
        await finish();
        controller.error(error);
      }
    },
    async cancel(reason) {
      try { await reader.cancel(reason); } finally { await finish(); }
    },
  });
  return new Response(body, { status: response.status, statusText: response.statusText, headers: response.headers });
}

/**
 * Registers custom providers from the database, replacing earlier registrations.
 * Runs at startup and after each console change, so new providers work without a restart.
 *
 * @param pool PostgreSQL pool.
 * @param registry Provider registry.
 * @returns Resolves once the registry matches the database.
 */
export async function reloadCustomProviders(pool: PostgresPool, registry: ProviderRegistry): Promise<void> {
  const customRows = (await pool`
    SELECT slug, name, type, base_url, models_json, headers_json, query_params_json,
           compatibility_profile_json, anthropic_profile_json, timeout_seconds
    FROM custom_providers
    ORDER BY slug
  `) as unknown as Array<Record<string, unknown>>;
  const customProviders: CustomProviderRecord[] = customRows.map((row) => ({
    slug: String(row.slug),
    name: String(row.name),
    baseUrl: String(row.base_url),
    type: row.type === "anthropic-compatible" ? "anthropic-compatible" : "openai-compatible",
    models: Array.isArray(row.models_json) ? row.models_json : [],
    customHeaders: typeof row.headers_json === "object" && row.headers_json !== null && !Array.isArray(row.headers_json)
      ? Object.fromEntries(Object.entries(row.headers_json as Record<string, unknown>).map(([key, value]) => [key, String(value)]))
      : {},
    compatibility: compatibilityProfileFrom({
      ...(isPlainRecord(row.compatibility_profile_json) ? row.compatibility_profile_json : {}),
      ...(isPlainRecord(row.query_params_json) ? { query: row.query_params_json } : {}),
    }),
    anthropic: anthropicProfileFrom(row.anthropic_profile_json),
    timeoutSeconds: Number(row.timeout_seconds ?? 30),
  }));
  const customBySlug = new Map(customProviders.map((provider) => [provider.slug, provider]));
  syncCustomAdapters(registry, {
    list: () => customProviders,
    getBySlug: (slug) => customBySlug.get(slug) ?? null,
  });
}

export async function createProxyPort(
  pool: PostgresPool,
  config: RuntimeConfig,
  registry: ProviderRegistry,
  telemetry?: TelemetryPipeline,
  routeRepositories?: RouteRepositoryPort,
  abuseHooks?: AdmissionAbuseHooks,
): Promise<PublicDependencies["proxy"]> {
  const routeSessionStore = new BoundedRouteSessionStore();
  await reloadCustomProviders(pool, registry);
  const repositories = routeRepositories ?? createConfigRepositories(pool);
  const relaySecretService = createRelaySecretService(pool);
  const accountManager = createAccountManager();
  // Holds back a provider whose recent attempts mostly failed, so requests reach a fallback first.
  const providerCircuit = new ProviderCircuit({
    onChange: (providerId, open, detail) => {
      const msg = open
        ? `circuit open | ${providerId} | ${detail.failures}/${detail.attempts} attempts failed in the last minute | tried last for 60s`
        : `circuit closed | ${providerId} | recovered`;
      console.warn(`[router] ${msg}`);
      void telemetry?.writeLogs([{ level: open ? "warn" : "info", scope: "routing", msg, context: { event: open ? "circuit_open" : "circuit_closed", providerId, ...detail } }]).catch(() => {});
      const name = escapeAlertHtml(providerName(providerId));
      if (open) {
        alertAdmins(`circuit:${providerId}`, `⚠️ <b>Provider bermasalah: ${name}</b>\n${detail.failures} dari ${detail.attempts} request gagal dalam 1 menit terakhir. Router mendahulukan rute lain selama 60 detik.`, 15 * 60_000);
      } else if (alertedRecently(`circuit:${providerId}`, 6 * 60 * 60_000)) {
        alertAdmins(`circuit-ok:${providerId}`, `✅ <b>Provider pulih: ${name}</b>\nRequest ke provider ini kembali berhasil.`, 15 * 60_000);
      }
    },
  });
  const providerName = (providerId: string): string => registry.get(providerId)?.metadata.displayName ?? providerId;
  const admission = new ApiKeyAdmission({
    consumeOneTimeTokens: (id, tokens) => {
      const montanaRuntime = getMontanaConfigRuntime();
      if (montanaKeyId(id) && montanaRuntime?.findKeyById(id) !== null && montanaRuntime !== null) {
        montanaRuntime.recordUsage(id, tokens);
        return;
      }
      void (async () => {
        try {
          await pool`UPDATE api_keys SET one_time_tokens_used = COALESCE(one_time_tokens_used, 0) + ${Math.max(0, Math.floor(tokens))} WHERE id = ${id}`;
        } catch {
          // Usage accounting must never break proxy traffic.
        }
      })();
    },
  }, abuseHooks ?? null);
  const modelLocksFor = (account: { accountId: string; modelLocks?: ReadonlyMap<string, { readonly retryAt: string; readonly reason?: string | null }> | null }): ReadonlyMap<string, ModelLockRecord> | null => {
    if (account.modelLocks === undefined || account.modelLocks === null) return null;
    return new Map([...account.modelLocks.entries()].map(([modelId, lock]) => [modelId, { accountId: account.accountId, modelId, retryAt: lock.retryAt, safeMessage: lock.reason ?? null }] as const));
  };
  // Every request of one snapshot shares this list: with thousands of accounts, a copy per request
  // stays in memory for as long as the request streams.
  const candidatesBySnapshot = new WeakMap<object, readonly AccountCandidate[]>();
  const accountCandidatesOf = (source: Awaited<ReturnType<typeof repositories.getRouteSnapshot>>): readonly AccountCandidate[] => {
    const known = candidatesBySnapshot.get(source);
    if (known !== undefined) return known;
    const candidates = source.accounts.map((account): AccountCandidate => ({ id: account.accountId, accountId: account.accountId, providerId: account.providerId, credentialKind: account.credentialKind, healthy: account.healthy, health: account.health ?? null, enabled: account.enabled, quotaAvailable: account.quotaAvailable ?? true, modelLocks: modelLocksFor(account), priority: account.priority, proxyId: account.proxyId ?? null, createdAt: account.createdAt ?? null }));
    candidatesBySnapshot.set(source, candidates);
    return candidates;
  };
  void (async () => {
    const accounts = (await pool`
      SELECT id, provider
      FROM provider_accounts
      WHERE active = true AND provider IN ('antigravity', 'codex')
      ORDER BY priority, id
    `) as unknown as Array<{ id: string; provider: string }>;
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 10_000);
    try {
      await mapWithConcurrency(accounts, 5, async (account) => {
        const credential = await repositories.accounts.getCredential(account.id);
        if (credential === null) return;
        const adapter = registry.get(account.provider) as Adapter & {
          refreshCatalog?: (value: string, signal: AbortSignal) => Promise<void>;
        };
        if (typeof adapter?.refreshCatalog === "function") {
          await adapter.refreshCatalog(credential, controller.signal);
        }
      });
    } catch {
      // Dynamic catalogs are advisory; static model fallbacks stay available.
    } finally {
      clearTimeout(timer);
    }
  })();
  const requestLimits = {
    maxBodyBytes: runtimeMemoryLimits.requestBodyBytes,
    connectTimeoutMs: upstreamTimeouts.connectMs,
    firstByteTimeoutMs: upstreamTimeouts.firstByteMs,
    idleTimeoutMs: 60_000,
    totalTimeoutMs: 10 * 60_000,
  } as const;
  const hedgeDelayMs = CACHED_HEDGE_DELAY_MS;
  const telemetryWriter = telemetry === undefined
    ? undefined
    : {
        start(input: { readonly requestId: string; readonly endpoint: string; readonly surface: string; readonly apiKeyId: string | null; readonly apiKeyPrefix?: string | null; readonly client: { readonly name: string; readonly source: string }; readonly clientIp?: string | null; readonly userAgent?: string | null; readonly fingerprint?: string | null; readonly safeHeaders?: Readonly<Record<string, string>> }) {
          const startedAt = Date.now();
          let firstByteAt: number | null = null;
          let firstTokenAt: number | null = null;
          const startedAtIso = new Date(startedAt).toISOString().slice(0, 19).replace("T", " ");
          return {
            recordFirstByte(): void { if (firstByteAt === null) firstByteAt = Date.now(); },
            recordFirstToken(): void { if (firstTokenAt === null) firstTokenAt = Date.now(); },
            async finish(result: { readonly statusCode: number; readonly errorKind: string | null; readonly errorProviderCode?: string | null; readonly errorProviderType?: string | null; readonly errorUpstreamRequestId?: string | null; readonly errorRetryAfterMs?: number | null; readonly usage: ProviderUsage | null; readonly providerId: string | null; readonly model: string | null; readonly mode: "non_stream" | "stream" | null; readonly accountId?: string | null; readonly proxyId?: string | null; readonly reasoningTokens?: number | null }): Promise<void> {
              const tffbMs = firstByteAt === null ? null : Math.max(0, firstByteAt - startedAt);
              const tfftMs = firstTokenAt === null ? null : Math.max(0, firstTokenAt - startedAt);
              const finishedAtIso = new Date().toISOString().slice(0, 19).replace("T", " ");
              telemetry.enqueue({ requestId: input.requestId, endpoint: input.endpoint, surface: input.surface, model: result.model ?? "", providerId: result.providerId, apiKeyId: input.apiKeyId, apiKeyPrefix: input.apiKeyPrefix ?? null, clientIp: input.clientIp ?? null, clientName: input.client.name, clientSource: input.client.source, userAgent: input.userAgent ?? null, fingerprint: input.fingerprint ?? null, safeHeaders: input.safeHeaders ?? {}, statusCode: result.statusCode, errorKind: result.errorKind, errorProviderCode: result.errorProviderCode ?? null, errorProviderType: result.errorProviderType ?? null, errorUpstreamRequestId: result.errorUpstreamRequestId ?? null, errorRetryAfterMs: result.errorRetryAfterMs ?? null, durationMs: Date.now() - startedAt, usage: result.usage, committed: result.mode === "stream" || firstTokenAt !== null || firstByteAt !== null, tffbMs, tfftMs, messageCount: null, toolCount: null, imageCount: null, startedAt: startedAtIso, finishedAt: finishedAtIso, accountId: result.accountId ?? null, proxyId: result.proxyId ?? null, reasoningTokens: result.reasoningTokens ?? null });
            },
          };
        },
      };

  const payloadSink = telemetry === undefined || typeof (telemetry as unknown as { savePayload?: unknown }).savePayload !== "function"
    ? undefined
    : {
        createPayloadCapture: (requestId: string) => ({
          save: (id: string, kind: "client_request" | "provider_request" | "provider_response" | "client_response", artifact: { text: string; truncated: boolean; originalBytes: number; capturedBytes: number }) => {
            void (telemetry as unknown as { savePayload(requestId: string, kind: string, artifact: unknown): Promise<void> }).savePayload(id, kind, artifact);
          },
        }),
      };

  const relayIds = new Set<string>();
  const relayCircuit = new RelayCircuitBreaker();
  const network = new NetworkSelector({
    circuit: relayCircuit,
    getProxies: async () => {
      const snapshot = await repositories.getRouteSnapshot();
      const montanaRelays = getMontanaConfigRuntime()?.snapshot().relays ?? [];
      const relaySecrets = new Map(montanaRelays.map((relay) => [relay.url.replace(/\/$/, ""), relay.secret]));
      const hasRelay = snapshot.proxies.some((proxy) => (proxy as unknown as { readonly is_relay?: unknown }).is_relay === true);
      const configuredRelaySecret = hasRelay ? await relaySecretService.getSecret().catch(() => null) : null;
      return snapshot.proxies.map((proxy) => {
        const id = String(proxy.id);
        const isRelay = (proxy as unknown as { readonly is_relay?: unknown }).is_relay === true;
        if (isRelay) relayIds.add(id);
        const bareUrl = proxyUrl({ protocol: String(proxy.protocol ?? "http"), host: String(proxy.host), port: Number(proxy.port) });
        const url = proxyUrl({ protocol: String(proxy.protocol ?? "http"), host: String(proxy.host), port: Number(proxy.port), username: proxy.username, password: decryptProxyPassword((proxy as unknown as { readonly password_encrypted?: unknown }).password_encrypted) });
        const relaySecret = isRelay && (proxy as unknown as { readonly relay_open?: unknown }).relay_open !== true ? relaySecrets.get(bareUrl) ?? configuredRelaySecret : null;
        return {
          id,
          url,
          isRelay,
          relaySecret,
          healthy: (proxy as { readonly last_test_error?: unknown }).last_test_error == null,
          priority: Number(proxy.priority ?? 100),
          weight: Number(proxy.weight ?? 100),
        };
      });
    },
  });

  // Cooldowns reorder the route plan. The selector keeps each route's own key, so a key never borrows another key's proxy.
  const accounts = new CredentialSelector({ getCredential: repositories.accounts.getCredential, leaseCredential: routeRepositories?.leaseCredential });
  let rotationTick = 0;
  const providerRouting = providerRoutingFor(pool);
  await providerRouting.load();
  const rebranding = rebrandingFor(pool);
  await rebranding.load();
  const modelPrompts = modelPromptsFor(pool);
  await modelPrompts.load();
  const mediaEndpoints = mediaEndpointsFor(pool);
  await mediaEndpoints.load();
  const routeDependencies = {
    getProviderRouting: (providerId: string) => providerRouting.get(providerId),
    providers: registry,
    accounts,
    network,
    telemetry: telemetryWriter,
    onRouteFailure: async (candidate: import("../proxy/types/routing.js").RouteCandidate, error: import("../proxy/types/error-types.js").InternalFailure, selected: import("../proxy/request/prepare.js").RouteAttemptSelection | null) => {
      await recordRouteCooldown(accountManager, candidate, error, selected?.accountId);
      if (isCreditFailure(error)) {
        const name = escapeAlertHtml(providerName(candidate.providerId));
        alertAdmins(`credit:${candidate.providerId}`, `💳 <b>Saldo provider habis: ${name}</b>\nUpstream menolak dengan kode <code>${escapeAlertHtml(error.upstream?.providerCode ?? "insufficient_credits")}</code>. Akun yang kena diistirahatkan dulu, dan model dari provider ini akan gagal sampai saldonya diisi.\nIsi saldo di dashboard provider, atau sembunyikan modelnya lewat Rebranding.`, 30 * 60_000);
      }
      if (countsAgainstProvider(error)) providerCircuit.record(candidate.providerId, true);
      if (error.routeScope === "proxy" && selected?.proxyId !== null && selected?.proxyId !== undefined && relayIds.has(selected.proxyId)) {
        relayCircuit.recordFailure(selected.proxyId);
      }
    },
    onRouteSuccess: async (candidate: import("../proxy/types/routing.js").RouteCandidate, selected: import("../proxy/request/prepare.js").RouteAttemptSelection | null) => {
      if (selected?.accountId !== null && selected?.accountId !== undefined) {
        await accountManager.clearModelLock(selected.accountId, candidate.modelId);
        await accountManager.recordSuccess(selected.accountId);
      }
      providerCircuit.record(candidate.providerId, false);
      if (selected?.proxyId !== null && selected?.proxyId !== undefined && relayIds.has(selected.proxyId)) {
        relayCircuit.recordSuccess(selected.proxyId);
      }
    },
    ...(payloadSink ?? {}),
    ...(telemetry === undefined ? {} : {
           onRequestLog: (event: ProxyRequestLogEvent): void => {
             console.log(renderMontanaLog(event));
             void telemetry.writeLogs([{
          level: levelFor(event.event),
          scope: "request",
          msg: renderTraceLine(event),
          context: buildContext(event),
        }]).catch(() => {});
      },
    }),
    accountCandidates: async (providerId: string) => {
      const snapshot = await repositories.getRouteSnapshot();
      return snapshot.accounts
        .filter((account) => account.providerId === providerId)
        .map((account): AccountCandidate => ({
          id: account.accountId,
          accountId: account.accountId,
          providerId: account.providerId,
          credentialKind: account.credentialKind,
          healthy: account.healthy,
          health: account.health ?? null,
          enabled: account.enabled,
          quotaAvailable: account.quotaAvailable ?? true,
          modelLocks: modelLocksFor(account),
          priority: account.priority,
        }));
    },
    contextLimits: (providerId: string, modelId: string, requestedModel: string) => {
      const base = contextLimitsFor(pool).get(providerId, modelId);
      // A rebranded name's own context and max output win over the real model's.
      const entry = rebranding.isActive() ? rebranding.get().entries.find((row) => row.id === requestedModel) : undefined;
      if (entry === undefined) return base;
      return { contextTokens: entry.contextLength > 0 ? entry.contextLength : base.contextTokens, maxOutputTokens: entry.maxOutput > 0 ? entry.maxOutput : base.maxOutputTokens };
    },
    resolveRoutes: async (request: import("../proxy/types/request.js").ProxyRequest, affinity: import("../proxy/types/routing.js").AffinityKey, client: import("../proxy/types/request.js").ClientIdentity, disableRemoteMapping?: boolean) => {
      const source = await repositories.getRouteSnapshot();
      const persistedByProvider = new Map<string, Map<string, boolean>>();
      for (const model of source.models) {
        const enabled = persistedByProvider.get(model.providerId) ?? new Map<string, boolean>();
        enabled.set(model.modelId, model.enabled);
        persistedByProvider.set(model.providerId, enabled);
      }
      const models = registry.list().flatMap((adapter): ProviderModelMeta[] => {
        const persisted = persistedByProvider.get(adapter.metadata.id);
        return adapter.models.list
          .filter((model) => persisted === undefined || persisted.has(model.id))
          .map((model) => ({
            providerId: adapter.metadata.id,
            modelId: model.id,
            enabled: persisted?.get(model.id) ?? true,
            displayName: model.displayName,
            caps: model.capabilities,
            contextWindowTokens: model.context?.inputTokens ?? null,
            protocol: adapter.metadata.protocol,
            credentialKinds: [adapter.metadata.credentialKind],
          }));
      });
      const aliases = new Map<string, string>();
      for (const alias of source.aliases as unknown as Array<{ alias: string; model: string }>) aliases.set(alias.alias, alias.model);
      const combos = new Map<string, { readonly members: readonly string[]; readonly strategy: "fallback" | "round-robin"; readonly stickyLimit?: number }>();
      for (const combo of source.combos as unknown as Array<{ id: string; name?: string; models_json: unknown; strategy?: string; sticky_limit?: unknown }>) {
        const members = Array.isArray(combo.models_json) ? combo.models_json.filter((item): item is string => typeof item === "string") : [];
        const stickyLimit = typeof combo.sticky_limit === "number" ? combo.sticky_limit : undefined;
        const entry = { members, strategy: combo.strategy === "round-robin" ? "round-robin" as const : "fallback" as const, ...(stickyLimit === undefined ? {} : { stickyLimit }) };
        combos.set(combo.id, entry);
        if (combo.name && combo.name !== combo.id) combos.set(combo.name, entry);
      }
      const proxies: ProxyCandidate[] = source.proxies.map((proxy) => ({ id: String(proxy.id), healthy: true }));
      const accountsSnapshot = accountCandidatesOf(source);
      const providerPrefixes = new Map(registry.list().map((adapter) => [adapter.metadata.id, adapter.metadata.id]));
      const cliMappings = (source as unknown as { cliModelMappings?: ReadonlyMap<string, import("../proxy/routing/mapping.js").CliModelMappingSnapshot> }).cliModelMappings ?? new Map();
      const apiKeyId = affinity.namespace === "api_key" ? affinity.value : null;
      // The gate covers API key traffic only, so internal and admin calls can still reach real models.
      const rebrand = apiKeyId === null ? null : rebranding.resolve(request.model);
      if (rebrand?.kind === "not_found") throw createInternalFailure({ kind: "model_not_found", safeMessage: `Model not found: ${request.model}`, statusCode: 404, retryable: false, routeScope: null });
      const mappedModel = rebrand?.kind === "target" ? rebrand.target : disableRemoteMapping ? request.model : resolveCliModelMapping(client, request.model, apiKeyId, cliMappings);
      const snapshot: RoutingSnapshot = { revision: Date.now(), createdAt: new Date().toISOString(), aliases, combos, providerPrefixes, proxies, providerProxy: (providerId) => resolveProviderProxy(providerId, source.providerProxy, source.directProviders ?? [], providerId === "codex" && Bun.env.CARTETHYIA_CODEX_PROXY === "true" ? undefined : PROVIDER_EGRESS[providerId]), accounts: accountsSnapshot, models, ponytailEnabled: false, rtkConfig: null, providerCredentialKinds: new Map(registry.list().map((adapter) => [adapter.metadata.id, adapter.metadata.credentialKind])), cliModelMappings: cliMappings };
      const requiredCapabilities = { tools: request.tools.length > 0, hostedSearch: request.tools.some(isWebSearchTool), reasoning: request.reasoning === "enabled" || request.reasoningConfig !== undefined, image: request.messages.some((m) => m.content.some((b) => b.type === "image")), pdf: request.messages.some((m) => m.content.some((b) => b.type === "pdf")), video: request.messages.some((m) => m.content.some((b) => b.type === "video")), responseFormat: (() => { const _f = (request as unknown as { responseFormat?: unknown }).responseFormat; return (typeof _f === "string" ? _f : (_f != null && typeof _f === "object" && "kind" in (_f as Record<string, unknown>) ? String((_f as Record<string, unknown>)["kind"]) : "text")) as "text" | "json_object" | "json_schema"; })(), stream: request.stream, sourceSurface: request.sourceSurface } as const;
      rotationTick += 1;
      // A provider's prompt cache lives on one key, so a conversation stays on its key. Requests with no conversation keep rotating.
      const conversationKey = conversationAffinityKey(request, affinityKeyScope(affinity));
      const orderAccounts = <T,>(providerId: string, accounts: readonly T[]): readonly T[] =>
        conversationKey !== null && providerRouting.get(providerId).strategy === "round-robin"
          ? orderAccountsForConversation(conversationKey, accounts as unknown as ReadonlyArray<{ readonly accountId: string }>) as unknown as readonly T[]
          : providerRouting.orderAccounts(providerId, accounts);
      let plan = createRoutePlan({ requestedModel: mappedModel, snapshot, affinityKey: affinity, rotationTick, orderAccounts, sourceSurface: request.sourceSurface, stream: request.stream, requiredCapabilities, rawRequestedModel: request.model, mappedModel, routeSessionStore });
      // A rebranded name may list fallback models; their routes queue behind the main target's.
      if (rebrand?.kind === "target" && rebrand.fallbacks.length > 0) {
        const fallbackPlans = rebrand.fallbacks.map((fallback) => createRoutePlan({ requestedModel: fallback, snapshot, affinityKey: affinity, rotationTick, orderAccounts, sourceSurface: request.sourceSurface, stream: request.stream, requiredCapabilities, rawRequestedModel: request.model, mappedModel: fallback, routeSessionStore }));
        plan = withFallbackRoutes(plan, fallbackPlans);
      }
      if (request.tools.some(isWebSearchTool)) {
        plan = { ...plan, webSearch: true } as typeof plan;
        const firstCandidate = plan.candidates[0];
        if (firstCandidate !== undefined) {
          const adapter = registry.get(firstCandidate.providerId);
          const supportsSearch = adapter ? hasWebSearchCapability(adapter.capabilities) || hasWebSearchCapability(adapter.models.get(firstCandidate.modelId)?.capabilities ?? null) : false;
          if (!supportsSearch) {
            const searchAdapter = registry.get("exa");
            if (searchAdapter && hasWebSearchCapability(searchAdapter.capabilities)) {
              const hasAccount = accountsSnapshot.some((a) => a.providerId === "exa" && a.healthy);
              if (hasAccount || searchAdapter.metadata.credentialKind === "none") {
                const searchModel = searchAdapter.models.list.find((m) => hasWebSearchCapability(m.capabilities))?.id ?? searchAdapter.models.list[0]?.id;
                if (searchModel) {
                  const searchPlan = createRoutePlan({ requestedModel: "exa/" + searchModel, snapshot, affinityKey: affinity, routeSessionStore });
                  if (searchPlan.candidates.length > 0) plan = { ...plan, candidates: Object.freeze(searchPlan.candidates), webSearch: true } as typeof plan;
                }
              }
            }
          }
        }
      }
      return { ...plan, candidates: Object.freeze([...deprioritizeOpenProviders(deprioritizeCoolingCandidates(plan.candidates, accountManager), providerCircuit)]) } as typeof plan;
    },
  } as unknown as import("../proxy/request/prepare.js").ProxyRequestDependencies;
  let passthroughRouteDependencies: import("../proxy/request/prepare.js").ProxyRequestDependencies | null = routeDependencies;
  return {
    health: () => relayCircuit.snapshot(),
    routingState: () => ({ circuits: providerCircuit.snapshot(), cooldowns: accountManager.cooldowns(), generatedAt: new Date().toISOString() }),
    clearCooldown: (accountId: string, modelId: string | null) => (modelId === null ? accountManager.recordSuccess(accountId) : accountManager.clearModelLock(accountId, modelId)),
    async handle(input) {
      const keyContext = await loadKeyAuthorization(pool, (input as { apiKeyId?: string | null }).apiKeyId ?? null);
      const authorizedInput = {
        request: {
          endpoint: input.endpoint,
          surface: input.surface,
          body: input.body,
          headers: input.headers,
          signal: input.signal,
          requestId: input.requestId,
          clientIp: input.clientIp ?? null,
        },
        authorization: {
          apiKeyId: (input as { apiKeyId?: string | null }).apiKeyId ?? null,
          trustedIdentity: null,
          ...(keyContext.apiKey !== undefined ? { apiKey: keyContext.apiKey } : {}),
          ...(keyContext.providerAllowlist !== undefined ? { providerAllowlist: keyContext.providerAllowlist } : {}),
          ...(keyContext.modelAllowlist !== undefined ? { modelAllowlist: keyContext.modelAllowlist } : {}),
          ...(keyContext.modelDenylist !== undefined ? { modelDenylist: keyContext.modelDenylist } : {}),
        },
      } as unknown as import("../proxy/request/prepare.js").AuthorizedProxyRequestInput;
      return executeProxyRequest(authorizedInput, {
        ...routeDependencies,
        admission,
        notice: resellerNoticeFor(pool),
        hidesRealModels: () => rebranding.isActive(),
        requestLimits,
        hedgeDelayMs,
        pool,
        repositories,
        telemetry: telemetryWriter,
        globalPersona: () => montanaPersonaSnapshot() ?? getPersonaSnapshot(),
        modelPrompt: (requestedModel: string) => {
          const rebrand = rebranding.resolve(requestedModel);
          return modelPrompts.promptFor(requestedModel, rebrand.kind === "target" ? rebrand.target : null);
        },
      } as unknown as import("../proxy/request/prepare.js").ProxyRequestDependencies);
    },
    async passthrough(input: {
      readonly path: string;
      readonly body: Readonly<Record<string, unknown>>;
      readonly headers: Headers;
      readonly signal: AbortSignal;
      readonly requestId: string;
      readonly clientIp: string | null;
      readonly apiKeyId: string;
      readonly form?: FormData;
    }): Promise<Response> {
      const mediaKind = mediaKindOf(input.path);
      const media = mediaKind === null ? null : mediaEndpoints.get(mediaKind);
      if (media !== null && !media.enabled) throw createInternalFailure({ kind: "capability_unsupported", safeMessage: "This endpoint is not enabled on this router", statusCode: 404, retryable: false, routeScope: null });
      const dependencies = passthroughRouteDependencies;
      if (dependencies === null) throw createInternalFailure({ kind: "provider_unavailable", safeMessage: "Proxy routing is unavailable", retryable: false, routeScope: "provider" });
      const keyContext = await loadKeyAuthorization(pool, input.apiKeyId);
      const authorization = {
        apiKeyId: input.apiKeyId,
        trustedIdentity: null,
        ...(keyContext.apiKey !== undefined ? { apiKey: keyContext.apiKey } : {}),
        ...(keyContext.providerAllowlist !== undefined ? { providerAllowlist: keyContext.providerAllowlist } : {}),
        ...(keyContext.modelAllowlist !== undefined ? { modelAllowlist: keyContext.modelAllowlist } : {}),
        ...(keyContext.modelDenylist !== undefined ? { modelDenylist: keyContext.modelDenylist } : {}),
      };
      const upstream = getMontanaConfigRuntime()?.snapshot().upstream ?? null;
      const requestedModel = typeof input.body.model === "string" && input.body.model.trim().length > 0
        ? input.body.model.trim()
        : upstream?.modelsDefault ?? "";
      if (requestedModel.length === 0) throw createInternalFailure({ kind: "invalid_request", safeMessage: "A model is required", statusCode: 400, retryable: false, routeScope: null });
      const passthroughRebrand = rebranding.resolve(requestedModel);
      if (passthroughRebrand.kind === "not_found") throw createInternalFailure({ kind: "model_not_found", safeMessage: `Model not found: ${requestedModel}`, statusCode: 404, retryable: false, routeScope: null });
      const forwardedModel = passthroughRebrand.kind === "target" ? passthroughRebrand.target : requestedModel;
      const forwardedBody = media !== null
        ? { ...input.body, model: forwardedModel }
        : applyGlobalPersonaToOpenAIPayload({ ...input.body, model: forwardedModel }, montanaPersonaSnapshot() ?? getPersonaSnapshot());
      const routeRequest = {
        model: requestedModel,
        messages: [],
        tools: [],
        stream: input.body.stream === true,
        responseFormat: "text",
        reasoning: "default",
        maxOutputTokens: null,
        sourceSurface: "openai-chat",
        images: [],
        limits: requestLimits,
        signal: input.signal,
      } as unknown as import("../proxy/types/request.js").ProxyRequest;
      const affinity: import("../proxy/types/routing.js").AffinityKey = { namespace: "api_key", value: input.apiKeyId };
      const plan = await dependencies.resolveRoutes(routeRequest, affinity, { name: "unknown", source: "unknown" });
      const candidates = plan.candidates.filter((candidate) => isRouteAllowed(candidate.providerId, candidate.modelId, authorization, plan.requestedModel));
      if (candidates.length === 0) {
        const safeMessage = plan.candidates.length > 0
          ? `Model "${plan.requestedModel}" is not enabled for this API key. Call GET /v1/models to see the models this key can use.`
          : "No eligible route found";
        throw createInternalFailure({ kind: "model_not_found", safeMessage, statusCode: 404, retryable: false, routeScope: null });
      }
      const accounts = new CredentialSelector({ getCredential: repositories.accounts.getCredential, leaseCredential: routeRepositories?.leaseCredential });
      let admissionLease: ReturnType<ApiKeyAdmission["acquire"]> | null = null;
      const estimate = Math.max(1, media?.minTokens ?? 0, Math.ceil(JSON.stringify(forwardedBody).length / 4));
      /** Charges the key once, with the provider's own numbers when it reports them. */
      const charge = (body: unknown): { readonly input: number; readonly output: number } => {
        const reported = reportedTokens(body) ?? { input: estimate, output: 0 };
        const tokens = { input: reported.input + Math.max(0, (media?.minTokens ?? 0) - reported.input - reported.output), output: reported.output };
        admissionLease?.commit({ inputTokens: tokens.input, outputTokens: tokens.output, measured: true });
        admissionLease = null;
        return tokens;
      };
      if (keyContext.apiKey !== undefined && keyContext.apiKey !== null) {
        try {
          admissionLease = await admission.acquireQueued(keyContext.apiKey, estimate, input.clientIp, input.signal, undefined, input.headers.get("user-agent"));
        } catch (error) {
          throw admissionRejection(error);
        }
      }
      const recorded = telemetryWriter?.start({ requestId: input.requestId, endpoint: input.path.split("?")[0] ?? input.path, surface: mediaKind ?? "passthrough", apiKeyId: input.apiKeyId, apiKeyPrefix: keyContext.apiKey?.keyPrefix ?? null, client: { name: "unknown", source: "unknown" }, clientIp: input.clientIp, userAgent: input.headers.get("user-agent") });
      let lastFailure: import("../proxy/types/error-types.js").InternalFailure | null = null;
      let failedOn: string | null = null;
      for (const candidate of candidates) {
        const adapter = registry.get(candidate.providerId);
        if (adapter === null || typeof adapter.callPassthrough !== "function") continue;
        const accountCandidates = await dependencies.accountCandidates(candidate.providerId);
        const credential = adapter.metadata.credentialKind === "none" ? null : await accounts.select({ providerId: candidate.providerId, candidates: accountCandidates, strategy: "priority", affinityKey: input.apiKeyId, modelId: candidate.modelId, preferredAccountId: candidate.accountId });
        if (adapter.metadata.credentialKind !== "none" && credential === null) continue;
        const selectedNetwork = await network.select({ providerId: candidate.providerId, affinityKey: input.apiKeyId, preferredProxyId: candidate.proxyId });
        if (selectedNetwork === null) {
          if (credential !== null) await accounts.release(credential.selection.leaseId).catch(() => {});
          continue;
        }
        const selected = { accountId: credential?.selection.accountId ?? null, proxyId: selectedNetwork.proxyId };
        let released = false;
        const release = async (): Promise<void> => {
          if (released) return;
          released = true;
          const releases: Promise<void>[] = [];
          if (credential !== null) releases.push(accounts.release(credential.selection.leaseId));
          if (typeof selectedNetwork.selection.release === "function") releases.push(selectedNetwork.selection.release());
          await Promise.all(releases);
        };
        try {
          const target = adapter.resolveTarget(candidate.modelId, "openai-chat");
          const result = await adapter.callPassthrough({
            target: { ...target, surface: "openai-chat", upstreamModelId: target.upstreamModelId ?? candidate.modelId },
            path: input.path,
            body: forwardedBody,
            credential: credential?.selection.secret ?? "",
            network: selectedNetwork.selection,
            signal: input.signal,
            headers: input.headers,
            stream: input.body.stream === true,
            limits: requestLimits,
            ...(input.form === undefined ? {} : { form: input.form }),
          });
          recorded?.recordFirstByte();
          const finish = async (tokens: { readonly input: number; readonly output: number }): Promise<void> => {
            const usage = { promptTokens: tokens.input, completionTokens: tokens.output, totalTokens: tokens.input + tokens.output, inputTokens: tokens.input, outputTokens: tokens.output } as ProviderUsage;
            await recorded?.finish({ statusCode: result.response.status, errorKind: null, usage, providerId: candidate.providerId, model: requestedModel, mode: input.body.stream === true ? "stream" : "non_stream", ...selected }).catch(() => {});
          };
          if (media !== null) {
            let answer: Uint8Array<ArrayBuffer>;
            try {
              answer = await readMediaBody(result.response);
            } finally {
              await result.release();
            }
            await release();
            const contentType = result.response.headers.get("content-type") ?? "application/octet-stream";
            let parsed: unknown = null;
            if (contentType.includes("json")) {
              try {
                parsed = JSON.parse(new TextDecoder().decode(answer));
              } catch {
                // Not JSON after all: the bytes are passed on as they came.
              }
            }
            await finish(charge(parsed));
            // Only the type is copied: upstream headers and the real model name would reveal the provider.
            if (isPlainRecord(parsed)) return Response.json("model" in parsed ? { ...parsed, model: requestedModel } : parsed, { status: result.response.status });
            return new Response(answer, { status: result.response.status, headers: { "content-type": contentType } });
          }
          await dependencies.onRouteSuccess?.(candidate, selected);
          if (input.body.stream === true && result.response.body !== null) return responseWithRelease(result.response, async () => { await result.release(); await release(); await finish(charge(null)); });
          await result.release();
          await release();
          await finish(charge(await result.response.clone().json().catch(() => null)));
          return result.response;
        } catch (error) {
          const failure = adapter.mapError(error);
          lastFailure = failure;
          failedOn = candidate.providerId;
          // A chat model called on a media endpoint must not cool down its key for chat.
          if (media === null) await dependencies.onRouteFailure?.(candidate, failure, selected).catch(() => {});
          await release().catch(() => {});
          if (input.signal.aborted) break;
        }
      }
      admissionLease?.release();
      await recorded?.finish({ statusCode: input.signal.aborted ? 0 : lastFailure?.statusCode ?? 502, errorKind: input.signal.aborted ? null : lastFailure?.kind ?? "provider_unavailable", usage: null, providerId: failedOn, model: requestedModel, mode: null }).catch(() => {});
      throw lastFailure ?? createInternalFailure({ kind: "provider_unavailable", safeMessage: "No passthrough-capable route found", retryable: false, routeScope: "provider" });
    },
  };
}

/** Escapes text for Telegram HTML alerts. */
function escapeAlertHtml(value: string): string {
  return value.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
}
