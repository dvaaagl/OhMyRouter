/** Stored `provider_accounts.proxy_id` value for a key that must never use a proxy. */
export const DIRECT_PROXY = "direct";

/** Route id that never matches a proxy, so the request fails instead of going direct. */
export const NO_PROXY_AVAILABLE = "no-proxy-available";

/** How many spare proxies one key may fail over to. */
const MAX_SPARE_ROUTES = 2;
/** How many proxies one key tries per request when rotating on every request. */
const MAX_ROTATING_ROUTES = 3;

/** How a provider connects. */
export type ProviderProxyMode = "off" | "rotate" | "selected";
/** `per-key` gives each key one fixed IP; `per-request` changes IP on every request. */
export type ProxyRotation = "per-key" | "per-request";

/** A provider's Apply Proxy settings. */
export interface ProviderProxyConfig {
  readonly mode: ProviderProxyMode;
  readonly proxyIds: readonly string[];
  readonly rotation: ProxyRotation;
  /** True when an admin chose this mode, so an empty proxy list must fail rather than go direct. */
  readonly explicit: boolean;
  /** True when the provider's client cannot use any proxy. */
  readonly directOnly: boolean;
}

/** Settings of a provider nobody has configured. */
export const DEFAULT_PROVIDER_PROXY: ProviderProxyConfig = { mode: "rotate", proxyIds: [], rotation: "per-key", explicit: false, directOnly: false };

/** One key as needed for proxy assignment. */
export interface KeyProxyInput {
  readonly accountId: string;
  readonly proxyId?: string | null;
}

const score = (key: string, proxyId: string): number => Number(Bun.hash(`${key}\u0000${proxyId}`));
const byScore = (key: string, proxies: readonly string[]): string[] =>
  proxies
    .map((id) => ({ id, score: score(key, id) }))
    .sort((left, right) => right.score - left.score || left.id.localeCompare(right.id))
    .map((entry) => entry.id);

const MAX_CACHED_ASSIGNMENTS = 32;
const assignments = new Map<string, ReadonlyMap<string, ReadonlyArray<string | null>>>();

/**
 * Per-key assignments depend only on the keys and the proxy set, yet cost keys x proxies hashes.
 * Computing them on every request blocked the event loop for a second with 1,000 keys and 160 proxies.
 */
function cachedPerKeyRoutes(open: readonly string[], allowed: readonly string[], load: Map<string, number>): ReadonlyMap<string, ReadonlyArray<string | null>> {
  const proxies = [...allowed].sort();
  const signature = JSON.stringify([proxies, proxies.map((id) => load.get(id) ?? 0), open]);
  const known = assignments.get(signature);
  if (known !== undefined) {
    assignments.delete(signature);
    assignments.set(signature, known);
    return known;
  }
  const routes = perKeyRoutes(open, allowed, load);
  assignments.set(signature, routes);
  if (assignments.size > MAX_CACHED_ASSIGNMENTS) assignments.delete(assignments.keys().next().value as string);
  return routes;
}

function perKeyRoutes(open: readonly string[], allowed: readonly string[], load: Map<string, number>): ReadonlyMap<string, ReadonlyArray<string | null>> {
  const routes = new Map<string, ReadonlyArray<string | null>>();
  const own = new Map<string, { readonly proxyId: string; readonly ordered: readonly string[] }>();
  for (const accountId of open) {
    const ordered = byScore(accountId, allowed);
    const lowest = Math.min(...ordered.map((id) => load.get(id) ?? 0));
    const chosen = ordered.find((id) => (load.get(id) ?? 0) === lowest) as string; // `allowed` is not empty here.
    own.set(accountId, { proxyId: chosen, ordered });
    load.set(chosen, lowest + 1);
  }
  for (const [accountId, { proxyId, ordered }] of own) {
    // A spare is a proxy no other key uses, so failing over never shares an IP.
    const spares = ordered.filter((id) => (load.get(id) ?? 0) === 0).slice(0, MAX_SPARE_ROUTES);
    routes.set(accountId, [proxyId, ...spares]);
  }
  return routes;
}

