import type { PublicCatalogEntry } from "../api/v1.js";
import type { RequestSample } from "../persistence/telemetry/store/interface.js";
import type { InlineButton, Keyboard } from "./client.js";
import type { BotDeps, Target } from "./context.js";
import { DIV, E, esc } from "./format.js";
import { renderOnce, SPIN, startAutoRefresh, type Frame } from "./live.js";
import { t } from "./i18n.js";

/** Requests slower than this at the median mark a model as slow. */
export const SLOW_MS = 15_000;
const HEALTHY_RATIO = 0.9;
const DEAD_RATIO = 0.5;
const WINDOW_MS = 6 * 3_600_000;
const PER_MODEL = 30;
const PER_PAGE = 30;
const PACE = { intervalMs: 60_000, cycles: 30 };

/** Health of a model; the order here is the display order. */
export const LEVELS = ["good", "slow", "dead", "unknown"] as const;
export type Level = (typeof LEVELS)[number];
const DOT: Readonly<Record<Level, string>> = { good: "🟢", slow: "🟡", dead: "🔴", unknown: "⚪️" };

/** One model's recent health. */
export interface ModelStatus {
  readonly id: string;
  readonly contextTokens: number | null;
  readonly level: Level;
  readonly ok: number;
  readonly total: number;
  readonly p50Ms: number | null;
  readonly p95Ms: number | null;
  readonly ttftMs: number | null;
  /** Output tokens per second after the first token. */
  readonly tokensPerSecond: number | null;
  /** Average reasoning tokens per successful request. */
  readonly reasoningTokens: number;
  readonly lastError: string | null;
}

/**
 * Nearest-rank percentile.
 *
 * @param values Samples in any order.
 * @param ratio 0 to 1.
 * @returns The percentile, or null without samples.
 */
export function percentile(values: readonly number[], ratio: number): number | null {
  if (values.length === 0) return null;
  const sorted = [...values].sort((left, right) => left - right);
  return sorted[Math.max(0, Math.ceil(sorted.length * ratio) - 1)] ?? null;
}

const CALLER_FAULTS: ReadonlySet<string> = new Set(["invalid_request", "client_aborted", "authorization_denied", "context_overflow", "capability_unsupported", "concurrency_exceeded", "model_not_found"]);

/**
 * Judges whether a request says anything about the model's health.
 *
 * @param sample Finished request.
 * @returns "ok", "failed", or null when the caller or their key limit caused the error.
 */
export function outcomeOf(sample: Pick<RequestSample, "status" | "errorKind" | "provider">): "ok" | "failed" | null {
  if (sample.errorKind === null && sample.status >= 200 && sample.status < 400) return "ok";
  if (sample.errorKind !== null && CALLER_FAULTS.has(sample.errorKind)) return null;
  // Rejected before any provider was chosen: a bad key, an RPM limit, or a used-up balance.
  if (sample.provider === null && sample.status >= 400 && sample.status < 500) return null;
  return "failed";
}

const tail = (id: string): string => id.slice(id.indexOf("/") + 1);

/**
 * Combines the catalog with recent requests, best models first: good, slow, dead, then no data.
 *
 * @param catalog Models customers can call.
 * @param samples Recent requests, newest first.
 * @returns One status per catalog model, in display order.
 */
