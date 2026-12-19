/**
 * Admin-set context windows and output caps per provider model, with a provider-wide default.
 * A value set here is what clients are told in GET /v1/models and what the router enforces:
 * a request whose prompt plus requested output exceeds the context is refused before it reaches
 * the upstream, and a candidate that cannot hold it is skipped during failover.
 */

/** The model id that stands for "every model of this provider". */
export const PROVIDER_DEFAULT = "*";

const MAX_TOKENS = 100_000_000;

/** One stored row: a model's override, or the provider default when `modelId` is `*`. */
export interface ContextLimitRow {
  readonly provider: string;
  readonly modelId: string;
  readonly contextTokens: number | null;
  readonly maxOutputTokens: number | null;
}

/** Effective limits for one model; each field falls back to the provider default on its own. */
export interface ContextLimits {
  readonly contextTokens: number | null;
  readonly maxOutputTokens: number | null;
}

type Pool = (strings: TemplateStringsArray, ...values: unknown[]) => Promise<Array<Record<string, unknown>>>;

const positive = (value: unknown): number | null => {
  const n = Number(value);
  return Number.isSafeInteger(n) && n > 0 ? n : null;
};

/**
 * Validates one edit from the console.
 *
 * @param body `{ provider, model, contextTokens, maxOutputTokens }`; `model` `*` (or empty) is the provider default.
 * @returns The row, or an error message.
 */
export function parseContextLimit(body: unknown): ContextLimitRow | string {
  const v = (body ?? {}) as Record<string, unknown>;
  const provider = typeof v.provider === "string" ? v.provider.trim() : "";
  const modelId = typeof v.model === "string" && v.model.trim() !== "" ? v.model.trim() : PROVIDER_DEFAULT;
  if (provider === "" || provider.length > 120) return "provider is required";
  if (modelId.length > 300) return "model id is too long";
  const field = (raw: unknown, name: string): number | null | string => {
    if (raw === undefined || raw === null || raw === "" || raw === 0) return null;
    const n = Number(raw);
    return Number.isSafeInteger(n) && n >= 1 && n <= MAX_TOKENS ? n : `${name} must be a whole number from 1 to ${MAX_TOKENS.toLocaleString("en-US")}, or empty`;
  };
  const contextTokens = field(v.contextTokens, "contextTokens");
  if (typeof contextTokens === "string") return contextTokens;
  const maxOutputTokens = field(v.maxOutputTokens, "maxOutputTokens");
  if (typeof maxOutputTokens === "string") return maxOutputTokens;
  if (contextTokens !== null && maxOutputTokens !== null && maxOutputTokens >= contextTokens) return "maxOutputTokens must be smaller than contextTokens";
  return { provider, modelId, contextTokens, maxOutputTokens };
}

/** In-memory copy of the overrides, so routing reads them without a query. */
export class ContextLimitStore {
  private rows = new Map<string, ContextLimitRow>();

  constructor(private readonly pool: Pool) {}

  private static key(provider: string, modelId: string): string {
    return `${provider}\u0000${modelId}`;
  }

  /**
   * Loads every override. A failure keeps the previous copy, so it cannot stop the gateway.
   *
   * @returns Resolves once loaded.
   */
  async load(): Promise<void> {
    try {
      const rows = await this.pool`SELECT provider, model_id, context_tokens, max_output_tokens FROM model_context_limits`;
      this.rows = new Map(rows.map((row) => {
        const entry: ContextLimitRow = { provider: String(row.provider), modelId: String(row.model_id), contextTokens: positive(row.context_tokens), maxOutputTokens: positive(row.max_output_tokens) };
        return [ContextLimitStore.key(entry.provider, entry.modelId), entry];
      }));
    } catch {
      // Table missing before the migration ran, or the database is briefly away.
    }
  }

