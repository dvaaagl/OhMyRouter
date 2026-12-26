import type { InlineButton, Keyboard } from "./client.js";
import { adminIds, isPublicUrl, notifyAdmins, send, sendPhotoScreen, show, showRich, toast, trackScreen, type BotDeps, type Target } from "./context.js";
import { L, langOf, t } from "./i18n.js";
import { fallbackRows, richSections, type RichButton, type RichSection } from "./rich.js";
import { applyDiscount, bar, dateTime, daysLeft, DIV, E, esc, idr, namedModels, perDay, requestLimitsLine, tokens } from "./format.js";
import { fulfilOrder, keyDeliveryButtons, keyDeliveryText } from "./orders.js";
import { renderOnce, startAutoRefresh, stopLive, type Frame } from "./live.js";
import type { BotUser, OwnedKey, PromoRejection, StoreOrder, StorePackage } from "./store.js";
import { buyerSuspendBlock, buyerUnban } from "./abuse.js";
import { showModelStatus } from "./model-status.js";
import { showBuyerUsage } from "./usage-live.js";
import { handleGrowthBuyerCallback, submitTicket } from "./buyer-growth.js";
import { trialOffer } from "./growth.js";
import { timeLeft } from "./reports.js";
import { saweriaPageUrl } from "./saweria.js";
import { brandQrisPng } from "./qris-frame.js";
import { refuseWhenClosed } from "./shop-open.js";
import { handleResellerCallback, handleSubKeyName, showSubKey } from "./reseller.js";
import { keyIpTracker, SELF_UNBIND_DAILY } from "../runtime/key-ips.js";

const home = (): InlineButton => ({ text: t("🏠 Menu utama", "🏠 Main menu"), callback_data: "m:home" });
const keysButton = (): InlineButton => ({ text: t("🔑 Key saya", "🔑 My keys"), callback_data: "k:list" });
const ordersButton = (): InlineButton => ({ text: t("🧾 Pesanan saya", "🧾 My orders"), callback_data: "o:list" });
const backTo = (data: string): InlineButton => ({ text: t("⬅️ Kembali", "⬅️ Back"), callback_data: data });
const MODELS_PER_PAGE = 8;

function promoError(reason: PromoRejection): string {
  switch (reason) {
    case "not_found": return t("Kode promo tidak ditemukan.", "Promo code not found.");
    case "inactive": return t("Kode promo sedang tidak aktif.", "This promo code is not active.");
    case "expired": return t("Kode promo sudah berakhir.", "This promo code has expired.");
    case "used_up": return t("Kuota kode promo sudah habis.", "This promo code is used up.");
    case "already_used": return t("Kamu sudah pernah memakai kode promo ini.", "You have already used this promo code.");
    case "wrong_plan": return t("Kode promo ini tidak berlaku untuk paket ini. Cek paket yang bisa dipakai di menu Promo.", "This promo code does not work on this plan. See which plans it covers in the Promo menu.");
  }
}

/** An order's status with its icon, in the current language. */
export function orderStatus(status: StoreOrder["status"]): string {
  switch (status) {
    case "awaiting_payment": return t("⏳ Menunggu pembayaran", "⏳ Waiting for payment");
    case "awaiting_review": return t("🔎 Bukti sedang dicek", "🔎 Proof under review");
    case "fulfilling": return t("⚙️ Sedang diproses", "⚙️ Processing");
    case "paid": return t("✅ Lunas", "✅ Paid");
    case "rejected": return t("❌ Ditolak", "❌ Rejected");
    case "cancelled": return t("🚫 Dibatalkan", "🚫 Cancelled");
    case "expired": return t("⌛ Kedaluwarsa", "⌛ Expired");
  }
}

const running = (key: OwnedKey): boolean => key.expiredAt === null && Date.parse(key.expiresAt) > Date.now();

function keyStatus(key: OwnedKey): string {
  if (!running(key)) return t("⌛ Berakhir", "⌛ Ended");
  if (key.suspended) return t("🚫 Ditangguhkan", "🚫 Suspended");
  return key.active ? t("🟢 Aktif", "🟢 Active") : t("⏸ Dijeda", "⏸ Paused");
}

/**
 * Shows the buyer home: a personal summary with the next useful action first.
 *
 * @param deps Bot dependencies.
 * @param target Where to show it.
 * @param user Current user.
 * @param admin Whether to include the admin entry.
 * @returns Resolves once shown.
 */
export async function showHome(deps: BotDeps, target: Target, user: BotUser, admin: boolean): Promise<void> {
  const lang = langOf(user);
  const [welcome, keys, open, models, packages, trial, bannerSetting] = await Promise.all([
    deps.store.getSetting("welcome_text"),
    deps.store.keysOf(user.telegramId),
    deps.store.openOrderOf(user.telegramId),
    Promise.resolve(deps.catalog.list()),
    deps.store.listPackages(),
    trialOffer(deps, user.telegramId),
    deps.store.getSetting("welcome_banner"),
  ]);
  const live = keys.filter(running);
  const nearest = [...live].sort((left, right) => Date.parse(left.expiresAt) - Date.parse(right.expiresAt))[0];
  const providerCount = new Set(models.map((model) => model.provider)).size;
  const tagline = (welcome ?? "").trim();
  const showTagline = lang === "id" && tagline !== "" && !/^welcome bro/i.test(tagline);
  const canTry = typeof trial !== "string";
  const name = esc(user.firstName || L(lang, "kak", "there"));
  const resellerPlans = packages.filter((pkg) => pkg.resellerSlots !== null);
  const resellerKeys = keys.filter((key) => key.resellerSlots !== null);
  const cheapest = [...packages].filter((pkg) => pkg.active && pkg.priceIdr > 0 && pkg.resellerSlots === null).sort((left, right) => left.priceIdr - right.priceIdr)[0];
  const price = cheapest === undefined ? "" : lang === "en" ? `Rp${cheapest.priceIdr.toLocaleString("en-US")}` : idr(cheapest.priceIdr);
  const from = cheapest === undefined ? "" : `${E.fire} ${L(lang, "Mulai", "From")} <b>${price}</b>${cheapest.activeDays === 1 ? L(lang, "/hari", "/day") : L(lang, ` untuk ${cheapest.activeDays} hari`, ` for ${cheapest.activeDays} days`)}`;
  const account = [
    ...(live.length === 0 ? [] : [`${E.key} <b>${live.length}</b> ${L(lang, "key aktif", live.length === 1 ? "active key" : "active keys")}${nearest === undefined ? "" : ` · ${L(lang, "habis", "ends in")} <b>${timeLeft(nearest.expiresAt)}</b>${L(lang, " lagi", "")}`}`]),
    ...(open === null ? [] : [`${E.order} ${L(lang, "Pesanan", "Order")} <code>${esc(open.id)}</code> · ${orderStatus(open.status)}`]),
  ];
  const pitch = [
    `${E.infinity} <b>Unlimited</b> - ${L(lang, "pakai sepuasnya sampai masa aktif habis", "use it freely until your plan ends")}`,
    `${E.rocket} ${L(lang, "Cukup ganti base URL + key, kodemu langsung jalan", "Swap the base URL + key and your code just runs")}`,
    `${E.bolt} ${L(lang, "Kompatibel", "Works with")} <b>OpenAI</b> &amp; <b>Anthropic</b>`,
    `${E.card} ${L(lang, "Bayar QRIS, key dikirim ke chat ini", "Pay with QRIS, your key arrives in this chat")}`,
  ];
  const sections: RichSection[] = [
    {
      title: `${E.key} ${L(lang, "Akun & API Key", "Account & API keys")}`,
      text: live.length === 0 ? L(lang, "Belum ada key aktif. Beli paket atau coba gratis dulu.", "No active key yet. Buy a plan or try it free first.") : L(lang, "Kelola key, pantau sesi, IP dan pemakaian token.", "Manage keys, watch sessions, IPs and token usage."),
      buttons: [
        { text: "🔑 " + L(lang, "Key saya", "My keys"), icon: E.key, data: "k:list", style: "primary" },
        { text: "📊 " + L(lang, "Pemakaian", "Usage"), icon: E.stats, data: "u:live", style: "primary" },
      ],
    },
    {
      title: `${E.buy} ${L(lang, "Paket", "Plans")}`,
      text: `${from === "" ? "" : `${from} · `}${L(lang, "aktif instan setelah bayar.", "active right after payment.")}`,
      buttons: [
        ...(open === null ? [] : [{ text: "➡️ " + L(lang, "Lanjutkan pesanan", "Continue order"), icon: E.order, data: `o:show:${open.id}`, style: "primary" as const }]),
        { text: "🛒 " + L(lang, "Beli paket", "Buy a plan"), icon: E.buy, data: "m:buy", style: "success" },
        ...(canTry ? [{ text: `🆓 ${L(lang, "Coba gratis", "Free trial")} ${trial.hours}${L(lang, " jam", "h")}`, icon: E.free, data: "f:home", style: "success" as const }] : []),
      ],
    },
    {
      title: `${E.brain} ${L(lang, "Model", "Models")}`,
      text: L(lang, `<b>${models.length}</b> model dari <b>${providerCount}</b> provider, status realtime.`, `<b>${models.length}</b> models from <b>${providerCount}</b> providers, live status.`),
      buttons: [
        { text: "🧠 " + L(lang, "Daftar model", "Model list"), icon: E.brain, data: "s:models" },
        { text: "📈 Status", icon: E.chartUp, data: "s:status" },
      ],
    },
    ...(resellerPlans.length === 0 && resellerKeys.length === 0 ? [] : [{
      title: `🤝 ${L(lang, "Reseller", "Resellers")}`,
      text: resellerKeys.length > 0
        ? L(lang, "Buat dan kelola sub-key untuk pelangganmu.", "Make and manage sub-keys for your customers.")
        : L(lang, "Jual ulang resmi: sub-key per pelanggan, tanpa notice anti-reseller.", "Resell officially: a sub-key per customer, no anti-reseller notice."),
      buttons: [{ text: "🤝 " + (resellerKeys.length > 0 ? L(lang, "Panel reseller", "Reseller panel") : L(lang, "Jadi reseller", "Become a reseller")), icon: E.users, data: "rs:home", style: "primary" as const }],
    }]),
  ];
  const html = [
    `<h2>${E.crown} Oh My Router</h2>`,
    `<p>${E.wave} ${L(lang, "Halo", "Hi")}, <b>${name}</b>${showTagline ? ` - <i>${esc(tagline)}</i>` : ""}</p>`,
    account.length === 0 ? `<p>${E.spark} <b>${L(lang, "Satu API key, puluhan model AI.", "One API key, dozens of AI models.")}</b></p><ul>${pitch.map((line) => `<li>${line}</li>`).join("")}</ul>` : `<blockquote>${account.map((line) => `<p>${line}</p>`).join("")}</blockquote>`,
    richSections(sections),
  ].join("");
  // Classic layout for clients that refuse rich messages.
  const head = `${E.crown} <b>Oh My Router</b> · AI Gateway\n${E.wave} ${L(lang, "Halo", "Hi")}, <b>${name}</b>`;
  const fallback = account.length === 0
    ? `${head}\n\n<blockquote>${E.spark} <b>${L(lang, "Satu API key, puluhan model AI.", "One API key, dozens of AI models.")}</b>\n\n${pitch.join("\n")}</blockquote>${from === "" ? "" : `\n\n${from}`}`
    : `${head}\n\n<blockquote>${account.join("\n")}</blockquote>\n\n${offerLine(packages)}`;
  const keyboard: InlineButton[][] = [
    [{ text: "🎁 Promo", callback_data: "p:list" }, { text: "👥 " + L(lang, "Undang teman", "Invite friends"), callback_data: "r:home" }],
    [{ text: "🧾 " + L(lang, "Pesanan", "Orders"), callback_data: "o:list" }, { text: "📖 " + L(lang, "Panduan", "Guide"), callback_data: "g:guide" }, { text: "🆘 " + L(lang, "Bantuan", "Help"), callback_data: "h:help", style: "danger" }],
    [...(isPublicUrl(deps.config.publicOrigin) ? [{ text: "🌐 Website", url: deps.config.publicOrigin }] : []), { text: lang === "en" ? "🇬🇧 Language" : "🇮🇩 Bahasa", callback_data: "l:pick" }],
    ...(admin ? [[{ text: "🛠 " + L(lang, "Panel penjual", "Seller panel"), callback_data: "a:home", style: "primary" as const }]] : []),
  ];
  const banner = parseBanner(bannerSetting);
  // A GIF or video banner cannot sit inside a rich message: send it as a card with a caption.
  if (banner !== null && banner.kind !== "photo" && visibleLength(fallback) <= 1024) {
    try {
      const sent = await deps.client.call<{ message_id?: number } | null>(banner.kind === "animation" ? "sendAnimation" : "sendVideo", { chat_id: target.chatId, [banner.kind]: banner.fileId, caption: fallback, parse_mode: "HTML", reply_markup: { inline_keyboard: [...fallbackRows(sections), ...keyboard] } });
      await trackScreen(deps, target, sent?.message_id ?? null);
      return;
    } catch {
      // A deleted file id must not break the menu; fall through to the rich menu.
    }
  }
  await showRich(deps, target, { html, fallback, fallbackKeyboard: fallbackRows(sections), bannerPhoto: banner?.kind === "photo" ? banner.fileId : null }, keyboard);
}

