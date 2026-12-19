import { contextLimitsFor, parseContextLimit } from "../proxy/routing/context-limits.js";
import type { ConsoleDependencies } from "../console/api.js";
import { createAccountsService } from "../console/services/accounts.js";
import { createAccountScanService } from "../console/services/account-scan.js";
import { createAuthServices } from "../console/services/auth.js";
import { createBackupService } from "../console/services/backup.js";
import { createDiagnosticsService } from "../console/services/diagnostics.js";
import { createFilterRulesService } from "../console/services/filter-rules.js";
import { createModelsService } from "../console/services/models.js";
import { createObservabilityService } from "../console/services/observability.js";
import { createProvidersService } from "../console/services/providers.js";
import { createRelayDeployService } from "../console/services/relay-deploy.js";
import { createProviderProxyService } from "../console/services/provider-proxy.js";
import { reloadCustomProviders } from "./proxy-port.js";
import { parseRebrandConfig, rebrandingFor, unknownRebrandProvider } from "../proxy/routing/rebranding.js";
import { createProxiesService } from "../console/services/proxy-pool.js";
import { createRoutesService } from "../console/services/access-rules.js";
import { createSettingsService } from "../console/services/console-settings.js";
import type { TelemetryPipeline } from "../persistence/telemetry/pipeline.js";
import type { PostgresPool } from "../persistence/pool.js";
import { createIpBanRepository, createRateLimitRepository } from "../persistence/repositories/security.js";
import type { QuotaRuntime } from "./quota.js";
import type { ProviderRegistry } from "../providers/registry.js";
import { createAuthDriverRegistry } from "../auth/driver-registry.js";
import { OAuthLoginSessionManager } from "../auth/login-session.js";
import { createProbeService } from "../console/services/probe.js";
import { createContextProbeService } from "../console/services/context-probe.js";
import { createBuyersService } from "../console/services/buyers.js";
import { createCustomersService, type CustomerKeyPort } from "../console/services/customers.js";
import { createCoolifyService } from "../console/services/coolify.js";
import { createPersonaService } from "../console/services/persona.js";
import { refreshPrivacySnapshot } from "../runtime/privacy.js";
import { refreshPersonaSnapshot } from "../persona/snapshot.js";
import { disabledProviders, setProviderEnabled } from "../proxy/routing/provider-switch.js";

export interface ConsoleWiringDependencies {
  readonly pool: PostgresPool;
  readonly telemetry: TelemetryPipeline;
  readonly coordination: { readonly mode: "redis" | "local"; readonly degraded: () => boolean };
  readonly quota: QuotaRuntime;
  readonly consoleApiKeys: ConsoleDependencies["services"]["apiKeys"];
  readonly rawCatalog: () => Promise<ReadonlyArray<{ readonly id: string; readonly provider: string }>>;
  readonly hiddenRebrands: () => Promise<readonly string[]>;
  readonly cliTools: ConsoleDependencies["services"]["cliTools"];
  readonly ipBan: ReturnType<typeof createIpBanRepository>;
  readonly rateLimit: ReturnType<typeof createRateLimitRepository>;
  readonly clientIpForBan: (request: Request) => string | null;
  readonly onRouteMutation: () => void;
  readonly getAccountCredential: (accountId: string) => Promise<string | null>;
  readonly registry: ProviderRegistry;
  readonly abuse?: import("../console/services/abuse.js").AbuseService;
  readonly shop?: import("../telegram/shop-service.js").ShopService;
}

