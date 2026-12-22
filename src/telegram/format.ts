import { t } from "./i18n.js";

/**
 * Escapes text for Telegram HTML parse mode.
 *
 * @param value Untrusted text.
 * @returns Text safe to embed in an HTML message.
 */
export function esc(value: unknown): string {
  return String(value ?? "").replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll(">", "&gt;");
}

/**
 * Formats an amount as Indonesian rupiah.
 *
 * @param value Amount in rupiah.
 * @returns For example "Rp13.500".
 */
export function idr(value: number): string {
  const rounded = Math.round(value);
  return `${rounded < 0 ? "-" : ""}Rp${Math.abs(rounded).toLocaleString("id-ID")}`;
}

/**
 * Formats a token count compactly.
 *
 * @param value Token count.
 * @returns For example "300M" or "1,5B".
 */
export function tokens(value: number): string {
  const compact = (n: number, unit: string): string => `${Number(n.toFixed(1)).toLocaleString("id-ID")}${unit}`;
  if (value >= 1_000_000_000) return compact(value / 1_000_000_000, "B");
  if (value >= 1_000_000) return compact(value / 1_000_000, "M");
  if (value >= 1_000) return compact(value / 1_000, "K");
  return String(Math.round(value));
}

/**
 * Parses an admin-entered rupiah amount, allowing separators.
 *
 * @param input For example "13500" or "13.500".
 * @returns The amount, or null when invalid.
 */
export function parseIdr(input: string): number | null {
  const digits = input.replace(/^rp/i, "").replace(/[.,\s]/g, "");
  if (!/^\d+$/.test(digits)) return null;
  const value = Number(digits);
  return Number.isSafeInteger(value) && value <= 2_000_000_000 ? value : null;
}

/**
 * Formats a timestamp in Western Indonesia Time.
 *
 * @param value ISO string or Date.
 * @returns For example "14 Nov 2026, 09.30 WIB".
 */
export function dateTime(value: string | Date | null): string {
  if (value === null) return "-";
  const date = value instanceof Date ? value : new Date(value);
  if (Number.isNaN(date.getTime())) return "-";
  return `${date.toLocaleString(t("id-ID", "en-GB"), { timeZone: "Asia/Jakarta", day: "numeric", month: "short", year: "numeric", hour: "2-digit", minute: "2-digit" })} WIB`;
}

/**
 * Draws a ten-segment progress bar.
 *
 * @param ratio Progress from 0 to 1.
 * @returns For example "███████░░░".
 */
export function bar(ratio: number): string {
  const filled = Math.round(Math.min(1, Math.max(0, ratio)) * 10);
  return `${"█".repeat(filled)}${"░".repeat(10 - filled)}`;
}

/**
 * Counts whole days until a moment, rounded up.
 *
 * @param iso ISO timestamp.
 * @returns Days left, never below zero.
 */
export function daysLeft(iso: string): number {
  return Math.max(0, Math.ceil((Date.parse(iso) - Date.now()) / 86_400_000));
}

/**
 * Applies a percent discount.
 *
 * @param price Original price.
 * @param percent Discount percent, 1-100.
 * @returns The discount and the amount left to pay.
 */
export function applyDiscount(price: number, percent: number): { readonly discount: number; readonly amount: number } {
  const discount = Math.floor((price * percent) / 100);
  return { discount, amount: price - discount };
}

/** A light divider for separating sections inside a message body. */
/**
 * Drops breakdown rows without a model name: requests rejected before a model was
 * chosen (bad key, limits) are not usage of any model and would rank as a blank row.
 *
 * @param rows Breakdown rows by model.
 * @returns Rows that name a model.
 */
export function namedModels<T extends { readonly name: string | null }>(rows: readonly T[]): T[] {
  return rows.filter((row) => typeof row.name === "string" && row.name.trim() !== "");
}

export const DIV = "━━━━━━━━━━━━━━━";

/**
 * Formats a price-per-day hint.
 *
 * @param price Package price in rupiah.
 * @param days Active days.
 * @returns For example "≈Rp3.571/hari", or "" when days is not positive.
 */
export function perDay(price: number, days: number): string {
  return days > 0 ? `≈${idr(Math.round(price / days))}${t("/hari", "/day")}` : "";
}

/**
 * Wraps one base emoji as a premium custom emoji.
 *
 * Only Telegram Premium viewers see the animated custom emoji; everyone else
 * sees the plain `base` emoji, so messages stay correct without Premium. Custom
 * emoji render only in message text and captions, never inside button labels.
 *
 * @param id Custom emoji id from the owner's emoji packs.
 * @param base Exactly one fallback emoji to show when the custom one is unavailable.
 * @returns An HTML `<tg-emoji>` entity; must be placed as raw HTML, never through `esc`.
 */
export function ce(id: string, base: string): string {
  return `<tg-emoji emoji-id="${id}">${base}</tg-emoji>`;
}

