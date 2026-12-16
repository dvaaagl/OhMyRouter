import type { Keyboard } from "./client.js";
import { TelegramApiError } from "./client.js";
import { show, showTracked, type BotDeps, type Target } from "./context.js";
import { bar, DIV, E, esc } from "./format.js";
import { getInFlightCount } from "../runtime/in-flight.js";
import { seconds } from "./model-status.js";
import { busiestUsers, usageTotals } from "./usage-live.js";

/** A rendered screen: message text plus its inline keyboard. */
export interface Frame {
  readonly text: string;
  readonly keyboard: Keyboard;
}

/** Builds a frame. `frame` increments each refresh; `live` is false for the static/stopped render. */
export type Build = (frame: number, live: boolean) => Promise<Frame> | Frame;

/** Spinner glyphs cycled each refresh so movement shows even without Premium. */
export const SPIN = ["⠋", "⠙", "⠹", "⠸", "⠼", "⠴", "⠦", "⠧", "⠇", "⠏"];
const INTERVAL_MS = 2500;
const CYCLES = 24;

/** How often a live view redraws, and how many times before it stops by itself. */
export interface RefreshPace {
  readonly intervalMs: number;
  readonly cycles: number;
}

/** One live auto-refresh loop per chat; a newer loop or any navigation supersedes the old one. */
const liveToken = new Map<number, number>();

/**
 * Stops any live auto-refresh loop in a chat. Call at the top of every callback router so
 * navigating away halts the loop instead of letting it fight the new screen.
 *
 * @param chatId Chat whose live loop should stop.
 */
export function stopLive(chatId: number): void {
  liveToken.delete(chatId);
}

/**
 * Renders a single static frame (used when a live view is stopped).
 *
 * @param deps Bot dependencies.
 * @param target Where to show it.
 * @param build Frame builder.
 * @returns Resolves once shown.
 */
export async function renderOnce(deps: BotDeps, target: Target, build: Build): Promise<void> {
  const frame = await build(0, false);
  await show(deps, target, frame.text, frame.keyboard);
}

/**
 * Starts (or restarts) an auto-refreshing view on the pressed message. The loop edits the
 * same message every few seconds for a bounded time, then renders a final stopped frame.
 *
 * @param deps Bot dependencies.
 * @param target The pressed message to animate in place.
 * @param build Frame builder invoked for each refresh.
 * @param pace Refresh interval and bound; defaults to 2.5 s for one minute.
 * @returns Resolves once the first frame is shown; the loop runs in the background.
 */
export async function startAutoRefresh(deps: BotDeps, target: Target, build: Build, pace: RefreshPace = { intervalMs: INTERVAL_MS, cycles: CYCLES }): Promise<void> {
  const chatId = target.chatId;
  const token = Date.now() + Math.floor(Math.random() * 1000);
  liveToken.set(chatId, token);
  const first = await build(0, true);
  // A command has no message to edit yet, so follow the one just sent.
  const messageId = await showTracked(deps, target, first.text, first.keyboard);
  if (messageId === null) {
    liveToken.delete(chatId);
    return;
  }
  void (async () => {
    for (let i = 1; i <= pace.cycles; i++) {
      await Bun.sleep(pace.intervalMs);
      if (liveToken.get(chatId) !== token) return;
      let payload: Frame;
      try {
        payload = await build(i, true);
      } catch {
        continue;
      }
      if (liveToken.get(chatId) !== token) return;
      try {
        await deps.client.call("editMessageText", { chat_id: chatId, message_id: messageId, text: payload.text, parse_mode: "HTML", link_preview_options: { is_disabled: true }, reply_markup: { inline_keyboard: payload.keyboard } });
      } catch (error) {
        if (error instanceof TelegramApiError && error.message.includes("not modified")) continue;
        if (error instanceof TelegramApiError && error.retryAfterSeconds !== null) {
          await Bun.sleep(error.retryAfterSeconds * 1000);
          continue;
        }
        return; // message gone or edit blocked
      }
    }
    if (liveToken.get(chatId) !== token) return;
    liveToken.delete(chatId);
    try {
      const stopped = await build(pace.cycles, false);
      await deps.client.call("editMessageText", { chat_id: chatId, message_id: messageId, text: stopped.text, parse_mode: "HTML", link_preview_options: { is_disabled: true }, reply_markup: { inline_keyboard: stopped.keyboard } });
    } catch {
      /* message may be gone; nothing to do */
    }
  })();
}

