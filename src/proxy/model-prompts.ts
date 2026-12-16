import type { ContentBlock, NormalizedMessage } from "./types/content.js";

/** One operator-written system prompt, sent with every request for its model. */
export interface ModelPromptEntry {
  /** Public model id as customers request it, or a real `provider/model` id. */
  readonly model: string;
  readonly label: string;
  readonly prompt: string;
  readonly enabled: boolean;
}

const SETTING_KEY = "model_prompts";
const CONFIG_TTL_MS = 30_000;
const MAX_ENTRIES = 500;
const MAX_PROMPT_LENGTH = 32_000;

/**
 * Validates model prompts from an admin.
 *
 * @param input Untrusted value, `{ entries: [...] }`.
 * @returns Clean entries, or an error message.
 */
export function parseModelPrompts(input: unknown): readonly ModelPromptEntry[] | string {
  const entries = (input as { entries?: unknown } | null)?.entries;
  if (!Array.isArray(entries)) return "entries must be a list";
  if (entries.length > MAX_ENTRIES) return `at most ${MAX_ENTRIES} prompts are allowed`;
  const seen = new Set<string>();
  const clean: ModelPromptEntry[] = [];
  for (const raw of entries) {
    const entry = (raw ?? {}) as Record<string, unknown>;
    const model = typeof entry.model === "string" ? entry.model.trim() : "";
    const prompt = typeof entry.prompt === "string" ? entry.prompt.trim() : "";
    if (model === "" || model.length > 200) return "every prompt needs a model id of at most 200 characters";
    if (seen.has(model)) return `model ${model} has more than one prompt`;
    if (prompt.length > MAX_PROMPT_LENGTH) return `the prompt for ${model} is longer than ${MAX_PROMPT_LENGTH} characters`;
    if (entry.enabled === true && prompt === "") return `the prompt for ${model} is empty`;
    seen.add(model);
    clean.push({ model, label: typeof entry.label === "string" ? entry.label.trim().slice(0, 80) : "", prompt, enabled: entry.enabled === true });
  }
  return clean;
}

/**
 * Puts a system message ahead of the conversation. The client's own system messages stay.
 *
 * @param messages Normalized conversation.
 * @param prompt Prompt text, or null for none.
 * @returns The conversation with the prompt first, or the same array without one.
 */
export function withModelPrompt(messages: readonly NormalizedMessage[], prompt: string | null): readonly NormalizedMessage[] {
  if (prompt === null) return messages;
  const block: ContentBlock = { type: "text", text: prompt };
  return [{ role: "system", content: [block] }, ...messages];
}

type Pool = (strings: TemplateStringsArray, ...values: unknown[]) => Promise<Array<Record<string, unknown>>>;

/** Serves per-model prompts from memory, refreshed from `store_settings` in the background. */
export class ModelPrompts {
  private entries: readonly ModelPromptEntry[] = [];
  private byModel: ReadonlyMap<string, string> = new Map();
  private loadedAt = 0;
  private loading = false;

  constructor(private readonly pool: Pool) {}

  private use(entries: readonly ModelPromptEntry[]): void {
    this.entries = entries;
    this.byModel = new Map(entries.filter((entry) => entry.enabled).map((entry) => [entry.model, entry.prompt]));
    this.loadedAt = Date.now();
  }

  /**
   * Loads prompts from the database.
   *
   * @returns The stored entries.
   */
  async load(): Promise<readonly ModelPromptEntry[]> {
    const row = (await this.pool`SELECT value FROM store_settings WHERE key = ${SETTING_KEY}`)[0];
    let parsed: readonly ModelPromptEntry[] | string = [];
    if (row !== undefined) {
      try {
        parsed = parseModelPrompts({ entries: JSON.parse(String(row.value)) });
      } catch {
        parsed = "invalid stored prompts";
      }
    }
    if (typeof parsed === "string") console.warn(`[model-prompts] ignored stored value: ${parsed}`);
    this.use(typeof parsed === "string" ? [] : parsed);
    return this.entries;
  }

  /**
   * Replaces every prompt; applies from the next request.
   *
   * @param entries Validated entries.
   * @returns Resolves once stored.
   */
  async save(entries: readonly ModelPromptEntry[]): Promise<void> {
    await this.pool`INSERT INTO store_settings (key, value) VALUES (${SETTING_KEY}, ${JSON.stringify(entries)}) ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value, updated_at = now()`;
    this.use(entries);
  }

  /**
   * Finds the prompt for a request.
   *
   * @param ids Model ids to try in order: the requested name, then what it resolves to.
   * @returns Prompt text, or null.
   */
  promptFor(...ids: readonly (string | null)[]): string | null {
    if (!this.loading && Date.now() - this.loadedAt >= CONFIG_TTL_MS) {
      this.loading = true;
      void this.load().catch(() => undefined).finally(() => {
        this.loading = false;
      });
    }
    for (const id of ids) {
      const prompt = id === null ? undefined : this.byModel.get(id);
      if (prompt !== undefined) return prompt;
    }
    return null;
  }
}

const instances = new WeakMap<object, ModelPrompts>();

/**
 * Returns the prompt store shared by the proxy and the console.
 *
 * @param pool PostgreSQL pool.
 * @returns One instance per pool.
 */
export function modelPromptsFor(pool: unknown): ModelPrompts {
  const key = pool as object;
  let instance = instances.get(key);
  if (instance === undefined) {
    instance = new ModelPrompts(pool as Pool);
    instances.set(key, instance);
  }
  return instance;
}
