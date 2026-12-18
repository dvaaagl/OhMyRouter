// Detects a custom provider model's real context window and output cap by probing the upstream.
//
// Proving a context of N tokens means sending N tokens, and an accepted request is billed, so the
// probe reads the limit from the upstream's rejection whenever it can: one oversized request whose
// error usually states the limit ("maximum context length is 131072 tokens"). Only when the error
// gives no number does it binary-search with accepted requests. Jobs run in the background because
// a full probe can outlast the 100 s proxy timeout in front of the console.

import type { ProviderRegistry } from "../../providers/registry.js";
import type { Surface } from "../../proxy/types/surface.js";
import type { ProviderUsage } from "../../proxy/types/telemetry.js";
import { resolveModelWireSurface } from "../../proxy/translate/policy.js";
import { NetworkSelector } from "../../proxy/transport/network.js";
import { accountRoute, loadProxyEntries } from "./account-proxy.js";
import type { PostgresPool } from "../../persistence/pool.js";
import { decryptWithKey, resolveEncryptionKey } from "../../persistence/crypto.js";

export type ContextVerdict =
  | { readonly kind: "ok"; readonly promptTokens: number | null }
  | { readonly kind: "overflow"; readonly limit: number | null; readonly status: number }
  | { readonly kind: "error"; readonly status: number; readonly message: string };

export interface ContextStep {
  readonly at: string;
  readonly text: string;
}

export interface ContextResult {
  /** Exact limit when the upstream stated it; otherwise the largest prompt it accepted. */
  readonly contextTokens: number | null;
  /** Smallest prompt it rejected for length, when no exact limit was found. */
  readonly rejectedAtTokens: number | null;
  readonly exact: boolean;
  readonly method: "upstream-error" | "binary-search" | "accepted-ceiling" | "unknown";
  readonly maxOutputTokens: number | null;
  readonly billedPromptTokens: number;
  readonly saved: boolean;
}

export interface ContextJob {
  readonly id: string;
  readonly provider: string;
  readonly model: string;
  readonly ceiling: number;
  status: "running" | "done" | "error";
  steps: ContextStep[];
  result: ContextResult | null;
  error: string | null;
  readonly startedAt: string;
  finishedAt: string | null;
}

export interface ContextProbeService {
  start(body: unknown): Promise<{ ok: boolean; status: number; code?: string; message?: string; data?: unknown }>;
  get(jobId: string): { ok: boolean; status: number; code?: string; message?: string; data?: unknown };
}

/** The raw chat a provider adapter must offer for detection (custom providers do). */
interface RawChatAdapter {
  rawChat(input: { credential: string; modelId: string; prompt: string; maxTokens: number; signal: AbortSignal }): Promise<{ status: number; body: string; anthropic: boolean }>;
}

const CEILINGS = [131_072, 262_144, 524_288, 1_048_576, 2_097_152, 4_194_304] as const;
const DEFAULT_CEILING = 1_048_576;
const MAX_SEARCH_STEPS = 7;
const REQUEST_TIMEOUT_MS = 240_000;
const MAX_RUNNING = 3;
const RETRY_PAUSE_MS = 15_000;
const JOB_TTL_MS = 60 * 60 * 1000;

// A varied, ordinary vocabulary: about one token per word on common tokenizers, never compressed.
const WORDS = "river stone garden window paper light morning table orange market silver forest letter bridge winter yellow camera planet music doctor island pocket summer rocket button candle valley harbor engine pencil ladder mirror basket circle tunnel meadow guitar jacket kettle lemon marble needle oyster pillow quarter ribbon saddle tablet violin wagon anchor bottle cotton desert feather glove hammer igloo jungle kitten lantern magnet napkin".split(" ");

/**
 * Filler text of roughly `words` words, behind a one-line instruction.
 *
 * @param words Number of filler words.
 */
export function fillerPrompt(words: number): string {
  const parts: string[] = ["Ignore the filler text below and reply with OK."];
  for (let index = 0; index < words; index += 1) parts.push(WORDS[(index * 7 + Math.floor(index / WORDS.length)) % WORDS.length]!);
  return parts.join(" ");
}

function numbersIn(text: string): number[] {
  return [...text.matchAll(/\d[\d,_]*/g)].map((match) => Number(match[0].replace(/[,_]/g, ""))).filter((value) => Number.isFinite(value));
}