/**
 * Decides which network routes each key of one provider may use, in the order to try them.
 * In per-key mode every key gets its own proxy while there are enough, and keys only
 * share when there are more keys than proxies. Earlier keys keep their proxy when keys are added.
 *
 * @param keys The provider's enabled keys, oldest first.
 * @param config The provider's Apply Proxy settings.
 * @param pool Active proxy ids.
 * @param tick Request counter, used only when rotating on every request.
 * @returns Routes per key, where `null` means a direct connection.
 */
export function providerKeyRoutes(keys: readonly KeyProxyInput[], config: ProviderProxyConfig, pool: readonly string[], tick = 0): ReadonlyMap<string, ReadonlyArray<string | null>> {
  const routes = new Map<string, ReadonlyArray<string | null>>();
  if (config.directOnly) {
    for (const key of keys) routes.set(key.accountId, [null]);
    return routes;
  }
  const allowed = config.mode === "selected" ? pool.filter((id) => config.proxyIds.includes(id)) : pool;
  const load = new Map(allowed.map((id) => [id, 0]));
  const open: string[] = [];
  for (const key of keys) {
    if (key.proxyId === DIRECT_PROXY) routes.set(key.accountId, [null]);
    else if (typeof key.proxyId === "string" && key.proxyId !== "") {
      routes.set(key.accountId, [key.proxyId]);
      if (load.has(key.proxyId)) load.set(key.proxyId, (load.get(key.proxyId) ?? 0) + 1);
    } else open.push(key.accountId);
  }
  if (config.mode === "off") {
    for (const accountId of open) routes.set(accountId, [null]);
    return routes;
  }
  if (allowed.length === 0) {
    const empty = config.explicit ? NO_PROXY_AVAILABLE : null;
    for (const accountId of open) routes.set(accountId, [empty]);
    return routes;
  }
  if (config.rotation === "per-request") {
    open.forEach((accountId, index) => {
      const start = (tick + index) % allowed.length;
      const rotated = [...allowed.slice(start), ...allowed.slice(0, start)];
      routes.set(accountId, rotated.slice(0, MAX_ROTATING_ROUTES));
    });
    return routes;
  }
  for (const [accountId, route] of cachedPerKeyRoutes(open, allowed, load)) routes.set(accountId, route);
  return routes;
}

/**
 * Picks routes for a request that has no key, as with free providers.
 *
 * @param config The provider's Apply Proxy settings.
 * @param pool Active proxy ids in the order to try them.
 * @returns Routes to try, where `null` means a direct connection.
 */
export function keylessRoutes(config: ProviderProxyConfig, pool: readonly string[]): ReadonlyArray<string | null> {
  return providerKeyRoutes([{ accountId: "", proxyId: null }], { ...config, rotation: "per-request" }, pool).get("") ?? [null];
}

/**
 * Combines stored settings into a provider's effective Apply Proxy settings.
 *
 * @param providerId Provider slug.
 * @param stored Stored settings by provider slug.
 * @param excluded Providers set to Off.
 * @param egress How the provider's client can connect, when it is limited.
 * @returns Effective settings.
 */
export function resolveProviderProxy(providerId: string, stored: unknown, excluded: readonly string[], egress: "direct-only" | "direct-default" | undefined): ProviderProxyConfig {
  if (egress === "direct-only") return { ...DEFAULT_PROVIDER_PROXY, mode: "off", directOnly: true };
  if (excluded.includes(providerId)) return { ...DEFAULT_PROVIDER_PROXY, mode: "off", explicit: true };
  const entry = typeof stored === "object" && stored !== null ? (stored as Record<string, unknown>)[providerId] : undefined;
  if (typeof entry === "object" && entry !== null) {
    const { mode, proxyIds, rotation } = entry as Record<string, unknown>;
    if (mode === "rotate" || mode === "selected") {
      return { mode, proxyIds: Array.isArray(proxyIds) ? proxyIds.filter((id): id is string => typeof id === "string") : [], rotation: rotation === "per-request" ? "per-request" : "per-key", explicit: true, directOnly: false };
    }
  }
  return egress === "direct-default" ? { ...DEFAULT_PROVIDER_PROXY, mode: "off" } : DEFAULT_PROVIDER_PROXY;
}
