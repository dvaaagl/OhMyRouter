import type { PublicCatalogEntry } from "../api/v1.js";
import type { RequestSample } from "../persistence/telemetry/store/interface.js";
import type { InlineButton, Keyboard } from "./client.js";
import type { BotDeps, Target } from "./context.js";
import { E, esc } from "./format.js";
import { renderOnce, SPIN, startAutoRefresh, type Frame } from "./live.js";
import { t } from "./i18n.js";

/** Requests slower than this at the median mark a model as slow. */
export const SLOW_MS = 15_000;
const HEALTHY_RATIO = 0.9;
const DEAD_RATIO = 0.5;
const WINDOW_MS = 6 * 3_600_000;
const PER_MODEL = 30;
const PER_PAGE = 25;
const PACE = { intervalMs: 20_000, cycles: 90 };

/** Health of a model; the order here is the display order. */
export const LEVELS = ["good", "slow", "dead", "unknown"] as const;
export type Level = (typeof LEVELS)[number];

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
  /** Latest live test of a rebranded model, when one ran; it decides the level. */
  readonly tested?: ModelTestResult;
}

/** Outcome of one live test request. */
export interface ModelTestResult {
  readonly ok: boolean;
  readonly latencyMs: number;
  readonly at: number;
}

/**
 * Lets live tests decide the level of tested models: a passing test is good, a failing one is down.
 * Models without a test keep the level their traffic gives them.
 *
 * @param rows Statuses from traffic.
 * @param tests Latest test per model id.
 * @returns Statuses in health order.
 */
