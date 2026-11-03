/** Key rotation mode for one provider. */
export type KeyStrategy = "priority" | "round-robin";

/** Effective routing for one provider. */
export interface ProviderRouting {
  readonly strategy: KeyStrategy;
  readonly stickyLimit: number;
  readonly useStickyLimit: boolean;
}

interface StoredRouting {
  roundRobinAll: boolean;
  providers: Record<string, Partial<ProviderRouting>>;
}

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
      const { strategy, stickyLimit, useStickyLimit } = entry as Record<string, unknown>;
      providers[id] = {
        ...(strategy === "priority" || strategy === "round-robin" ? { strategy } : {}),
        ...(typeof stickyLimit === "number" && Number.isInteger(stickyLimit) && stickyLimit >= 1 && stickyLimit <= MAX_STICKY_LIMIT ? { stickyLimit } : {}),
        ...(typeof useStickyLimit === "boolean" ? { useStickyLimit } : {}),
      };
    }
  }
  return { roundRobinAll: root.roundRobinAll !== false, providers };
}

/**
 * Owns how each provider's keys are ordered per request.
 * Keys are always tried in order, so a failed key moves on to the next one in both modes.
 * Round-robin also moves the starting key forward on every request.
 */
export class ProviderRoutingStore {
  private state: StoredRouting = { roundRobinAll: true, providers: {} };
  private readonly positions = new Map<string, number>();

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

  /**
   * Turns round-robin on or off for every provider, including ones added later.
   *
   * @param enabled New value.
   * @returns Resolves once stored.
   */
  async setRoundRobinAll(enabled: boolean): Promise<void> {
    this.state = { ...this.state, roundRobinAll: enabled };
    await this.save();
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
    return {
      strategy: this.state.roundRobinAll ? "round-robin" : (stored?.strategy ?? "priority"),
      stickyLimit: stored?.stickyLimit ?? 1,
      useStickyLimit: stored?.useStickyLimit ?? false,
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
    if (accounts.length < 2 || this.get(providerId).strategy !== "round-robin") return accounts;
    const position = (this.positions.get(providerId) ?? 0) % accounts.length;
    this.positions.set(providerId, (position + 1) % accounts.length);
    return [...accounts.slice(position), ...accounts.slice(0, position)];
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
