/** Non-chat endpoints customers can call on OpenAI-compatible providers. */
export type MediaKind = "embeddings" | "images" | "speech" | "transcription";

/** One endpoint's switch and price floor. */
export interface MediaEndpointConfig {
  readonly enabled: boolean;
  /** Tokens charged to the API key per call when the provider reports fewer. */
  readonly minTokens: number;
}

export type MediaSettings = Readonly<Record<MediaKind, MediaEndpointConfig>>;

/** Public path of each endpoint. */
export const MEDIA_PATHS: Readonly<Record<MediaKind, string>> = {
  embeddings: "/v1/embeddings",
  images: "/v1/images/generations",
  speech: "/v1/audio/speech",
  transcription: "/v1/audio/transcriptions",
};

const KINDS = Object.keys(MEDIA_PATHS) as MediaKind[];
const SETTING_KEY = "media_endpoints";
const CONFIG_TTL_MS = 30_000;
const MAX_MIN_TOKENS = 10_000_000;

/** Off until an admin turns them on: image and audio calls cost money but few tokens. */
export const DEFAULT_MEDIA_SETTINGS: MediaSettings = {
  embeddings: { enabled: false, minTokens: 0 },
  images: { enabled: false, minTokens: 5_000 },
  speech: { enabled: false, minTokens: 1_000 },
  transcription: { enabled: false, minTokens: 1_000 },
};

/**
 * Finds which endpoint a request path belongs to.
 *
 * @param path Request path, with or without a query string.
 * @returns The endpoint, or null for any other path.
 */
export function mediaKindOf(path: string): MediaKind | null {
  const pathname = path.split("?")[0];
  return KINDS.find((kind) => MEDIA_PATHS[kind] === pathname) ?? null;
}

/**
 * Validates settings from an admin.
 *
 * @param input Untrusted value with one entry per endpoint.
 * @returns Clean settings, or an error message.
 */
export function parseMediaSettings(input: unknown): MediaSettings | string {
  const source = (input ?? {}) as Record<string, { enabled?: unknown; minTokens?: unknown } | undefined>;
  const clean = { ...DEFAULT_MEDIA_SETTINGS } as Record<MediaKind, MediaEndpointConfig>;
  for (const kind of KINDS) {
    const entry = source[kind];
    if (typeof entry?.enabled !== "boolean") return `${kind}.enabled must be true or false`;
    const minTokens = entry.minTokens;
    if (typeof minTokens !== "number" || !Number.isInteger(minTokens) || minTokens < 0 || minTokens > MAX_MIN_TOKENS) return `${kind}.minTokens must be a whole number from 0 to ${MAX_MIN_TOKENS}`;
    clean[kind] = { enabled: entry.enabled, minTokens };
  }
  return clean;
}

/**
 * Reads token usage from a provider's JSON answer.
 *
 * @param body Parsed answer, or null when it is not JSON.
 * @returns Input and output tokens, or null when none are reported.
 */
export function reportedTokens(body: unknown): { readonly input: number; readonly output: number } | null {
  const usage = (body as { usage?: Record<string, unknown> } | null)?.usage;
  if (usage === null || typeof usage !== "object") return null;
  const count = (...names: string[]): number => {
    for (const name of names) {
      const value = usage[name];
      if (typeof value === "number" && Number.isFinite(value) && value > 0) return Math.floor(value);
    }
    return 0;
  };
  const input = count("prompt_tokens", "input_tokens", "total_tokens");
  const output = count("completion_tokens", "output_tokens");
  return input + output > 0 ? { input, output } : null;
}

type Pool = (strings: TemplateStringsArray, ...values: unknown[]) => Promise<Array<Record<string, unknown>>>;

/** Serves endpoint settings from memory, refreshed from `store_settings` in the background. */
export class MediaEndpoints {
  private settings: MediaSettings = DEFAULT_MEDIA_SETTINGS;
  private loadedAt = 0;
  private loading = false;

  constructor(private readonly pool: Pool) {}

  /**
   * Loads settings from the database.
   *
   * @returns The stored settings, or the defaults.
   */
  async load(): Promise<MediaSettings> {
    const row = (await this.pool`SELECT value FROM store_settings WHERE key = ${SETTING_KEY}`)[0];
    let parsed: MediaSettings | string = DEFAULT_MEDIA_SETTINGS;
    if (row !== undefined) {
      try {
        parsed = parseMediaSettings(JSON.parse(String(row.value)));
      } catch {
        parsed = "invalid stored settings";
      }
    }
    if (typeof parsed === "string") console.warn(`[media-endpoints] ignored stored value: ${parsed}`);
    this.settings = typeof parsed === "string" ? DEFAULT_MEDIA_SETTINGS : parsed;
    this.loadedAt = Date.now();
    return this.settings;
  }

  /**
   * Stores settings; they apply from the next request.
   *
   * @param settings Validated settings.
   * @returns Resolves once stored.
   */
  async save(settings: MediaSettings): Promise<void> {
    await this.pool`INSERT INTO store_settings (key, value) VALUES (${SETTING_KEY}, ${JSON.stringify(settings)}) ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value, updated_at = now()`;
    this.settings = settings;
    this.loadedAt = Date.now();
  }

  /**
   * Returns one endpoint's settings without waiting for the database.
   *
   * @param kind Endpoint.
   * @returns Its switch and price floor.
   */
  get(kind: MediaKind): MediaEndpointConfig {
    if (!this.loading && Date.now() - this.loadedAt >= CONFIG_TTL_MS) {
      this.loading = true;
      void this.load().catch(() => undefined).finally(() => {
        this.loading = false;
      });
    }
    return this.settings[kind];
  }
}

const instances = new WeakMap<object, MediaEndpoints>();

/**
 * Returns the settings shared by the proxy and the console.
 *
 * @param pool PostgreSQL pool.
 * @returns One instance per pool.
 */
export function mediaEndpointsFor(pool: unknown): MediaEndpoints {
  const key = pool as object;
  let instance = instances.get(key);
  if (instance === undefined) {
    instance = new MediaEndpoints(pool as Pool);
    instances.set(key, instance);
  }
  return instance;
}