/** Builds the live monitor frame from the last 15–60 seconds of telemetry. */
async function monitorFrame(deps: BotDeps, frame: number, live: boolean): Promise<Frame> {
  const now = Date.now();
  const [recent, models, samples] = await Promise.all([
    deps.telemetry.getUsageSummary({ from: new Date(now - 15_000).toISOString() }),
    deps.telemetry.getBreakdown({ from: new Date(now - 60_000).toISOString() }, "model"),
    deps.telemetry.getRequestSamples({ from: new Date(now - 5 * 60_000).toISOString() }),
  ]);
  const totals = usageTotals(samples);
  const users = await busiestUsers(deps, samples);
  const active = models.rows.filter((row) => row.requests > 0).sort((left, right) => right.requests - left.requests).slice(0, 8);
  const max = active[0]?.requests ?? 1;
  const perSec = (recent.requests / 15).toFixed(recent.requests >= 15 ? 0 : 1);
  const ratio = recent.requests === 0 ? null : (recent.requests - recent.errors) / recent.requests;
  const spin = live ? SPIN[frame % SPIN.length] ?? "⠋" : "⏸";
  const body = [
    `${E.rocket} <b>Live monitor</b> ${spin}`,
    `<i>Trafik gateway &amp; model aktif, real-time.</i>`,
    "",
    `${E.bolt} Request 15 dtk: <b>${recent.requests}</b>  ·  ~<b>${perSec}</b>/dtk`,
    `${E.ok} Sukses: ${ratio === null ? "—" : `${bar(ratio)} <b>${Math.round(ratio * 100)}%</b>`}`,
    `${E.hourglass} Sedang diproses: <b>${getInFlightCount()}</b> request`,
    `${E.clock} Respons rata-rata: ${recent.requests === 0 ? "—" : `<b>${Math.round(recent.avgDurationMs)}</b> ms`}`,
    `${E.rocket} 5 menit: <b>${totals.requests}</b> req · p50 <b>${totals.p50Ms === null ? "—" : seconds(totals.p50Ms)}</b> · TTFT <b>${totals.ttftMs === null ? "—" : seconds(totals.ttftMs)}</b>`,
    DIV,
    `<b>${E.fire} Model yang lagi dipakai</b> <i>(60 dtk)</i>`,
    active.length === 0
      ? `<i>Belum ada request masuk… menunggu trafik.</i>`
      : active.map((row) => `${row.errors > 0 ? "🔴" : "🟢"} <code>${esc(row.name)}</code>\n${bar(row.requests / max)} <b>${row.requests}</b> req${row.errors > 0 ? ` · <b>${row.errors}</b> err` : ""}`).join("\n"),
    DIV,
    `<b>${E.users} Pengguna aktif</b> <i>(5 menit)</i>`,
    users.length === 0 ? "<i>Belum ada pengguna aktif.</i>" : users.join("\n"),
    ...(live ? [] : ["", "<i>Live berhenti. Tekan “Mulai live lagi”.</i>"]),
  ].join("\n");
  const keyboard: Keyboard = [
    [live ? { text: "⏹ Hentikan live", callback_data: "a:live:stop", style: "danger" } : { text: "🛰 Mulai live lagi", callback_data: "a:live", style: "success" }],
    [{ text: "📈 Status model", callback_data: "a:status", style: "primary" }, { text: "🏆 Top model", callback_data: "a:tm:1" }, { text: "🧠 Provider", callback_data: "a:health" }],
    [{ text: "🛠 Panel", callback_data: "a:home" }],
  ];
  return { text: body, keyboard };
}

/**
 * Starts the auto-refreshing live monitor on the pressed message.
 *
 * @param deps Bot dependencies.
 * @param target The pressed message.
 * @returns Resolves once the first frame is shown.
 */
export function startLiveMonitor(deps: BotDeps, target: Target): Promise<void> {
  return startAutoRefresh(deps, target, (frame, live) => monitorFrame(deps, frame, live));
}

/**
 * Shows a single static monitor frame after the user stops the live loop.
 *
 * @param deps Bot dependencies.
 * @param target Where to show it.
 * @returns Resolves once shown.
 */
export function showMonitorStopped(deps: BotDeps, target: Target): Promise<void> {
  return renderOnce(deps, target, (frame, live) => monitorFrame(deps, frame, live));
}