/**
 * Asks which language the bot should speak; shown on a buyer's first /start and from the menu.
 *
 * @param deps Bot dependencies.
 * @param target Where to show it.
 * @param next Deep-link argument to resume after picking, if any.
 * @returns Resolves once shown.
 */
export async function showLanguagePicker(deps: BotDeps, target: Target, next = ""): Promise<void> {
  const suffix = next === "" ? "" : `:${next}`.slice(0, 50);
  const buttons: RichButton[] = [
    { text: "🇮🇩 Bahasa Indonesia", data: `l:id${suffix}`, style: "primary" },
    { text: "🇬🇧 English", data: `l:en${suffix}`, style: "primary" },
  ];
  await showRich(deps, target, {
    html: `<h2>${E.globe} Pilih bahasa · Choose language</h2><p>Bot akan memakai bahasa ini. Bisa diganti kapan saja lewat /bahasa.</p><p><i>The bot will use this language. Change it anytime with /bahasa.</i></p>${richSections([{ title: `${E.spark} Oh My Router`, buttons }])}`,
    fallback: `${E.globe} <b>Pilih bahasa · Choose language</b>\n\nBot akan memakai bahasa ini. Bisa diganti kapan saja lewat /bahasa.\n<i>The bot will use this language. Change it anytime with /bahasa.</i>`,
    fallbackKeyboard: fallbackRows([{ title: "", buttons }]),
  }, []);
}

/** Reads the stored banner setting, `kind:fileId`. */
export function parseBanner(value: string | null): { kind: "photo" | "animation" | "video"; fileId: string } | null {
  const match = /^(photo|animation|video):(.+)$/.exec(value ?? "");
  return match === null ? null : { kind: match[1] as "photo" | "animation" | "video", fileId: match[2] ?? "" };
}

/** Characters Telegram counts toward a caption: the text without HTML tags or entities. */
function visibleLength(html: string): number {
  return html.replace(/<[^>]+>/g, "").replace(/&[a-z]+;/g, "_").length;
}

/** What kinds of package are on sale, in one line. */
function offerLine(packages: readonly StorePackage[]): string {
  const hasToken = packages.some((pkg) => pkg.kind === "token");
  const hasUnlimited = packages.some((pkg) => pkg.kind !== "token");
  if (hasToken && hasUnlimited) return t(`${E.infinity} Paket <b>unlimited</b> atau 🎟 <b>per token</b> - pilih sesuai kebutuhan`, `${E.infinity} <b>Unlimited</b> or 🎟 <b>per-token</b> plans - pick what fits`);
  if (hasToken) return t("🎟 Paket <b>per token</b> - bayar sesuai saldo, isi ulang kapan saja", "🎟 <b>Per-token</b> plans - pay for a balance, top up anytime");
  return t(`${E.infinity} Paket <b>unlimited</b> - bebas pakai sampai masa aktif habis`, `${E.infinity} <b>Unlimited</b> plans - use freely until your plan ends`);
}

/** The billing line of a package card. */
function packageTerms(pkg: StorePackage): string {
  if (pkg.resellerSlots !== null) return t(`🤝 <b>${pkg.resellerSlots} sub-key</b> untuk pelangganmu · unlimited · tanpa notice anti-reseller`, `🤝 <b>${pkg.resellerSlots} sub-keys</b> for your customers · unlimited · no anti-reseller notice`);
  if (pkg.kind === "token" && pkg.tokenQuota !== null) return t(`🎟 Saldo <b>${tokens(pkg.tokenQuota)} token</b>, sisa terbawa saat isi ulang`, `🎟 <b>${tokens(pkg.tokenQuota)} tokens</b>, leftovers carry over on top-up`);
  return `${E.infinity} <b>${t("Token unlimited", "Unlimited tokens")}</b>${pkg.fairUseDailyTokens === null ? "" : ` (fair use ${tokens(pkg.fairUseDailyTokens)} ${t("token/hari", "tokens/day")})`}`;
}

/** A short "best for" hint derived from a package's terms. */
function packageTagline(pkg: StorePackage): string {
  if (pkg.resellerSlots !== null) return t("Untuk reseller: jual akses ke pelangganmu sendiri", "For resellers: sell access to your own customers");
  if (pkg.kind === "token") return t("Cocok kalau pemakaianmu tidak tentu - bayar sesuai yang dipakai", "For irregular use - pay for what you use");
  if (pkg.maxConcurrent >= 20) return t("Cocok untuk burst & banyak request sekaligus", "For bursts & many parallel requests");
  if (pkg.activeDays >= 14) return t("Cocok untuk pemakaian harian jangka panjang", "For daily, long-term use");
  return t("Cocok untuk coba-coba & proyek singkat", "For trying things out & short projects");
}

function packageLimits(pkg: StorePackage): string {
  return [
    `${pkg.maxConcurrent} ${t("paralel", "parallel")}`,
    ...(pkg.rateLimitRpm === null ? [] : [`${pkg.rateLimitRpm} ${t("request/menit", "requests/min")}`]),
    ...(pkg.maxIps === null ? [] : [`${t("maks", "max")} ${pkg.maxIps} IP`]),
  ].join(" · ");
}

function packageCard(pkg: StorePackage, detailed = false): string {
  const rate = pkg.kind === "token" ? "" : perDay(pkg.priceIdr, pkg.activeDays);
  const title = `${pkg.recommended ? E.crown : E.gem} <b>${esc(pkg.name)}</b> · <b>${idr(pkg.priceIdr)}</b>${pkg.recommended ? `  ${E.fire} <i>${t("paling laris", "best seller")}</i>` : ""}`;
  const extra = requestLimitsLine(pkg.maxInputTokens, pkg.models);
  const spec = `${packageTerms(pkg)}\n${E.calendar} ${pkg.kind === "token" ? t("Berlaku", "Valid") : t("Aktif", "Active")} <b>${pkg.activeDays} ${t("hari", pkg.activeDays === 1 ? "day" : "days")}</b>${rate === "" ? "" : ` · ${rate}`}\n${E.bolt} ${packageLimits(pkg)}${extra === null ? "" : `\n${extra}`}`;
  return `${title}\n${detailed ? `<i>${packageTagline(pkg)}</i>\n` : ""}<blockquote>${spec}</blockquote>`;
}

async function showPackages(deps: BotDeps, target: Target, renewKeyId: string | null, resellerOnly = false): Promise<void> {
  if (await refuseWhenClosed(deps, target)) return;
  // Reseller plans and ordinary plans never mix: a key renews within its own kind.
  const renewing = renewKeyId === null ? null : await deps.store.getKey(renewKeyId);
  const reseller = renewing === null ? resellerOnly : renewing.resellerSlots !== null;
  const packages = (await deps.store.listPackages()).filter((pkg) => (pkg.resellerSlots !== null) === reseller);
  if (packages.length === 0) return show(deps, target, `${E.buy} <b>${t("Paket", "Plans")}</b>\n\n${t("Belum ada paket yang dijual saat ini.", "No plans are on sale right now.")}`, [[home()]]);
  const heading = renewKeyId === null ? `${reseller ? "🤝" : E.buy} ${reseller ? t("Paket reseller", "Reseller plans") : t("Pilih paket", "Choose a plan")}` : `${E.renew} ${t("Perpanjang / isi ulang key", "Renew / top up a key")}`;
  const subtitle = reseller
    ? t("Satu paket = satu key reseller + jatah sub-key untuk pelangganmu. Sub-key maks 5 IP aktif, tanpa notice anti-reseller.", "One plan = one reseller key + sub-key slots for your customers. Each sub-key: up to 5 active IPs, no anti-reseller notice.")
    : renewKeyId === null
    ? t(`Bayar sekali lewat QRIS, key dikirim ke chat ini ${deps.gateway === null ? "setelah pembayaran dicek" : "begitu pembayaran masuk"}.`, `Pay once with QRIS; your key arrives in this chat ${deps.gateway === null ? "after the payment is checked" : "as soon as the payment lands"}.`)
    : t("Paket unlimited menambah masa aktif. Paket per token menambah saldo (sisa saldo tetap terbawa) dan masa aktif.", "Unlimited plans extend the active period. Per-token plans add balance (leftovers carry over) and time.");
  const sections: RichSection[] = packages.map((pkg) => {
    const rate = pkg.kind === "token" ? "" : perDay(pkg.priceIdr, pkg.activeDays);
    const extra = requestLimitsLine(pkg.maxInputTokens, pkg.models);
    return {
      title: `${pkg.recommended ? E.crown : E.gem} ${esc(pkg.name)} · ${idr(pkg.priceIdr)}${pkg.recommended ? ` ${E.fire}` : ""}`,
      text: `<i>${packageTagline(pkg)}</i>`,
      bullets: [
        packageTerms(pkg),
        `${E.calendar} ${pkg.kind === "token" ? t("Berlaku", "Valid") : t("Aktif", "Active")} <b>${pkg.activeDays} ${t("hari", pkg.activeDays === 1 ? "day" : "days")}</b>${rate === "" ? "" : ` · ${rate}`}`,
        `${E.bolt} ${packageLimits(pkg)}`,
        ...(extra === null ? [] : [extra.replace(/\n/g, " · ")]),
      ],
      buttons: [{
        text: `${pkg.recommended ? "⭐ " : "🛒 "}${t("Pilih", "Choose")} ${pkg.name}`,
        icon: pkg.recommended ? E.star : E.buy,
        data: renewKeyId === null ? `b:pkg:${pkg.id}` : `b:pkg:${pkg.id}:${renewKeyId}`,
        style: pkg.recommended ? "success" : "primary",
      }],
    };
  });
  await showRich(deps, target, {
    html: `<h2>${heading}</h2><p>${subtitle}</p>${richSections(sections)}`,
    fallback: `${heading.replace(/^(\S+) (.*)$/, "$1 <b>$2</b>")}\n<i>${subtitle}</i>\n\n${packages.map((pkg) => packageCard(pkg)).join("\n")}`,
    fallbackKeyboard: fallbackRows(sections),
  }, [[renewKeyId === null ? (reseller ? backTo("rs:home") : home()) : backTo(`k:show:${renewKeyId}`)]]);
}

