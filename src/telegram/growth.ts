// Free trials, compensation, tickets, order review and profit. The bot's buttons and the web
// console both call these, so the two never behave differently.
import { generateApiKeySecret } from "../console/services/api-keys.js";
import { DEFAULT_ABUSE_POLICY, weightedTokens } from "../runtime/abuse/policy.js";
import { TelegramApiError, type Keyboard } from "./client.js";
import { adminIds, send, type BotDeps } from "./context.js";
import { langOf, t, withLang } from "./i18n.js";
import { dateTime, E, esc, requestLimitsLine, tokens } from "./format.js";
import { fulfilOrder } from "./orders.js";
import { readSettings, type ReferralSettings } from "./referral.js";
import type { FunnelCounts } from "./shop-repo.js";

/** Free trial terms. Tokens are always unlimited; time, parallel, RPM and IPs are limited. */
export interface TrialSettings {
  readonly enabled: boolean;
  readonly hours: number;
  readonly parallel: number;
  readonly rpm: number;
  readonly maxIps: number;
  /** Largest estimated input per request; 0 = no cap. */
  readonly maxInputTokens: number;
  /** Model names a trial key may use; empty = every model for sale. */
  readonly models: readonly string[];
}

export const DEFAULT_TRIAL: TrialSettings = { enabled: true, hours: 5, parallel: 5, rpm: 20, maxIps: 2, maxInputTokens: 0, models: [] };

const whole = (value: unknown, min: number, max: number): value is number => Number.isSafeInteger(value) && (value as number) >= min && (value as number) <= max;

/**
 * Checks edited trial terms.
 *
 * @param value Merged settings.
 * @returns An error message, or null when valid.
 */
export function trialError(value: TrialSettings): string | null {
  if (typeof value.enabled !== "boolean") return "enabled must be true or false";
  if (!whole(value.hours, 1, 720)) return "hours must be 1 to 720";
  if (!whole(value.parallel, 1, 1_000)) return "parallel must be 1 to 1000";
  if (!whole(value.rpm, 1, 100_000)) return "rpm must be 1 to 100000";
  if (!whole(value.maxIps, 1, 1_000)) return "maxIps must be 1 to 1000";
  if (!whole(value.maxInputTokens, 0, 10_000_000)) return "maxInputTokens must be 0 (no cap) to 10000000";
  if (!Array.isArray(value.models) || value.models.length > 200 || value.models.some((model) => typeof model !== "string" || model.trim() === "" || model.length > 200)) return "models must be a list of model names";
  return null;
}

/**
 * Checks edited referral terms.
 *
 * @param value Merged settings.
 * @returns An error message, or null when valid.
 */
export function referralError(value: ReferralSettings): string | null {
  if (typeof value.enabled !== "boolean") return "enabled must be true or false";
  if (!whole(value.days, 1, 365)) return "days must be 1 to 365";
  if (!whole(value.tokens, 0, 100_000_000_000)) return "tokens must be 0 or more";
  return null;
}

/** @param deps Bot dependencies. @returns Current trial terms. */
export async function trialSettings(deps: BotDeps): Promise<TrialSettings> {
  const settings = readSettings(await deps.store.getSetting("trial"), DEFAULT_TRIAL);
  // A stored null or junk list must not reach the key as "no models allowed".
  const models = Array.isArray(settings.models) ? settings.models.filter((model): model is string => typeof model === "string" && model.trim() !== "") : [];
  return { ...settings, models };
}

/**
 * Sends a message in the buyer's language and remembers buyers who blocked the bot.
 * `compose` runs with the buyer's language active. Returns whether it arrived.
 */
