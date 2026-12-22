/** Key rotation mode for one provider. */
export type KeyStrategy = "priority" | "round-robin";

/** Effective routing for one provider. */
export interface ProviderRouting {
  /** "priority" while sticky rotation is on, so callers keep plain key order. */
  readonly strategy: KeyStrategy;
  readonly stickyLimit: number;
  readonly useStickyLimit: boolean;
  /**
   * Sticky round-robin: every request uses the current key until that key is used up
   * (rate limited, out of quota, failing or cooling down), then moves on to the next key
   * and stays there, wrapping around after the last key.
   */
  readonly sticky: boolean;
}

interface StoredRouting {
  roundRobinAll: boolean;
  /** Sticky round-robin for every provider; wins over `roundRobinAll`. */
  stickyAll: boolean;
  providers: Record<string, Partial<ProviderRouting>>;
}

/** The key a sticky provider is on, and where it sat in the key list, to find its successor once it drops out. */
interface StickyCursor {
  readonly accountId: string;
  readonly index: number;
}

/** Global key rotation mode shown in the console. */
export type RotationMode = "priority" | "round-robin" | "sticky";

type Pool = (strings: TemplateStringsArray, ...values: unknown[]) => Promise<Array<Record<string, unknown>>>;

const MAX_STICKY_LIMIT = 100;

/**
 * Parses stored routing settings, ignoring anything malformed.
 *
 * @param value The `routing` value from `settings_json`.
 * @returns Clean settings. Round-robin defaults to on.
 */
export function parseStoredRouting(value: unknown): StoredRouting {
  const root = typeof value === "object" && value !== null ? (value as Record<string, unknown>) : {};
  const providers: Record<string, Partial<ProviderRouting>> = {};
  if (typeof root.providers === "object" && root.providers !== null) {
    for (const [id, entry] of Object.entries(root.providers as Record<string, unknown>)) {
      if (typeof entry !== "object" || entry === null) continue;
      const { strategy, stickyLimit, useStickyLimit, sticky } = entry as Record<string, unknown>;
      providers[id] = {
        ...(strategy === "priority" || strategy === "round-robin" ? { strategy } : {}),
        ...(typeof sticky === "boolean" ? { sticky } : {}),
        ...(typeof stickyLimit === "number" && Number.isInteger(stickyLimit) && stickyLimit >= 1 && stickyLimit <= MAX_STICKY_LIMIT ? { stickyLimit } : {}),
        ...(typeof useStickyLimit === "boolean" ? { useStickyLimit } : {}),
      };
    }
  }
  const stickyAll = root.stickyAll === true;
  return { roundRobinAll: !stickyAll && root.roundRobinAll !== false, stickyAll, providers };
}

/**
 * Owns how each provider's keys are ordered per request.
 * Keys are always tried in order, so a failed key moves on to the next one in both modes.
 * Round-robin also moves the starting key forward on every request.
 */
export class ProviderRoutingStore {
  private state: StoredRouting = { roundRobinAll: true, stickyAll: false, providers: {} };
  private readonly positions = new Map<string, number>();
  private readonly cursors = new Map<string, StickyCursor>();

  constructor(private readonly pool: Pool) {}

  /**
   * Loads settings from the database.
   *
   * @returns Resolves once loaded.
   */
  async load(): Promise<void> {
    const row = (await this.pool`SELECT settings_json FROM settings WHERE id = 1`)[0];
    this.state = parseStoredRouting((row?.settings_json as Record<string, unknown> | undefined)?.routing);
  }

  private async save(): Promise<void> {
    await this.pool`UPDATE settings SET settings_json = jsonb_set(COALESCE(settings_json, '{}'::jsonb), '{routing}', ${JSON.stringify(this.state)}::jsonb, true), updated_at = now() WHERE id = 1`;
  }

  /** Whether every provider is forced to round-robin. */
  get roundRobinAll(): boolean {
    return this.state.roundRobinAll;
  }

  /** Whether every provider uses sticky round-robin. */
  get stickyAll(): boolean {
    return this.state.stickyAll;
  }

  /** The global rotation mode: sticky, round-robin, or priority (key order). */
  get mode(): RotationMode {
    return this.state.stickyAll ? "sticky" : this.state.roundRobinAll ? "round-robin" : "priority";
  }

  /**
   * Turns round-robin on or off for every provider, including ones added later.
   * Turning it on also turns sticky round-robin off, since only one global mode applies.
   *
   * @param enabled New value.
   * @returns Resolves once stored.
   */
  async setRoundRobinAll(enabled: boolean): Promise<void> {
    this.state = { ...this.state, roundRobinAll: enabled, stickyAll: enabled ? false : this.state.stickyAll };
    await this.save();
  }

