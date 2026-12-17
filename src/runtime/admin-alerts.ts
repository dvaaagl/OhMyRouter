/**
 * One place for routing code to warn the admins, without knowing about the Telegram bot.
 * The bot registers itself at startup; until then, and when no bot is configured, alerts only reach the log.
 */

type Notifier = (text: string) => Promise<void>;

let notifier: Notifier | null = null;
const lastSent = new Map<string, number>();
const MAX_TRACKED = 500;

/**
 * Sets where admin alerts go.
 *
 * @param next Sends one HTML message to every admin, or null to stop sending.
 */
export function setAdminNotifier(next: Notifier | null): void {
  notifier = next;
}

/**
 * Sends an alert at most once per `throttleMs` for the same key.
 *
 * @param key Groups alerts about the same thing, such as `credit:<provider>`.
 * @param text Telegram HTML text.
 * @param throttleMs Quiet period for this key.
 * @param nowMs Current time, for tests.
 * @returns True when the alert was sent (or logged), false when it was throttled.
 */
export function alertAdmins(key: string, text: string, throttleMs: number, nowMs = Date.now()): boolean {
  const last = lastSent.get(key);
  if (last !== undefined && nowMs - last < throttleMs) return false;
  if (lastSent.size >= MAX_TRACKED && !lastSent.has(key)) {
    const oldest = lastSent.keys().next().value;
    if (oldest !== undefined) lastSent.delete(oldest);
  }
  lastSent.delete(key);
  lastSent.set(key, nowMs);
  console.warn(`[alert] ${key} | ${text.replace(/<[^>]+>/g, "").replace(/\s+/g, " ").slice(0, 300)}`);
  const send = notifier;
  if (send !== null) void send(text).catch((error: unknown) => console.warn(`[alert] send failed: ${String(error)}`));
  return true;
}

/**
 * Whether an alert for `key` was sent within the last `withinMs`.
 *
 * @param key Alert key.
 * @param withinMs Window.
 * @param nowMs Current time, for tests.
 * @returns True when one was sent recently.
 */
export function alertedRecently(key: string, withinMs: number, nowMs = Date.now()): boolean {
  const last = lastSent.get(key);
  return last !== undefined && nowMs - last < withinMs;
}

/** Forgets throttling state, for tests. */
export function resetAdminAlertsForTest(): void {
  lastSent.clear();
  notifier = null;
}
