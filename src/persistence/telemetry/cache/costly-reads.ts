/** A repeated read may use at most this share of the event loop: 1/50 = 2%. */
const REST_FACTOR = 50;
/** Reads quicker than this always run again, so ordinary screens stay exact. */
const CHEAP_MS = 20;
const MAX_AGE_MS = 5 * 60_000;
const MAX_ENTRIES = 200;

interface Entry {
  readonly value: Promise<unknown>;
  expiresAt: number;
}

/**
 * Reuses the result of slow statistics queries. SQLite runs on the event loop, so a live screen
 * repeating a slow query every few seconds would otherwise stop the router from serving requests.
 */
export class CostlyReads {
  private readonly entries = new Map<string, Entry>();

  /**
   * @param now Clock in milliseconds.
   */
  constructor(private readonly now: () => number = () => performance.now()) {}

  /**
   * Runs a read, or returns the earlier result while a slow one is still resting.
   *
   * @param key Identity of the read, without the moving window bound.
   * @param read The query.
   * @returns The fresh or reused result.
   */
  run<T>(key: string, read: () => Promise<T>): Promise<T> {
    const hit = this.entries.get(key);
    if (hit !== undefined && hit.expiresAt > this.now()) return hit.value as Promise<T>;
    const started = this.now();
    const value = read();
    const entry: Entry = { value, expiresAt: Number.POSITIVE_INFINITY };
    this.entries.delete(key);
    this.entries.set(key, entry);
    if (this.entries.size > MAX_ENTRIES) this.entries.delete(this.entries.keys().next().value as string);
    const forget = (): void => { if (this.entries.get(key) === entry) this.entries.delete(key); };
    value.then(() => {
      const cost = this.now() - started;
      if (cost < CHEAP_MS) forget();
      else entry.expiresAt = this.now() + Math.min(cost * REST_FACTOR, MAX_AGE_MS);
    }, forget);
    return value;
  }
}

/**
 * Names a filtered read. A window ending now is identified by its length, since its start moves.
 *
 * @param name Query name.
 * @param filter Query filter.
 * @returns Cache key.
 */
export function readKey(name: string, filter: { readonly from?: string | null | undefined; readonly to?: string | null | undefined }): string {
  const from = filter.from ? Date.parse(filter.from) : Number.NaN;
  const span = !filter.to && !Number.isNaN(from) ? `last ${Math.round((Date.now() - from) / 60_000)}m` : filter.from;
  return `${name}:${JSON.stringify({ ...filter, from: span })}`;
}