export function createConsoleServices(deps: ConsoleWiringDependencies): ConsoleDependencies["services"] {
  const auth = createAuthServices(deps.pool, deps.ipBan, deps.clientIpForBan);
  const authDrivers = createAuthDriverRegistry();
  const oauth = new OAuthLoginSessionManager({ drivers: authDrivers });
  const observability = createObservabilityService(deps.pool, deps.telemetry);
  const diagnostics = createDiagnosticsService(deps.pool, deps.telemetry, deps.coordination);
  const accounts = createAccountsService(deps.pool, deps.quota.refreshAccountQuota, deps.onRouteMutation, deps.registry, deps.getAccountCredential, deps.quota.refreshOAuthAccount, (accountId) => deps.quota.state.get(accountId), (accountIds) => deps.quota.state.listForAccountIds([...accountIds]));
  const probe = createProbeService(deps.registry, deps.getAccountCredential, deps.pool, deps.telemetry);
  const contextProbe = createContextProbeService(deps.registry, deps.pool);

  return {
    session: auth.session,
    contextProbe,
    oauth,
    auth: auth.auth,
    setup: auth.setup,
    providers: createProvidersService(deps.pool, deps.registry, deps.getAccountCredential, authDrivers, async () => {
      await reloadCustomProviders(deps.pool, deps.registry);
      deps.onRouteMutation();
    }),
    relayDeploy: createRelayDeployService(deps.pool, deps.onRouteMutation),
    providerSwitch: {
      get: async () => ({ disabled: disabledProviders() }),
      set: async (body: unknown) => {
        const input = typeof body === "object" && body !== null ? (body as { providerId?: unknown; enabled?: unknown }) : {};
        if (typeof input.providerId !== "string" || input.providerId === "") return { ok: false, status: 400, message: "providerId is required" };
        if (typeof input.enabled !== "boolean") return { ok: false, status: 400, message: "enabled must be true or false" };
        if (deps.registry.get(input.providerId) === undefined) return { ok: false, status: 404, message: `provider ${input.providerId} not found` };
        const state = await setProviderEnabled(deps.pool, input.providerId, input.enabled);
        deps.onRouteMutation();
        return { ok: true, status: 200, data: { providerId: input.providerId, enabled: input.enabled, disabled: state.disabled } };
      },
    },
    providerProxy: createProviderProxyService(deps.pool, deps.onRouteMutation),
    contextLimits: {
      list: async (provider?: string) => ({ items: contextLimitsFor(deps.pool).list(provider) }),
      save: async (body: unknown) => {
        const parsed = parseContextLimit(body);
        if (typeof parsed === "string") return { ok: false, status: 400, message: parsed };
        await contextLimitsFor(deps.pool).save(parsed);
        // /v1/models and the catalog advertise the new numbers at once.
        deps.onRouteMutation();
        return { ok: true, status: 200, data: parsed };
      },
    },
    rebranding: {
      get: async () => ({ ...rebrandingFor(deps.pool).get(), hidden: await deps.hiddenRebrands(), catalog: (await deps.rawCatalog()).map((model) => ({ id: model.id, provider: model.provider })) }),
      save: async (body: unknown) => {
        const parsed = parseRebrandConfig(body);
        if (typeof parsed === "string") return { ok: false, status: 400, message: parsed };
        const unknownProvider = unknownRebrandProvider(parsed, (providerId) => deps.registry.get(providerId) !== undefined);
        if (unknownProvider !== null) return { ok: false, status: 400, message: unknownProvider };
        await rebrandingFor(deps.pool).save(parsed);
        deps.onRouteMutation();
        return { ok: true, status: 200, data: parsed };
      },
    },
    accounts,
    accountScan: createAccountScanService(deps.pool, deps.registry, deps.getAccountCredential),
    models: createModelsService(deps.pool, deps.onRouteMutation),
    accessRules: createRoutesService(deps.pool),
    apiKeys: deps.consoleApiKeys,
    buyers: createBuyersService(deps.pool, deps.consoleApiKeys),
    customers: createCustomersService(deps.pool, deps.consoleApiKeys as unknown as CustomerKeyPort, deps.telemetry),
    ...(deps.abuse === undefined ? {} : { abuse: deps.abuse }),
    ...(deps.shop === undefined ? {} : { shop: deps.shop }),
    coolify: createCoolifyService(deps.pool),
    proxies: createProxiesService(deps.pool, deps.onRouteMutation),
    settings: createSettingsService(deps.pool, () => {
      void refreshPrivacySnapshot(deps.pool);
      void refreshPersonaSnapshot(deps.pool);
    }),
    backup: createBackupService(deps.pool, deps.telemetry),
    logs: observability.logs,
    usage: observability.usage,
    ips: observability.ips,
    diagnostics: diagnostics.diagnostics,
    overview: diagnostics.overview,
    filterRules: createFilterRulesService(deps.pool),
    persona: createPersonaService(deps.pool),
    cliTools: deps.cliTools,
    ipBan: deps.ipBan,
    rateLimit: deps.rateLimit,
    payloads: { get: (id: string) => deps.telemetry.getPayload(id) },
    retention: { run: () => deps.telemetry.retain() },
    probe,
  };
}
