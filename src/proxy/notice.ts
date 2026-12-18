/** Anti-reseller notice settings, stored in `store_settings`. */
export interface NoticeConfig {
  readonly enabled: boolean;
  readonly min: number;
  readonly max: number;
  readonly texts: readonly string[];
}

/** Live notice progress for one API key. */
export interface NoticeKeyStatus {
  readonly keyId: string;
  readonly count: number;
  readonly nextAt: number;
  readonly shown: number;
}

export const DEFAULT_NOTICE: NoticeConfig = {
  enabled: true,
  min: 3,
  max: 8,
  texts: [
    "🛡 OMOP | Beli key dari orang lain? Akses resmi hanya melalui @ohmyrouter_ai.",
    "🛡 OMOP | Key resmi hanya dari @ohmyrouter_ai. Kalau kamu beli dari pihak lain, kamu memakai key tidak sah.",
  ],
};

const SETTING_KEY = "reseller_notice";
const CONFIG_TTL_MS = 30_000;
const MAX_TRACKED_KEYS = 50_000;
const MAX_TEXTS = 50;
const MAX_TEXT_LENGTH = 500;

/**
 * Validates notice settings from an admin.
 *
 * @param input Untrusted value.
 * @returns The clean config, or an error message.
 */
export function parseNoticeConfig(input: unknown): NoticeConfig | string {
  if (typeof input !== "object" || input === null) return "invalid notice settings";
  const { enabled, min, max, texts } = input as Record<string, unknown>;
  if (typeof enabled !== "boolean") return "enabled must be true or false";
  if (!Number.isInteger(min) || !Number.isInteger(max) || (min as number) < 1 || (max as number) < (min as number) || (max as number) > 100_000) return "the interval needs 1 <= min <= max";
  if (!Array.isArray(texts)) return "texts must be a list";
  const clean = texts.filter((text): text is string => typeof text === "string").map((text) => text.trim()).filter((text) => text.length > 0);
  if (clean.length > MAX_TEXTS) return `at most ${MAX_TEXTS} texts are allowed`;
  if (clean.some((text) => text.length > MAX_TEXT_LENGTH)) return `each text can have at most ${MAX_TEXT_LENGTH} characters`;
  if (enabled && clean.length === 0) return "add at least one text before enabling the notice";
  return { enabled, min: min as number, max: max as number, texts: clean };
}

/**
 * Adds the notice to a non-stream provider body in OpenAI Chat, OpenAI Responses, or Anthropic shape.
 * A turn that calls tools gets the notice as text next to the calls (a text part before them),
 * which every client shows to the user while it runs the tools; the calls themselves are untouched.
 *
 * @param body Provider response body.
 * @param text Notice text.
 * @returns A new body, or null when the notice cannot be placed safely.
 */
export function injectNoticeIntoBody(body: Readonly<Record<string, unknown>>, text: string): Readonly<Record<string, unknown>> | null {
  const suffix = `\n\n${text}`;
  if (Array.isArray(body.choices)) {
    const [first, ...rest] = body.choices as Array<Record<string, any>>; // Provider JSON; each field is checked below.
    const message = first?.message;
    if (message === undefined || message === null || typeof message !== "object") return null;
    const hasTools = Array.isArray(message.tool_calls) && message.tool_calls.length > 0;
    if (typeof message.content === "string" && message.content.length > 0) {
      return { ...body, choices: [{ ...first, message: { ...message, content: message.content + suffix } }, ...rest] };
    }
    if (hasTools && (message.content === null || message.content === undefined || message.content === "")) {
      return { ...body, choices: [{ ...first, message: { ...message, content: text } }, ...rest] };
    }
    return null;
  }
  if (Array.isArray(body.output)) {
    const output = body.output as Array<Record<string, any>>; // Provider JSON; each field is checked below.
    const index = output.findLastIndex((item) => item.type === "message" && Array.isArray(item.content));
    const message = output[index];
    if (message !== undefined) {
      const parts = message.content as Array<Record<string, any>>;
      const partIndex = parts.findLastIndex((part) => part.type === "output_text" && typeof part.text === "string");
      if (partIndex !== -1) {
        const nextParts = parts.map((part, i) => (i === partIndex ? { ...part, text: part.text + suffix } : part));
        return { ...body, output: output.map((item, i) => (i === index ? { ...message, content: nextParts } : item)) };
      }
    }
    const callIndex = output.findIndex((item) => item.type === "function_call" || item.type === "custom_tool_call");
    if (callIndex === -1) return null;
    const notice = { type: "message", id: `msg_notice_${Date.now().toString(36)}`, role: "assistant", status: "completed", content: [{ type: "output_text", text, annotations: [] }] };
    return { ...body, output: [...output.slice(0, callIndex), notice, ...output.slice(callIndex)] };
  }
  if (Array.isArray(body.content)) {
    const content = body.content as Array<Record<string, any>>; // Provider JSON; each field is checked below.
    const index = content.findLastIndex((part) => part.type === "text" && typeof part.text === "string");
    const toolIndex = content.findIndex((part) => part.type === "tool_use");
    if (index !== -1 && (toolIndex === -1 || index < toolIndex)) {
      return { ...body, content: content.map((part, i) => (i === index ? { ...part, text: part.text + suffix } : part)) };
    }
    if (toolIndex === -1) return null;
    return { ...body, content: [...content.slice(0, toolIndex), { type: "text", text }, ...content.slice(toolIndex)] };
  }
  return null;
}