async function deliver(deps: BotDeps, telegramId: number, compose: () => readonly [string, Keyboard]): Promise<boolean> {
  const lang = langOf(await deps.store.getUser(telegramId).catch(() => null));
  const [text, keyboard] = withLang(lang, compose);
  try {
    await send(deps, telegramId, text, keyboard);
    return true;
  } catch (error) {
    if (error instanceof TelegramApiError && error.code === 403) await deps.store.setBlocked(telegramId);
    if (error instanceof TelegramApiError && error.retryAfterSeconds !== null) {
      await Bun.sleep(error.retryAfterSeconds * 1000);
      return send(deps, telegramId, text, keyboard).then(() => true, () => false);
    }
    return false;
  }
}

// ── Free trial ──────────────────────────────────────────────────────────────

/** Setting that holds the last admin trial reset: claims before it may be claimed again. */
export const TRIAL_RESET_SETTING = "trial_reset_at";

/** @param deps Bot dependencies. @returns When the admin last reopened the trial for everyone, or null. */
export async function trialResetAt(deps: BotDeps): Promise<string | null> {
  const value = await deps.store.getSetting(TRIAL_RESET_SETTING);
  return value !== null && value !== undefined && Number.isFinite(Date.parse(value)) ? value : null;
}

/** Why a trial cannot start. */
export type TrialRefusal = "off" | "used" | "customer";

/**
 * Whether a user may still claim the free trial.
 *
 * @param deps Bot dependencies.
 * @param telegramId User.
 * @returns The terms when available, or why not.
 */
export async function trialOffer(deps: BotDeps, telegramId: number): Promise<TrialSettings | TrialRefusal> {
  const resetAt = await trialResetAt(deps);
  const [settings, state] = await Promise.all([trialSettings(deps), deps.shop.trialState(telegramId, resetAt)]);
  if (state.used) return "used";
  if (state.customer) return "customer";
  return settings.enabled ? settings : "off";
}

/**
 * Starts a user's only free trial. The claim is stored before the key exists, so repeated or
 * simultaneous presses cannot start a second trial; a claim interrupted midway resumes.
 *
 * @param deps Bot dependencies.
 * @param telegramId User.
 * @returns The key and its secret, or why not.
 */
export async function startTrial(deps: BotDeps, telegramId: number): Promise<{ readonly keyId: string; readonly secret: string; readonly settings: TrialSettings } | TrialRefusal> {
  const offer = await trialOffer(deps, telegramId);
  if (typeof offer === "string") return offer;
  const keyId = `tg-trial-${telegramId}`;
  if ((await deps.shop.claimTrial(telegramId, keyId, await trialResetAt(deps))) === "used") return "used";
  let secret = (await deps.apiKeys.credential(keyId))?.key ?? null;
  if (secret === null) {
    secret = generateApiKeySecret();
    const created = await deps.apiKeys.create({ id: keyId, name: `Telegram ${telegramId} Free trial`, key: secret, maxConcurrentRequests: offer.parallel, rateLimitRpm: offer.rpm });
    if (!created.ok) throw new Error(`trial key creation failed: ${created.message ?? "unknown"}`);
  }
  await deps.apiKeys.update(keyId, { maxIps: offer.maxIps, maxInputTokens: offer.maxInputTokens > 0 ? offer.maxInputTokens : null, modelAllowlist: offer.models.length > 0 ? [...offer.models] : null });
  if (!(await deps.shop.activateTrial(telegramId, keyId, offer.hours, "Free Trial"))) return "used";
  deps.abuse?.invalidate(keyId);
  return { keyId, secret, settings: offer };
}

/**
 * The text above a freshly started trial key.
 *
 * @param settings Trial terms.
 * @param expiresAt End of the trial.
 * @returns HTML text.
 */
export function trialStartedText(settings: TrialSettings, expiresAt: string | null): string {
  const extra = requestLimitsLine(settings.maxInputTokens, settings.models);
  return t(
    `${E.party} <b>Free trial aktif!</b>\n\n${E.infinity} <b>Token unlimited</b> selama <b>${settings.hours} jam</b>\n${E.clock} Sampai <b>${dateTime(expiresAt)}</b>\n${E.bolt} ${settings.parallel} paralel · ${settings.rpm} request/menit · maks ${settings.maxIps} IP`,
    `${E.party} <b>Free trial is on!</b>\n\n${E.infinity} <b>Unlimited tokens</b> for <b>${settings.hours} hours</b>\n${E.clock} Until <b>${dateTime(expiresAt)}</b>\n${E.bolt} ${settings.parallel} parallel · ${settings.rpm} requests/min · max ${settings.maxIps} IP`,
  ) + (extra === null ? "" : `\n${extra}`);
}

