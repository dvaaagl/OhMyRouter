import type { RequestSample } from "../persistence/telemetry/store/interface.js";
import type { BotDeps, Target } from "./context.js";
import { bar, DIV, E, esc, tokens } from "./format.js";
import { renderOnce, SPIN, startAutoRefresh, type Frame } from "./live.js";
import { percentile, seconds } from "./model-status.js";
import { t } from "./i18n.js";

const HOUR_MS = 3_600_000;
const RECENT_MS = 5 * 60_000;

/** Totals of a set of requests. */
export interface UsageTotals {
  readonly requests: number;
  readonly errors: number;
  readonly tokens: number;
  readonly p50Ms: number | null;
  readonly ttftMs: number | null;
}

/**
 * Sums requests into the numbers shown on live screens.
 *
 * @param samples Requests to sum.
 * @returns Totals; latency covers successful requests only.
 */
export function usageTotals(samples: readonly RequestSample[]): UsageTotals {
  const good = samples.filter((sample) => sample.errorKind === null && sample.status < 400);
  return {
    requests: samples.length,
    errors: samples.length - good.length,
    tokens: samples.reduce((sum, sample) => sum + sample.inputTokens + sample.outputTokens, 0),
    p50Ms: percentile(good.flatMap((sample) => (sample.durationMs === null ? [] : [sample.durationMs])), 0.5),
    ttftMs: percentile(good.flatMap((sample) => (sample.ttftMs === null ? [] : [sample.ttftMs])), 0.5),
  };
}

/**
 * Groups requests and ranks the groups by request count.
 *
 * @param samples Requests to group.
 * @param keyOf Group key; null skips the request.
 * @returns Groups, busiest first.
 */
export function rankBy(samples: readonly RequestSample[], keyOf: (sample: RequestSample) => string | null): Array<{ readonly key: string; readonly samples: readonly RequestSample[] }> {
  const groups = new Map<string, RequestSample[]>();
  for (const sample of samples) {
    const key = keyOf(sample);
    if (key === null) continue;
    const group = groups.get(key);
    if (group === undefined) groups.set(key, [sample]);
    else group.push(sample);
  }
  return [...groups].map(([key, group]) => ({ key, samples: group })).sort((left, right) => right.samples.length - left.samples.length);
}

/** The requests from the last five minutes. */
export function recentOf(samples: readonly RequestSample[], now = Date.now()): RequestSample[] {
  return samples.filter((sample) => now - Date.parse(sample.at) <= RECENT_MS);
}

const clock = (iso: string): string => new Date(iso).toLocaleTimeString(t("id-ID", "en-GB"), { timeZone: "Asia/Jakarta", hour: "2-digit", minute: "2-digit", second: "2-digit" });
const latency = (totals: UsageTotals): string => (totals.p50Ms === null ? "-" : `p50 <b>${seconds(totals.p50Ms)}</b>${totals.ttftMs === null ? "" : ` · ${t("token pertama", "first token")} <b>${seconds(totals.ttftMs)}</b>`}`);