async function showPackage(deps: BotDeps, target: Target, pkgId: string, renewKeyId: string | null, promoCode: string | null, telegramId: number): Promise<void> {
  if (await refuseWhenClosed(deps, target)) return;
  const pkg = await deps.store.getPackage(pkgId);
  if (pkg === null || !pkg.active) return show(deps, target, t("Paket ini sudah tidak tersedia.", "This plan is no longer available."), [[{ text: t("🛒 Lihat paket", "🛒 See plans"), callback_data: "m:buy" }]]);
  const self = `b:pkg:${pkgId}${renewKeyId === null ? "" : `:${renewKeyId}`}`;
  const note = (await deps.store.getSetting(`pkg_note:${pkgId}`))?.trim() ?? "";
  const modelCount = (await deps.catalog.list()).length;
  let priceLine = `${E.money} Total: <b>${idr(pkg.priceIdr)}</b>`;
  let free = false;
  if (promoCode !== null) {
    const promo = await deps.store.checkPromo(promoCode, telegramId, pkg.id);
    if (typeof promo === "string") return show(deps, target, `${E.reject} ${promoError(promo)}`, [[backTo(self)]]);
    const { discount, amount } = applyDiscount(pkg.priceIdr, promo.percent);
    free = amount === 0;
    priceLine = `${t("Harga", "Price")}: <s>${idr(pkg.priceIdr)}</s>\n${E.promo} Promo <code>${esc(promo.code)}</code>: −${idr(discount)}\n${E.money} Total: <b>${free ? t("GRATIS", "FREE") : idr(amount)}</b>`;
  }
  const perks =
    `<b>${E.spark} ${t("Yang kamu dapat", "What you get")}</b>\n` +
    `${E.ok} ${t("Akses", "Access to")} ${modelCount > 0 ? `<b>${modelCount}</b> ${t("model premium", "premium models")}` : t("<b>semua</b> model aktif", "<b>every</b> active model")} ${t("dengan <b>satu</b> API key", "with <b>one</b> API key")}\n` +
    `${E.ok} ${pkg.kind === "token" && pkg.tokenQuota !== null ? t(`Saldo <b>${tokens(pkg.tokenQuota)} token</b> (token cache dihitung jauh lebih murah)`, `<b>${tokens(pkg.tokenQuota)} tokens</b> (cached tokens cost far less)`) : t("<b>Unlimited</b> - bebas pakai sampai masa aktif habis", "<b>Unlimited</b> - use freely until your plan ends")}\n` +
    `${E.ok} ${t("Kompatibel", "Works with")} <b>OpenAI</b> &amp; <b>Anthropic</b> (Chat Completions, Responses, Messages)\n` +
    `${E.ok} ${deps.gateway === null ? t("Key dikirim ke chat ini setelah admin mengecek pembayaran", "Your key arrives in this chat after the admin checks the payment") : t("Key dikirim <b>otomatis &amp; instan</b> ke chat begitu pembayaran masuk", "Your key arrives <b>automatically &amp; instantly</b> once the payment lands")}\n` +
    `${E.ok} ${t("Jalan di Cursor, Cline, OpenCode, SDK resmi, dan tool lain", "Runs in Cursor, Cline, OpenCode, the official SDKs and other tools")}\n` +
    `${E.shield} ${t("Key bisa di-pause, diganti, atau diperpanjang kapan saja", "Pause, rotate or renew your key anytime")}`;
  const desc = note === "" ? "" : `\n\n<blockquote>${E.info} ${esc(note)}</blockquote>`;
  const trust = free
    ? `\n<i>${E.free} ${t("Gratis dari promo - key langsung dikirim begitu kamu klaim. Satu kode hanya bisa dipakai sekali per akun.", "Free with the promo - your key arrives as soon as you claim. Each account can use a code once.")}</i>`
    : `\n<i>${E.card} ${t("Bayar sekali lewat QRIS - tanpa langganan otomatis.", "Pay once with QRIS - no automatic subscription.")}</i>`;
  await show(deps, target, `${E.order} <b>${t("Ringkasan pesanan", "Order summary")}</b>\n\n${packageCard(pkg, true)}${desc}\n\n${perks}\n\n${DIV}\n${priceLine}${trust}`, [
    [{ text: free ? t("🎁 Klaim gratis", "🎁 Claim for free") : t("💳 Bayar dengan QRIS", "💳 Pay with QRIS"), callback_data: `b:pay:${pkg.id}:${promoCode ?? "-"}:${renewKeyId ?? "-"}`, style: "success" }],
    ...(promoCode === null ? [[{ text: t("🎟 Punya kode promo?", "🎟 Have a promo code?"), callback_data: `b:promo:${pkg.id}:${renewKeyId ?? "-"}` }]] : []),
    [{ text: t("⬅️ Pilih paket lain", "⬅️ Choose another plan"), callback_data: renewKeyId === null ? (pkg.resellerSlots === null ? "m:buy" : "rs:plans") : `k:renew:${renewKeyId}` }],
  ]);
}

function timeline(order: StoreOrder): string {
  const steps: Array<[string, boolean]> = [
    [`${E.order} ${t("Pesanan dibuat", "Order created")}`, true],
    [`${E.card} ${t("Pembayaran diterima", "Payment received")}`, order.status !== "awaiting_payment"],
    [`${E.search} ${t("Diverifikasi admin", "Verified by admin")}`, order.status === "fulfilling" || order.status === "paid"],
    [`${E.key} ${t("Key dikirim", "Key delivered")}`, order.status === "paid"],
  ];
  if (order.status === "rejected" || order.status === "cancelled" || order.status === "expired") {
    return `<blockquote>${E.warn} ${orderStatus(order.status)}</blockquote>`;
  }
  const head = `<b>${t("Status pesanan", "Order status")}</b>`;
  const rows = steps.map(([label, done], index) => `${done ? E.ok : steps[index - 1]?.[1] === true ? E.hourglass : "▫️"} ${label}`).join("\n");
  return `${head}\n${rows}`;
}

async function showOrder(deps: BotDeps, target: Target, order: StoreOrder): Promise<void> {
  const rows: InlineButton[][] = [];
  if (order.status === "awaiting_payment" || order.status === "awaiting_review") rows.push([{ text: t("🔄 Perbarui status", "🔄 Refresh status"), callback_data: `o:show:${order.id}` }]);
  const saweria = deps.gateway === null ? (deps.saweria ?? null) : null;
  if (order.status === "awaiting_payment" && saweria !== null) rows.push([{ text: t("💳 Buka Saweria", "💳 Open Saweria"), url: saweriaPageUrl(saweria), style: "success" }, { text: t("📋 Salin kode", "📋 Copy code"), copy_text: { text: order.id } }]);
  if (order.status === "awaiting_payment") rows.push([{ text: t("📋 Salin nominal", "📋 Copy amount"), copy_text: { text: String(order.amountIdr) } }, { text: t("🚫 Batalkan", "🚫 Cancel"), callback_data: `o:cancel:${order.id}`, style: "danger" }]);
  if (order.status === "paid" && order.apiKeyId !== null) rows.push([{ text: t("🔑 Buka key", "🔑 Open key"), callback_data: `k:show:${order.apiKeyId}`, style: "primary" }]);
  if (order.status === "rejected" || order.status === "expired" || order.status === "cancelled") rows.push([{ text: t("🛒 Pesan lagi", "🛒 Order again"), callback_data: `b:pkg:${order.packageId}`, style: "success" }]);
  rows.push([ordersButton(), home()]);
  await show(deps, target, `${E.order} <b>${t("Pesanan", "Order")}</b> <code>${esc(order.id)}</code>\n\n${E.buy} ${esc(order.packageName)}\n${E.money} Total <b>${idr(order.amountIdr)}</b>${order.promoCode === null ? "" : `\n${E.promo} Promo <code>${esc(order.promoCode)}</code>`}\n${E.clock} ${t("Dibuat", "Created")} ${dateTime(order.createdAt)}\n\n${timeline(order)}`, rows);
}

async function showOrders(deps: BotDeps, target: Target, telegramId: number): Promise<void> {
  const orders = await deps.store.ordersOf(telegramId, 8);
  if (orders.length === 0) return show(deps, target, `${E.order} <b>${t("Pesanan saya", "My orders")}</b>\n\n${t("Belum ada pesanan.", "No orders yet.")}`, [[{ text: t("🛒 Beli paket", "🛒 Buy a plan"), callback_data: "m:buy", style: "success" }], [home()]]);
  await show(deps, target, `${E.order} <b>${t("Pesanan saya", "My orders")}</b>\n\n${t("Pilih pesanan untuk melihat statusnya.", "Pick an order to see its status.")}`, [
    ...orders.map((order): InlineButton[] => [{ text: `${orderStatus(order.status).split(" ")[0]} ${order.packageName} · ${idr(order.amountIdr)} · ${order.id}`, callback_data: `o:show:${order.id}` }]),
    [home()],
  ]);
}

