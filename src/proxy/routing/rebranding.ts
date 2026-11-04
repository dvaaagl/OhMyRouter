/** One model name customers see, and the real model behind it. */
export interface RebrandEntry {
  readonly id: string;
  readonly target: string;
  readonly name: string;
  /** Advertised only; 0 falls back to the provider catalog. The provider's real limit still applies. */
  readonly contextLength: number;
  readonly maxOutput: number;
  readonly vision: boolean;
  /**
   * Real models tried, in order, after every key of `target` has failed. Each looks like `provider/model`.
   * Lets one customer-facing name survive one provider going down.
   */
  readonly fallbacks?: readonly string[];
}

/** Stored rebranding settings. */
export interface RebrandConfig {
  readonly enabled: boolean;
  readonly brand: string;
  readonly entries: readonly RebrandEntry[];
}

/** What to do with a model name a customer requested. */
export type RebrandDecision =
  | { readonly kind: "inactive" }
  | { readonly kind: "target"; readonly target: string; readonly fallbacks: readonly string[] }
  | { readonly kind: "not_found" };

const SETTING_KEY = "rebranding";
const MAX_ENTRIES = 1000;
const MAX_FALLBACKS = 4;
const QUALIFIED_MODEL = /^[^/\s]+\/\S+$/;
const EMPTY: RebrandConfig = { enabled: false, brand: "", entries: [] };

const whole = (value: unknown): number => (typeof value === "number" && Number.isInteger(value) && value > 0 && value <= 100_000_000 ? value : 0);

/**
 * Validates rebranding settings from an admin.
 *
 * @param input Untrusted value.
 * @returns The clean config, or an error message.
 */
export function parseRebrandConfig(input: unknown): RebrandConfig | string {
  if (typeof input !== "object" || input === null) return "invalid rebranding settings";
  const { enabled, brand, entries } = input as Record<string, unknown>;
  if (typeof enabled !== "boolean") return "enabled must be true or false";
  if (!Array.isArray(entries)) return "entries must be a list";
  if (entries.length > MAX_ENTRIES) return `at most ${MAX_ENTRIES} models are allowed`;
  const seen = new Set<string>();
  const clean: RebrandEntry[] = [];
  for (const [index, raw] of entries.entries()) {
    const row = (typeof raw === "object" && raw !== null ? raw : {}) as Record<string, unknown>;
    const id = typeof row.id === "string" ? row.id.trim() : "";
    const target = typeof row.target === "string" ? row.target.trim() : "";
    if (!/^[A-Za-z0-9][A-Za-z0-9._:/-]{0,127}$/.test(id)) return `row ${index + 1}: the model name can only use letters, numbers, and . _ : / -`;
    if (!QUALIFIED_MODEL.test(target)) return `row ${index + 1}: the target must look like provider/model`;
    if (id === target) return `row ${index + 1}: the model name must differ from its target`;
    if (seen.has(id)) return `row ${index + 1}: "${id}" is already used`;
    seen.add(id);
    const fallbacks = parseFallbacks(row.fallbacks, target);
    if (typeof fallbacks === "string") return `row ${index + 1}: ${fallbacks}`;
    const capabilities = (typeof row.capabilities === "object" && row.capabilities !== null ? row.capabilities : {}) as Record<string, unknown>;
    clean.push({ id, target, name: typeof row.name === "string" ? row.name.trim().slice(0, 80) : "", contextLength: whole(row.contextLength), maxOutput: whole(row.maxOutput), vision: row.vision === true || capabilities.vision === true, ...(fallbacks.length > 0 ? { fallbacks } : {}) });
  }
  // An active empty list would publish no models and block every request.
  if (enabled && clean.length === 0) return "add at least one model before enabling rebranding";
  return { enabled, brand: typeof brand === "string" ? brand.trim().slice(0, 60) : "", entries: clean };
}

/**
 * Validates a row's fallback list: up to four distinct `provider/model` values, none equal to the target.
 *
 * @param value Untrusted list, or nothing.
 * @param target The row's main target.
 * @returns The clean list, or an error message.
 */
function parseFallbacks(value: unknown, target: string): readonly string[] | string {
  if (value === undefined || value === null) return [];
  if (!Array.isArray(value)) return "fallbacks must be a list";
  const clean: string[] = [];
  for (const raw of value) {
    const fallback = typeof raw === "string" ? raw.trim() : "";
    if (fallback.length === 0) continue;
    if (!QUALIFIED_MODEL.test(fallback)) return `fallback "${fallback}" must look like provider/model`;
    if (fallback === target || clean.includes(fallback)) continue;
    clean.push(fallback);
  }
  if (clean.length > MAX_FALLBACKS) return `at most ${MAX_FALLBACKS} fallbacks are allowed`;
  return clean;
}