export function modelStatuses(catalog: readonly PublicCatalogEntry[], samples: readonly RequestSample[]): ModelStatus[] {
  const groups = new Map<string, RequestSample[]>(catalog.map((entry) => [entry.id, []]));
  const byTail = new Map<string, string | null>();
  for (const { id } of catalog) byTail.set(tail(id), byTail.has(tail(id)) ? null : id);
  for (const sample of samples) {
    const qualified = `${sample.provider ?? ""}/${sample.model}`;
    const id = groups.has(sample.model) ? sample.model : groups.has(qualified) ? qualified : byTail.get(tail(sample.model));
    if (id !== undefined && id !== null) groups.get(id)?.push(sample);
  }
  return catalog.map((entry): ModelStatus => {
    const judged = (groups.get(entry.id) ?? []).map((sample) => ({ sample, outcome: outcomeOf(sample) })).filter((row) => row.outcome !== null).slice(0, PER_MODEL);
    const good = judged.filter((row) => row.outcome === "ok").map((row) => row.sample);
    const durations = good.flatMap((sample) => (sample.durationMs === null ? [] : [sample.durationMs]));
    const p50Ms = percentile(durations, 0.5);
    const ratio = judged.length === 0 ? 0 : good.length / judged.length;
    const speeds = good.flatMap((sample) => {
      const ms = (sample.durationMs ?? 0) - (sample.ttftMs ?? 0);
      return sample.ttftMs !== null && ms >= 200 && sample.outputTokens > 0 ? [(sample.outputTokens * 1000) / ms] : [];
    });
    return {
      id: entry.id,
      contextTokens: entry.contextTokens,
      level: judged.length === 0 ? "unknown" : ratio < DEAD_RATIO ? "dead" : ratio < HEALTHY_RATIO || (p50Ms ?? 0) >= SLOW_MS ? "slow" : "good",
      ok: good.length,
      total: judged.length,
      p50Ms,
      p95Ms: percentile(durations, 0.95),
      ttftMs: percentile(good.flatMap((sample) => (sample.ttftMs === null ? [] : [sample.ttftMs])), 0.5),
      tokensPerSecond: percentile(speeds, 0.5),
      reasoningTokens: good.length === 0 ? 0 : good.reduce((sum, sample) => sum + sample.reasoningTokens, 0) / good.length,
      lastError: judged.find((row) => row.outcome === "failed")?.sample.errorKind ?? null,
    };
  }).sort((left, right) => LEVELS.indexOf(left.level) - LEVELS.indexOf(right.level) || (left.p50Ms ?? Infinity) - (right.p50Ms ?? Infinity) || left.id.localeCompare(right.id));
}

/**
 * Formats a duration compactly.
 *
 * @param ms Milliseconds.
 * @returns For example "850ms", "1.9s" or "12s".
 */
export function seconds(ms: number): string {
  if (ms < 950) return `${Math.round(ms)}ms`;
  return ms < 9_950 ? `${(ms / 1000).toFixed(1)}s` : `${Math.round(ms / 1000)}s`;
}

/**
 * Formats a context window the way model names advertise it.
 *
 * @param value Context tokens.
 * @returns For example "200K", "1M" or "4.2M".
 */
export function contextLabel(value: number): string {
  if (value >= 1_000_000) return `${value % 1_000_000 === 0 ? value / 1_000_000 : (value / 1_000_000).toFixed(1)}M`;
  return value >= 1_000 ? `${Math.round(value / 1_000)}K` : String(value);
}

/** One status line; `detail` adds the numbers only admins need. */
function statusLine(row: ModelStatus, detail: boolean): string {
  const head = `${DOT[row.level]}  <code>${esc(row.id)}</code>${row.contextTokens === null ? "" : ` · ${contextLabel(row.contextTokens)}`}`;
  if (row.level === "unknown") return head;
  const speed = row.p50Ms === null ? "" : ` · p50 ${seconds(row.p50Ms)}${row.p50Ms >= SLOW_MS ? " 🐢" : ""}`;
  const main = `${head}  <b>${row.ok}/${row.total}</b> ok${speed}`;
  if (!detail) return main;
  const extra = [
    row.ttftMs === null ? null : `TTFT ${seconds(row.ttftMs)}`,
    row.p95Ms === null ? null : `p95 ${seconds(row.p95Ms)}`,
    row.tokensPerSecond === null ? null : `${Math.round(row.tokensPerSecond)} tok/s`,
    row.reasoningTokens < 1 ? null : `reasoning ~${Math.round(row.reasoningTokens)} tok`,
    row.lastError === null ? null : `error: ${esc(row.lastError)}`,
  ].filter((part) => part !== null);
  return extra.length === 0 ? main : `${main}\n      <i>${extra.join(" · ")}</i>`;
}

/** Where a status screen is shown: customers see speed, admins also see latency details. */
export type StatusAudience = "buyer" | "admin";