  /**
   * Sets the global rotation mode for every provider, including ones added later.
   * "priority" leaves each provider's own setting in charge.
   *
   * @param mode New mode.
   * @returns Resolves once stored.
   */
  async setMode(mode: RotationMode): Promise<void> {
    this.state = { ...this.state, roundRobinAll: mode === "round-robin", stickyAll: mode === "sticky" };
    if (mode !== "sticky") this.cursors.clear();
    await this.save();
  }

  /**
   * The key each sticky provider is on right now, for the console.
   *
   * @returns Account id per provider id.
   */
  stickyKeys(): Record<string, string> {
    return Object.fromEntries([...this.cursors].map(([providerId, cursor]) => [providerId, cursor.accountId]));
  }

  /**
   * Updates one provider's routing.
   *
   * @param providerId Provider id or custom provider slug.
   * @param patch Fields to change.
   * @returns Resolves once stored.
   */
  async setProvider(providerId: string, patch: unknown): Promise<void> {
    const merged = { ...this.state.providers[providerId], ...(typeof patch === "object" && patch !== null ? patch : {}) };
    const parsed = parseStoredRouting({ providers: { [providerId]: merged } }).providers[providerId] ?? {};
    this.state = { ...this.state, providers: { ...this.state.providers, [providerId]: parsed } };
    await this.save();
  }

  /**
   * Reads a provider's effective routing.
   *
   * @param providerId Provider id or custom provider slug.
   * @returns Routing with defaults applied.
   */
  get(providerId: string): ProviderRouting {
    const stored = this.state.providers[providerId];
    const sticky = this.state.stickyAll || (!this.state.roundRobinAll && stored?.sticky === true);
    return {
      strategy: sticky ? "priority" : this.state.roundRobinAll ? "round-robin" : (stored?.strategy ?? "priority"),
      stickyLimit: stored?.stickyLimit ?? 1,
      useStickyLimit: stored?.useStickyLimit ?? false,
      sticky,
    };
  }

  /**
   * Orders a provider's keys for one request. The input must already be in key order.
   *
   * @param providerId Provider id or custom provider slug.
   * @param accounts Eligible keys in order.
   * @returns Keys to try, wrapping around from the starting key.
   */
  orderAccounts<T>(providerId: string, accounts: readonly T[]): readonly T[] {
    const routing = this.get(providerId);
    if (routing.sticky) return this.stickyOrder(providerId, accounts);
    if (accounts.length < 2 || routing.strategy !== "round-robin") return accounts;
    const position = (this.positions.get(providerId) ?? 0) % accounts.length;
    this.positions.set(providerId, (position + 1) % accounts.length);
    return [...accounts.slice(position), ...accounts.slice(0, position)];
  }

  /**
   * Sticky round-robin order. `accounts` holds only the keys that can serve right now, so a
   * used-up key is simply missing: the current key stays first while it is listed; once it
   * drops out, the key that moved into its place (the next one) becomes current and stays
   * current even after the old key recovers. The rest follow as failover, wrapping around.
   *
   * @param providerId Provider id.
   * @param accounts Usable keys in key order.
   * @returns Keys to try, current key first.
   */
  private stickyOrder<T>(providerId: string, accounts: readonly T[]): readonly T[] {
    if (accounts.length === 0) return accounts;
    const idOf = (account: T): string | null => {
      const id = (account as { readonly accountId?: unknown }).accountId;
      return typeof id === "string" ? id : null;
    };
    const cursor = this.cursors.get(providerId);
    const held = cursor === undefined ? -1 : accounts.findIndex((account) => idOf(account) === cursor.accountId);
    const start = held >= 0 ? held : cursor === undefined ? 0 : cursor.index % accounts.length;
    const current = idOf(accounts[start] as T);
    if (current !== null) this.cursors.set(providerId, { accountId: current, index: start });
    return start === 0 ? accounts : [...accounts.slice(start), ...accounts.slice(0, start)];
  }
}

const instances = new WeakMap<object, ProviderRoutingStore>();

/**
 * Gets the routing store shared by the proxy and the console for one database pool.
 *
 * @param pool PostgreSQL pool.
 * @returns The shared store.
 */
export function providerRoutingFor(pool: object): ProviderRoutingStore {
  let instance = instances.get(pool);
  if (instance === undefined) {
    instance = new ProviderRoutingStore(pool as unknown as Pool);
    instances.set(pool, instance);
  }
  return instance;
}
