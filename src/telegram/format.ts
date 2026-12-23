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
 * NewsEmoji sets the style; the other packs only fill what it lacks. Avoid black artwork and brand
 * logos: they vanish on dark themes or point at another product.
 *
 * Each value is raw HTML from {@link ce} and degrades to a plain emoji for
 * non-Premium buyers. Use in message bodies and captions, not in button text.
 */
export const E = {
  // Navigation & structure
  wave: ce("4976558436708778794", "👋"),
  home: ce("5416041192905265756", "🏠"),
  back: ce("5222391476989731666", "⬅"),
  up: ce("5449683594425410231", "🔼"),
  down: ce("5447183459602669338", "🔽"),
  pin: ce("5397782960512444700", "📌"),
  tag: ce("5222444124698853913", "🔖"),
  link: ce("5271604874419647061", "🔗"),
  info: ce("5334544901428229844", "ℹ"),
  // Store & money
  buy: ce("5406683434124859552", "🛍"),
  order: ce("5282843764451195532", "📝"),
  promo: ce("5215668908278686541", "🎁"),
  help: ce("5443038326535759644", "💬"),
  card: ce("5213403875670765022", "💳"),
  pay: ce("5213403875670765022", "💳"),
  money: ce("5409048419211682843", "💰"),
  cash: ce("5402186569006210455", "💵"),
  // Product & infra
  key: ce("5017108172138087141", "🔐"),
  lock: ce("5296369303661067030", "🔒"),
  brain: ce("5053076169600009433", "🧠"),
  model: ce("5053076169600009433", "🧠"),
  guide: ce("5452069934089641166", "💻"),
  globe: ce("5447410659077661506", "🌐"),
  web: ce("5447410659077661506", "🌐"),
  robot: ce("5325547803936572038", "🤖"),
  shield: ce("5251203410396458957", "🛡"),
  infinity: ce("5927241068197187139", "♾"),
  bolt: ce("5456140674028019486", "⚡"),
  // Status & feedback
  ok: ce("5206607081334906820", "✅"),
  check2: ce("5152618775488496211", "☑"),
  reject: ce("5210952531676504517", "❌"),
  cancel: ce("5240241223632954241", "🚫"),
  warn: ce("5447644880824181073", "⚠"),
  waiting: ce("5386367538735104399", "⏳"),
  hourglass: ce("5386367538735104399", "⏳"),
  clock: ce("5017179932451668652", "⏰"),
  calendar: ce("5413879192267805083", "📅"),
  bell: ce("5458603043203327669", "🔔"),
  // Flair
  spark: ce("4999015678238262018", "✨"),
  sparkles2: ce("5325547803936572038", "💫"),
  star: ce("5438496463044752972", "🌟"),
  crown: ce("5156877291397055163", "👑"),
  fire: ce("5424972470023104089", "🔥"),
  hot: ce("5424972470023104089", "🔥"),
  rocket: ce("5217880283860194582", "🚀"),
  gem: ce("5427168083074628963", "💎"),
  party: ce("5461151367559141950", "🎉"),
  confetti: ce("5064672027248427816", "🎆"),
  trophy: ce("6330198134018279666", "🏆"),
  medal: ce("5440539497383087970", "🥇"),
  heart: ce("4996980495100150380", "❤"),
  idea: ce("5422439311196834318", "💡"),
  new: ce("5382357040008021292", "🆕"),
  free: ce("5406756500108501710", "🆓"),
  // Analytics & admin
  stats: ce("5231200819986047254", "📊"),
  chartUp: ce("5244837092042750681", "📈"),
  traffic: ce("5244837092042750681", "📈"),
  chartDn: ce("5246762912428603768", "📉"),
  users: ce("5017088445353296841", "👨‍💻"),
  broadcast: ce("5424818078833715060", "📣"),
  gear: ce("5341715473882955310", "⚙"),
  // Dots, medals and alerts
  green: ce("5416081784641168838", "🟢"),
  red: ce("5411225014148014586", "🔴"),
  yellow: ce("5021712394259268143", "🟡"),
  silver: ce("5447203607294265305", "🥈"),
  bronze: ce("5453902265922376865", "🥉"),
  siren: ce("5395695537687123235", "🚨"),
  stop: ce("5260293700088511294", "⛔"),
  add: ce("5397916757333654639", "➕"),
  ticket: ce("5229064374403998351", "🎟"),
  // Actions
  search: ce("5231012545799666522", "🔎"),
  review: ce("5231012545799666522", "🔎"),
  refresh: ce("5017470156276761427", "🔄"),
  renew: ce("5017470156276761427", "🔄"),
  trash: ce("5445267414562389170", "🗑"),
  edit: ce("5395444784611480792", "✏️"),
  pause: ce("5359543311897998264", "⏸"),
  play: ce("5215194898508031379", "▶"),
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