/**
 * The trial's last message, sent when its time is up.
 *
 * @param keyPrefix Key prefix.
 * @returns HTML text.
 */
export function trialEndedText(keyPrefix: string): string {
  return t(`⌛ <b>Free trial selesai</b>\n\nKey <code>${esc(keyPrefix)}…</code> sudah berhenti.\n\n<blockquote>Suka hasilnya? Beli paket untuk key ini. Key dan pengaturan aplikasimu tetap sama, langsung aktif lagi.</blockquote>`, `⌛ <b>Free trial ended</b>\n\nKey <code>${esc(keyPrefix)}…</code> has stopped.\n\n<blockquote>Liked it? Buy a plan for this key. The key and your app settings stay the same and switch right back on.</blockquote>`);
}

// ── Orders ──────────────────────────────────────────────────────────────────

/** What happened to an approval. `undelivered`: paid and active, but the buyer could not be messaged. */
export type ApprovalResult = "approved" | "undelivered" | "taken" | "failed";

/**
 * Approves an order and sends its key. Safe to repeat: an order is fulfilled at most once.
 *
 * @param deps Bot dependencies.
 * @param orderId Order.
 * @param adminId Acting admin; 0 for the web console.
 * @returns The result.
 */
export async function approveOrder(deps: BotDeps, orderId: string, adminId: number): Promise<ApprovalResult> {
  const order = await deps.store.claimForFulfilment(orderId, adminId);
  if (order === null) return "taken";
  try {
    await fulfilOrder(deps, order);
    return "approved";
  } catch (error) {
    console.error(`[telegram] fulfilment failed for ${orderId}: ${String(error)}`);
    return (await deps.store.getOrder(orderId))?.status === "paid" ? "undelivered" : "failed";
  }
}

/**
 * Rejects an unpaid or unreviewed order and tells the buyer why.
 *
 * @param deps Bot dependencies.
 * @param orderId Order.
 * @param reason Shown to the buyer.
 * @param adminId Acting admin; 0 for the web console.
 * @returns False when the order was already finished.
 */
export async function rejectOrder(deps: BotDeps, orderId: string, reason: string, adminId: number): Promise<boolean> {
  const order = await deps.store.closeOrder(orderId, ["awaiting_review", "fulfilling", "awaiting_payment"], "rejected", adminId);
  if (order === null) return false;
  await deliver(deps, order.telegramId, () => [`${E.reject} <b>${t("Pesanan ditolak", "Order rejected")}</b>\n<code>${esc(order.id)}</code>\n\n${E.info} ${t("Alasan", "Reason")}: ${esc(reason)}`, [[{ text: t("🛒 Pesan lagi", "🛒 Order again"), callback_data: `b:pkg:${order.packageId}`, style: "success" }, { text: t("🆘 Bantuan", "🆘 Help"), callback_data: "h:help" }]]] as const);
  return true;
}

// ── Tickets ─────────────────────────────────────────────────────────────────

/** Longest ticket message, so the quoted copy always fits in one Telegram message. */
export const MAX_TICKET_TEXT = 3_000;

/**
 * Answers a ticket and sends the answer to the buyer.
 *
 * @param deps Bot dependencies.
 * @param ticketId Ticket.
 * @param body Answer text.
 * @param adminId Acting admin; 0 for the web console.
 * @returns "sent", "undelivered" when saved but the buyer could not be reached, or "closed".
 */