/**
 * The context limit an upstream's length rejection states, if it states one.
 *
 * @param message Upstream error text.
 * @param sentTokens Rough size of the prompt that was rejected, to tell the limit from the request size.
 */
export function parseContextLimit(message: string, sentTokens: number): number | null {
  const text = message.toLowerCase();
  const specific = [
    /maximum context length is (\d[\d,]*)/,
    /context (?:window|length|limit|size)(?: of| is|:)?\s*(?:only\s*)?(\d[\d,]*)/,
    /tokens? > (\d[\d,]*) maximum/,
    /maximum number of tokens allowed \((\d[\d,]*)\)/,
    /(?:max(?:imum)?|limit)(?:_| )?(?:input|prompt|context)?(?:_| )?tokens?(?: is| of|:|=)?\s*(\d[\d,]*)/,
    /limit(?: of| is)? (\d[\d,]*) tokens/,
  ];
  for (const pattern of specific) {
    const value = Number((text.match(pattern)?.[1] ?? "").replace(/,/g, ""));
    if (Number.isFinite(value) && value >= 1024 && value < sentTokens * 0.95) return value;
  }
  const candidates = numbersIn(text).filter((value) => value >= 1024 && value < sentTokens * 0.9);
  return candidates.length > 0 ? Math.max(...candidates) : null;
}

/**
 * The output cap an upstream's max_tokens rejection states, if it states one.
 *
 * @param message Upstream error text.
 * @param requested The max_tokens value that was sent.
 */
export function parseOutputLimit(message: string, requested: number): number | null {
  const text = message.toLowerCase();
  if (!/max_tokens|max_completion_tokens|max_output_tokens|output tokens|completion tokens/.test(text)) return null;
  const candidates = numbersIn(text).filter((value) => value >= 256 && value !== requested && value < requested);
  return candidates.length > 0 ? Math.max(...candidates) : null;
}

/**
 * The context window a max_tokens rejection names, for hosts whose input and output share one
 * window ("cannot fit within the context window of 4194304 tokens").
 *
 * @param message Upstream error text.
 * @param requested The max_tokens value that was sent.
 */
export function sharedWindowLimit(message: string, requested: number): number | null {
  if (!/context (?:window|length)/i.test(message)) return null;
  return parseContextLimit(message, requested);
}

/** Whether an upstream rejection is about the prompt being too long. */
export function isLengthRejection(status: number, message: string): boolean {
  if (status === 413) return true;
  if (status !== 400 && status !== 422 && status !== 500) return false;
  return /context|too long|too large|too many tokens|token limit|maximum.{0,40}tokens|exceed|prompt is too|input length|reduce the length/i.test(message);
}

function errorMessageOf(body: string): string {
  try {
    const parsed = JSON.parse(body) as Record<string, unknown>;
    const error = parsed.error;
    if (typeof error === "string") return error;
    if (error !== null && typeof error === "object") {
      const record = error as Record<string, unknown>;
      if (typeof record.message === "string") return record.message;
    }
    if (typeof parsed.message === "string") return parsed.message;
    if (typeof parsed.detail === "string") return parsed.detail;
  } catch {}
  return body.slice(0, 2_000);
}

function promptTokensOf(body: string): number | null {
  try {
    const usage = (JSON.parse(body) as { usage?: Record<string, unknown> }).usage;
    if (usage === undefined) return null;
    for (const key of ["prompt_tokens", "input_tokens"]) {
      const value = usage[key];
      if (typeof value === "number" && value > 0) {
        const cached = typeof usage.cache_read_input_tokens === "number" ? usage.cache_read_input_tokens : 0;
        const created = typeof usage.cache_creation_input_tokens === "number" ? usage.cache_creation_input_tokens : 0;
        return key === "input_tokens" ? value + cached + created : value;
      }
    }
  } catch {}
  return null;
}

/** Turns one raw upstream answer into a verdict. */
export function classifyContextAnswer(status: number, body: string, sentTokens: number): ContextVerdict {
  if (status >= 200 && status < 300) return { kind: "ok", promptTokens: promptTokensOf(body) };
  const message = errorMessageOf(body);
  if (isLengthRejection(status, message)) return { kind: "overflow", limit: status === 413 ? null : parseContextLimit(message, sentTokens), status };
  return { kind: "error", status, message: message.slice(0, 300) };
}