export function withTestResults(rows: readonly ModelStatus[], tests: ReadonlyMap<string, ModelTestResult>): ModelStatus[] {
  return rows.map((row): ModelStatus => {
    const tested = tests.get(row.id);
    return tested === undefined ? row : { ...row, tested, level: tested.ok ? "good" : "dead" };
  }).sort((left, right) => LEVELS.indexOf(left.level) - LEVELS.indexOf(right.level) || (left.tested?.latencyMs ?? left.p50Ms ?? Infinity) - (right.tested?.latencyMs ?? right.p50Ms ?? Infinity) || left.id.localeCompare(right.id));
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

/** Longest model id shown whole; longer ones end in "…" so a row fits a phone screen. */
const NAME_MAX = 26;

/** Section heading per health level. */
const SECTION: Readonly<Record<Level, { readonly icon: string; readonly id: string; readonly en: string }>> = {
  good: { icon: "🟢", id: "Bagus", en: "Good" },
  slow: { icon: "🟡", id: "Lambat", en: "Slow" },
  dead: { icon: "🔴", id: "Gabisa dipake", en: "Down" },
  unknown: { icon: "⚪", id: "Gaada data", en: "No data" },
};

const fit = (text: string, width: number): string => (text.length <= width ? text.padEnd(width) : `${text.slice(0, width - 1)}…`);

/** Thin ten-step meter, for example "▰▰▰▰▰▰▰▰▱▱". */
const meter = (ratio: number): string => {
  const filled = Math.round(Math.min(1, Math.max(0, ratio)) * 10);
  return `${"▰".repeat(filled)}${"▱".repeat(10 - filled)}`;
};

/**
 * Lays models out as aligned monospace rows: id, success rate and median latency.
 * Idle models have no numbers, so they list the id alone.
 *
 * @param rows Models to list.
 * @param width Id column width, shared by every section so columns line up.
 * @returns Plain text for a `<pre>` block.
 */
export function statusTable(rows: readonly ModelStatus[], width = Math.max(5, Math.min(NAME_MAX, Math.max(0, ...rows.map((row) => row.id.length))))): string {
  return rows.map((row) => {
    if (row.tested !== undefined) return `${fit(row.id, width)} ${(row.tested.ok ? "✓" : "✗").padStart(4)} ${seconds(row.tested.latencyMs).padStart(6)}`;
    if (row.total === 0) return fit(row.id, width).trimEnd();
    const rate = `${Math.round((row.ok / row.total) * 100)}%`;
    const p50 = row.p50Ms === null ? "—" : seconds(row.p50Ms);
    return `${fit(row.id, width)} ${rate.padStart(4)} ${p50.padStart(6)}`;
  }).join("\n");
}

/** Admin footnote: the errors a section's models last returned, most common first. */
function errorSummary(rows: readonly ModelStatus[]): string | null {
  const counts = new Map<string, number>();
  for (const row of rows) if (row.lastError !== null) counts.set(row.lastError, (counts.get(row.lastError) ?? 0) + 1);
  if (counts.size === 0) return null;
  return `<i>↳ ${[...counts].sort((left, right) => right[1] - left[1]).map(([kind, count]) => `${esc(kind)} ×${count}`).join(" · ")}</i>`;
}

/** Where a status screen is shown: customers see speed, admins also see latency details. */
export type StatusAudience = "buyer" | "admin";

/** Which models the board lists: with data, one health level, idle only, or everything. */
type Filter = "a" | "g" | "w" | "d" | "i" | "n";
/** Order inside each section: fastest first, or by name. */
type Sort = "s" | "z";

/** Board settings carried in callback data, for example "gs" or "azx" (x = auto-update off). */
export interface StatusView {
  readonly filter: Filter;
  readonly sort: Sort;
  readonly live: boolean;
}

const FILTERS: readonly Filter[] = ["a", "g", "w", "d", "i", "n"];

/**
 * Reads board settings from callback data; old buttons ("stop", "f" sort or nothing) keep working.
 *
 * @param code Callback segment.
 * @returns Settings with defaults filled in.
 */
export function parseStatusView(code: string | undefined): StatusView {
  if (code === undefined || code === "") return { filter: "a", sort: "s", live: true };
  if (code === "stop") return { filter: "a", sort: "s", live: false };
  const filter = FILTERS.find((value) => value === code[0]) ?? "a";
  return { filter, sort: code[1] === "z" ? "z" : "s", live: code[2] !== "x" };
}

const encode = (view: StatusView): string => `${view.filter}${view.sort}${view.live ? "" : "x"}`;
const ONLY: Readonly<Partial<Record<Filter, Level>>> = { g: "good", w: "slow", d: "dead", i: "unknown" };

/**
 * Applies a filter and an order; rows stay grouped by health so sections never split.
 *
 * @param rows Statuses in health order.
 * @param view Board settings.
 * @returns Rows to list.
 */
export function viewRows(rows: readonly ModelStatus[], view: Pick<StatusView, "filter" | "sort">): ModelStatus[] {
  const only = ONLY[view.filter];
  const kept = rows.filter((row) => view.filter === "n" || (only === undefined ? row.level !== "unknown" : row.level === only));
  if (view.sort === "z") return [...kept].sort((left, right) => LEVELS.indexOf(left.level) - LEVELS.indexOf(right.level) || left.id.localeCompare(right.id));
  return [...kept];
}

async function statusFrame(deps: BotDeps, audience: StatusAudience, page: number, view: StatusView, frame: number, live: boolean): Promise<Frame> {
  const detail = audience === "admin";
  const [catalog, samples] = await Promise.all([
    deps.catalog.list(),
    deps.telemetry.getRequestSamples({ from: new Date(Date.now() - WINDOW_MS).toISOString(), perModel: PER_MODEL * 2 }),
  ]);
  deps.modelTests?.refresh();
  const tests = deps.modelTests?.results() ?? new Map<string, ModelTestResult>();
  const all = withTestResults(modelStatuses(catalog, samples), tests);
  const rows = viewRows(all, view);
  const count = (level: Level): number => all.filter((row) => row.level === level).length;
  const ok = all.reduce((sum, row) => sum + row.ok, 0);
  const total = all.reduce((sum, row) => sum + row.total, 0);
  const pages = Math.max(1, Math.ceil(rows.length / PER_PAGE));
  const current = Math.min(Math.max(0, page), pages - 1);
  const scope = detail ? "a" : "s";
  const time = new Date().toLocaleTimeString(t("id-ID", "en-GB"), { timeZone: "Asia/Jakarta", hour: "2-digit", minute: "2-digit", second: "2-digit" });
  const pageRows = rows.slice(current * PER_PAGE, (current + 1) * PER_PAGE);
  const width = Math.max(5, Math.min(NAME_MAX, Math.max(0, ...pageRows.map((row) => row.id.length))));
  const sections = LEVELS.flatMap((level) => {
    const group = pageRows.filter((row) => row.level === level);
    if (group.length === 0) return [];
    const head = `${SECTION[level].icon} <b>${t(SECTION[level].id, SECTION[level].en)}</b> · ${count(level)}`;
    const errors = detail && (level === "slow" || level === "dead") ? errorSummary(group) : null;
    const rowsHtml = statusTable(group, width)
      .split("\n")
      .map((line) => `${SECTION[level].icon} <code>${esc(line)}</code>`)
      .join("\n");
    return [[head, rowsHtml, ...(errors === null ? [] : [errors])].join("\n")];
  });
  const empty = all.length === 0 ? t("Belum ada model aktif saat ini.", "No active models right now.") : t("Tidak ada model di filter ini.", "No model matches this filter.");
  const live24 = all.length - count("unknown");
  const text = [
    `${E.model} <b>Status Model</b>`,
    `<code>${meter(total === 0 ? 0 : ok / total)}</code>  <b>${total === 0 ? "—" : `${Math.round((ok / total) * 100)}%`}</b> ${t("sukses", "success")}  ${live ? SPIN[frame % SPIN.length] : "⏸"}`,
    `<i>🟢 ${count("good")} · 🟡 ${count("slow")} · 🔴 ${count("dead")} · ⚪ ${count("unknown")} · ${total} req · 6 ${t("jam", "hours")}</i>`,
    "",
    sections.length === 0 ? `<i>${empty}</i>` : sections.join("\n\n"),
    "",
    `<i>${live ? t(`↻ ${time} WIB · live tiap 20 dtk`, `↻ ${time} WIB · live every 20 s`) : t(`⏸ ${time} WIB · live berhenti`, `⏸ ${time} WIB · live paused`)}</i>`,
  ].join("\n");
  const go = (next: Partial<StatusView>, toPage = 0): string => `${scope}:status:${toPage}:${encode({ ...view, live: true, ...next })}`;
  const tab = (filter: Filter, label: string): InlineButton => ({ text: view.filter === filter ? `◉ ${label}` : label, callback_data: go({ filter }) });
  const nav: InlineButton[] = [];
  if (current > 0) nav.push({ text: "‹", callback_data: go({}, current - 1) });
  if (pages > 1) nav.push({ text: `${current + 1} / ${pages}`, callback_data: go({}, current) });
  if (current < pages - 1) nav.push({ text: "›", callback_data: go({}, current + 1) });
  const keyboard: Keyboard = [
    [tab("a", t(`Live ${live24}`, `Live ${live24}`)), tab("g", `🟢 ${count("good")}`), tab("w", `🟡 ${count("slow")}`), tab("d", `🔴 ${count("dead")}`), tab("i", `⚪ ${count("unknown")}`)],
    ...(nav.length === 0 ? [] : [nav]),
    [
      { text: view.sort === "z" ? "🔤 A–Z" : t("⚡ Tercepat", "⚡ Fastest"), callback_data: go({ sort: view.sort === "z" ? "s" : "z" }, current) },
      { text: t("↻ Refresh", "↻ Refresh"), callback_data: go({}, current) },
      live ? { text: "⏸ Pause", callback_data: `${scope}:status:${current}:${encode({ ...view, live: false })}` } : { text: "▶️ Live", callback_data: go({}, current) },
    ],
    detail
      ? [{ text: "🛰 Live monitor", callback_data: "a:live" }, { text: "🛠 Panel", callback_data: "a:home" }]
      : [{ text: t("📊 Pemakaian", "📊 Usage"), callback_data: "u:live" }, { text: t("🏠 Menu", "🏠 Menu"), callback_data: "m:home" }],
  ];
  return { text, keyboard };
}

/**
 * Shows the model status board, refreshing itself until stopped.
 *
 * @param deps Bot dependencies.
 * @param target Where to show it.
 * @param audience Buyer or admin view.
 * @param page Zero-based page.
 * @param code Board settings from callback data (see parseStatusView).
 * @returns Resolves once the first frame is shown.
 */
export function showModelStatus(deps: BotDeps, target: Target, audience: StatusAudience, page = 0, code?: string): Promise<void> {
  const safePage = Number.isInteger(page) ? page : 0;
  const view = parseStatusView(code);
  const build = (frame: number, running: boolean): Promise<Frame> => statusFrame(deps, audience, safePage, view, frame, running);
  return view.live ? startAutoRefresh(deps, target, build, PACE) : renderOnce(deps, target, build);
}