  /**
   * Stores one override; both fields empty removes it.
   *
   * @param row Validated row.
   * @returns Resolves once stored.
   */
  async save(row: ContextLimitRow): Promise<void> {
    const key = ContextLimitStore.key(row.provider, row.modelId);
    if (row.contextTokens === null && row.maxOutputTokens === null) {
      await this.pool`DELETE FROM model_context_limits WHERE provider = ${row.provider} AND model_id = ${row.modelId}`;
      this.rows.delete(key);
      return;
    }
    await this.pool`INSERT INTO model_context_limits (provider, model_id, context_tokens, max_output_tokens) VALUES (${row.provider}, ${row.modelId}, ${row.contextTokens}, ${row.maxOutputTokens})
      ON CONFLICT (provider, model_id) DO UPDATE SET context_tokens = EXCLUDED.context_tokens, max_output_tokens = EXCLUDED.max_output_tokens, updated_at = now()`;
    this.rows.set(key, row);
  }

  /** Every stored override, provider defaults first. */
  list(provider?: string): ContextLimitRow[] {
    return [...this.rows.values()]
      .filter((row) => provider === undefined || row.provider === provider)
      .sort((left, right) => left.provider.localeCompare(right.provider) || (left.modelId === PROVIDER_DEFAULT ? -1 : right.modelId === PROVIDER_DEFAULT ? 1 : left.modelId.localeCompare(right.modelId)));
  }

  /**
   * The admin-set limits for a model, or nulls where nothing is set.
   *
   * @param provider Routing provider id or slug.
   * @param modelId Upstream model id.
   * @returns Effective limits.
   */
  get(provider: string, modelId: string): ContextLimits {
    const own = this.rows.get(ContextLimitStore.key(provider, modelId));
    const fallback = this.rows.get(ContextLimitStore.key(provider, PROVIDER_DEFAULT));
    return { contextTokens: own?.contextTokens ?? fallback?.contextTokens ?? null, maxOutputTokens: own?.maxOutputTokens ?? fallback?.maxOutputTokens ?? null };
  }
}

const instances = new WeakMap<object, ContextLimitStore>();

/**
 * The shared store for a database pool.
 *
 * @param pool PostgreSQL pool.
 * @returns The store; call `load()` once at startup.
 */
export function contextLimitsFor(pool: object): ContextLimitStore {
  let instance = instances.get(pool);
  if (instance === undefined) {
    instance = new ContextLimitStore(pool as unknown as Pool);
    instances.set(pool, instance);
  }
  return instance;
}

/**
 * Whether a request fits a model's admin-set limits. Output counts at most the model's cap,
 * because the upstream never writes past it.
 *
 * @param limits The model's limits.
 * @param inputTokens Estimated prompt tokens.
 * @param outputTokens Requested output tokens (0 = not given).
 * @returns True when it fits or no context is set.
 */
export function fitsContext(limits: ContextLimits, inputTokens: number, outputTokens: number): boolean {
  if (limits.contextTokens === null) return true;
  const output = limits.maxOutputTokens === null ? outputTokens : Math.min(outputTokens, limits.maxOutputTokens);
  return Math.max(0, inputTokens) + Math.max(0, output) <= limits.contextTokens;
}

/**
 * The message for a request no candidate can hold.
 *
 * @param model The model the client asked for.
 * @param contextTokens The largest context among the candidates.
 * @param inputTokens Estimated prompt tokens.
 * @param outputTokens Requested output tokens.
 * @returns A client-facing explanation.
 */
export function contextExceededMessage(model: string, contextTokens: number, inputTokens: number, outputTokens: number): string {
  const format = (value: number): string => Math.round(value).toLocaleString("en-US");
  return `This model's maximum context length is ${format(contextTokens)} tokens. This request has about ${format(inputTokens)} input tokens${outputTokens > 0 ? ` plus ${format(outputTokens)} requested output tokens` : ""}, which is too much for "${model}". Shorten or compact the conversation, or lower max_tokens.`;
}