async function statusFrame(deps: BotDeps, audience: StatusAudience, page: number, frame: number, live: boolean): Promise<Frame> {
  const detail = audience === "admin";
  const [catalog, samples] = await Promise.all([
    deps.catalog.list(),
    deps.telemetry.getRequestSamples({ from: new Date(Date.now() - WINDOW_MS).toISOString(), perModel: PER_MODEL * 2 }),
  ]);
  const rows = modelStatuses(catalog, samples);
  // Detail lines are longer, and one message holds about 4000 characters.
  const size = detail ? PER_PAGE / 2 : PER_PAGE;
  const pages = Math.max(1, Math.ceil(rows.length / size));
  const current = Math.min(Math.max(0, page), pages - 1);
  const scope = detail ? "a" : "s";
  const time = new Date().toLocaleTimeString(t("id-ID", "en-GB"), { timeZone: "Asia/Jakarta", hour: "2-digit", minute: "2-digit", second: "2-digit" });
  const text = [
    `${E.gem} <b>Oh My Router</b>  ·  <b>Status Model</b> ${live ? SPIN[frame % SPIN.length] : "⏸"}`,
    DIV,
    live ? t("<i>Pantauan layanan realtime · update otomatis tiap 1 menit</i>", "<i>Live service watch · updates every minute</i>") : t("<i>Update otomatis berhenti. Tekan “Pantau live” untuk lanjut.</i>", "<i>Auto-update stopped. Tap “Watch live” to resume.</i>"),
    "",
    rows.length === 0 ? t("<i>Belum ada model aktif saat ini.</i>", "<i>No active models right now.</i>") : rows.slice(current * size, (current + 1) * size).map((row) => statusLine(row, detail)).join("\n"),
    "",
    DIV,
    `${E.stats} <b>${rows.filter((row) => row.level === "good").length}/${rows.length}</b> ${t("model sehat", "models healthy")} · <b>${rows.filter((row) => row.total > 0).length}</b> live`,
    t("🟢 Bagus  🟡 Lambat/kadang gagal  🔴 Mati  ⚪️ Belum ada data  🐢 p50 15s+", "🟢 Good  🟡 Slow/flaky  🔴 Down  ⚪️ No data yet  🐢 p50 15s+"),
    t(`<i>Dari maks. ${PER_MODEL} request terakhir per model (6 jam) · ${time} WIB</i>`, `<i>From up to the last ${PER_MODEL} requests per model (6 hours) · ${time} WIB</i>`),
  ].join("\n");
  const nav: InlineButton[] = [];
  if (current > 0) nav.push({ text: "◀️", callback_data: `${scope}:status:${current - 1}` });
  if (pages > 1) nav.push({ text: `${current + 1}/${pages}`, callback_data: `${scope}:status:${current}` });
  if (current < pages - 1) nav.push({ text: "▶️", callback_data: `${scope}:status:${current + 1}` });
  const keyboard: Keyboard = [
    ...(nav.length === 0 ? [] : [nav]),
    [live ? { text: t("⏹ Hentikan", "⏹ Stop"), callback_data: `${scope}:status:${current}:stop`, style: "danger" } : { text: t("🛰 Pantau live", "🛰 Watch live"), callback_data: `${scope}:status:${current}`, style: "success" }, { text: t("🔄 Muat ulang", "🔄 Refresh"), callback_data: `${scope}:status:${current}` }],
    detail
      ? [{ text: "🛰 Live monitor", callback_data: "a:live", style: "primary" }, { text: "🛠 Panel", callback_data: "a:home" }]
      : [{ text: t("📊 Pemakaian live", "📊 Live usage"), callback_data: "u:live", style: "primary" }, { text: t("🧠 ID model", "🧠 Model IDs"), callback_data: "s:models" }],
    ...(detail ? [] : [[{ text: t("🏠 Menu utama", "🏠 Main menu"), callback_data: "m:home" }]]),
  ];
  return { text, keyboard };
}

/**
 * Shows the model status board, refreshing itself every minute until stopped.
 *
 * @param deps Bot dependencies.
 * @param target Where to show it.
 * @param audience Buyer or admin view.
 * @param page Zero-based page.
 * @param live False for a single static render.
 * @returns Resolves once the first frame is shown.
 */
export function showModelStatus(deps: BotDeps, target: Target, audience: StatusAudience, page = 0, live = true): Promise<void> {
  const safePage = Number.isInteger(page) ? page : 0;
  const build = (frame: number, running: boolean): Promise<Frame> => statusFrame(deps, audience, safePage, frame, running);
  return live ? startAutoRefresh(deps, target, build, PACE) : renderOnce(deps, target, build);
}