export async function replyTicket(deps: BotDeps, ticketId: string, body: string, adminId: number): Promise<"sent" | "undelivered" | "closed"> {
  const telegramId = await deps.shop.adminMessage(ticketId, adminId, body);
  if (telegramId === null) return "closed";
  const sent = await deliver(deps, telegramId, () => [`${E.help} <b>${t("Balasan admin", "Admin reply")}</b> · ${t("tiket", "ticket")} <code>${esc(ticketId)}</code>\n\n<blockquote>${esc(body)}</blockquote>`, [[{ text: t("↩️ Balas", "↩️ Reply"), callback_data: "h:write", style: "primary" }, { text: t("✅ Sudah beres", "✅ Solved"), callback_data: `h:done:${ticketId}` }]]] as const);
  return sent ? "sent" : "undelivered";
}

/**
 * Closes a ticket and tells the buyer.
 *
 * @param deps Bot dependencies.
 * @param ticketId Ticket.
 * @returns False when it was already closed.
 */
export async function closeTicket(deps: BotDeps, ticketId: string): Promise<boolean> {
  const telegramId = await deps.shop.closeTicket(ticketId);
  if (telegramId === null) return false;
  await deliver(deps, telegramId, () => [t(`${E.ok} Tiket <code>${esc(ticketId)}</code> ditutup admin. Masih ada kendala? Tulis pesan baru kapan saja.`, `${E.ok} The admin closed ticket <code>${esc(ticketId)}</code>. Still stuck? Write a new message anytime.`), [[{ text: t("🆘 Bantuan", "🆘 Help"), callback_data: "h:help" }]]] as const);
  return true;
}

// ── Compensation ────────────────────────────────────────────────────────────

/** A mass compensation to apply. */
export interface CompensationInput {
  /** Chosen by the screen that asks, so a repeated press applies once. */
  readonly id: string;
  readonly days: number;
  readonly tokens: number;
  readonly message: string;
  readonly actor: string;
}

/**
 * Checks a compensation.
 *
 * @param input Compensation.
 * @returns An error message, or null when valid.
 */
export function compensationError(input: Omit<CompensationInput, "actor">): string | null {
  if (!/^[A-Za-z0-9-]{6,40}$/.test(input.id)) return "id must be 6 to 40 letters, digits or dashes";
  if (!whole(input.days, 0, 365)) return "days must be 0 to 365";
  if (!whole(input.tokens, 0, 100_000_000_000)) return "tokens must be 0 or more";
  if (input.days === 0 && input.tokens === 0) return "add at least one day or some tokens";
  if (input.message.trim() === "" || input.message.length > 1_000) return "message must be 1 to 1000 characters";
  return null;
}

/**
 * Extends every running paid key, then tells each affected buyer once, in the background.
 *
 * @param deps Bot dependencies.
 * @param input Compensation; already checked.
 * @param onDone Called with the delivery counts once every buyer was messaged.
 * @returns Keys and buyers reached, or null when this id was already applied.
 */
export async function compensate(deps: BotDeps, input: CompensationInput, onDone?: (delivered: number, failed: number) => Promise<void>): Promise<{ readonly keys: number; readonly buyers: number } | null> {
  const applied = await deps.shop.compensate(input);
  if (applied === null) return null;
  for (const key of applied) deps.abuse?.invalidate(key.apiKeyId);
  const buyers = new Map<number, boolean>();
  for (const key of applied) buyers.set(key.telegramId, buyers.get(key.telegramId) === true || key.isToken);
  void (async () => {
    let delivered = 0;
    for (const [telegramId, hasTokenKey] of buyers) {
      const compose = (): readonly [string, Keyboard] => {
        const gift = [input.days > 0 ? t(`<b>+${input.days} hari</b> masa aktif`, `<b>+${input.days} days</b>`) : null, input.tokens > 0 && hasTokenKey ? `<b>+${tokens(input.tokens)} token</b>` : null].filter((part) => part !== null).join(t(" dan ", " and "));
        return [t(`${E.promo} <b>Kompensasi untuk kamu</b>\n\n<blockquote>${esc(input.message)}</blockquote>\n\n${E.ok} ${gift} sudah ditambahkan otomatis ke key kamu yang aktif.`, `${E.promo} <b>Compensation for you</b>\n\n<blockquote>${esc(input.message)}</blockquote>\n\n${E.ok} ${gift} added automatically to your active keys.`), [[{ text: t("🔑 Key saya", "🔑 My keys"), callback_data: "k:list", style: "primary" }]]];
      };
      if (await deliver(deps, telegramId, compose)) delivered += 1;
      await Bun.sleep(40); // Stays under Telegram's limit of about 30 messages per second.
    }
    await onDone?.(delivered, buyers.size - delivered);
  })().catch((error: unknown) => console.error(`[telegram] compensation notice failed: ${String(error)}`));
  return { keys: applied.length, buyers: buyers.size };
}

