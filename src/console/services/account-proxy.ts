import type { PostgresPool } from "../../persistence/pool.js";
import { PROVIDER_EGRESS } from "../../proxy/policy/profiles.js";
import { createRelaySecretService } from "../../relay/secret.js";
import { NO_PROXY_AVAILABLE, providerKeyRoutes, resolveProviderProxy, type KeyProxyInput, type ProviderProxyConfig } from "../../proxy/routing/account-proxy.js";
import { buildProxyFetcher, type NetworkSelectorProxyEntry, type ProxyFetcher } from "../../proxy/transport/network.js";
import { decryptProxyPassword, proxyUrl } from "../../proxy/transport/proxy-entry.js";

/**
 * Loads active proxies for console checks, ready to dial.
 *
 * @param pool PostgreSQL pool.
 * @returns Proxies in priority order.
 */
export async function loadProxyEntries(pool: PostgresPool): Promise<NetworkSelectorProxyEntry[]> {
  const rows = (await pool`
    SELECT id, protocol, is_relay, relay_open, host, port, username, password_encrypted, priority, weight
    FROM proxies WHERE active = true AND last_test_error IS NULL
    ORDER BY priority, name, id
  `) as unknown as Array<Record<string, unknown>>;
  const relaySecret = rows.some((row) => row.is_relay === true) ? await createRelaySecretService(pool).getSecret().catch(() => null) : null;
  return rows.map((row) => ({
    id: String(row.id),
    url: proxyUrl({ protocol: String(row.protocol), host: String(row.host), port: Number(row.port), username: typeof row.username === "string" ? row.username : null, password: decryptProxyPassword(row.password_encrypted) }),
    isRelay: row.is_relay === true,
    relaySecret: row.relay_open === true ? null : relaySecret,
    priority: Number(row.priority ?? 100),
    weight: Number(row.weight ?? 100),
  }));
}

/**
 * Reads a provider's effective Apply Proxy settings.
 *
 * @param pool PostgreSQL pool.
 * @param providerId Provider slug.
 * @returns Effective settings.
 */
export async function loadProviderProxyConfig(pool: PostgresPool, providerId: string): Promise<ProviderProxyConfig> {
  const rows = (await pool`SELECT excluded_providers_json, provider_proxy_json FROM proxy_settings WHERE id = 1`) as unknown as Array<{ excluded_providers_json: unknown; provider_proxy_json: unknown }>;
  const excluded = rows[0]?.excluded_providers_json;
  return resolveProviderProxy(providerId, rows[0]?.provider_proxy_json, Array.isArray(excluded) ? (excluded as string[]) : [], PROVIDER_EGRESS[providerId]);
}

/**
 * Reads the keys that take part in a provider's proxy assignment, oldest first as in live routing.
 *
 * @param pool PostgreSQL pool.
 * @param providerId Provider slug.
 * @returns Active keys.
 */
export async function loadProviderKeys(pool: PostgresPool, providerId: string): Promise<Array<KeyProxyInput & { readonly name: string }>> {
  const rows = (await pool`SELECT id, name, proxy_id FROM provider_accounts WHERE provider = ${providerId} AND active = true ORDER BY created_at, id`) as unknown as Array<{ id: string; name: string; proxy_id: string | null }>;
  return rows.map((row) => ({ accountId: row.id, name: row.name, proxyId: row.proxy_id }));
}

/**
 * Finds the proxy a console check for a key should use, the same way live traffic would.
 *
 * @param pool PostgreSQL pool.
 * @param providerId Provider slug.
 * @param accountId Key used for the check, if any.
 * @returns First route: a proxy id, or null for direct.
 */
export async function accountRoute(pool: PostgresPool, providerId: string, accountId: string | null): Promise<string | null> {
  const [keys, config, entries] = await Promise.all([loadProviderKeys(pool, providerId), loadProviderProxyConfig(pool, providerId), loadProxyEntries(pool)]);
  const key = accountId ?? "";
  const known = keys.some((row) => row.accountId === key);
  const routes = providerKeyRoutes(known ? keys : [...keys, { accountId: key, proxyId: null }], config, entries.map((entry) => entry.id));
  return routes.get(key)?.[0] ?? null;
}

/**
 * Builds the fetch function a console or background check for a key should use.
 *
 * @param pool PostgreSQL pool.
 * @param providerId Provider slug.
 * @param accountId Key used for the check, if any.
 * @returns A fetcher for the key's proxy, or null for a direct connection.
 * @throws When the key's proxy is off or failed its last test.
 */
export async function accountFetcher(pool: PostgresPool, providerId: string, accountId: string | null): Promise<ProxyFetcher | null> {
  const route = await accountRoute(pool, providerId, accountId);
  if (route === null) return null;
  const entry = route === NO_PROXY_AVAILABLE ? undefined : (await loadProxyEntries(pool)).find((candidate) => candidate.id === route);
  if (entry === undefined) throw new Error("The proxy for this API key is off or failed its last test.");
  return buildProxyFetcher({ url: entry.url, isRelay: entry.isRelay === true, relaySecret: entry.relaySecret ?? null });
}