async function startPayment(deps: BotDeps, target: Target, user: BotUser, pkgId: string, promoCode: string | null, renewKeyId: string | null): Promise<void> {
  const open = await deps.store.openOrderOf(user.telegramId);
  if (open !== null) {
    await toast(deps, target, t("Selesaikan atau batalkan pesanan yang masih terbuka dulu.", "Finish or cancel your open order first."), true);
    return showOrder(deps, target, open);
  }
  // Old messages keep their buy buttons, so the order itself is refused as well.
  if (await refuseWhenClosed(deps, target)) return;
  const qrisFileId = await deps.store.getSetting("qris_file_id");
  const saweria = deps.gateway === null ? (deps.saweria ?? null) : null;
  const noPayments = deps.gateway === null && saweria === null && qrisFileId === null;
  const paymentsDown = (): Promise<void> => show(deps, target, t("💳 Pembayaran belum tersedia saat ini. Silakan coba lagi nanti atau hubungi bantuan.", "💳 Payments are not available right now. Please try again later or contact support."), [[{ text: t("🆘 Bantuan", "🆘 Help"), callback_data: "h:help" }], [home()]]);
  // A code-free order always needs a way to pay; a promo order is checked once its price is known.
  if (noPayments && promoCode === null) return paymentsDown();
  const pkg = await deps.store.getPackage(pkgId);
  if (pkg === null || !pkg.active) return show(deps, target, t("Paket ini sudah tidak tersedia.", "This plan is no longer available."), [[home()]]);
  if (renewKeyId !== null) {
    const key = await deps.store.getKey(renewKeyId);
    if (key === null || key.telegramId !== user.telegramId || key.parentApiKeyId !== null) return;
    if ((key.resellerSlots !== null) !== (pkg.resellerSlots !== null)) return show(deps, target, t("Paket ini tidak bisa dipakai untuk key tersebut. Key reseller hanya diperpanjang dengan paket reseller, dan sebaliknya.", "This plan cannot renew that key. Reseller keys renew with reseller plans only, and the other way round."), [[backTo(`k:renew:${renewKeyId}`)]]);
  }
  const order = await deps.store.createOrder({ telegramId: user.telegramId, pkg, promoCode, renewApiKeyId: renewKeyId });
  if (typeof order === "string") return show(deps, target, `${E.reject} ${promoError(order)}`, [[backTo(`b:pkg:${pkg.id}`)]]);
  if (order.status === "fulfilling") {
    // A 100% promo: nothing to pay, so the key is made and sent right away.
    await toast(deps, target, t("Promo diklaim, key sedang dikirim…", "Promo claimed, sending your key…"));
    try {
      await fulfilOrder(deps, order);
    } catch (error) {
      console.error(`[telegram] free promo fulfilment failed for ${order.id}: ${String(error)}`);
      await notifyAdmins(deps, `⚠️ Pesanan promo gratis <code>${esc(order.id)}</code> gagal diproses otomatis. Cek di menu pesanan.`);
      return show(deps, target, t("Key belum bisa dikirim. Admin sudah diberi tahu dan akan memprosesnya.", "The key could not be sent yet. The admin has been told and will process it."), [[ordersButton(), home()]]);
    }
    return;
  }
  if (noPayments) {
    await deps.store.closeOrder(order.id, ["awaiting_payment"], "cancelled", null);
    return paymentsDown();
  }
  const cancelRow: InlineButton = { text: t("🚫 Batalkan", "🚫 Cancel"), callback_data: `o:cancel:${order.id}`, style: "danger" };
  const copyAmount: InlineButton = { text: t("📋 Salin nominal", "📋 Copy amount"), copy_text: { text: String(order.amountIdr) } };
  const checkStatus: InlineButton = { text: t("🔄 Cek status", "🔄 Check status"), callback_data: `o:show:${order.id}` };
  if (order.amountIdr < 1000 && (deps.gateway !== null || saweria !== null)) {
    // QRIS cannot charge below its minimum, so these orders go to an admin.
    await deps.store.submitProof(order.id, user.telegramId, "free-promo");
    await notifyAdmins(deps, `${E.promo} <b>Pesanan perlu disetujui</b>\n<code>${esc(order.id)}</code> di bawah minimum QRIS.`, [[{ text: "✅ Setujui", callback_data: `a:ok:${order.id}`, style: "success" }, { text: "❌ Tolak", callback_data: `a:no:${order.id}`, style: "danger" }]]);
    return showOrder(deps, target, { ...order, status: "awaiting_review" });
  }
  if (deps.gateway !== null) {
    try {
      await deps.client.call("sendChatAction", { chat_id: target.chatId, action: "upload_photo" }).catch(() => undefined);
      const invoice = await deps.gateway.createInvoice({ orderId: order.id, amount: order.amountIdr, meta: { telegramId: user.telegramId } });
      await deps.store.attachInvoice(order.id, invoice.transactionId, invoice.amount);
      const sent = await deps.client.call<{ message_id?: number } | null>("sendPhoto", {
        chat_id: target.chatId,
        photoBase64: brandQrisPng(invoice.qrPngBase64, invoice.amount, deps.config.publicOrigin),
        caption: t(
          `${E.card} <b>Scan QRIS untuk bayar</b>\n\n${E.order} Pesanan <code>${esc(order.id)}</code>\n${E.buy} ${esc(order.packageName)}\n${E.money} Total <b>${idr(invoice.amount)}</b>\n${E.clock} Berlaku sampai <b>${dateTime(invoice.expiresAt)}</b>\n\n<b>Cara bayar</b>\n${E.ok} Scan QR di atas dari m-banking / e-wallet (QRIS)\n${E.ok} Bayar <b>persis</b> sesuai nominal (termasuk 3 digit terakhir)\n${E.rocket} Key dikirim <b>otomatis</b> ke chat ini begitu pembayaran terdeteksi\n\n<blockquote>${E.shield} Aman &amp; otomatis - kamu tidak perlu kirim bukti apa pun.</blockquote>`,
          `${E.card} <b>Scan the QRIS to pay</b>\n\n${E.order} Order <code>${esc(order.id)}</code>\n${E.buy} ${esc(order.packageName)}\n${E.money} Total <b>${idr(invoice.amount)}</b>\n${E.clock} Valid until <b>${dateTime(invoice.expiresAt)}</b>\n\n<b>How to pay</b>\n${E.ok} Scan the QR above in your banking or e-wallet app (QRIS)\n${E.ok} Pay the <b>exact</b> amount (including the last 3 digits)\n${E.rocket} Your key arrives in this chat <b>automatically</b> once the payment is detected\n\n<blockquote>${E.shield} Safe &amp; automatic - no proof needed.</blockquote>`,
        ),
        parse_mode: "HTML",
        reply_markup: { inline_keyboard: [[{ text: t("📋 Salin nominal", "📋 Copy amount"), copy_text: { text: String(invoice.amount) } }], [checkStatus, cancelRow]] },
      });
      await trackScreen(deps, target, sent?.message_id ?? null);
      return;
    } catch (error) {
      console.error(`[telegram] invoice failed for ${order.id}: ${String(error)}`);
      if (qrisFileId === null) {
        await deps.store.closeOrder(order.id, ["awaiting_payment"], "cancelled", null);
        await notifyAdmins(deps, `⚠️ Gateway pembayaran gagal membuat QRIS untuk pesanan <code>${esc(order.id)}</code>.`);
        return show(deps, target, t("QRIS sedang tidak bisa dibuat. Silakan coba lagi beberapa saat lagi.", "The QRIS could not be created. Please try again in a moment."), [[home()]]);
      }
      // A static QRIS is configured, so fall through to manual review.
    }
  }
  if (saweria !== null) {
    // Proof stays possible: a buyer who forgets the code can still send a screenshot for review.
    await deps.store.setState(user.telegramId, "await_proof", { orderId: order.id });
    await show(
      deps,
      target,
      t(
        `${E.card} <b>Bayar lewat Saweria</b>\n\n${E.order} Pesanan <code>${esc(order.id)}</code>\n${E.buy} ${esc(order.packageName)}\n${E.money} Total <b>${idr(order.amountIdr)}</b>\n\n<b>Cara bayar</b>\n1️⃣ Buka halaman Saweria lewat tombol di bawah\n2️⃣ Isi nominal <b>${idr(order.amountIdr)}</b> (boleh lebih, jangan kurang)\n3️⃣ Di kolom <b>Pesan</b>, tulis kode <code>${esc(order.id)}</code>\n4️⃣ Bayar dengan QRIS / e-wallet di halaman itu\n${E.rocket} Key dikirim <b>otomatis</b> ke chat ini begitu Saweria mengonfirmasi pembayaran\n\n<blockquote>${E.info} Lupa menulis kode? Kirim foto bukti bayar ke chat ini, admin akan mengecek.</blockquote>`,
        `${E.card} <b>Pay through Saweria</b>\n\n${E.order} Order <code>${esc(order.id)}</code>\n${E.buy} ${esc(order.packageName)}\n${E.money} Total <b>${idr(order.amountIdr)}</b>\n\n<b>How to pay</b>\n1️⃣ Open the Saweria page with the button below\n2️⃣ Enter <b>${idr(order.amountIdr)}</b> (more is fine, not less)\n3️⃣ In the <b>Message</b> field, write the code <code>${esc(order.id)}</code>\n4️⃣ Pay with QRIS / e-wallet on that page\n${E.rocket} Your key arrives in this chat <b>automatically</b> once Saweria confirms the payment\n\n<blockquote>${E.info} Forgot the code? Send a photo of the payment proof here and the admin will check it.</blockquote>`,
      ),
      [
        [{ text: t("💳 Buka Saweria", "💳 Open Saweria"), url: saweriaPageUrl(saweria), style: "success" }],
        [{ text: t("📋 Salin kode", "📋 Copy code"), copy_text: { text: order.id } }, copyAmount],
        [checkStatus, cancelRow],
      ],
    );
    return;
  }
  const note = (await deps.store.getSetting("payment_note")) ?? t("Scan QRIS, bayar sesuai total, lalu kirim foto bukti pembayaran ke chat ini.", "Scan the QRIS, pay the total, then send a photo of the payment proof to this chat.");
  await deps.store.setState(user.telegramId, "await_proof", { orderId: order.id });
  const sent = await sendPhotoScreen(deps, target.chatId, qrisFileId ?? "", t(
      `${E.card} <b>Scan QRIS untuk bayar</b>\n\n${E.order} Pesanan <code>${esc(order.id)}</code>\n${E.buy} ${esc(order.packageName)}\n${E.money} Total <b>${idr(order.amountIdr)}</b>\n\n<b>Cara bayar</b>\n${E.ok} Scan QR di atas dari m-banking / e-wallet (QRIS)\n${E.ok} Bayar <b>persis</b> sesuai nominal total\n${E.eyes} Kirim <b>foto bukti pembayaran</b> ke chat ini\n${E.search} Admin verifikasi, lalu key dikirim ke sini\n\n<blockquote>${E.info} ${esc(note)}</blockquote>`,
      `${E.card} <b>Scan the QRIS to pay</b>\n\n${E.order} Order <code>${esc(order.id)}</code>\n${E.buy} ${esc(order.packageName)}\n${E.money} Total <b>${idr(order.amountIdr)}</b>\n\n<b>How to pay</b>\n${E.ok} Scan the QR above in your banking or e-wallet app (QRIS)\n${E.ok} Pay the <b>exact</b> total\n${E.eyes} Send a <b>photo of the payment proof</b> to this chat\n${E.search} The admin verifies it, then your key arrives here\n\n<blockquote>${E.info} ${esc(note)}</blockquote>`,
  ), [[copyAmount], [cancelRow]]);
  await trackScreen(deps, target, sent);
}

async function showKeys(deps: BotDeps, target: Target, telegramId: number): Promise<void> {
  const keys = await deps.store.keysOf(telegramId);
  const buy: RichButton = { text: t("🛒 Beli paket", "🛒 Buy a plan"), icon: E.buy, data: "m:buy", style: "success" };
  if (keys.length === 0) {
    await showRich(deps, target, {
      html: `<h2>${E.key} ${t("Key saya", "My keys")}</h2><p>${t("Kamu belum punya API key. Beli paket atau coba gratis dulu.", "You have no API key yet. Buy a plan or try it free first.")}</p>${richSections([{ title: `${E.spark} ${t("Mulai sekarang", "Get started")}`, buttons: [buy, { text: t("🆓 Coba gratis", "🆓 Free trial"), icon: E.free, data: "f:home", style: "success" }] }])}`,
      fallback: `${E.key} <b>${t("Key saya", "My keys")}</b>\n\n${t("Kamu belum punya API key.", "You have no API key yet.")}`,
      fallbackKeyboard: [[{ text: buy.text, callback_data: "m:buy", style: "success" }]],
    }, [[home()]]);
    return;
  }
  const sections: RichSection[] = keys.slice(0, 20).map((key) => ({
    title: `${keyStatus(key)} · ${esc(key.label ?? key.packageName)}`,
    text: `<code>${esc(key.keyPrefix)}…</code> · ${esc(key.packageName)}${running(key) ? ` · ${E.calendar} ${timeLeft(key.expiresAt)}${t(" lagi", " left")}` : ""}`,
    buttons: [
      { text: t("⚙️ Kelola", "⚙️ Manage"), icon: E.gear, data: `k:show:${key.apiKeyId}`, style: "primary" },
      { text: t("🔁 Perpanjang", "🔁 Renew"), icon: E.renew, data: `k:renew:${key.apiKeyId}`, style: "success" },
    ],
  }));
  await showRich(deps, target, {
    html: `<h2>${E.key} ${t("Key saya", "My keys")}</h2><p>${t("Kelola, perpanjang, atau ganti API key kamu.", "Manage, renew or rotate your API keys.")}</p>${richSections(sections)}`,
    fallback: `${E.key} <b>${t("Key saya", "My keys")}</b>\n<i>${t("Kelola, perpanjang, atau ganti API key kamu.", "Manage, renew or rotate your API keys.")}</i>\n\n${keys.map((key) => `${keyStatus(key)} · <b>${esc(key.label ?? key.packageName)}</b>\n<code>${esc(key.keyPrefix)}…</code>${running(key) ? ` · ${E.calendar} ${timeLeft(key.expiresAt)}${t(" lagi", " left")}` : ""}`).join(`\n${DIV}\n`)}`,
    fallbackKeyboard: keys.map((key): InlineButton[] => [{ text: `⚙️ ${t("Kelola", "Manage")} ${key.label ?? key.packageName} (${key.keyPrefix}…)`, callback_data: `k:show:${key.apiKeyId}` }]),
  }, [[{ text: t("🛒 Beli paket", "🛒 Buy a plan"), callback_data: "m:buy" }, home()]]);
}