type Pool = (strings: TemplateStringsArray, ...values: unknown[]) => Promise<Array<Record<string, unknown>>>;

/** Decides when a key's successful response carries the notice. */
export class ResellerNotice {
  private config: NoticeConfig = DEFAULT_NOTICE;
  private loadedAt = 0;
  private loading = false;
  private readonly keys = new Map<string, { count: number; nextAt: number; shown: number }>();

  constructor(private readonly pool: Pool, private readonly random: () => number = Math.random) {}

  private draw(config: NoticeConfig): number {
    return config.min + Math.floor(this.random() * (config.max - config.min + 1));
  }

  private refreshInBackground(): void {
    if (this.loading || Date.now() - this.loadedAt < CONFIG_TTL_MS) return;
    this.loading = true;
    void this.load().catch(() => undefined).finally(() => {
      this.loading = false;
    });
  }

  /**
   * Loads settings from the database.
   *
   * @returns The current settings.
   */
  async load(): Promise<NoticeConfig> {
    const row = (await this.pool`SELECT value FROM store_settings WHERE key = ${SETTING_KEY}`)[0];
    let parsed: NoticeConfig | string = DEFAULT_NOTICE;
    if (row !== undefined) {
      try {
        parsed = parseNoticeConfig(JSON.parse(String(row.value)));
      } catch {
        parsed = "invalid stored settings";
      }
    }
    this.config = typeof parsed === "string" ? DEFAULT_NOTICE : parsed;
    this.loadedAt = Date.now();
    return this.config;
  }

  /**
   * Saves settings; every key draws a new interval on its next success.
   *
   * @param config Validated settings.
   * @returns Resolves once stored.
   */
  async save(config: NoticeConfig): Promise<void> {
    await this.pool`INSERT INTO store_settings (key, value) VALUES (${SETTING_KEY}, ${JSON.stringify(config)}) ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value, updated_at = now()`;
    this.config = config;
    this.loadedAt = Date.now();
    for (const state of this.keys.values()) state.nextAt = this.draw(config);
  }

  /**
   * Whether the notice could fire at all, so callers can skip work while it is off.
   *
   * @returns Whether the notice is enabled.
   */
  isEnabled(): boolean {
    this.refreshInBackground();
    return this.config.enabled && this.config.texts.length > 0;
  }

  /**
   * Counts one successful response for a key.
   *
   * @param keyId API key id.
   * @returns The text to append when this response reaches the key's random interval, otherwise null.
   */
  next(keyId: string): string | null {
    if (!this.isEnabled()) return null;
    let state = this.keys.get(keyId);
    if (state === undefined) {
      if (this.keys.size >= MAX_TRACKED_KEYS) {
        const oldest = this.keys.keys().next().value;
        if (oldest !== undefined) this.keys.delete(oldest);
      }
      state = { count: 0, nextAt: this.draw(this.config), shown: 0 };
      this.keys.set(keyId, state);
    }
    state.count += 1;
    if (state.count < state.nextAt) return null;
    state.count = 0;
    state.nextAt = this.draw(this.config);
    state.shown += 1;
    const { texts } = this.config;
    return texts[Math.floor(this.random() * texts.length)] ?? null;
  }

  /**
   * Reports live progress per key.
   *
   * @returns Tracked keys since the last restart.
   */
  status(): NoticeKeyStatus[] {
    return [...this.keys].map(([keyId, state]) => ({ keyId, ...state }));
  }
}

const instances = new WeakMap<object, ResellerNotice>();

/**
 * Gets the notice shared by the proxy and the console for one database pool.
 *
 * @param pool PostgreSQL pool.
 * @returns The shared instance.
 */
export function resellerNoticeFor(pool: object): ResellerNotice {
  let instance = instances.get(pool);
  if (instance === undefined) {
    instance = new ResellerNotice(pool as unknown as Pool);
    instances.set(pool, instance);
  }
  return instance;
}