// ── Funnel ──────────────────────────────────────────────────────────────────

/**
 * Conversion steps of new users, admins excluded.
 *
 * @param deps Bot dependencies.
 * @param days Window in days, or null for all time.
 * @returns Counts per step.
 */
export async function funnel(deps: BotDeps, days: number | null): Promise<FunnelCounts> {
  return deps.shop.funnel(days, await adminIds(deps));
}

// ── Profit ──────────────────────────────────────────────────────────────────

/** What one upstream costs: a fixed monthly fee, a price per million weighted tokens, or both. */
export interface ProviderCost {
  readonly monthlyIdr: number;
  readonly perMillionIdr: number;
}

/** One line of the profit report. */
export interface ProfitRow {
  readonly name: string;
  /** `package` sells; the others only cost. */
  readonly kind: "package" | "trial" | "internal" | "unused";
  readonly orders: number;
  readonly revenueIdr: number;
  readonly weightedTokens: number;
  readonly costIdr: number;
  readonly profitIdr: number;
}

/** Revenue against upstream cost. */
export interface ProfitReport {
  readonly days: number;
  readonly rows: readonly ProfitRow[];
  readonly providers: ReadonlyArray<{ readonly provider: string; readonly weightedTokens: number; readonly costIdr: number; readonly cost: ProviderCost | null }>;
  readonly revenueIdr: number;
  readonly costIdr: number;
  readonly profitIdr: number;
  /** Providers that served traffic but have no price yet; their cost is missing from the report. */
  readonly unpriced: readonly string[];
}

/**
 * Checks and cleans provider prices.
 *
 * @param value Untrusted `{ provider: { monthlyIdr, perMillionIdr } }`.
 * @returns Prices, or an error message. Zero is a real price (a free upstream).
 */
export function parseProviderCosts(value: unknown): ReadonlyMap<string, ProviderCost> | string {
  if (value === null || typeof value !== "object" || Array.isArray(value)) return "costs must be an object";
  const entries = Object.entries(value);
  if (entries.length > 200) return "too many providers";
  const valid = (amount: unknown): amount is number => typeof amount === "number" && Number.isFinite(amount) && amount >= 0 && amount <= 1_000_000_000;
  const costs = new Map<string, ProviderCost>();
  for (const [provider, raw] of entries) {
    const cost = (raw ?? {}) as Partial<ProviderCost>;
    if (provider === "" || provider.length > 100 || !valid(cost.monthlyIdr) || !valid(cost.perMillionIdr)) return `invalid price for ${provider.slice(0, 100)}`;
    costs.set(provider, { monthlyIdr: cost.monthlyIdr, perMillionIdr: cost.perMillionIdr });
  }
  return costs;
}

async function providerCosts(deps: BotDeps): Promise<ReadonlyMap<string, ProviderCost>> {
  const raw = await deps.store.getSetting("provider_costs");
  if (raw === null) return new Map();
  const parsed = parseProviderCosts(JSON.parse(raw));
  if (typeof parsed === "string") throw new Error(`stored provider costs are invalid: ${parsed}`);
  return parsed;
}

const KIND_ORDER: Readonly<Record<ProfitRow["kind"], number>> = { package: 0, trial: 1, internal: 2, unused: 3 };