async function showKey(deps: BotDeps, target: Target, key: OwnedKey): Promise<void> {
  const totals = await deps.telemetry.getApiKeyTotals(key.apiKeyId).catch(() => null);
  const live = running(key);
  const remaining = daysLeft(key.expiresAt);
  const lines = [
    `${E.key} <b>${esc(key.label ?? key.packageName)}</b>   ${keyStatus(key)}`,
    "",
    `<code>${esc(key.keyPrefix)}…</code>`,
    `${E.gem} ${t("Paket", "Plan")} ${esc(key.packageName)}`,
    `${E.bolt} ${key.maxConcurrent ?? "-"} ${t("request paralel", "parallel requests")}`,
    tokenLine(deps, key),
    DIV,
    `${E.calendar} ${t("Aktif sampai", "Active until")} <b>${dateTime(key.expiresAt)}</b>`,
    ...(live ? [`${bar(Math.min(remaining, 30) / 30)} <b>${timeLeft(key.expiresAt)}</b>${t(" lagi", " left")}`] : []),
    "",
    `${E.stats} ${t("Pemakaian", "Usage")}: ${totals === null ? "-" : `<b>${tokens(totals.totalTokens)}</b> token · <b>${totals.totalRequests}</b> request`}`,
    `${E.clock} ${t("Terakhir dipakai", "Last used")} ${dateTime(key.lastUsedAt)}`,
    `${E.globe} ${t("IP terhubung", "Connected IPs")}: <b>${keyIpTracker.entries(key.apiKeyId).length}</b>${key.maxIps === null ? "" : ` / ${key.maxIps}`}`,
  ];
  const id = key.apiKeyId;
  const balance = tokenBalanceOf(deps, key);
  if (balance !== null && balance.left <= 0 && live) lines.splice(1, 0, "", t("🎟 <b>Saldo token habis.</b> Key menolak request sampai kamu isi ulang.", "🎟 <b>Token balance is empty.</b> The key refuses requests until you top up."));
  const blocked = buyerSuspendBlock(key, deps.abuse?.policy().selfUnbanMax ?? 0);
  if (blocked !== null) lines.splice(1, 0, "", blocked.text);
  const manage: InlineButton[][] = live
    ? [
        ...(blocked === null ? [] : [blocked.row]),
        [{ text: t("👁 Tampilkan key", "👁 Show key"), callback_data: `k:reveal:${id}`, style: "primary" }],
        [{ text: t("📊 Live pakai", "📊 Live usage"), callback_data: `k:live:${id}` }, { text: t("🧪 Tes key", "🧪 Test key"), callback_data: `k:test:${id}` }],
        [{ text: t("♻️ Ganti key", "♻️ Rotate key"), callback_data: `k:rot:${id}` }, key.active ? { text: t("⏸ Jeda", "⏸ Pause"), callback_data: `k:pause:${id}` } : { text: t("▶️ Aktifkan", "▶️ Resume"), callback_data: `k:resume:${id}`, style: "success" }],
        [{ text: t("✏️ Ubah nama", "✏️ Rename"), callback_data: `k:name:${id}` }, { text: t("📊 Link monitor", "📊 Monitor link"), callback_data: `k:mon:${id}` }],
        [{ text: t("🌐 IP & Unbind", "🌐 IPs & Unbind"), callback_data: `k:ips:${id}` }],
        ...(key.resellerSlots === null ? [] : [[{ text: t("🤝 Panel reseller", "🤝 Reseller panel"), callback_data: `rs:panel:${id}`, style: "success" as const }]]),
      ]
    : [];
  await show(deps, target, lines.join("\n"), [
    ...manage,
    [{ text: balance === null ? t("🔁 Perpanjang", "🔁 Renew") : t("🎟 Isi ulang token", "🎟 Top up tokens"), callback_data: `k:renew:${id}`, ...(live && (balance === null || balance.left > 0) ? {} : { style: "success" as const }) }, ...(live ? [{ text: t("🗑 Hapus", "🗑 Delete"), callback_data: `k:del:${id}`, style: "danger" as const }] : [])],
    [keysButton(), home()],
  ]);
}

/** Live token balance of a token key (falls back to the stored use), or null for unlimited keys. */
function tokenBalanceOf(deps: BotDeps, key: OwnedKey): { readonly quota: number; readonly used: number; readonly left: number } | null {
  if (key.tokenQuota === null) return null;
  const live = deps.abuse?.tokenBalance(key.apiKeyId) ?? null;
  const quota = live?.quota ?? key.tokenQuota;
  const used = live?.used ?? key.tokenUsed;
  return { quota, used, left: Math.max(0, quota - used) };
}

/** The usage-limit line of a key. */
function tokenLine(deps: BotDeps, key: OwnedKey): string {
  const balance = tokenBalanceOf(deps, key);
  if (balance !== null) return `🎟 ${t("Sisa token", "Tokens left")}: <b>${tokens(balance.left)}</b> ${t("dari", "of")} ${tokens(balance.quota)}\n${bar(balance.quota === 0 ? 0 : balance.left / balance.quota)}`;
  if (key.fairUseDailyTokens === null) return `${E.infinity} ${t("Unlimited, bebas pakai", "Unlimited, use freely")}`;
  return `${E.infinity} Unlimited · fair use <b>${tokens(deps.abuse?.liveUsage(key.apiKeyId) ?? 0)}</b> / ${tokens(key.fairUseDailyTokens)} ${t("token hari ini", "tokens today")}`;
}

/** Live-capable per-key usage frame. */
async function keyUsageFrame(deps: BotDeps, key: OwnedKey, frame: number, live: boolean): Promise<Frame> {
  const totals = await deps.telemetry.getApiKeyTotals(key.apiKeyId).catch(() => null);
  const spin = live ? ["⠋", "⠙", "⠹", "⠸", "⠼", "⠴", "⠦", "⠧", "⠇", "⠏"][frame % 10] ?? "⠋" : "⏸";
  const number = (value: number): string => value.toLocaleString(t("id-ID", "en-US"));
  const text =
    `${E.stats} <b>${t("Pemakaian key", "Key usage")}</b> ${spin}\n` +
    `<code>${esc(key.keyPrefix)}…</code> · ${esc(key.label ?? key.packageName)}\n${DIV}\n` +
    `${E.bolt} ${t("Total request", "Total requests")}: <b>${number(totals?.totalRequests ?? 0)}</b>\n` +
    `${E.ok} ${t("Sukses", "Success")}: <b>${number(totals?.successCount ?? 0)}</b>  ·  ${E.reject} Error: <b>${number(totals?.errorCount ?? 0)}</b>\n` +
    `${E.infinity} ${t("Token total", "Total tokens")}: <b>${tokens(totals?.totalTokens ?? 0)}</b>\n` +
    `${E.calendar} ${t("Hari ini", "Today")}: <b>${tokens(totals?.dailyTokens ?? 0)}</b>  ·  ${t("Bulan ini", "This month")}: <b>${tokens(totals?.monthlyTokens ?? 0)}</b>`;
  const id = key.apiKeyId;
  const keyboard: InlineButton[][] = [
    [live ? { text: t("⏹ Hentikan live", "⏹ Stop live"), callback_data: `k:liveStop:${id}`, style: "danger" } : { text: t("📊 Live lagi", "📊 Go live"), callback_data: `k:live:${id}`, style: "success" }],
    [{ text: t("🧪 Tes key", "🧪 Test key"), callback_data: `k:test:${id}` }, backTo(`k:show:${id}`)],
  ];
  return { text, keyboard };
}

/** Sends one tiny sample request through the gateway with the buyer's own key, then shows the result. */
async function testKey(deps: BotDeps, target: Target, key: OwnedKey): Promise<void> {
  const back = backTo(`k:show:${key.apiKeyId}`);
  const credential = await deps.apiKeys.credential(key.apiKeyId);
  if (!credential?.key) return show(deps, target, `${E.warn} ${t("Key tidak bisa diuji. Coba <b>Ganti key</b> dulu.", "The key cannot be tested. Try <b>Rotate key</b> first.")}`, [[back]]);
  const models = await deps.catalog.list();
  const model = models[0]?.id;
  if (model === undefined) return show(deps, target, `${E.warn} ${t("Belum ada model aktif untuk diuji.", "No active model to test yet.")}`, [[back]]);
  const origin = deps.config.publicOrigin.replace(/\/$/, "");
  await toast(deps, target, t("Menguji key…", "Testing key…"));
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 20_000);
  const again: InlineButton = { text: t("🔁 Tes lagi", "🔁 Test again"), callback_data: `k:test:${key.apiKeyId}` };
  try {
    const response = await fetch(`${origin}/v1/chat/completions`, {
      method: "POST",
      headers: { "content-type": "application/json", authorization: `Bearer ${credential.key}` },
      body: JSON.stringify({ model, messages: [{ role: "user", content: t("Balas singkat: halo", "Reply briefly: hello") }], max_tokens: 32 }),
      signal: controller.signal,
    });
    // The gateway speaks OpenAI/Anthropic JSON; narrow only the fields shown here.
    const parsed = (await response.json().catch(() => null)) as { error?: { message?: string }; choices?: Array<{ message?: { content?: string } }>; content?: Array<{ text?: string }> } | null;
    if (!response.ok) {
      const message = parsed?.error?.message ?? `HTTP ${response.status}`;
      return show(deps, target, `${E.reject} <b>${t("Tes gagal", "Test failed")}</b>\nModel <code>${esc(model)}</code>\n\n<blockquote>${esc(String(message).slice(0, 300))}</blockquote>`, [[again, back]]);
    }
    const reply = parsed?.choices?.[0]?.message?.content ?? parsed?.content?.[0]?.text ?? t("(tidak ada teks)", "(no text)");
    return show(deps, target, `${E.ok} <b>${t("Key berfungsi!", "The key works!")}</b>\nModel <code>${esc(model)}</code>\n\n${E.robot} ${t("Balasan", "Reply")}:\n<blockquote>${esc(String(reply).slice(0, 500))}</blockquote>`, [[again, back]]);
  } catch {
    return show(deps, target, `${E.warn} ${t("Tes tidak selesai (timeout / jaringan). Coba lagi sebentar.", "The test did not finish (timeout / network). Try again shortly.")}`, [[{ text: t("🔁 Coba lagi", "🔁 Try again"), callback_data: `k:test:${key.apiKeyId}` }, back]]);
  } finally {
    clearTimeout(timer);
  }
}

async function showTopModels(deps: BotDeps, target: Target): Promise<void> {
  const breakdown = await deps.telemetry.getBreakdown({ from: new Date(Date.now() - 30 * 86_400_000).toISOString() }, "model").catch(() => ({ rows: [] as Array<{ name: string; requests: number; total: number }> }));
  const rows = [...namedModels(breakdown.rows)].sort((left, right) => right.requests - left.requests).slice(0, 10);
  const body = rows.length === 0
    ? `<i>${t("Belum ada data pemakaian.", "No usage data yet.")}</i>`
    : rows.map((row, index) => `${["🥇", "🥈", "🥉"][index] ?? `${index + 1}.`} <code>${esc(row.name)}</code>\n   ${E.bolt} ${row.requests.toLocaleString(t("id-ID", "en-US"))} req · ${tokens(row.total)} token`).join("\n");
  await show(deps, target, `${E.trophy} <b>${t("Model populer", "Popular models")}</b> <i>(${t("30 hari", "30 days")})</i>\n<i>${t("Model paling sering dipakai semua pengguna - semuanya bisa kamu akses dengan satu key.", "The models everyone uses most - all reachable with one key.")}</i>\n\n${body}`, [
    [{ text: t("🧠 Semua model", "🧠 All models"), callback_data: "s:models" }, { text: t("🛒 Beli paket", "🛒 Buy a plan"), callback_data: "m:buy", style: "success" }],
    [{ text: t("🔄 Muat ulang", "🔄 Refresh"), callback_data: "s:top" }, home()],
  ]);
}