async function buyerFrame(deps: BotDeps, telegramId: number, frame: number, live: boolean): Promise<Frame> {
  // Only this buyer's own keys are ever queried.
  const keys = await deps.store.keysOf(telegramId);
  const samples = await deps.telemetry.getRequestSamples({ from: new Date(Date.now() - HOUR_MS).toISOString(), apiKeyIds: keys.map((key) => key.apiKeyId) });
  const recent = usageTotals(recentOf(samples));
  const hour = usageTotals(samples);
  const models = rankBy(samples, (sample) => sample.model).slice(0, 5);
  const max = models[0]?.samples.length ?? 1;
  const text = [
    `${E.stats} <b>${t("Pemakaian live", "Live usage")}</b> ${live ? SPIN[frame % SPIN.length] : "⏸"}`,
    `<i>${t(`Semua key kamu (${keys.length}), real-time.`, `All your keys (${keys.length}), real time.`)}</i>`,
    DIV,
    `<b>${E.clock} ${t("5 menit terakhir", "Last 5 minutes")}</b>`,
    `${E.bolt} <b>${recent.requests}</b> request · ${recent.errors === 0 ? t("tanpa error", "no errors") : `<b>${recent.errors}</b> error`} · <b>${tokens(recent.tokens)}</b> token`,
    "",
    `<b>${E.calendar} ${t("1 jam terakhir", "Last hour")}</b>`,
    `${E.bolt} <b>${hour.requests}</b> request · ${hour.errors === 0 ? t("tanpa error", "no errors") : `<b>${hour.errors}</b> error`} · <b>${tokens(hour.tokens)}</b> token`,
    `${E.rocket} ${t("Kecepatan", "Speed")}: ${latency(hour)}`,
    DIV,
    `<b>${E.brain} ${t("Model yang kamu pakai", "Models you use")}</b>`,
    models.length === 0 ? t("<i>Belum ada request dalam 1 jam terakhir.</i>", "<i>No requests in the last hour.</i>") : models.map((row) => `<code>${esc(row.key)}</code>\n${bar(row.samples.length / max)} <b>${row.samples.length}</b> req · ${tokens(usageTotals(row.samples).tokens)} token`).join("\n"),
    ...(samples.length === 0 ? [] : ["", `<b>${E.pin} ${t("Request terakhir", "Latest requests")}</b>`, ...samples.slice(0, 5).map((sample) => `${sample.errorKind === null && sample.status < 400 ? "🟢" : "🔴"} ${clock(sample.at)} · <code>${esc(sample.model)}</code> · ${sample.errorKind === null && sample.status < 400 ? `${tokens(sample.inputTokens + sample.outputTokens)} tok${sample.durationMs === null ? "" : ` · ${seconds(sample.durationMs)}`}` : `HTTP ${sample.status}`}`)]),
    ...(live ? [] : ["", t("<i>Live berhenti.</i>", "<i>Live stopped.</i>")]),
  ].join("\n");
  return {
    text,
    keyboard: [
      [live ? { text: t("⏹ Hentikan live", "⏹ Stop live"), callback_data: "u:stop", style: "danger" } : { text: t("📊 Mulai live lagi", "📊 Go live again"), callback_data: "u:live", style: "success" }],
      [{ text: t("📈 Status model", "📈 Model status"), callback_data: "s:status", style: "primary" }, { text: t("🔑 Key saya", "🔑 My keys"), callback_data: "k:list" }],
      [{ text: t("🏠 Menu utama", "🏠 Main menu"), callback_data: "m:home" }],
    ],
  };
}

/**
 * Shows a buyer's own live usage across all their keys.
 *
 * @param deps Bot dependencies.
 * @param target Where to show it.
 * @param telegramId The buyer; only their keys are read.
 * @param live False for a single static render.
 * @returns Resolves once the first frame is shown.
 */
export function showBuyerUsage(deps: BotDeps, target: Target, telegramId: number, live = true): Promise<void> {
  const build = (frame: number, running: boolean): Promise<Frame> => buyerFrame(deps, telegramId, frame, running);
  return live ? startAutoRefresh(deps, target, build, { intervalMs: 3_000, cycles: 40 }) : renderOnce(deps, target, build);
}

/**
 * Describes the busiest customers right now, for the admin monitor.
 *
 * @param deps Bot dependencies.
 * @param samples Requests from all keys.
 * @returns One HTML line per customer, up to five.
 */
export async function busiestUsers(deps: BotDeps, samples: readonly RequestSample[]): Promise<string[]> {
  return Promise.all(rankBy(samples, (sample) => sample.apiKeyId).slice(0, 5).map(async ({ key, samples: own }) => {
    const owned = await deps.store.getKey(key).catch(() => null);
    const user = owned === null ? null : await deps.store.getUser(owned.telegramId).catch(() => null);
    const name = user === null ? `Key internal ${key.slice(0, 8)}` : user.username === null ? user.firstName || String(user.telegramId) : `@${user.username}`;
    const totals = usageTotals(own);
    const top = rankBy(own, (sample) => sample.model)[0]?.key ?? "-";
    return `👤 <b>${esc(name)}</b> · ${totals.requests} req · ${tokens(totals.tokens)} tok${totals.errors === 0 ? "" : ` · ${totals.errors} err`}\n      <code>${esc(top)}</code>`;
  }));
}