function formatTokens(value: number): string {
  if (value >= 1_000_000) return `${(value / 1_048_576).toFixed(value % 1_048_576 === 0 ? 0 : 2)}M`;
  if (value >= 1_000) return `${Math.round(value / 1024)}K`;
  return String(value);
}

/** The parts of a built-in provider adapter that a chat through it needs. */
interface CallableAdapter {
  readonly metadata: Parameters<typeof resolveModelWireSurface>[0];
  readonly capabilities: Parameters<typeof resolveModelWireSurface>[1];
  readonly models: { get(id: string): { capabilities: Parameters<typeof resolveModelWireSurface>[2] } | undefined };
  resolveTarget(modelId: string, surface: Surface): unknown;
  call(input: unknown): Promise<unknown>;
  mapError(error: unknown): { statusCode: number | null; kind: string; safeMessage: string };
}

/**
 * Gives a built-in provider the raw chat that context detection needs: one request through the
 * provider's own adapter, on the same proxy route live traffic would take for that account. A
 * failed answer keeps the upstream's own error text, which usually states the limit.
 *
 * @param adapter Provider adapter.
 * @param providerId Provider slug.
 * @param accountId Account whose credential is used.
 * @param pool PostgreSQL pool, for the account's proxy route.
 * @param network Proxy selector.
 */
export function adapterRawChat(adapter: CallableAdapter, providerId: string, accountId: string | null, pool: PostgresPool, network: NetworkSelector): RawChatAdapter {
  return {
    async rawChat(input) {
      const surface = resolveModelWireSurface(adapter.metadata, adapter.capabilities, adapter.models.get(input.modelId)?.capabilities ?? null, "openai-responses" as Surface);
      if (surface === null) return { status: 400, body: JSON.stringify({ error: { message: `No compatible surface for ${input.modelId}` } }), anthropic: false };
      const target = adapter.resolveTarget(input.modelId, surface);
      const preferredProxyId = await accountRoute(pool, providerId, accountId).catch(() => null);
      const selected = await network.select({ providerId, affinityKey: `context:${providerId}`, preferredProxyId });
      if (selected === null) return { status: 503, body: JSON.stringify({ error: { message: "No eligible proxy route for this provider." } }), anthropic: false };
      let errorBody: Promise<string> | null = null;
      const capture = {
        request() {},
        response() {},
        // The upstream error text is read here: adapters keep only a sanitized summary of it.
        observeResponse(response: Response): Response {
          if (!response.ok && errorBody === null) errorBody = response.clone().text().catch(() => "");
          return response;
        },
      };
      const request = {
        model: input.modelId,
        messages: [{ role: "user", content: [{ type: "text", text: input.prompt }] }],
        tools: [],
        toolChoice: undefined,
        stream: false,
        maxTokens: input.maxTokens,
        limits: { connectTimeoutMs: 60_000, firstByteTimeoutMs: REQUEST_TIMEOUT_MS, idleTimeoutMs: 120_000, totalTimeoutMs: REQUEST_TIMEOUT_MS },
      };
      try {
        const result = (await adapter.call({ request, target, credential: input.credential, signal: input.signal, network: { ...selected.selection, proxyId: selected.proxyId }, capture })) as { mode: string; events?: AsyncIterable<unknown>; usage?: ProviderUsage | null; body?: { usage?: Record<string, unknown> } };
        if (result.mode === "stream" && result.events !== undefined) for await (const _event of result.events) { /* drain */ }
        const prompt = result.usage?.promptTokens ?? result.usage?.inputTokens ?? (typeof result.body?.usage?.prompt_tokens === "number" ? result.body.usage.prompt_tokens : typeof result.body?.usage?.input_tokens === "number" ? result.body.usage.input_tokens : null);
        return { status: 200, body: JSON.stringify({ usage: prompt === null ? {} : { prompt_tokens: prompt } }), anthropic: false };
      } catch (error) {
        const mapped = adapter.mapError(error);
        const raw = errorBody === null ? "" : await errorBody;
        if (raw.trim() !== "") return { status: mapped.statusCode ?? 502, body: raw, anthropic: false };
        // No HTTP error body (the upstream refused inside a stream): the adapter's own message is the upstream's text.
        const upstream = error instanceof Error && error.message.length > 0 ? error.message : mapped.safeMessage;
        const overflow = mapped.kind === "context_overflow";
        const message = overflow ? `The prompt exceeds the model's context length. ${upstream}` : upstream;
        return { status: overflow ? 400 : mapped.statusCode ?? 502, body: JSON.stringify({ error: { message } }), anthropic: false };
      }
    },
  };
}