/** Lists the IPs holding a slot on a key, with a button to free each one or all of them. */
async function showKeyIps(deps: BotDeps, target: Target, key: OwnedKey, notice?: string): Promise<void> {
  const id = key.apiKeyId;
  const entries = keyIpTracker.entries(id);
  const left = keyIpTracker.selfUnbindsLeft(id);
  const ago = (at: number): string => {
    const minutes = Math.max(0, Math.round((Date.now() - at) / 60_000));
    return minutes < 1 ? t("baru saja", "just now") : t(`${minutes} menit lalu`, `${minutes} min ago`);
  };
  const slots = key.maxIps === null ? t(`${entries.length} IP aktif · tanpa batas IP`, `${entries.length} active IPs · no IP limit`) : t(`<b>${entries.length}</b> dari <b>${key.maxIps}</b> slot IP terpakai`, `<b>${entries.length}</b> of <b>${key.maxIps}</b> IP slots in use`);
  const list = entries.length === 0
    ? `<i>${t("Tidak ada IP yang terhubung dalam 1 jam terakhir.", "No IP connected in the last hour.")}</i>`
    : entries.map((entry, index) => `${index + 1}. <code>${esc(entry.ip)}</code> · ${ago(entry.lastSeen)}`).join("\n");
  const text = [
    ...(notice === undefined ? [] : [notice, ""]),
    `${E.globe} <b>${t("IP yang terhubung", "Connected IPs")}</b>`,
    `<code>${esc(key.keyPrefix)}…</code> · ${esc(key.label ?? key.packageName)}`,
    DIV,
    slots,
    "",
    list,
    "",
    `<i>${t(`IP lepas sendiri setelah 1 jam tidak dipakai. Unbind kalau kamu pindah jaringan dan slot penuh. Sisa unbind hari ini: ${left} dari ${SELF_UNBIND_DAILY}.`, `An IP frees itself after 1 hour unused. Unbind when you switch networks and the slots are full. Unbinds left today: ${left} of ${SELF_UNBIND_DAILY}.`)}</i>`,
  ].join("\n");
  const rows: InlineButton[][] = left === 0 ? [] : entries.slice(0, 8).map((entry, index): InlineButton[] => [{ text: `🔓 ${t("Unbind", "Unbind")} ${entry.ip}`, callback_data: `k:ipx:${id}:${index}` }]);
  if (left > 0 && entries.length > 1) rows.push([{ text: t("🔓 Unbind semua", "🔓 Unbind all"), callback_data: `k:ipall:${id}`, style: "danger" }]);
  rows.push([{ text: t("🔄 Muat ulang", "🔄 Refresh"), callback_data: `k:ips:${id}` }, backTo(`k:show:${id}`)]);
  await show(deps, target, text, rows);
}

/** Frees one IP slot (by its position in the list the buyer saw) or all of them. */
async function unbindKeyIp(deps: BotDeps, target: Target, key: OwnedKey, index: number | null): Promise<void> {
  const entries = keyIpTracker.entries(key.apiKeyId);
  const ip = index === null ? null : entries[index]?.ip;
  if (ip === undefined) return showKeyIps(deps, target, key, `${E.warn} ${t("IP itu sudah tidak terhubung. Daftar sudah diperbarui.", "That IP is no longer connected. The list is refreshed.")}`);
  const result = keyIpTracker.selfUnbind(key.apiKeyId, ip);
  if (!result.ok) {
    const why = result.reason === "limit_reached"
      ? t(`Batas unbind hari ini sudah habis (${SELF_UNBIND_DAILY}x per 24 jam). Coba lagi nanti atau hubungi admin.`, `Today's unbind limit is used up (${SELF_UNBIND_DAILY} per 24 hours). Try later or contact the admin.`)
      : t("IP itu sudah tidak terhubung.", "That IP is no longer connected.");
    return showKeyIps(deps, target, key, `${E.warn} ${why}`);
  }
  await toast(deps, target, t(`${result.removed} IP dilepas`, `${result.removed} IP freed`));
  return showKeyIps(deps, target, key, `${E.ok} ${t(`${result.removed} IP dilepas. Sisa unbind hari ini: ${result.left}.`, `${result.removed} IP freed. Unbinds left today: ${result.left}.`)}`);
}

async function handleKeyAction(deps: BotDeps, target: Target, user: BotUser, action: string, keyId: string, extra?: string): Promise<void> {
  const key = await deps.store.getKey(keyId);
  // Ownership is checked on every action; callback data is only a request.
  if (key === null || key.telegramId !== user.telegramId) return show(deps, target, t("Key tidak ditemukan.", "Key not found."), [[keysButton()]]);
  if (key.parentApiKeyId !== null) {
    // A sub-key's term is set by its reseller, never bought on its own.
    if (action === "show") return showSubKey(deps, target, key);
    if (action === "renew") return handleResellerCallback(deps, target, user, "ext", keyId, undefined, () => Promise.resolve());
    // An ended sub-key still frees its slot when deleted.
    if (action === "del") return show(deps, target, t(`${E.trash} <b>Hapus sub-key ini?</b>\n\nKey pelanggan ini langsung berhenti bekerja dan jatahnya kembali ke panelmu. Tidak bisa dibatalkan.`, `${E.trash} <b>Delete this sub-key?</b>\n\nThis customer key stops working at once and its slot returns to your panel. This cannot be undone.`), [[{ text: t("⚠️ Ya, hapus", "⚠️ Yes, delete"), callback_data: `k:delY:${keyId}`, style: "danger" }], [backTo(`k:show:${keyId}`)]]);
    if (action === "delY") {
      await deps.apiKeys.revoke(keyId);
      await deps.store.markKeyDeleted(keyId);
      await toast(deps, target, t("Sub-key dihapus", "Sub-key deleted"));
      return handleResellerCallback(deps, target, user, "panel", key.parentApiKeyId, undefined, () => Promise.resolve());
    }
  }
  if (action === "show") return showKey(deps, target, key);
  if (action === "renew") return showPackages(deps, target, keyId);
  if (action === "unban") return buyerUnban(deps, target, user.telegramId, keyId);
  if (!running(key)) return show(deps, target, t("Masa aktif key ini sudah berakhir. Perpanjang dulu untuk mengelolanya.", "This key has ended. Renew it first to manage it."), [[{ text: t("🔁 Perpanjang", "🔁 Renew"), callback_data: `k:renew:${keyId}`, style: "success" }], [home()]]);
  const back = backTo(`k:show:${keyId}`);
  switch (action) {
    case "live":
      return startAutoRefresh(deps, target, (frame, live) => keyUsageFrame(deps, key, frame, live));
    case "liveStop":
      return renderOnce(deps, target, (frame, live) => keyUsageFrame(deps, key, frame, live));
    case "test":
      return testKey(deps, target, key);
    case "ips":
      return showKeyIps(deps, target, key);
    case "ipx": {
      const index = Number(extra);
      if (!Number.isInteger(index) || index < 0) return showKeyIps(deps, target, key);
      return unbindKeyIp(deps, target, key, index);
    }
    case "ipall":
      return show(deps, target, t("🔓 <b>Lepas semua IP?</b>\n\nAplikasi yang sedang jalan akan tersambung ulang otomatis di request berikutnya. Ini memakai 1 jatah unbind hari ini.", "🔓 <b>Free every IP?</b>\n\nRunning apps reconnect on their next request. This uses 1 of today's unbinds."), [[{ text: t("✅ Ya, unbind semua", "✅ Yes, unbind all"), callback_data: `k:ipallY:${keyId}`, style: "danger" }], [backTo(`k:ips:${keyId}`)]]);
    case "ipallY":
      return unbindKeyIp(deps, target, key, null);
    case "reveal": {
      const credential = await deps.apiKeys.credential(keyId);
      if (!credential?.key) return show(deps, target, t("Key tidak bisa ditampilkan. Gunakan Ganti key untuk membuat yang baru.", "The key cannot be shown. Use Rotate key to make a new one."), [[back]]);
      // A separate message, so it can be deleted without losing the menu.
      return send(deps, target.chatId, `${keyDeliveryText(deps, credential.key)}\n\n${t("🔒 Ketuk untuk membuka. Jangan bagikan key ini.", "🔒 Tap to reveal. Never share this key.")}`, keyDeliveryButtons(deps, credential.key));
    }
    case "rot":
      return show(deps, target, t("♻️ <b>Ganti key?</b>\n\nKey lama langsung berhenti bekerja. Masa aktif tetap sama, jadi aplikasimu perlu memakai key baru.", "♻️ <b>Rotate the key?</b>\n\nThe old key stops working at once. The active period stays the same; your apps need the new key."), [[{ text: t("✅ Ya, ganti key", "✅ Yes, rotate"), callback_data: `k:rotY:${keyId}`, style: "danger" }], [back]]);
    case "rotY": {
      const rotated = await deps.apiKeys.rotate(keyId);
      const secret = (rotated.data as { key?: string } | undefined)?.key;
      if (!rotated.ok || secret === undefined) return show(deps, target, t("Key gagal diganti. Coba lagi.", "The key could not be rotated. Try again."), [[back]]);
      await toast(deps, target, t("Key berhasil diganti", "Key rotated"));
      return show(deps, target, `${E.ok} <b>${t("Key sudah diganti", "Key rotated")}</b>\n${t("Key lama tidak bisa dipakai lagi.", "The old key no longer works.")}\n\n${keyDeliveryText(deps, secret)}`, [...keyDeliveryButtons(deps, secret), [back]]);
    }
    case "pause":
      await deps.apiKeys.setActive(keyId, false);
      await toast(deps, target, t("Key dijeda. Masa aktif tetap berjalan.", "Key paused. The active period keeps running."), true);
      return showKey(deps, target, { ...key, active: false });
    case "resume":
      await deps.apiKeys.setActive(keyId, true);
      await toast(deps, target, t("Key aktif kembali", "Key resumed"));
      return showKey(deps, target, { ...key, active: true });
    case "del":
      return show(deps, target, t(`${E.trash} <b>Hapus key ini?</b>\n\nKey langsung berhenti bekerja dan <b>sisa ${timeLeft(key.expiresAt)} masa aktifnya hangus</b>.${key.resellerSlots === null ? "" : " <b>Semua sub-key pelangganmu ikut terhapus.</b>"} Tindakan ini tidak bisa dibatalkan.`, `${E.trash} <b>Delete this key?</b>\n\nThe key stops working at once and <b>its remaining ${timeLeft(key.expiresAt)} is lost</b>.${key.resellerSlots === null ? "" : " <b>All your customers' sub-keys are deleted too.</b>"} This cannot be undone.`), [[{ text: t("⚠️ Ya, hapus permanen", "⚠️ Yes, delete forever"), callback_data: `k:delY:${keyId}`, style: "danger" }], [back]]);
    case "delY":
      await deps.apiKeys.revoke(keyId);
      await deps.store.markKeyDeleted(keyId);
      // Deleting a reseller key takes its sub-keys down with it.
      if (key.resellerSlots !== null) for (const sub of await deps.store.deleteSubKeysOf(keyId)) await deps.apiKeys.revoke(sub);
      await toast(deps, target, t("Key dihapus", "Key deleted"));
      return show(deps, target, t("Key sudah dihapus.", "The key was deleted."), [[keysButton(), home()]]);
    case "name":
      await deps.store.setState(user.telegramId, "key_name", { keyId });
      return show(deps, target, t(`${E.edit} Kirim nama baru untuk key ini, maksimal 32 karakter.\nContoh: <code>Laptop kantor</code>`, `${E.edit} Send a new name for this key, up to 32 characters.\nExample: <code>Work laptop</code>`), [[back]]);
    case "mon": {
      const shared = await deps.apiKeys.share?.(keyId, { kind: "monitor", expiresAt: key.expiresAt });
      const url = (shared?.data as { url?: string } | undefined)?.url;
      if (url === undefined) return show(deps, target, t("Link monitor belum tersedia.", "The monitor link is not available yet."), [[back]]);
      return show(deps, target, `${E.stats} <b>${t("Link monitor web", "Web monitor link")}</b>\n${esc(url)}\n\n<blockquote>${t("Siapa pun yang punya link ini bisa melihat pemakaian key ini, tapi tidak melihat key-nya.", "Anyone with this link can see this key's usage, but not the key itself.")}</blockquote>`, [
        ...(isPublicUrl(url) ? [[{ text: t("🌐 Buka monitor", "🌐 Open monitor"), url }]] : []),
        [{ text: t("📋 Salin link", "📋 Copy link"), copy_text: { text: url } }],
        [back],
      ]);
    }
    default:
      return showKey(deps, target, key);
  }
}