type Pool = (strings: TemplateStringsArray, ...values: unknown[]) => Promise<Array<Record<string, unknown>>>;

/** Holds the white-label model list and translates requested names. */
export class RebrandingStore {
  private config: RebrandConfig = EMPTY;
  private byId = new Map<string, RebrandEntry>();

  constructor(private readonly pool: Pool) {}

  private apply(config: RebrandConfig): void {
    this.config = config;
    this.byId = new Map(config.entries.map((entry) => [entry.id, entry]));
  }

  /**
   * Loads settings. Broken stored settings count as off, so they cannot stop the gateway.
   *
   * @returns Resolves once loaded.
   */
  async load(): Promise<void> {
    const row = (await this.pool`SELECT value FROM store_settings WHERE key = ${SETTING_KEY}`)[0];
    let parsed: RebrandConfig | string = EMPTY;
    if (row !== undefined) {
      try {
        parsed = parseRebrandConfig(JSON.parse(String(row.value)));
      } catch {
        parsed = EMPTY;
      }
    }
    this.apply(typeof parsed === "string" ? EMPTY : parsed);
  }

  /**
   * Saves settings; they apply to the next request.
   *
   * @param config Validated settings.
   * @returns Resolves once stored.
   */
  async save(config: RebrandConfig): Promise<void> {
    await this.pool`INSERT INTO store_settings (key, value) VALUES (${SETTING_KEY}, ${JSON.stringify(config)}) ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value, updated_at = now()`;
    this.apply(config);
  }

  /** The current settings. */
  get(): RebrandConfig {
    return this.config;
  }

  /** Whether customers currently see only the rebranded list. */
  isActive(): boolean {
    return this.config.enabled && this.config.entries.length > 0;
  }

  /**
   * Translates a model name from an API key request. While active, the list is closed:
   * real model names are refused, so customers cannot go around it.
   *
   * @param model Requested model.
   * @returns The decision.
   */
  resolve(model: string): RebrandDecision {
    if (!this.isActive()) return { kind: "inactive" };
    const entry = this.byId.get(model);
    return entry === undefined ? { kind: "not_found" } : { kind: "target", target: entry.target, fallbacks: entry.fallbacks ?? [] };
  }
}

/**
 * Finds the first target or fallback whose provider part is not a known provider.
 * A target like "deepseek-ai/DeepSeek-V4.1-Flash" (provider missing) would otherwise be saved and fail every request.
 *
 * @param config Validated settings.
 * @param isKnownProvider Whether a provider id exists.
 * @returns An error message, or null when every model names a known provider.
 */
export function unknownRebrandProvider(config: RebrandConfig, isKnownProvider: (providerId: string) => boolean): string | null {
  for (const [index, entry] of config.entries.entries()) {
    for (const model of [entry.target, ...(entry.fallbacks ?? [])]) {
      const provider = model.slice(0, model.indexOf("/"));
      if (!isKnownProvider(provider)) {
        return `row ${index + 1}: "${model}" does not start with a known provider ("${provider}" is not one). Pick the model from the list so it keeps its provider in front, like provider/${model}`;
      }
    }
  }
  return null;
}

/**
 * Appends fallback routes after a rebranded target's own routes, in fallback order, skipping duplicates.
 * When the target has no usable route, the first fallback plan with routes becomes the base, so the
 * returned plan's metadata describes something that can answer.
 *
 * @param plan Route plan for the target.
 * @param fallbackPlans Route plans for each fallback, in order.
 * @returns The combined plan; the input plan unchanged when no fallback adds a route.
 */
export function withFallbackRoutes<C extends { readonly id: string }, P extends { readonly candidates: readonly C[] }>(plan: P, fallbackPlans: readonly P[]): P {
  const seen = new Set(plan.candidates.map((candidate) => candidate.id));
  const extra: C[] = [];
  for (const fallbackPlan of fallbackPlans) {
    for (const candidate of fallbackPlan.candidates) {
      if (seen.has(candidate.id)) continue;
      seen.add(candidate.id);
      extra.push(candidate);
    }
  }
  if (extra.length === 0) return plan;
  const base = plan.candidates.length === 0 ? (fallbackPlans.find((item) => item.candidates.length > 0) ?? plan) : plan;
  return { ...base, candidates: Object.freeze([...plan.candidates, ...extra]) };
}

const instances = new WeakMap<object, RebrandingStore>();

/**
 * Gets the rebranding store shared across the app for one database pool.
 *
 * @param pool PostgreSQL pool.
 * @returns The shared store.
 */
export function rebrandingFor(pool: object): RebrandingStore {
  let instance = instances.get(pool);
  if (instance === undefined) {
    instance = new RebrandingStore(pool as unknown as Pool);
    instances.set(pool, instance);
  }
  return instance;
}