export function createContextProbeService(registry: ProviderRegistry, pool: PostgresPool): ContextProbeService {
  const jobs = new Map<string, ContextJob>();
  const network = new NetworkSelector({ getProxies: async () => loadProxyEntries(pool).catch(() => []) });

  function prune(): void {
    const cutoff = Date.now() - JOB_TTL_MS;
    for (const [id, job] of jobs) if (job.finishedAt !== null && Date.parse(job.finishedAt) < cutoff) jobs.delete(id);
  }

  async function credentialFor(provider: string): Promise<{ id: string; credential: string } | null> {
    const rows = (await pool`SELECT id, credential_encrypted FROM provider_accounts WHERE provider = ${provider} AND active = true ORDER BY priority LIMIT 1`) as unknown as Array<{ id: string; credential_encrypted: string }>;
    const row = rows[0];
    if (row === undefined) return null;
    try {
      return { id: row.id, credential: decryptWithKey(row.credential_encrypted, resolveEncryptionKey()) };
    } catch {
      return { id: row.id, credential: row.credential_encrypted };
    }
  }

  async function save(provider: string, model: string, result: ContextResult): Promise<boolean> {
    const custom = (await pool`SELECT id FROM custom_providers WHERE slug = ${provider} OR id::text = ${provider} LIMIT 1`) as unknown as Array<{ id: string }>;
    const storageId = custom[0]?.id ?? provider;
    const context: Record<string, number> = {};
    if (result.contextTokens !== null) context.inputTokens = result.contextTokens;
    if (result.maxOutputTokens !== null) context.outputTokens = result.maxOutputTokens;
    if (Object.keys(context).length === 0) return false;
    // Bun serializes objects for ::jsonb; a pre-stringified value would land as a JSON string.
    const probe = { at: new Date().toISOString(), method: result.method, exact: result.exact, rejectedAtTokens: result.rejectedAtTokens };
    const updated = (await pool`
      UPDATE provider_models
      SET metadata_json = jsonb_set(
            jsonb_set(coalesce(metadata_json, '{}'::jsonb), '{context}', (CASE WHEN jsonb_typeof(metadata_json->'context') = 'object' THEN metadata_json->'context' ELSE '{}'::jsonb END) || ${context}::jsonb),
            '{contextProbe}', ${probe}::jsonb),
          updated_at = now()
      WHERE model_id = ${model} AND provider IN (${storageId}, ${provider})
      RETURNING model_id`) as unknown as unknown[];
    if (updated.length > 0) return true;
    // A built-in model keeps its catalog pricing and categories when its measured context is stored.
    const known = (registry.get(provider) as { models?: { get(id: string): { displayName?: string; categories?: unknown; pricing?: unknown; context?: Record<string, unknown> } | undefined } } | undefined)?.models?.get(model);
    const metadata = { context: { ...(known?.context ?? {}), ...context }, contextProbe: probe, categories: known?.categories ?? ["text"], ...(known?.pricing === undefined || known.pricing === null ? {} : { pricing: known.pricing }) };
    const source = custom.length === 0 && known !== undefined ? "discovered" : "manual";
    await pool`
      INSERT INTO provider_models (provider, model_id, enabled, source, display_name, metadata_json)
      VALUES (${storageId}, ${model}, true, ${source}, ${known?.displayName ?? null}, ${metadata}::jsonb)
      ON CONFLICT (provider, model_id) DO NOTHING`;
    return true;
  }

  async function run(job: ContextJob, adapter: RawChatAdapter, credential: string): Promise<void> {
    const log = (text: string): void => { job.steps.push({ at: new Date().toISOString(), text }); };
    let billed = 0;
    const send = async (words: number, maxTokens: number, sentTokens: number): Promise<ContextVerdict> => {
      for (let attempt = 0; ; attempt += 1) {
        const answer = await adapter.rawChat({ credential, modelId: job.model, prompt: fillerPrompt(words), maxTokens, signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS) });
        const verdict = classifyContextAnswer(answer.status, answer.body, sentTokens);
        if (verdict.kind === "ok") billed += verdict.promptTokens ?? sentTokens;
        // A busy upstream (429, 5xx) gets one more try after a pause before the answer counts.
        if (verdict.kind === "error" && (verdict.status === 429 || verdict.status >= 500) && attempt === 0) {
          log(`Upstream busy (HTTP ${verdict.status}); retrying in ${RETRY_PAUSE_MS / 1000}s…`);
          await Bun.sleep(RETRY_PAUSE_MS);
          continue;
        }
        return verdict;
      }
    };

    // 1. Calibrate tokens per word, and make sure the model answers at all.
    log("Calibrating with a 1K-word prompt…");
    const calibration = await send(1_000, 16, 1_300);
    if (calibration.kind !== "ok") {
      throw new Error(calibration.kind === "error" ? `Model did not answer: HTTP ${calibration.status} · ${calibration.message}` : "Model rejected even a 1K-word prompt.");
    }
    const ratio = calibration.promptTokens !== null && calibration.promptTokens > 0 ? calibration.promptTokens / 1_000 : 1.3;
    log(`Calibrated: ~${ratio.toFixed(2)} tokens per word.`);
    const wordsFor = (tokens: number): number => Math.max(1, Math.ceil(tokens / ratio));

    // 2. Output cap: ask for far too many output tokens; the rejection usually names the cap.
    let maxOutputTokens: number | null = null;
    const outputAsk = 10_000_000;
    const output = await adapter.rawChat({ credential, modelId: job.model, prompt: "Reply with OK.", maxTokens: outputAsk, signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS) });
    // Some hosts share one window between input and output and name that window here instead of an output cap.
    const sharedWindow = output.status >= 400 ? sharedWindowLimit(errorMessageOf(output.body), outputAsk) : null;
    if (sharedWindow === null && output.status >= 400) maxOutputTokens = parseOutputLimit(errorMessageOf(output.body), outputAsk);
    if (sharedWindow !== null) log(`Upstream states a shared input+output window of ${formatTokens(sharedWindow)}.`);
    else log(maxOutputTokens !== null ? `Max output: ${formatTokens(maxOutputTokens)} (stated by upstream).` : "Max output: upstream did not state it.");

    const finish = async (partial: Omit<ContextResult, "billedPromptTokens" | "saved" | "maxOutputTokens">): Promise<void> => {
      const result: ContextResult = { ...partial, maxOutputTokens, billedPromptTokens: billed, saved: false };
      const saved = await save(job.provider, job.model, result).catch(() => false);
      job.result = { ...result, saved };
      job.status = "done";
      job.finishedAt = new Date().toISOString();
      log(saved ? "Saved to the model catalog." : "Nothing new to save.");
    };

    if (sharedWindow !== null) {
      // Free and exact: no oversized prompt needed (and none billed).
      await finish({ contextTokens: sharedWindow, rejectedAtTokens: null, exact: true, method: "upstream-error" });
      return;
    }

    // 3. One oversized request: its rejection usually states the limit for free.
    log(`Sending ~${formatTokens(job.ceiling)} tokens to read the limit from the rejection…`);
    const over = await send(wordsFor(job.ceiling), 16, job.ceiling);
    if (over.kind === "error") throw new Error(`Oversized probe failed: HTTP ${over.status} · ${over.message}`);
    if (over.kind === "overflow" && over.limit !== null) {
      log(`Upstream states the context limit: ${formatTokens(over.limit)}.`);
      await finish({ contextTokens: over.limit, rejectedAtTokens: null, exact: true, method: "upstream-error" });
      return;
    }
    if (over.kind === "ok") {
      const accepted = over.promptTokens ?? job.ceiling;
      log(`Accepted ${formatTokens(accepted)} tokens: the context is at least that. Raise the probe ceiling to go further.`);
      await finish({ contextTokens: accepted, rejectedAtTokens: null, exact: false, method: "accepted-ceiling" });
      return;
    }
    log(over.status === 413 ? "Rejected as too large (HTTP 413, no limit stated). Searching…" : "Rejected for length without stating a limit. Searching…");

    // 4. Binary search: accepted requests raise the floor, length rejections lower the ceiling.
    let low = calibration.promptTokens ?? 1_300;
    let high = job.ceiling;
    for (let step = 0; step < MAX_SEARCH_STEPS && high - low > high * 0.02; step += 1) {
      const mid = Math.round((low + high) / 2);
      log(`Trying ~${formatTokens(mid)} tokens…`);
      const verdict = await send(wordsFor(mid), 16, mid);
      if (verdict.kind === "error") {
        // The range so far is still worth keeping when the upstream gives up mid-search.
        log(`Stopped at ~${formatTokens(mid)}: HTTP ${verdict.status} · ${verdict.message}`);
        break;
      }
      if (verdict.kind === "overflow" && verdict.limit !== null) {
        log(`Upstream states the context limit: ${formatTokens(verdict.limit)}.`);
        await finish({ contextTokens: verdict.limit, rejectedAtTokens: null, exact: true, method: "upstream-error" });
        return;
      }
      if (verdict.kind === "ok") {
        low = Math.max(low, verdict.promptTokens ?? mid);
        log(`  accepted (${formatTokens(low)}).`);
      } else {
        high = mid;
        log("  rejected for length.");
      }
    }
    log(`Context is between ${formatTokens(low)} and ${formatTokens(high)}.`);
    await finish({ contextTokens: low, rejectedAtTokens: high, exact: false, method: "binary-search" });
  }

  return {
    async start(body: unknown) {
      prune();
      const input = (body ?? {}) as Record<string, unknown>;
      const provider = typeof input.provider === "string" ? input.provider.trim() : "";
      const rawModel = typeof input.model === "string" ? input.model.trim() : "";
      const model = rawModel.startsWith(`${provider}/`) ? rawModel.slice(provider.length + 1) : rawModel;
      const ceiling = typeof input.ceiling === "number" && (CEILINGS as readonly number[]).includes(input.ceiling) ? input.ceiling : DEFAULT_CEILING;
      if (provider.length === 0 || model.length === 0) return { ok: false, status: 400, code: "invalid_request", message: "provider and model required" };
      const adapter = registry.get(provider) as unknown as (Partial<RawChatAdapter> & Partial<CallableAdapter>) | null | undefined;
      if (adapter === undefined || adapter === null) return { ok: false, status: 404, code: "model_not_found", message: `provider ${provider} not found` };
      if (typeof adapter.rawChat !== "function" && typeof adapter.call !== "function") return { ok: false, status: 400, code: "capability_unsupported", message: "This provider cannot run a context probe." };
      const running = [...jobs.values()].filter((job) => job.status === "running");
      const same = running.find((job) => job.provider === provider && job.model === model);
      if (same !== undefined) return { ok: true, status: 200, data: { jobId: same.id } };
      if (running.length >= MAX_RUNNING) return { ok: false, status: 429, code: "rate_limited", message: `Already detecting ${running.length} models; wait for one to finish.` };
      // Public providers need no account; every other provider probes with its first active one.
      const noAuth = (adapter as { metadata?: { credentialKind?: string } }).metadata?.credentialKind === "none";
      const account = noAuth ? { id: null, credential: "" } : await credentialFor(provider);
      if (account === null) return { ok: false, status: 400, code: "invalid_request", message: `no active account for provider ${provider}` };
      const chat: RawChatAdapter = typeof adapter.rawChat === "function" ? (adapter as RawChatAdapter) : adapterRawChat(adapter as CallableAdapter, provider, account.id, pool, network);
      const credential = account.credential;
      const job: ContextJob = { id: crypto.randomUUID(), provider, model, ceiling, status: "running", steps: [], result: null, error: null, startedAt: new Date().toISOString(), finishedAt: null };
      jobs.set(job.id, job);
      void run(job, chat, credential).catch((error: unknown) => {
        job.status = "error";
        job.error = error instanceof Error ? (error.name === "TimeoutError" ? "Upstream timed out (a long prompt may need more than 4 minutes)." : error.message) : String(error);
        job.finishedAt = new Date().toISOString();
      });
      return { ok: true, status: 202, data: { jobId: job.id } };
    },
    get(jobId: string) {
      const job = jobs.get(jobId);
      if (job === undefined) return { ok: false, status: 404, code: "model_not_found", message: "context job not found" };
      return { ok: true, status: 200, data: job };
    },
  };
}