async function providersWithModels(deps: BotDeps): Promise<Array<{ provider: string; ids: string[] }>> {
  const grouped = new Map<string, string[]>();
  for (const model of await deps.catalog.list()) grouped.set(model.provider, [...(grouped.get(model.provider) ?? []), model.id]);
  return [...grouped].sort(([left], [right]) => left.localeCompare(right)).map(([provider, ids]) => ({ provider, ids }));
}

async function showModels(deps: BotDeps, target: Target): Promise<void> {
  const [providers, health, breakdown] = await Promise.all([
    providersWithModels(deps),
    deps.store.providerHealth(),
    deps.telemetry.getBreakdown({ from: new Date(Date.now() - 10 * 60_000).toISOString() }, "provider").catch(() => ({ rows: [] as Array<{ name: string; requests: number; errors: number }> })),
  ]);
  if (providers.length === 0) return show(deps, target, `${E.brain} <b>${t("Status model", "Model status")}</b>\n\n${t("Belum ada model aktif saat ini.", "No active models right now.")}`, [[home()]]);
  const healthy = new Map(health.map((row) => [row.provider, row.healthy > 0]));
  const activity = new Map(breakdown.rows.map((row) => [row.name, row]));
  // Colour by what the router actually did in the last 10 minutes.
  const icon = (provider: string): string => {
    if (healthy.get(provider) === false) return "🔴";
    const row = activity.get(provider);
    if (row !== undefined && row.errors > 0) return "🟠";
    return "🟢";
  };
  const totalModels = providers.reduce((sum, provider) => sum + provider.ids.length, 0);
  const busy = [...activity.values()].filter((row) => row.requests > 0).length;
  await show(deps, target, `${E.brain} <b>${t("Status model", "Model status")}</b>\n<i>${t(`${totalModels} model dari ${providers.length} provider - semua bisa dipakai dengan satu key.`, `${totalModels} models from ${providers.length} providers - all usable with one key.`)}</i>\n\n${t("🟢 Normal   🟠 Ada error   🔴 Bermasalah", "🟢 Normal   🟠 Some errors   🔴 Down")}\n${E.bolt} ${t(`<b>${busy}</b> provider aktif dipakai (10 menit terakhir)`, `<b>${busy}</b> providers in use (last 10 minutes)`)}\n\n${E.info} ${t("Pilih provider untuk melihat &amp; menyalin ID model.", "Pick a provider to see &amp; copy model IDs.")}`, [
    ...providers.map(({ provider, ids }, index): InlineButton[] => [{ text: `${icon(provider)} ${provider} · ${ids.length} model${(activity.get(provider)?.requests ?? 0) > 0 ? ` · ${activity.get(provider)?.requests} req` : ""}`, callback_data: `s:prov:${index}:0` }]),
    [{ text: t("📈 Status per model", "📈 Status per model"), callback_data: "s:status", style: "primary" }, { text: t("🏆 Model populer", "🏆 Popular models"), callback_data: "s:top" }],
    [{ text: t("🔄 Muat ulang", "🔄 Refresh"), callback_data: "s:models" }, home()],
  ]);
}

async function showProvider(deps: BotDeps, target: Target, index: number, page: number): Promise<void> {
  const providers = await providersWithModels(deps);
  const entry = providers[index];
  if (entry === undefined) return showModels(deps, target);
  const pages = Math.max(1, Math.ceil(entry.ids.length / MODELS_PER_PAGE));
  const current = Math.min(Math.max(0, page), pages - 1);
  const shown = entry.ids.slice(current * MODELS_PER_PAGE, (current + 1) * MODELS_PER_PAGE);
  const nav: InlineButton[] = [];
  if (current > 0) nav.push({ text: "◀️", callback_data: `s:prov:${index}:${current - 1}` });
  if (pages > 1) nav.push({ text: `${current + 1}/${pages}`, callback_data: `s:prov:${index}:${current}` });
  if (current < pages - 1) nav.push({ text: "▶️", callback_data: `s:prov:${index}:${current + 1}` });
  await show(deps, target, `${E.brain} <b>${esc(entry.provider)}</b>\n<i>${entry.ids.length} model · ${t("ketuk salah satu untuk menyalin ID-nya.", "tap one to copy its ID.")}</i>`, [
    ...shown.map((id): InlineButton[] => [{ text: `📋 ${id}`, copy_text: { text: id.slice(0, 256) } }]),
    ...(nav.length === 0 ? [] : [nav]),
    [{ text: "⬅️ Provider", callback_data: "s:models" }, home()],
  ]);
}

async function showTraffic(deps: BotDeps, target: Target): Promise<void> {
  const totals = await deps.telemetry.getUsageSummary({ from: new Date(Date.now() - 5 * 60_000).toISOString() });
  const ratio = totals.requests === 0 ? null : (totals.requests - totals.errors) / totals.requests;
  await show(deps, target, `${E.chartUp} <b>${t("Trafik live", "Live traffic")}</b>\n<i>${t("Ringkasan 5 menit terakhir di gateway.", "The gateway's last 5 minutes.")}</i>\n\n${E.bolt} Request: <b>${totals.requests}</b>\n${E.ok} ${t("Sukses", "Success")}: ${ratio === null ? "-" : `${bar(ratio)} <b>${Math.round(ratio * 1000) / 10}%</b>`}\n${E.clock} ${t("Respons rata-rata", "Average response")}: ${totals.requests === 0 ? "-" : `<b>${Math.round(totals.avgDurationMs)} ms</b>`}\n\n${E.info} ${t("Diperbarui", "Updated")} ${dateTime(new Date())}`, [[{ text: t("🔄 Muat ulang", "🔄 Refresh"), callback_data: "s:traffic" }, home()]]);
}

async function showPromos(deps: BotDeps, target: Target): Promise<void> {
  const promos = await deps.store.listPromos(true);
  if (promos.length === 0) return show(deps, target, `${E.promo} <b>Promo</b>\n\n${t("Belum ada promo yang berjalan.", "No promos are running.")}`, [[home()]]);
  const names = new Map((await deps.store.listPackages(true)).map((pkg) => [pkg.id, pkg.name] as const));
  const plansOf = (ids: readonly string[] | null): string => (ids === null ? t("semua paket", "every plan") : ids.map((id) => names.get(id) ?? id).join(", "));
  await show(deps, target, `${E.promo} <b>${t("Promo berjalan", "Running promos")}</b>\n<i>${t("Pakai kodenya saat memilih paket. Satu kode hanya bisa dipakai sekali per akun.", "Use a code when choosing a plan. Each account can use a code once.")}</i>\n\n${promos.map((promo) => `${E.gem} <code>${esc(promo.code)}</code> - ${promo.percent >= 100 ? `<b>${t("GRATIS", "FREE")}</b>` : `${t("diskon", "discount")} <b>${promo.percent}%</b>`}\n${E.buy} ${t("Untuk", "For")} ${esc(plansOf(promo.packageIds))}${promo.expiresAt === null ? "" : `\n${E.clock} ${t("Berlaku sampai", "Valid until")} ${dateTime(promo.expiresAt)}`}`).join(`\n${DIV}\n`)}`, [
    ...promos.slice(0, 6).map((promo): InlineButton[] => [{ text: `📋 ${t("Salin", "Copy")} ${promo.code}`, copy_text: { text: promo.code } }]),
    [{ text: t("🛒 Beli paket", "🛒 Buy a plan"), callback_data: "m:buy", style: "success" }],
    [home()],
  ]);
}

const GUIDES: Readonly<Record<string, { readonly label: string; readonly code: (origin: string) => string }>> = {
  curl: { label: "cURL", code: (o) => `curl ${o}/v1/chat/completions \\\n  -H "Authorization: Bearer YOUR_API_KEY" \\\n  -H "Content-Type: application/json" \\\n  -d '{"model":"MODEL_ID","messages":[{"role":"user","content":"Hello"}]}'` },
  py: { label: "Python", code: (o) => `from openai import OpenAI\n\nclient = OpenAI(base_url="${o}/v1", api_key="YOUR_API_KEY")\nreply = client.chat.completions.create(\n    model="MODEL_ID",\n    messages=[{"role": "user", "content": "Hello"}],\n)\nprint(reply.choices[0].message.content)` },
  claude: { label: "Claude Code", code: (o) => `export ANTHROPIC_BASE_URL="${o}"\nexport ANTHROPIC_AUTH_TOKEN="YOUR_API_KEY"\nclaude` },
  oc: { label: "opencode", code: (o) => `// ~/.config/opencode/opencode.json\n{\n  "$schema": "https://opencode.ai/config.json",\n  "provider": {\n    "omop": {\n      "npm": "@ai-sdk/openai-compatible",\n      "name": "Oh My Router",\n      "options": {\n        "baseURL": "${o}/v1",\n        "apiKey": "YOUR_API_KEY"\n      },\n      "models": {\n        "MODEL_ID": { "name": "MODEL_ID" }\n      }\n    }\n  }\n}\n\n// ${t("Lalu pilih model", "Then pick the model")}: /models -> omop/MODEL_ID` },
  cline: { label: "Cline / Roo", code: (o) => `API Provider : OpenAI Compatible\nBase URL     : ${o}/v1\nAPI Key      : YOUR_API_KEY\nModel ID     : MODEL_ID\n\n(Settings -> API Configuration)` },
  node: { label: "Node.js", code: (o) => `import OpenAI from "openai";\n\nconst client = new OpenAI({ baseURL: "${o}/v1", apiKey: "YOUR_API_KEY" });\nconst reply = await client.chat.completions.create({\n  model: "MODEL_ID",\n  messages: [{ role: "user", content: "Hello" }],\n});\nconsole.log(reply.choices[0].message.content);` },
};

/** Splits buttons into rows of `size`. */
function chunk<T>(items: readonly T[], size: number): T[][] {
  const out: T[][] = [];
  for (let index = 0; index < items.length; index += size) out.push(items.slice(index, index + size));
  return out;
}

function showGuide(deps: BotDeps, target: Target, tab: string): Promise<void> {
  const origin = deps.config.publicOrigin.replace(/\/$/, "");
  const selected = GUIDES[tab] ?? GUIDES.curl;
  const code = selected?.code(origin) ?? "";
  return show(deps, target, `${E.guide} <b>${t("Panduan pakai", "How to use")}</b>\n<i>${t("Cukup ganti base URL &amp; API key - kodemu yang lama tetap jalan.", "Just swap the base URL &amp; API key - your existing code keeps working.")}</i>\n\n${E.globe} <b>Base URL</b>\n<code>${esc(origin)}/v1</code>\n\n${E.idea} <b>${t("Contoh", "Example")} ${esc(selected?.label)}</b>\n<pre>${esc(code)}</pre>\n\n<blockquote expandable>${E.ok} <b>${t("Format yang didukung", "Supported formats")}</b>\nPOST /v1/chat/completions\nPOST /v1/responses\nPOST /v1/messages\n\n${E.brain} ${t("Ambil ID model dari menu Model, lalu ganti <code>MODEL_ID</code> &amp; <code>YOUR_API_KEY</code>.", "Get a model ID from the Models menu, then replace <code>MODEL_ID</code> &amp; <code>YOUR_API_KEY</code>.")}</blockquote>`, [
    ...chunk(Object.entries(GUIDES).map(([id, guide]): InlineButton => ({ text: `${guide === selected ? "✅ " : ""}${guide.label}`, callback_data: `g:guide:${id}` })), 3),
    [{ text: t("📋 Salin base URL", "📋 Copy base URL"), copy_text: { text: `${origin}/v1` } }, { text: t("🧠 Lihat model", "🧠 See models"), callback_data: "s:models" }],
    [home()],
  ]);
}