/**
 * Premium custom emoji for each store feature, sourced from the owner's packs.
 *
 * Each value is raw HTML from {@link ce} and degrades to a plain emoji for
 * non-Premium buyers. Use in message bodies and captions, not in button text.
 */
export const E = {
  // Navigation & structure
  wave: ce("4963072209334567688", "👋"),
  home: ce("5416041192905265756", "🏠"),
  back: ce("5213358684024877471", "⬅"),
  up: ce("5449683594425410231", "🔼"),
  down: ce("5447183459602669338", "🔽"),
  pin: ce("6330293160169703839", "📌"),
  tag: ce("5222444124698853913", "🔖"),
  link: ce("5215391376081954505", "🔗"),
  info: ce("5334544901428229844", "ℹ"),
  // Store & money
  buy: ce("5213348870024605308", "🛍"),
  order: ce("5215672443036772796", "📝"),
  promo: ce("5215440433198413312", "🎁"),
  help: ce("5213307977640979750", "💬"),
  card: ce("5213403875670765022", "💳"),
  pay: ce("5213403875670765022", "💳"),
  money: ce("5213094908608392768", "💰"),
  cash: ce("5215239948420003628", "💵"),
  // Product & infra
  key: ce("5897604269141398480", "🔐"),
  lock: ce("5296369303661067030", "🔒"),
  brain: ce("5895617412975299964", "🧠"),
  model: ce("5895617412975299964", "🧠"),
  guide: ce("5971818172985117571", "💻"),
  globe: ce("5895735846698487922", "🌐"),
  web: ce("5895735846698487922", "🌐"),
  robot: ce("5064851690025387277", "🤖"),
  shield: ce("5895483165182529286", "🛡"),
  infinity: ce("5212980778442435830", "♾"),
  bolt: ce("5220195537520711716", "⚡"),
  // Status & feedback
  ok: ce("6332350629893114178", "✅"),
  check2: ce("5852669823074439348", "☑"),
  reject: ce("6330117594791545498", "❌"),
  cancel: ce("5240241223632954241", "🚫"),
  warn: ce("5447644880824181073", "⚠"),
  waiting: ce("5215327832040811010", "⏳"),
  hourglass: ce("5215327832040811010", "⏳"),
  clock: ce("5213349767672769194", "⏰"),
  calendar: ce("5927151848841547704", "📅"),
  bell: ce("6330040268200347428", "🔔"),
  // Flair
  spark: ce("4999015678238262018", "✨"),
  sparkles2: ce("5220087815445959708", "💫"),
  star: ce("5064709487953183440", "🌟"),
  crown: ce("5156877291397055163", "👑"),
  fire: ce("5220166546491459639", "🔥"),
  hot: ce("5273862133136766169", "🔥"),
  rocket: ce("5276424673834317384", "🚀"),
  gem: ce("4999002445444023072", "💎"),
  party: ce("4996755833950831347", "🎉"),
  confetti: ce("5064672027248427816", "🎆"),
  trophy: ce("6330198134018279666", "🏆"),
  medal: ce("5440539497383087970", "🥇"),
  heart: ce("4996980495100150380", "❤"),
  idea: ce("5193127592764394874", "💡"),
  new: ce("5213394688735717942", "🆕"),
  free: ce("5406756500108501710", "🆓"),
  // Analytics & admin
  stats: ce("5231200819986047254", "📊"),
  chartUp: ce("5244837092042750681", "📈"),
  traffic: ce("5244837092042750681", "📈"),
  chartDn: ce("5246762912428603768", "📉"),
  users: ce("5897785405092138893", "👨‍💻"),
  broadcast: ce("5215668805199473901", "📣"),
  gear: ce("5213470220030585409", "⚙"),
  // Actions
  search: ce("5895476993314524652", "🔎"),
  review: ce("5895476993314524652", "🔎"),
  refresh: ce("5017470156276761427", "🔄"),
  renew: ce("5017470156276761427", "🔄"),
  trash: ce("5019500511871632068", "🗑"),
  edit: ce("5395444784611480792", "✏️"),
  pause: ce("5359543311897998264", "⏸"),
  play: ce("6330239206790531046", "▶"),
  eyes: ce("5210956306952758910", "👀"),
  reveal: ce("5210956306952758910", "👀"),
} as const;

/**
 * One line describing a key's per-request cap and model list, or null when neither is set.
 *
 * @param maxInputTokens Cap, or null/0 for none.
 * @param models Allowed model names, or null/empty for all.
 * @returns HTML text, or null.
 */
export function requestLimitsLine(maxInputTokens: number | null, models: readonly string[] | null): string | null {
  const parts: string[] = [];
  if (maxInputTokens !== null && maxInputTokens > 0) parts.push(t(`📥 Maks <b>${tokens(maxInputTokens)}</b> token input per request`, `📥 Max <b>${tokens(maxInputTokens)}</b> input tokens per request`));
  if (models !== null && models.length > 0) parts.push(`🧠 Model: ${models.map((model) => `<code>${esc(model)}</code>`).join(", ")}`);
  return parts.length === 0 ? null : parts.join("\n");
}
