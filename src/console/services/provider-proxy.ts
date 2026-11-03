import type { PostgresPool } from "../../persistence/pool.js";
import { DIRECT_PROXY, NO_PROXY_AVAILABLE, providerKeyRoutes } from "../../proxy/routing/account-proxy.js";
import { loadProviderKeys, loadProviderProxyConfig, loadProxyEntries } from "./account-proxy.js";
import { PROVIDER_EGRESS } from "../../proxy/policy/profiles.js";

type Result = { readonly ok: boolean; readonly status: number; readonly data?: unknown; readonly message?: string };

/**
 * Creates the Apply Proxy service, which works for any provider id or custom provider id.
 *
 * @param pool PostgreSQL pool.
 * @param onMutation Called after settings change so routing reloads.
 * @returns Service operations.
 */
export function createProviderProxyService(pool: PostgresPool, onMutation: () => void) {
  const slugOf = async (id: string): Promise<string> => {
    const rows = (await pool`SELECT slug FROM custom_providers WHERE id::text = ${id} OR slug = ${id} LIMIT 1`) as unknown as Array<{ slug: string }>;
    return rows[0]?.slug ?? id;
  };

  const describe = async (providerId: string): Promise<Record<string, unknown>> => {
    const [config, keys, entries, proxies] = await Promise.all([
      loadProviderProxyConfig(pool, providerId),
      loadProviderKeys(pool, providerId),
      loadProxyEntries(pool),
      pool`SELECT id, name, active FROM proxies ORDER BY priority, name, id` as unknown as Promise<Array<{ id: string; name: string; active: boolean }>>,
    ]);
    const names = new Map(proxies.map((proxy) => [proxy.id, proxy.name]));
    const routes = providerKeyRoutes(keys, config, entries.map((entry) => entry.id));
    const firstRoutes = keys.map((key) => routes.get(key.accountId)?.[0] ?? null);
    const assignments = keys.map((key, index) => {
      const route = firstRoutes[index] ?? null;
      return {
        accountId: key.accountId,
        name: key.name,
        source: key.proxyId === DIRECT_PROXY || (typeof key.proxyId === "string" && key.proxyId !== "") ? "key" : "provider",
        proxyId: route,
        proxyName: route === null ? null : route === NO_PROXY_AVAILABLE ? null : names.get(route) ?? "Unknown proxy",
        status: route === null ? "direct" : route === NO_PROXY_AVAILABLE || !entries.some((entry) => entry.id === route) ? "unavailable" : "proxy",
        shared: route !== null && route !== NO_PROXY_AVAILABLE && config.rotation === "per-key" && firstRoutes.filter((other) => other === route).length > 1,
      };
    });
    return {
      providerId,
      mode: config.mode,
      proxyIds: config.proxyIds,
      rotation: config.rotation,
      explicit: config.explicit,
      directOnly: config.directOnly,
      proxies,
      assignments,
    };
  };

  return {
    /** Reads one provider's settings and how its keys are assigned. */
    async get(id: string): Promise<Result> {
      return { ok: true, status: 200, data: await describe(await slugOf(id)) };
    },

    /** Lists each configured provider's mode for the proxy overview. */
    async modes(ids: readonly string[]): Promise<Record<string, { readonly mode: string; readonly directOnly: boolean }>> {
      const result: Record<string, { readonly mode: string; readonly directOnly: boolean }> = {};
      await Promise.all(ids.map(async (id) => {
        const config = await loadProviderProxyConfig(pool, await slugOf(id));
        result[id] = { mode: config.mode, directOnly: config.directOnly };
      }));
      return result;
    },

    /** Saves one provider's settings. Off is stored as the provider's direct-connection flag. */
    async put(id: string, body: unknown): Promise<Result> {
      const providerId = await slugOf(id);
      if (PROVIDER_EGRESS[providerId] === "direct-only") return { ok: false, status: 400, message: "This provider cannot use a proxy." };
      const v = (body ?? {}) as Record<string, unknown>;
      if (v.mode !== "off" && v.mode !== "rotate" && v.mode !== "selected") return { ok: false, status: 400, message: "mode must be off, rotate, or selected" };
      if (v.rotation !== undefined && v.rotation !== "per-key" && v.rotation !== "per-request") return { ok: false, status: 400, message: "rotation must be per-key or per-request" };
      const proxyIds = Array.isArray(v.proxyIds) ? [...new Set(v.proxyIds.filter((value): value is string => typeof value === "string"))] : [];
      if (v.mode === "selected") {
        if (proxyIds.length === 0) return { ok: false, status: 400, message: "Choose at least one proxy." };
        const known = (await pool`SELECT id FROM proxies`) as unknown as Array<{ id: string }>;
        const ids = new Set(known.map((row) => row.id));
        if (proxyIds.some((value) => !ids.has(value))) return { ok: false, status: 400, message: "One of those proxies no longer exists." };
      }
      const rows = (await pool`SELECT excluded_providers_json, provider_proxy_json FROM proxy_settings WHERE id = 1`) as unknown as Array<{ excluded_providers_json: unknown; provider_proxy_json: unknown }>;
      const excluded = (Array.isArray(rows[0]?.excluded_providers_json) ? (rows[0].excluded_providers_json as string[]) : []).filter((value) => value !== providerId);
      const stored = { ...((rows[0]?.provider_proxy_json ?? {}) as Record<string, unknown>) };
      delete stored[providerId];
      const proxyCount = ((await pool`SELECT id FROM proxies`) as unknown as unknown[]).length;
      if (v.mode === "off") excluded.push(providerId);
      // With no proxy added yet there is nothing to apply, and saving would fail every request.
      else if (v.mode === "selected" || proxyCount > 0) stored[providerId] ={ mode: v.mode, proxyIds: v.mode === "selected" ? proxyIds : [], rotation: v.rotation === "per-request" ? "per-request" : "per-key" };
      await pool`UPDATE proxy_settings SET excluded_providers_json = ${JSON.stringify(excluded)}::text::jsonb, provider_proxy_json = ${JSON.stringify(stored)}::text::jsonb, updated_at = now() WHERE id = 1`;
      onMutation();
      return { ok: true, status: 200, data: await describe(providerId) };
    },
  };
}