async function showHelp(deps: BotDeps, target: Target): Promise<void> {
  const contact = await deps.store.getSetting("support_contact");
  const faq: Array<[string, string, string]> = [
    [E.infinity, t("Apa beda paket unlimited dan per token?", "Unlimited vs per-token plans?"), t("Unlimited: bebas pakai sampai masa aktif habis (beberapa paket punya batas wajar harian untuk mencegah penyalahgunaan). Per token: kamu beli saldo token; key berhenti saat saldo habis dan bisa diisi ulang kapan saja dari menu Key saya, sisa saldo tetap terbawa. Token cache dihitung jauh lebih murah.", "Unlimited: use freely until the plan ends (some plans have a daily fair-use cap against abuse). Per token: you buy a token balance; the key stops when it runs out and can be topped up anytime from My keys, with leftovers carried over. Cached tokens cost far less.")],
    [E.rocket, t("Kapan key saya dikirim?", "When do I get my key?"), t("Lewat pembayaran otomatis (QRIS gateway) key langsung dikirim begitu pembayaran terdeteksi. Lewat verifikasi manual, key dikirim setelah admin mengecek bukti bayar.", "With automatic payment (QRIS gateway) the key arrives as soon as the payment is detected. With manual review, it arrives after the admin checks your proof.")],
    [E.brain, t("Model apa saja yang bisa dipakai?", "Which models can I use?"), t("Semua model yang aktif di menu Model - satu key untuk semuanya, kompatibel OpenAI & Anthropic.", "Every active model in the Models menu - one key for all, OpenAI & Anthropic compatible.")],
    [E.gear, t("Apakah kodeku perlu diubah banyak?", "Do I have to change my code?"), t("Tidak. Cukup ganti base URL dan API key. Format OpenAI Chat Completions, Responses, dan Anthropic Messages didukung.", "No. Just swap the base URL and API key. OpenAI Chat Completions, Responses and Anthropic Messages are supported.")],
    [E.key, t("Key bocor, harus bagaimana?", "My key leaked, what now?"), t("Buka Key saya → pilih key → Ganti key. Key lama langsung mati dan kamu dapat key baru dengan masa aktif yang sama.", "Open My keys → pick the key → Rotate key. The old key dies at once and you get a new one with the same active period.")],
    [E.calendar, t("Kalau masa aktif habis?", "What happens when my plan ends?"), t("Key berhenti bekerja. Perpanjang lewat menu Key saya untuk mengaktifkannya lagi tanpa kehilangan pengaturan.", "The key stops working. Renew it from My keys to turn it back on without losing its settings.")],
  ];
  await show(deps, target, `${E.help} <b>${t("Pusat bantuan", "Help center")}</b>\n<i>${t("Ketuk pertanyaan untuk membuka jawabannya.", "Tap a question to open its answer.")}</i>\n\n${faq.map(([emo, q, a]) => `<blockquote expandable>${emo} <b>${esc(q)}</b>\n${esc(a)}</blockquote>`).join("\n")}${contact === null ? "" : `\n\n${E.help} ${t("Masih bingung? Hubungi", "Still stuck? Contact")} ${esc(contact)}`}`, [
    [{ text: t("✉️ Tulis pesan ke admin", "✉️ Message the admin"), callback_data: "h:write", style: "primary" }],
    [{ text: t("💬 Tiket saya", "💬 My tickets"), callback_data: "h:list" }, home()],
  ]);
}

/**
 * Routes a buyer callback. Every order and key action verifies ownership.
 *
 * @param deps Bot dependencies.
 * @param target Where to respond.
 * @param user Current user.
 * @param data Callback data.
 * @param admin Whether the user is an admin.
 * @returns Resolves once handled.
 */
export async function handleBuyerCallback(deps: BotDeps, target: Target, user: BotUser, data: string, admin: boolean): Promise<void> {
  const [scope, action, a, b, c] = data.split(":");
  const route = `${scope}:${action}`;
  stopLive(target.chatId);
  if (route === "m:home") return showHome(deps, target, user, admin);
  if (route === "m:buy" || route === "b:pkg") await deps.store.recordFunnel(user.telegramId, "VIEW_PACKAGES").catch(() => undefined);
  if (route === "m:buy") return showPackages(deps, target, null);
  if (route === "m:drop") {
    await deps.client.call("deleteMessage", { chat_id: target.chatId, message_id: target.messageId }).catch(() => undefined);
    return toast(deps, target, t("Pesan dihapus", "Message deleted"));
  }
  if (route === "k:list") return showKeys(deps, target, user.telegramId);
  if (route === "s:models") return showModels(deps, target);
  if (route === "s:status") return showModelStatus(deps, target, "buyer", Number(a ?? 0), b);
  if (route === "u:live" || route === "u:stop") return showBuyerUsage(deps, target, user.telegramId, action === "live");
  if (route === "s:top") return showTopModels(deps, target);
  if (route === "s:prov") return showProvider(deps, target, Number(a), Number(b));
  if (route === "s:traffic") return showTraffic(deps, target);
  if (route === "p:list") return showPromos(deps, target);
  if (route === "o:list") return showOrders(deps, target, user.telegramId);
  if (route === "g:guide") return showGuide(deps, target, a ?? "curl");
  if (route === "h:help") return showHelp(deps, target);
  if (route === "h:write" || route === "t:new") {
    await deps.store.setState(user.telegramId, "support");
    return show(deps, target, t("✉️ Kirim pesanmu sekarang, nanti diteruskan ke admin.", "✉️ Send your message now; it goes to the admin."), [[{ text: t("⬅️ Batal", "⬅️ Cancel"), callback_data: "h:help" }]]);
  }
  if (route === "b:pkg" && a !== undefined) return showPackage(deps, target, a, b ?? null, null, user.telegramId);
  if (route === "b:promo" && a !== undefined) {
    await deps.store.setState(user.telegramId, "promo_code", { pkgId: a, renewKeyId: b === "-" || b === undefined ? null : b });
    return show(deps, target, t("🎟 Kirim kode promo kamu.", "🎟 Send your promo code."), [[backTo(`b:pkg:${a}`)]]);
  }
  if (route === "b:pay" && a !== undefined) return startPayment(deps, target, user, a, b === "-" || b === undefined ? null : b, c === "-" || c === undefined ? null : c);
  if (route === "o:show" && a !== undefined) {
    const order = await deps.store.getOrder(a);
    if (order === null || order.telegramId !== user.telegramId) return;
    return showOrder(deps, target, order);
  }
  if (route === "o:cancel" && a !== undefined) {
    const order = await deps.store.getOrder(a);
    if (order === null || order.telegramId !== user.telegramId) return;
    const closed = await deps.store.closeOrder(a, ["awaiting_payment"], "cancelled", user.telegramId);
    await deps.store.setState(user.telegramId, null);
    if (closed === null) return toast(deps, target, t("Pesanan ini sudah tidak bisa dibatalkan.", "This order can no longer be cancelled."), true);
    await toast(deps, target, t("Pesanan dibatalkan", "Order cancelled"));
    return show(deps, target, `${E.cancel} ${t("Pesanan", "Order")} <code>${esc(a)}</code> ${t("dibatalkan.", "cancelled.")}`, [[{ text: t("🛒 Beli paket", "🛒 Buy a plan"), callback_data: "m:buy", style: "success" }], [home()]]);
  }
  if (scope === "rs") return handleResellerCallback(deps, target, user, action, a, b, () => showPackages(deps, target, null, true));
  if (await handleGrowthBuyerCallback(deps, target, user, route, a)) return;
  if (scope === "k" && action !== undefined && a !== undefined) return handleKeyAction(deps, target, user, action, a, b);
}

/**
 * Handles a message while the buyer is in a prompt state.
 *
 * @param deps Bot dependencies.
 * @param user Current user, including state.
 * @param message Raw Telegram message.
 * @returns Whether the message was consumed.
 */
export async function handleBuyerState(deps: BotDeps, user: BotUser, message: TelegramMessage): Promise<boolean> {
  const target: Target = { chatId: message.chat.id, messageId: null };
  const text = message.text?.trim() ?? "";
  switch (user.state) {
    case "await_proof": {
      const orderId = String(user.stateData.orderId ?? "");
      const photo = message.photo?.at(-1)?.file_id;
      if (photo === undefined) {
        await send(deps, target.chatId, t("📸 Kirim bukti pembayaran dalam bentuk <b>foto</b>.", "📸 Send the payment proof as a <b>photo</b>."));
        return true;
      }
      const order = await deps.store.submitProof(orderId, user.telegramId, photo);
      await deps.store.setState(user.telegramId, null);
      if (order === null) {
        await send(deps, target.chatId, t("Pesanan ini sudah tidak menunggu pembayaran.", "This order is no longer waiting for payment."), [[home()]]);
        return true;
      }
      await showOrder(deps, target, order);
      for (const adminId of await adminIds(deps)) {
        await sendPhotoScreen(deps, adminId, photo, `${E.order} <b>Bukti pembayaran baru</b>\n\n<code>${esc(order.id)}</code>\n👤 ${esc(user.firstName)} ${user.username === null ? "" : `@${esc(user.username)}`} (<code>${user.telegramId}</code>)\n📦 ${esc(order.packageName)}${order.renewApiKeyId === null ? "" : " · perpanjangan"}\n${E.money} <b>${idr(order.amountIdr)}</b>${order.promoCode === null ? "" : `\n🎟 ${esc(order.promoCode)}`}`, [[{ text: "✅ Setujui", callback_data: `a:ok:${order.id}`, style: "success" }, { text: "❌ Tolak", callback_data: `a:no:${order.id}`, style: "danger" }], [{ text: "👤 Lihat pembeli", callback_data: `a:u:${user.telegramId}` }]]).catch((error: unknown) => console.warn(`[telegram] proof forward failed: ${String(error)}`));
      }
      return true;
    }
    case "promo_code": {
      const pkgId = String(user.stateData.pkgId ?? "");
      const renewKeyId = typeof user.stateData.renewKeyId === "string" ? user.stateData.renewKeyId : null;
      await deps.store.setState(user.telegramId, null);
      const code = text.toUpperCase();
      if (!/^[A-Z0-9_-]{2,16}$/.test(code)) {
        await send(deps, target.chatId, `❌ ${promoError("not_found")}`, [[backTo(`b:pkg:${pkgId}`)]]);
        return true;
      }
      await showPackage(deps, target, pkgId, renewKeyId, code, user.telegramId);
      return true;
    }
    case "support":
      await submitTicket(deps, user, target.chatId, text);
      return true;
    case "sub_name":
      await handleSubKeyName(deps, user, target.chatId, text);
      return true;
    case "key_name": {
      const keyId = String(user.stateData.keyId ?? "");
      const owned = await deps.store.getKey(keyId);
      await deps.store.setState(user.telegramId, null);
      if (owned === null || owned.telegramId !== user.telegramId) return true;
      const back: Keyboard = [[backTo(`k:show:${keyId}`)]];
      if (text === "" || text.length > 32) {
        await send(deps, target.chatId, t("Nama harus 1 sampai 32 karakter.", "The name must be 1 to 32 characters."), back);
        return true;
      }
      await deps.store.setKeyLabel(keyId, text);
      await send(deps, target.chatId, `${E.ok} ${t("Nama key diperbarui.", "Key renamed.")}`, back);
      return true;
    }
    default:
      return false;
  }
}

/** The subset of a Telegram message the bot reads. */
export interface TelegramMessage {
  readonly message_id: number;
  readonly chat: { readonly id: number; readonly type: string };
  readonly from?: { readonly id: number; readonly username?: string; readonly first_name?: string; readonly is_bot?: boolean };
  readonly text?: string;
  readonly photo?: ReadonlyArray<{ readonly file_id: string }>;
  readonly animation?: { readonly file_id: string };
  readonly video?: { readonly file_id: string };
}
