import { t } from "./i18n.js";
import { DIV, E, esc, idr } from "./format.js";

/** Hour of the day, Jakarta time, after which the daily report goes out. */
export const DAILY_REPORT_HOUR = 7;

/**
 * The Jakarta calendar date and hour of a moment.
 *
 * @param now Moment to read.
 * @returns `YYYY-MM-DD` and the hour, 0–23.
 */
export function jakartaClock(now: Date): { readonly date: string; readonly hour: number } {
  const shifted = new Date(now.getTime() + 7 * 3_600_000);
  return { date: shifted.toISOString().slice(0, 10), hour: shifted.getUTCHours() };
}

/**
 * Whether the daily report is due: on, past the report hour, and not yet sent today.
 *
 * @param now Current time.
 * @param setting `daily_report` setting; only "off" turns it off.
 * @param lastSent Jakarta date the last report went out, or null.
 * @returns True when a report should go out now.
 */
export function dailyReportDue(now: Date, setting: string | null, lastSent: string | null): boolean {
  if (setting === "off") return false;
  const clock = jakartaClock(now);
  return clock.hour >= DAILY_REPORT_HOUR && lastSent !== clock.date;
}

/** Numbers for one daily report. */
export interface DailyReportInput {
  readonly date: string;
  readonly revenueYesterday: number;
  readonly ordersYesterday: number;
  readonly revenue7d: number;
  readonly requests: number;
  readonly errors: number;
  readonly avgDurationMs: number;
  readonly topModels: ReadonlyArray<{ readonly name: string; readonly requests: number }>;
  readonly activeKeys: number;
  readonly expiringSoon: number;
  readonly pendingReview: number;
  readonly newUsers7d: number;
}

/**
 * Builds the morning report for admins.
 *
 * @param input Report numbers.
 * @returns HTML message.
 */
export function dailyReportText(input: DailyReportInput): string {
  const success = input.requests === 0 ? "-" : `${Math.round(((input.requests - input.errors) / input.requests) * 1000) / 10}%`;
  const models = input.topModels.length === 0 ? "-" : input.topModels.slice(0, 3).map((row, index) => `${["🥇", "🥈", "🥉"][index] ?? "•"} <code>${esc(row.name)}</code> · ${row.requests} req`).join("\n");
  const todo: string[] = [];
  if (input.pendingReview > 0) todo.push(`${E.waiting} <b>${input.pendingReview}</b> pesanan menunggu dicek`);
  if (input.expiringSoon > 0) todo.push(`${E.clock} <b>${input.expiringSoon}</b> key habis dalam 3 hari`);
  return `${E.stats} <b>Laporan harian</b> · ${esc(input.date)}\n\n<b>${E.money} Omzet kemarin</b>\n<b>${idr(input.revenueYesterday)}</b> dari ${input.ordersYesterday} pesanan\n7 hari: ${idr(input.revenue7d)}\n${DIV}\n<b>${E.bolt} Trafik 24 jam</b>\nRequest: <b>${input.requests}</b> · sukses ${success}\nRespons rata-rata: ${input.requests === 0 ? "-" : `${Math.round(input.avgDurationMs)} ms`}\n\n<b>${E.trophy} Model teratas</b>\n${models}\n${DIV}\n<b>${E.users} Pelanggan</b>\nKey aktif ${input.activeKeys} · pengguna baru 7 hari ${input.newUsers7d}${todo.length === 0 ? "" : `\n${DIV}\n<b>${E.pin} Perlu tindakan</b>\n${todo.join("\n")}`}`;
}

/** Fewest requests in the window before a provider can raise an alert. */
const PROVIDER_ALERT_MIN_REQUESTS = 10;
/** Failure share that raises a provider alert. */
const PROVIDER_ALERT_RATE = 0.7;

/**
 * Lines for providers failing most of their recent requests, worst first. A provider with no
 * healthy key is reported elsewhere, so this catches the ones whose keys look fine but fail anyway
 * (spent credit, upstream outage, broken proxy).
 *
 * @param rows Per-provider counts for the alert window.
 * @returns One HTML line per failing provider.
 */
export function providerFailureAlerts(rows: ReadonlyArray<{ readonly name: string; readonly requests: number; readonly errors: number }>): string[] {
  return rows
    .filter((row) => row.requests >= PROVIDER_ALERT_MIN_REQUESTS && row.errors / row.requests >= PROVIDER_ALERT_RATE)
    .sort((left, right) => right.errors / right.requests - left.errors / left.requests)
    .map((row) => `🟠 <b>${esc(row.name)}</b>: ${row.errors}/${row.requests} request gagal (${Math.round((row.errors / row.requests) * 100)}%). Cek saldo key atau upstream-nya.`);
}

/**
 * Days and hours left until a moment, in Indonesian.
 *
 * @param expiresAt ISO time.
 * @param now Current time in ms.
 * @returns e.g. "2 hari 5 jam", "7 jam", "kurang dari 1 jam".
 */
export function timeLeft(expiresAt: string, now = Date.now()): string {
  const hours = Math.floor((Date.parse(expiresAt) - now) / 3_600_000);
  if (hours < 1) return t("kurang dari 1 jam", "under 1 hour");
  const days = Math.floor(hours / 24);
  const rest = hours % 24;
  const h = (n: number): string => t(`${n} jam`, `${n}h`);
  const d = (n: number): string => t(`${n} hari`, n === 1 ? "1 day" : `${n} days`);
  if (days === 0) return h(hours);
  return rest === 0 ? d(days) : `${d(days)} ${h(rest)}`;
}