/**
 * Revenue minus upstream cost per package. A provider's fixed fee is shared out by the weighted
 * tokens each package used there; an unused provider's fee stays on its own line.
 *
 * @param deps Bot dependencies.
 * @param days Window, at most 30 (telemetry keeps 30 days).
 * @returns The report.
 */
export async function profitReport(deps: BotDeps, days: number): Promise<ProfitReport> {
  const from = new Date(Date.now() - days * 86_400_000).toISOString();
  const weight = deps.abuse?.policy().cachedWeight ?? DEFAULT_ABUSE_POLICY.cachedWeight;
  const [costs, sales, owners, seen] = await Promise.all([providerCosts(deps), deps.shop.revenueByPackage(days), deps.shop.packageOfKeys(), deps.telemetry.getBreakdown({ from }, "provider")]);
  // Requests refused before routing are recorded without tokens and cost nothing.
  const used = new Set(seen.rows.filter((row) => row.input + row.output > 0).map((row) => row.name));
  type Draft = { name: string; kind: ProfitRow["kind"]; orders: number; revenueIdr: number; weightedTokens: number; costIdr: number };
  const rows = new Map<string, Draft>();
  const rowOf = (kind: ProfitRow["kind"], name: string): Draft => {
    const id = `${kind}:${name}`;
    const row = rows.get(id) ?? { name, kind, orders: 0, revenueIdr: 0, weightedTokens: 0, costIdr: 0 };
    rows.set(id, row);
    return row;
  };
  for (const sale of sales) {
    const row = rowOf("package", sale.name);
    row.orders = sale.orders;
    row.revenueIdr = sale.revenue;
  }
  const providers: Array<ProfitReport["providers"][number]> = [];
  for (const provider of new Set([...used, ...costs.keys()])) {
    const breakdown = used.has(provider) ? (await deps.telemetry.getBreakdown({ from, provider }, "api_key")).rows : [];
    const shares = breakdown.map((row) => ({ key: row.name, amount: weightedTokens({ inputTokens: row.input, outputTokens: row.output, cachedTokens: row.cached }, weight) }));
    const total = shares.reduce((sum, share) => sum + share.amount, 0);
    const cost = costs.get(provider) ?? null;
    const fixed = cost === null ? 0 : (cost.monthlyIdr * days) / 30;
    for (const share of shares) {
      if (share.amount === 0) continue;
      const owner = owners.get(share.key);
      const row = owner === undefined ? rowOf("internal", "Admin & other keys") : owner.trial ? rowOf("trial", "Free trial") : rowOf("package", owner.name);
      row.weightedTokens += share.amount;
      if (cost !== null) row.costIdr += fixed * (share.amount / total) + (share.amount / 1_000_000) * cost.perMillionIdr;
    }
    if (total === 0 && fixed > 0) rowOf("unused", "Unused providers").costIdr += fixed;
    providers.push({ provider, weightedTokens: total, costIdr: cost === null ? 0 : Math.round(fixed + (total / 1_000_000) * cost.perMillionIdr), cost });
  }
  const list = [...rows.values()]
    .map((row): ProfitRow => ({ ...row, costIdr: Math.round(row.costIdr), profitIdr: row.revenueIdr - Math.round(row.costIdr) }))
    .sort((left, right) => KIND_ORDER[left.kind] - KIND_ORDER[right.kind] || right.revenueIdr - left.revenueIdr || right.costIdr - left.costIdr);
  const revenueIdr = list.reduce((sum, row) => sum + row.revenueIdr, 0);
  const costIdr = list.reduce((sum, row) => sum + row.costIdr, 0);
  return {
    days,
    rows: list,
    providers: providers.sort((left, right) => right.weightedTokens - left.weightedTokens),
    revenueIdr,
    costIdr,
    profitIdr: revenueIdr - costIdr,
    unpriced: providers.filter((row) => row.cost === null && row.weightedTokens > 0).map((row) => row.provider),
  };
}
