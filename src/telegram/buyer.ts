import type { InlineButton, Keyboard } from "./client.js";
import { adminIds, isPublicUrl, notifyAdmins, send, show, toast, type BotDeps, type Target } from "./context.js";
import { applyDiscount, bar, dateTime, daysLeft, DIV, E, esc, idr, perDay, requestLimitsLine, tokens } from "./format.js";
import { keyDeliveryButtons, keyDeliveryText } from "./orders.js";
import { renderOnce, startAutoRefresh, stopLive, type Frame } from "./live.js";
import type { BotUser, OwnedKey, PromoRejection, StoreOrder, StorePackage } from "./store.js";
import { buyerSuspendBlock, buyerUnban } from "./abuse.js";
import { showModelStatus } from "./model-status.js";
import { showBuyerUsage } from "./usage-live.js";
import { handleGrowthBuyerCallback, submitTicket } from "./buyer-growth.js";
import { trialOffer } from "./growth.js";
import { timeLeft } from "./reports.js";
import { saweriaPageUrl } from "./saweria.js";

const HOME: InlineButton = { text: "🏠 Menu utama", callback_data: "m:home" };
const KEYS: InlineButton = { text: "🔑 Key saya", callback_data: "k:list" };
const ORDERS: InlineButton = { text: "🧾 Pesanan saya", callback_data: "o:list" };
const MODELS_PER_PAGE = 8;

const PROMO_ERRORS: Readonly<Record<PromoRejection, string>> = {
  not_found: "Kode promo tidak ditemukan.",
  inactive: "Kode promo sedang tidak aktif.",
  expired: "Kode promo sudah berakhir.",
  used_up: "Kuota kode promo sudah habis.",
  already_used: "Kamu sudah pernah memakai kode promo ini.",
};

const ORDER_STATUS: Readonly<Record<StoreOrder["status"], string>> = {
  awaiting_payment: "⏳ Menunggu pembayaran",
  awaiting_review: "🔎 Bukti sedang dicek",
  fulfilling: "⚙️ Sedang diproses",
  paid: "✅ Lunas",
  rejected: "❌ Ditolak",
  cancelled: "🚫 Dibatalkan",
  expired: "⌛ Kedaluwarsa",
};

const running = (key: OwnedKey): boolean => key.expiredAt === null && Date.parse(key.expiresAt) > Date.now();

function keyStatus(key: OwnedKey): string {
  if (!running(key)) return "⌛ Berakhir";
  if (key.suspended) return "🚫 Ditangguhkan";
  return key.active ? "🟢 Aktif" : "⏸ Dijeda";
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
  const [welcome, keys, open, models, packages, trial] = await Promise.all([
    deps.store.getSetting("welcome_text"),
    deps.store.keysOf(user.telegramId),
    deps.store.openOrderOf(user.telegramId),
    Promise.resolve(deps.catalog.list()),
    deps.store.listPackages(),
    trialOffer(deps, user.telegramId),
  ]);
  const live = keys.filter(running);
  const nearest = [...live].sort((left, right) => Date.parse(left.expiresAt) - Date.parse(right.expiresAt))[0];
  const providerCount = new Set(models.map((model) => model.provider)).size;
  const tagline = (welcome ?? "").trim();
  const showTagline = tagline !== "" && !/^welcome bro/i.test(tagline);
  const canTry = typeof trial !== "string";
  const head = `${E.crown} <b>Oh My Omop</b> · Router Gateway\n${E.wave} Halo, <b>${esc(user.firstName || "kak")}</b>${showTagline ? `\n<i>${esc(tagline)}</i>` : ""}`;
  const account = [
    ...(live.length === 0 ? [] : [`${E.key} <b>${live.length}</b> key aktif${nearest === undefined ? "" : ` · habis <b>${timeLeft(nearest.expiresAt)}</b> lagi`}`]),
    ...(open === null ? [] : [`${E.order} Pesanan <code>${esc(open.id)}</code>\n${ORDER_STATUS[open.status]}`]),
  ];
  const offer = `${offerLine(packages)}\n${E.brain} <b>${models.length}</b> model dari <b>${providerCount}</b> provider, satu API key\n${E.bolt} Kompatibel <b>OpenAI</b> &amp; <b>Anthropic</b>`;
  const cheapest = [...packages].filter((pkg) => pkg.active && pkg.priceIdr > 0).sort((left, right) => left.priceIdr - right.priceIdr)[0];
  const from = cheapest === undefined ? "" : `${E.fire} Mulai <b>${idr(cheapest.priceIdr)}</b>${cheapest.activeDays === 1 ? "/hari" : ` untuk ${cheapest.activeDays} hari`}`;
  // Every bullet leads with a Premium custom emoji, so the intro animates for Premium buyers
  // and falls back to the plain emoji for everyone else.
  const pitch = [
    `${E.spark} <b>Satu API key, puluhan model AI.</b>`,
    `Satu endpoint yang langsung jalan di SDK <b>OpenAI</b> &amp; <b>Anthropic</b>.`,
    "",
    `${E.infinity} <b>Unlimited</b> — pakai sepuasnya sampai masa aktif habis`,
    `${E.rocket} Cukup ganti base URL + key, kodemu langsung jalan`,
    `${E.brain} <b>${models.length}</b> model dari <b>${providerCount}</b> provider di satu tempat`,
    `${E.card} Bayar QRIS, key dikirim ke chat ini`,
    `${E.key} Cek pemakaian, kelola &amp; perpanjang key dari sini`,
  ].join("\n");
  const body = account.length === 0
    ? `${head}\n\n<blockquote>${pitch}</blockquote>${from === "" ? "" : `\n\n${from}`}\n${E.buy} ${canTry ? "Klaim free trial atau tekan <b>Beli paket</b>" : "Tekan <b>Beli paket</b> untuk mulai"}`
    : `${head}\n\n<blockquote>${account.join("\n")}</blockquote>\n\n${offer}`;
  const keyboard: InlineButton[][] = [
    ...(open === null ? [] : [[{ text: "➡️ Lanjutkan pesanan", callback_data: `o:show:${open.id}`, style: "primary" as const }]]),
    ...(canTry ? [[{ text: `🆓 Coba gratis ${trial.hours} jam`, callback_data: "f:home", style: "success" as const }]] : []),
    [{ text: "🛒 Beli paket", callback_data: "m:buy", style: "success" }, { text: "🔑 Key saya", callback_data: "k:list", style: "primary" }],
    [{ text: "🧠 Model", callback_data: "s:models" }, { text: "📈 Status", callback_data: "s:status" }, { text: "📊 Pemakaian", callback_data: "u:live" }],
    [{ text: "🎁 Promo", callback_data: "p:list" }, { text: "👥 Undang teman", callback_data: "r:home" }],
    [{ text: "🧾 Pesanan", callback_data: "o:list" }, { text: "📖 Panduan", callback_data: "g:guide" }, { text: "🆘 Bantuan", callback_data: "h:help" }],
    ...(isPublicUrl(deps.config.publicOrigin) ? [[{ text: "🌐 Website", url: deps.config.publicOrigin }]] : []),
    ...(admin ? [[{ text: "🛠 Panel penjual", callback_data: "a:home", style: "primary" as const }]] : []),
  ];
  // A fresh /start or /menu opens with the admin's banner, the intro as its caption and the
  // menu buttons under it, in one message. Taps inside the menu keep editing text as before.
  const banner = target.messageId === null ? parseBanner(await deps.store.getSetting("welcome_banner")) : null;
  if (banner !== null && visibleLength(body) <= 1024) {
    const method = banner.kind === "photo" ? "sendPhoto" : banner.kind === "animation" ? "sendAnimation" : "sendVideo";
    try {
      await deps.client.call(method, { chat_id: target.chatId, [banner.kind]: banner.fileId, caption: body, parse_mode: "HTML", reply_markup: { inline_keyboard: keyboard } });
      return;
    } catch {
      // A deleted file id must not break the menu; fall back to text.
    }
  }
  await show(deps, target, body, keyboard);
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
  if (hasToken && hasUnlimited) return `${E.infinity} Paket <b>unlimited</b> atau 🎟 <b>per token</b> — pilih sesuai kebutuhan`;
  if (hasToken) return "🎟 Paket <b>per token</b> — bayar sesuai saldo, isi ulang kapan saja";
  return `${E.infinity} Paket <b>unlimited</b> — bebas pakai sampai masa aktif habis`;
}

/** The billing line of a package card. */
function packageTerms(pkg: StorePackage): string {
  if (pkg.kind === "token" && pkg.tokenQuota !== null) return `🎟 Saldo <b>${tokens(pkg.tokenQuota)} token</b>, sisa terbawa saat isi ulang`;
  return `${E.infinity} <b>Token unlimited</b>${pkg.fairUseDailyTokens === null ? "" : ` (fair use ${tokens(pkg.fairUseDailyTokens)} token/hari)`}`;
}

/** A short "best for" hint derived from a package's terms. */
function packageTagline(pkg: StorePackage): string {
  if (pkg.kind === "token") return "Cocok kalau pemakaianmu tidak tentu — bayar sesuai yang dipakai";
  if (pkg.maxConcurrent >= 20) return "Cocok untuk burst & banyak request sekaligus";
  if (pkg.activeDays >= 14) return "Cocok untuk pemakaian harian jangka panjang";
  return "Cocok untuk coba-coba & proyek singkat";
}

function packageCard(pkg: StorePackage, detailed = false): string {
  const rate = pkg.kind === "token" ? "" : perDay(pkg.priceIdr, pkg.activeDays);
  const title = `${pkg.recommended ? E.crown : E.gem} <b>${esc(pkg.name)}</b> · <b>${idr(pkg.priceIdr)}</b>${pkg.recommended ? `  ${E.fire} <i>paling laris</i>` : ""}`;
  const limits = [`${pkg.maxConcurrent} paralel`, ...(pkg.rateLimitRpm === null ? [] : [`${pkg.rateLimitRpm} request/menit`]), ...(pkg.maxIps === null ? [] : [`maks ${pkg.maxIps} IP`])].join(" · ");
  const extra = requestLimitsLine(pkg.maxInputTokens, pkg.models);
  const spec = `${packageTerms(pkg)}\n${E.calendar} ${pkg.kind === "token" ? "Berlaku" : "Aktif"} <b>${pkg.activeDays} hari</b>${rate === "" ? "" : ` · ${rate}`}\n${E.bolt} ${limits}${extra === null ? "" : `\n${extra}`}`;
  return `${title}\n${detailed ? `<i>${packageTagline(pkg)}</i>\n` : ""}<blockquote>${spec}</blockquote>`;
}

async function showPackages(deps: BotDeps, target: Target, renewKeyId: string | null): Promise<void> {
  const packages = await deps.store.listPackages();
  if (packages.length === 0) return show(deps, target, `${E.buy} <b>Paket</b>\n\nBelum ada paket yang dijual saat ini.`, [[HOME]]);
  const title = renewKeyId === null
    ? `${E.buy} <b>Pilih paket</b>\n<i>Bayar sekali lewat QRIS, key dikirim ke chat ini ${deps.gateway === null ? "setelah pembayaran dicek" : "begitu pembayaran masuk"}.</i>`
    : `${E.renew} <b>Perpanjang / isi ulang key</b>\n<i>Paket unlimited menambah masa aktif. Paket per token menambah saldo (sisa saldo tetap terbawa) dan masa aktif.</i>`;
  await show(deps, target, `${title}\n\n${packages.map((pkg) => packageCard(pkg)).join("\n")}`, [
    ...packages.map((pkg): InlineButton[] => [{
      text: `${pkg.recommended ? "⭐ " : ""}${pkg.kind === "token" && pkg.tokenQuota !== null ? `🎟 ${tokens(pkg.tokenQuota)} · ` : "♾ "}${pkg.name} · ${idr(pkg.priceIdr)}`,
      callback_data: renewKeyId === null ? `b:pkg:${pkg.id}` : `b:pkg:${pkg.id}:${renewKeyId}`,
      ...(pkg.recommended ? { style: "success" as const } : {}),
    }]),
    [renewKeyId === null ? HOME : { text: "⬅️ Kembali", callback_data: `k:show:${renewKeyId}` }],
  ]);
}

async function showPackage(deps: BotDeps, target: Target, pkgId: string, renewKeyId: string | null, promoCode: string | null, telegramId: number): Promise<void> {
  const pkg = await deps.store.getPackage(pkgId);
  if (pkg === null || !pkg.active) return show(deps, target, "Paket ini sudah tidak tersedia.", [[{ text: "🛒 Lihat paket", callback_data: "m:buy" }]]);
  const self = `b:pkg:${pkgId}${renewKeyId === null ? "" : `:${renewKeyId}`}`;
  const note = (await deps.store.getSetting(`pkg_note:${pkgId}`))?.trim() ?? "";
  const modelCount = (await deps.catalog.list()).length;
  let priceLine = `${E.money} Total: <b>${idr(pkg.priceIdr)}</b>`;
  if (promoCode !== null) {
    const promo = await deps.store.checkPromo(promoCode, telegramId);
    if (typeof promo === "string") return show(deps, target, `${E.reject} ${PROMO_ERRORS[promo]}`, [[{ text: "⬅️ Kembali", callback_data: self }]]);
    const { discount, amount } = applyDiscount(pkg.priceIdr, promo.percent);
    priceLine = `Harga: <s>${idr(pkg.priceIdr)}</s>\n${E.promo} Promo <code>${esc(promo.code)}</code>: −${idr(discount)}\n${E.money} Total: <b>${idr(amount)}</b>`;
  }
  const perks =
    `<b>${E.spark} Yang kamu dapat</b>\n` +
    `${E.ok} Akses ${modelCount > 0 ? `<b>${modelCount}</b> model premium` : "<b>semua</b> model aktif"} dengan <b>satu</b> API key\n` +
    `${E.ok} ${pkg.kind === "token" && pkg.tokenQuota !== null ? `Saldo <b>${tokens(pkg.tokenQuota)} token</b> (token cache dihitung jauh lebih murah)` : "<b>Unlimited</b> — bebas pakai sampai masa aktif habis"}\n` +
    `${E.ok} Kompatibel <b>OpenAI</b> &amp; <b>Anthropic</b> (Chat Completions, Responses, Messages)\n` +
    `${E.ok} Key dikirim ${deps.gateway === null ? "ke chat ini setelah admin mengecek pembayaran" : "<b>otomatis &amp; instan</b> ke chat begitu pembayaran masuk"}\n` +
    `${E.ok} Jalan di Cursor, Cline, OpenCode, SDK resmi, dan tool lain\n` +
    `${E.shield} Key bisa di-pause, diganti, atau diperpanjang kapan saja`;
  const desc = note === "" ? "" : `\n\n<blockquote>${E.info} ${esc(note)}</blockquote>`;
  const trust = `\n<i>${E.card} Bayar sekali lewat QRIS — tanpa langganan otomatis.</i>`;
  await show(deps, target, `${E.order} <b>Ringkasan pesanan</b>\n\n${packageCard(pkg, true)}${desc}\n\n${perks}\n\n${DIV}\n${priceLine}${trust}`, [
    [{ text: "💳 Bayar dengan QRIS", callback_data: `b:pay:${pkg.id}:${promoCode ?? "-"}:${renewKeyId ?? "-"}`, style: "success" }],
    ...(promoCode === null ? [[{ text: "🎟 Punya kode promo?", callback_data: `b:promo:${pkg.id}:${renewKeyId ?? "-"}` }]] : []),
    [{ text: "⬅️ Pilih paket lain", callback_data: renewKeyId === null ? "m:buy" : `k:renew:${renewKeyId}` }],
  ]);
}

function timeline(order: StoreOrder): string {
  const steps: Array<[string, boolean]> = [
    [`${E.order} Pesanan dibuat`, true],
    [`${E.card} Pembayaran diterima`, order.status !== "awaiting_payment"],
    [`${E.search} Diverifikasi admin`, order.status === "fulfilling" || order.status === "paid"],
    [`${E.key} Key dikirim`, order.status === "paid"],
  ];
  if (order.status === "rejected" || order.status === "cancelled" || order.status === "expired") {
    return `<blockquote>${E.warn} ${ORDER_STATUS[order.status]}</blockquote>`;
  }
  const head = `<b>Status pesanan</b>`;
  const rows = steps.map(([label, done], index) => `${done ? E.ok : steps[index - 1]?.[1] === true ? E.hourglass : "▫️"} ${label}`).join("\n");
  return `${head}\n${rows}`;
}

async function showOrder(deps: BotDeps, target: Target, order: StoreOrder): Promise<void> {
  const rows: InlineButton[][] = [];
  if (order.status === "awaiting_payment" || order.status === "awaiting_review") rows.push([{ text: "🔄 Perbarui status", callback_data: `o:show:${order.id}` }]);
  const saweria = deps.gateway === null ? (deps.saweria ?? null) : null;
  if (order.status === "awaiting_payment" && saweria !== null) rows.push([{ text: "💳 Buka Saweria", url: saweriaPageUrl(saweria), style: "success" }, { text: "📋 Salin kode", copy_text: { text: order.id } }]);
  if (order.status === "awaiting_payment") rows.push([{ text: "📋 Salin nominal", copy_text: { text: String(order.amountIdr) } }, { text: "🚫 Batalkan", callback_data: `o:cancel:${order.id}`, style: "danger" }]);
  if (order.status === "paid" && order.apiKeyId !== null) rows.push([{ text: "🔑 Buka key", callback_data: `k:show:${order.apiKeyId}`, style: "primary" }]);
  if (order.status === "rejected" || order.status === "expired" || order.status === "cancelled") rows.push([{ text: "🛒 Pesan lagi", callback_data: `b:pkg:${order.packageId}`, style: "success" }]);
  rows.push([ORDERS, HOME]);
  await show(deps, target, `${E.order} <b>Pesanan</b> <code>${esc(order.id)}</code>\n\n${E.buy} ${esc(order.packageName)}\n${E.money} Total <b>${idr(order.amountIdr)}</b>${order.promoCode === null ? "" : `\n${E.promo} Promo <code>${esc(order.promoCode)}</code>`}\n${E.clock} Dibuat ${dateTime(order.createdAt)}\n\n${timeline(order)}`, rows);
}

async function showOrders(deps: BotDeps, target: Target, telegramId: number): Promise<void> {
  const orders = await deps.store.ordersOf(telegramId, 8);
  if (orders.length === 0) return show(deps, target, `${E.order} <b>Pesanan saya</b>\n\nBelum ada pesanan.`, [[{ text: "🛒 Beli paket", callback_data: "m:buy", style: "success" }], [HOME]]);
  await show(deps, target, `${E.order} <b>Pesanan saya</b>\n\nPilih pesanan untuk melihat statusnya.`, [
    ...orders.map((order): InlineButton[] => [{ text: `${ORDER_STATUS[order.status].split(" ")[0]} ${order.packageName} · ${idr(order.amountIdr)} · ${order.id}`, callback_data: `o:show:${order.id}` }]),
    [HOME],
  ]);
}

async function startPayment(deps: BotDeps, target: Target, user: BotUser, pkgId: string, promoCode: string | null, renewKeyId: string | null): Promise<void> {
  const open = await deps.store.openOrderOf(user.telegramId);
  if (open !== null) {
    await toast(deps, target, "Selesaikan atau batalkan pesanan yang masih terbuka dulu.", true);
    return showOrder(deps, target, open);
  }
  const qrisFileId = await deps.store.getSetting("qris_file_id");
  const saweria = deps.gateway === null ? (deps.saweria ?? null) : null;
  if (deps.gateway === null && saweria === null && qrisFileId === null) {
    return show(deps, target, "💳 Pembayaran belum tersedia saat ini. Silakan coba lagi nanti atau hubungi bantuan.", [[{ text: "🆘 Bantuan", callback_data: "h:help" }], [HOME]]);
  }
  const pkg = await deps.store.getPackage(pkgId);
  if (pkg === null || !pkg.active) return show(deps, target, "Paket ini sudah tidak tersedia.", [[HOME]]);
  if (renewKeyId !== null) {
    const key = await deps.store.getKey(renewKeyId);
    if (key === null || key.telegramId !== user.telegramId) return;
  }
  const order = await deps.store.createOrder({ telegramId: user.telegramId, pkg, promoCode, renewApiKeyId: renewKeyId });
  if (typeof order === "string") return show(deps, target, `${E.reject} ${PROMO_ERRORS[order]}`, [[{ text: "⬅️ Kembali", callback_data: `b:pkg:${pkg.id}` }]]);
  const cancelRow: InlineButton = { text: "🚫 Batalkan", callback_data: `o:cancel:${order.id}`, style: "danger" };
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
      await deps.client.call("sendPhoto", {
        chat_id: target.chatId,
        photoBase64: invoice.qrPngBase64,
        caption: `${E.card} <b>Scan QRIS untuk bayar</b>\n\n${E.order} Pesanan <code>${esc(order.id)}</code>\n${E.buy} ${esc(order.packageName)}\n${E.money} Total <b>${idr(invoice.amount)}</b>\n${E.clock} Berlaku sampai <b>${dateTime(invoice.expiresAt)}</b>\n\n<b>Cara bayar</b>\n${E.ok} Scan QR di atas dari m-banking / e-wallet (QRIS)\n${E.ok} Bayar <b>persis</b> sesuai nominal (termasuk 3 digit terakhir)\n${E.rocket} Key dikirim <b>otomatis</b> ke chat ini begitu pembayaran terdeteksi\n\n<blockquote>${E.shield} Aman &amp; otomatis — kamu tidak perlu kirim bukti apa pun.</blockquote>`,
        parse_mode: "HTML",
        reply_markup: { inline_keyboard: [[{ text: "📋 Salin nominal", copy_text: { text: String(invoice.amount) } }], [{ text: "🔄 Cek status", callback_data: `o:show:${order.id}` }, cancelRow]] },
      });
      return;
    } catch (error) {
      console.error(`[telegram] invoice failed for ${order.id}: ${String(error)}`);
      if (qrisFileId === null) {
        await deps.store.closeOrder(order.id, ["awaiting_payment"], "cancelled", null);
        await notifyAdmins(deps, `⚠️ Gateway pembayaran gagal membuat QRIS untuk pesanan <code>${esc(order.id)}</code>.`);
        return show(deps, target, "QRIS sedang tidak bisa dibuat. Silakan coba lagi beberapa saat lagi.", [[HOME]]);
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
      `${E.card} <b>Bayar lewat Saweria</b>\n\n${E.order} Pesanan <code>${esc(order.id)}</code>\n${E.buy} ${esc(order.packageName)}\n${E.money} Total <b>${idr(order.amountIdr)}</b>\n\n<b>Cara bayar</b>\n1️⃣ Buka halaman Saweria lewat tombol di bawah\n2️⃣ Isi nominal <b>${idr(order.amountIdr)}</b> (boleh lebih, jangan kurang)\n3️⃣ Di kolom <b>Pesan</b>, tulis kode <code>${esc(order.id)}</code>\n4️⃣ Bayar dengan QRIS / e-wallet di halaman itu\n${E.rocket} Key dikirim <b>otomatis</b> ke chat ini begitu Saweria mengonfirmasi pembayaran\n\n<blockquote>${E.info} Lupa menulis kode? Kirim foto bukti bayar ke chat ini, admin akan mengecek.</blockquote>`,
      [
        [{ text: "💳 Buka Saweria", url: saweriaPageUrl(saweria), style: "success" }],
        [{ text: "📋 Salin kode", copy_text: { text: order.id } }, { text: "📋 Salin nominal", copy_text: { text: String(order.amountIdr) } }],
        [{ text: "🔄 Cek status", callback_data: `o:show:${order.id}` }, cancelRow],
      ],
    );
    return;
  }
  const note = (await deps.store.getSetting("payment_note")) ?? "Scan QRIS, bayar sesuai total, lalu kirim foto bukti pembayaran ke chat ini.";
  await deps.store.setState(user.telegramId, "await_proof", { orderId: order.id });
  await deps.client.call("sendPhoto", {
    chat_id: target.chatId,
    photo: qrisFileId,
    caption: `${E.card} <b>Scan QRIS untuk bayar</b>\n\n${E.order} Pesanan <code>${esc(order.id)}</code>\n${E.buy} ${esc(order.packageName)}\n${E.money} Total <b>${idr(order.amountIdr)}</b>\n\n<b>Cara bayar</b>\n${E.ok} Scan QR di atas dari m-banking / e-wallet (QRIS)\n${E.ok} Bayar <b>persis</b> sesuai nominal total\n${E.eyes} Kirim <b>foto bukti pembayaran</b> ke chat ini\n${E.search} Admin verifikasi, lalu key dikirim ke sini\n\n<blockquote>${E.info} ${esc(note)}</blockquote>`,
    parse_mode: "HTML",
    reply_markup: { inline_keyboard: [[{ text: "📋 Salin nominal", copy_text: { text: String(order.amountIdr) } }], [cancelRow]] },
  });
}

async function showKeys(deps: BotDeps, target: Target, telegramId: number): Promise<void> {
  const keys = await deps.store.keysOf(telegramId);
  if (keys.length === 0) return show(deps, target, `${E.key} <b>Key saya</b>\n\nKamu belum punya API key.`, [[{ text: "🛒 Beli paket", callback_data: "m:buy", style: "success" }], [HOME]]);
  await show(deps, target, `${E.key} <b>Key saya</b>\n<i>Kelola, perpanjang, atau ganti API key kamu.</i>\n\n${keys.map((key) => `${keyStatus(key)} · <b>${esc(key.label ?? key.packageName)}</b>\n<code>${esc(key.keyPrefix)}…</code>${running(key) ? ` · ${E.calendar} ${timeLeft(key.expiresAt)} lagi` : ""}`).join(`\n${DIV}\n`)}`, [
    ...keys.map((key): InlineButton[] => [{ text: `⚙️ Kelola ${key.label ?? key.packageName} (${key.keyPrefix}…)`, callback_data: `k:show:${key.apiKeyId}` }]),
    [HOME],
  ]);
}

async function showKey(deps: BotDeps, target: Target, key: OwnedKey): Promise<void> {
  const totals = await deps.telemetry.getApiKeyTotals(key.apiKeyId).catch(() => null);
  const live = running(key);
  const remaining = daysLeft(key.expiresAt);
  const lines = [
    `${E.key} <b>${esc(key.label ?? key.packageName)}</b>   ${keyStatus(key)}`,
    "",
    `<code>${esc(key.keyPrefix)}…</code>`,
    `${E.gem} Paket ${esc(key.packageName)}`,
    `${E.bolt} ${key.maxConcurrent ?? "-"} request paralel`,
    tokenLine(deps, key),
    DIV,
    `${E.calendar} Aktif sampai <b>${dateTime(key.expiresAt)}</b>`,
    ...(live ? [`${bar(Math.min(remaining, 30) / 30)} <b>${timeLeft(key.expiresAt)}</b> lagi`] : []),
    "",
    `${E.stats} Pemakaian: ${totals === null ? "-" : `<b>${tokens(totals.totalTokens)}</b> token · <b>${totals.totalRequests}</b> request`}`,
    `${E.clock} Terakhir dipakai ${dateTime(key.lastUsedAt)}`,
  ];
  const id = key.apiKeyId;
  const balance = tokenBalanceOf(deps, key);
  if (balance !== null && balance.left <= 0 && live) lines.splice(1, 0, "", "🎟 <b>Saldo token habis.</b> Key menolak request sampai kamu isi ulang.");
  const blocked = buyerSuspendBlock(key, deps.abuse?.policy().selfUnbanMax ?? 0);
  if (blocked !== null) lines.splice(1, 0, "", blocked.text);
  const manage: InlineButton[][] = live
    ? [
        ...(blocked === null ? [] : [blocked.row]),
        [{ text: "👁 Tampilkan key", callback_data: `k:reveal:${id}`, style: "primary" }],
        [{ text: "📊 Live pakai", callback_data: `k:live:${id}` }, { text: "🧪 Tes key", callback_data: `k:test:${id}` }],
        [{ text: "♻️ Ganti key", callback_data: `k:rot:${id}` }, key.active ? { text: "⏸ Jeda", callback_data: `k:pause:${id}` } : { text: "▶️ Aktifkan", callback_data: `k:resume:${id}`, style: "success" }],
        [{ text: "✏️ Ubah nama", callback_data: `k:name:${id}` }, { text: "📊 Link monitor", callback_data: `k:mon:${id}` }],
      ]
    : [];
  await show(deps, target, lines.join("\n"), [
    ...manage,
    [{ text: balance === null ? "🔁 Perpanjang" : "🎟 Isi ulang token", callback_data: `k:renew:${id}`, ...(live && (balance === null || balance.left > 0) ? {} : { style: "success" as const }) }, ...(live ? [{ text: "🗑 Hapus", callback_data: `k:del:${id}`, style: "danger" as const }] : [])],
    [KEYS, HOME],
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
  if (balance !== null) return `🎟 Sisa token: <b>${tokens(balance.left)}</b> dari ${tokens(balance.quota)}\n${bar(balance.quota === 0 ? 0 : balance.left / balance.quota)}`;
  if (key.fairUseDailyTokens === null) return `${E.infinity} Unlimited, bebas pakai`;
  return `${E.infinity} Unlimited · fair use <b>${tokens(deps.abuse?.liveUsage(key.apiKeyId) ?? 0)}</b> / ${tokens(key.fairUseDailyTokens)} token hari ini`;
}

/** Live-capable per-key usage frame. */
async function keyUsageFrame(deps: BotDeps, key: OwnedKey, frame: number, live: boolean): Promise<Frame> {
  const totals = await deps.telemetry.getApiKeyTotals(key.apiKeyId).catch(() => null);
  const spin = live ? ["⠋", "⠙", "⠹", "⠸", "⠼", "⠴", "⠦", "⠧", "⠇", "⠏"][frame % 10] ?? "⠋" : "⏸";
  const text =
    `${E.stats} <b>Pemakaian key</b> ${spin}\n` +
    `<code>${esc(key.keyPrefix)}…</code> · ${esc(key.label ?? key.packageName)}\n${DIV}\n` +
    `${E.bolt} Total request: <b>${(totals?.totalRequests ?? 0).toLocaleString("id-ID")}</b>\n` +
    `${E.ok} Sukses: <b>${(totals?.successCount ?? 0).toLocaleString("id-ID")}</b>  ·  ${E.reject} Error: <b>${(totals?.errorCount ?? 0).toLocaleString("id-ID")}</b>\n` +
    `${E.infinity} Token total: <b>${tokens(totals?.totalTokens ?? 0)}</b>\n` +
    `${E.calendar} Hari ini: <b>${tokens(totals?.dailyTokens ?? 0)}</b>  ·  Bulan ini: <b>${tokens(totals?.monthlyTokens ?? 0)}</b>`;
  const id = key.apiKeyId;
  const keyboard: InlineButton[][] = [
    [live ? { text: "⏹ Hentikan live", callback_data: `k:liveStop:${id}`, style: "danger" } : { text: "📊 Live lagi", callback_data: `k:live:${id}`, style: "success" }],
    [{ text: "🧪 Tes key", callback_data: `k:test:${id}` }, { text: "⬅️ Kembali", callback_data: `k:show:${id}` }],
  ];
  return { text, keyboard };
}

/** Sends one tiny sample request through the gateway with the buyer's own key, then shows the result. */
async function testKey(deps: BotDeps, target: Target, key: OwnedKey): Promise<void> {
  const back: InlineButton = { text: "⬅️ Kembali", callback_data: `k:show:${key.apiKeyId}` };
  const credential = await deps.apiKeys.credential(key.apiKeyId);
  if (!credential?.key) return show(deps, target, `${E.warn} Key tidak bisa diuji. Coba <b>Ganti key</b> dulu.`, [[back]]);
  const models = await deps.catalog.list();
  const model = models[0]?.id;
  if (model === undefined) return show(deps, target, `${E.warn} Belum ada model aktif untuk diuji.`, [[back]]);
  const origin = deps.config.publicOrigin.replace(/\/$/, "");
  await toast(deps, target, "Menguji key…");
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 20_000);
  try {
    const response = await fetch(`${origin}/v1/chat/completions`, {
      method: "POST",
      headers: { "content-type": "application/json", authorization: `Bearer ${credential.key}` },
      body: JSON.stringify({ model, messages: [{ role: "user", content: "Balas singkat: halo" }], max_tokens: 32 }),
      signal: controller.signal,
    });
    // The gateway speaks OpenAI/Anthropic JSON; narrow only the fields shown here.
    const parsed = (await response.json().catch(() => null)) as { error?: { message?: string }; choices?: Array<{ message?: { content?: string } }>; content?: Array<{ text?: string }> } | null;
    if (!response.ok) {
      const message = parsed?.error?.message ?? `HTTP ${response.status}`;
      return show(deps, target, `${E.reject} <b>Tes gagal</b>\nModel <code>${esc(model)}</code>\n\n<blockquote>${esc(String(message).slice(0, 300))}</blockquote>`, [[{ text: "🔁 Tes lagi", callback_data: `k:test:${key.apiKeyId}` }, back]]);
    }
    const reply = parsed?.choices?.[0]?.message?.content ?? parsed?.content?.[0]?.text ?? "(tidak ada teks)";
    return show(deps, target, `${E.ok} <b>Key berfungsi!</b>\nModel <code>${esc(model)}</code>\n\n${E.robot} Balasan:\n<blockquote>${esc(String(reply).slice(0, 500))}</blockquote>`, [[{ text: "🔁 Tes lagi", callback_data: `k:test:${key.apiKeyId}` }, back]]);
  } catch {
    return show(deps, target, `${E.warn} Tes tidak selesai (timeout / jaringan). Coba lagi sebentar.`, [[{ text: "🔁 Coba lagi", callback_data: `k:test:${key.apiKeyId}` }, back]]);
  } finally {
    clearTimeout(timer);
  }
}

async function showTopModels(deps: BotDeps, target: Target): Promise<void> {
  const breakdown = await deps.telemetry.getBreakdown({ from: new Date(Date.now() - 30 * 86_400_000).toISOString() }, "model").catch(() => ({ rows: [] as Array<{ name: string; requests: number; total: number }> }));
  const rows = [...breakdown.rows].sort((left, right) => right.requests - left.requests).slice(0, 10);
  const body = rows.length === 0
    ? "<i>Belum ada data pemakaian.</i>"
    : rows.map((row, index) => `${["🥇", "🥈", "🥉"][index] ?? `${index + 1}.`} <code>${esc(row.name)}</code>\n   ${E.bolt} ${row.requests.toLocaleString("id-ID")} req · ${tokens(row.total)} token`).join("\n");
  await show(deps, target, `${E.trophy} <b>Model populer</b> <i>(30 hari)</i>\n<i>Model paling sering dipakai semua pengguna — semuanya bisa kamu akses dengan satu key.</i>\n\n${body}`, [
    [{ text: "🧠 Semua model", callback_data: "s:models" }, { text: "🛒 Beli paket", callback_data: "m:buy", style: "success" }],
    [{ text: "🔄 Muat ulang", callback_data: "s:top" }, HOME],
  ]);
}

async function handleKeyAction(deps: BotDeps, target: Target, user: BotUser, action: string, keyId: string): Promise<void> {
  const key = await deps.store.getKey(keyId);
  // Ownership is checked on every action; callback data is only a request.
  if (key === null || key.telegramId !== user.telegramId) return show(deps, target, "Key tidak ditemukan.", [[KEYS]]);
  if (action === "show") return showKey(deps, target, key);
  if (action === "renew") return showPackages(deps, target, keyId);
  if (action === "unban") return buyerUnban(deps, target, user.telegramId, keyId);
  if (!running(key)) return show(deps, target, "Masa aktif key ini sudah berakhir. Perpanjang dulu untuk mengelolanya.", [[{ text: "🔁 Perpanjang", callback_data: `k:renew:${keyId}`, style: "success" }], [HOME]]);
  const back: InlineButton = { text: "⬅️ Kembali", callback_data: `k:show:${keyId}` };
  switch (action) {
    case "live":
      return startAutoRefresh(deps, target, (frame, live) => keyUsageFrame(deps, key, frame, live));
    case "liveStop":
      return renderOnce(deps, target, (frame, live) => keyUsageFrame(deps, key, frame, live));
    case "test":
      return testKey(deps, target, key);
    case "reveal": {
      const credential = await deps.apiKeys.credential(keyId);
      if (!credential?.key) return show(deps, target, "Key tidak bisa ditampilkan. Gunakan Ganti key untuk membuat yang baru.", [[back]]);
      // A separate message, so it can be deleted without losing the menu.
      return send(deps, target.chatId, `${keyDeliveryText(deps, credential.key)}\n\n🔒 Ketuk untuk membuka. Jangan bagikan key ini.`, keyDeliveryButtons(deps, credential.key));
    }
    case "rot":
      return show(deps, target, "♻️ <b>Ganti key?</b>\n\nKey lama langsung berhenti bekerja. Masa aktif tetap sama, jadi aplikasimu perlu memakai key baru.", [[{ text: "✅ Ya, ganti key", callback_data: `k:rotY:${keyId}`, style: "danger" }], [back]]);
    case "rotY": {
      const rotated = await deps.apiKeys.rotate(keyId);
      const secret = (rotated.data as { key?: string } | undefined)?.key;
      if (!rotated.ok || secret === undefined) return show(deps, target, "Key gagal diganti. Coba lagi.", [[back]]);
      await toast(deps, target, "Key berhasil diganti");
      return show(deps, target, `${E.ok} <b>Key sudah diganti</b>\nKey lama tidak bisa dipakai lagi.\n\n${keyDeliveryText(deps, secret)}`, [...keyDeliveryButtons(deps, secret), [back]]);
    }
    case "pause":
      await deps.apiKeys.setActive(keyId, false);
      await toast(deps, target, "Key dijeda. Masa aktif tetap berjalan.", true);
      return showKey(deps, target, { ...key, active: false });
    case "resume":
      await deps.apiKeys.setActive(keyId, true);
      await toast(deps, target, "Key aktif kembali");
      return showKey(deps, target, { ...key, active: true });
    case "del":
      return show(deps, target, `${E.trash} <b>Hapus key ini?</b>\n\nKey langsung berhenti bekerja dan <b>sisa ${timeLeft(key.expiresAt)} masa aktifnya hangus</b>. Tindakan ini tidak bisa dibatalkan.`, [[{ text: "⚠️ Ya, hapus permanen", callback_data: `k:delY:${keyId}`, style: "danger" }], [back]]);
    case "delY":
      await deps.apiKeys.revoke(keyId);
      await deps.store.markKeyDeleted(keyId);
      await toast(deps, target, "Key dihapus");
      return show(deps, target, "Key sudah dihapus.", [[KEYS, HOME]]);
    case "name":
      await deps.store.setState(user.telegramId, "key_name", { keyId });
      return show(deps, target, `${E.edit} Kirim nama baru untuk key ini, maksimal 32 karakter.\nContoh: <code>Laptop kantor</code>`, [[back]]);
    case "mon": {
      const shared = await deps.apiKeys.share?.(keyId, { kind: "monitor", expiresAt: key.expiresAt });
      const url = (shared?.data as { url?: string } | undefined)?.url;
      if (url === undefined) return show(deps, target, "Link monitor belum tersedia.", [[back]]);
      return show(deps, target, `${E.stats} <b>Link monitor web</b>\n${esc(url)}\n\n<blockquote>Siapa pun yang punya link ini bisa melihat pemakaian key ini, tapi tidak melihat key-nya.</blockquote>`, [
        ...(isPublicUrl(url) ? [[{ text: "🌐 Buka monitor", url }]] : []),
        [{ text: "📋 Salin link", copy_text: { text: url } }],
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
  if (providers.length === 0) return show(deps, target, `${E.brain} <b>Status model</b>\n\nBelum ada model aktif saat ini.`, [[HOME]]);
  const healthy = new Map(health.map((row) => [row.provider, row.healthy > 0]));
  const activity = new Map(breakdown.rows.map((row) => [row.name, row]));
  // Colour by what the router actually did in the last 10 minutes.
  const icon = (provider: string): string => {
    if (healthy.get(provider) === false) return "🔴";
    const row = activity.get(provider);
    if (row !== undefined && row.errors > 0) return "🟠";
    if (row !== undefined && row.requests > 0) return "🟢";
    return "🟢";
  };
  const totalModels = providers.reduce((sum, provider) => sum + provider.ids.length, 0);
  const busy = [...activity.values()].filter((row) => row.requests > 0).length;
  await show(deps, target, `${E.brain} <b>Status model</b>\n<i>${totalModels} model dari ${providers.length} provider — semua bisa dipakai dengan satu key.</i>\n\n🟢 Normal   🟠 Ada error   🔴 Bermasalah\n${E.bolt} <b>${busy}</b> provider aktif dipakai (10 menit terakhir)\n\n${E.info} Pilih provider untuk melihat &amp; menyalin ID model.`, [
    ...providers.map(({ provider, ids }, index): InlineButton[] => [{ text: `${icon(provider)} ${provider} · ${ids.length} model${(activity.get(provider)?.requests ?? 0) > 0 ? ` · ${activity.get(provider)?.requests} req` : ""}`, callback_data: `s:prov:${index}:0` }]),
    [{ text: "📈 Status per model", callback_data: "s:status", style: "primary" }, { text: "🏆 Model populer", callback_data: "s:top" }],
    [{ text: "🔄 Muat ulang", callback_data: "s:models" }, HOME],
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
  await show(deps, target, `${E.brain} <b>${esc(entry.provider)}</b>\n<i>${entry.ids.length} model · ketuk salah satu untuk menyalin ID-nya.</i>`, [
    ...shown.map((id): InlineButton[] => [{ text: `📋 ${id}`, copy_text: { text: id.slice(0, 256) } }]),
    ...(nav.length === 0 ? [] : [nav]),
    [{ text: "⬅️ Provider", callback_data: "s:models" }, HOME],
  ]);
}

async function showTraffic(deps: BotDeps, target: Target): Promise<void> {
  const totals = await deps.telemetry.getUsageSummary({ from: new Date(Date.now() - 5 * 60_000).toISOString() });
  const ratio = totals.requests === 0 ? null : (totals.requests - totals.errors) / totals.requests;
  await show(deps, target, `${E.chartUp} <b>Trafik live</b>\n<i>Ringkasan 5 menit terakhir di gateway.</i>\n\n${E.bolt} Request: <b>${totals.requests}</b>\n${E.ok} Sukses: ${ratio === null ? "-" : `${bar(ratio)} <b>${Math.round(ratio * 1000) / 10}%</b>`}\n${E.clock} Respons rata-rata: ${totals.requests === 0 ? "-" : `<b>${Math.round(totals.avgDurationMs)} ms</b>`}\n\n${E.info} Diperbarui ${dateTime(new Date())}`, [[{ text: "🔄 Muat ulang", callback_data: "s:traffic" }, HOME]]);
}

async function showPromos(deps: BotDeps, target: Target): Promise<void> {
  const promos = await deps.store.listPromos(true);
  if (promos.length === 0) return show(deps, target, `${E.promo} <b>Promo</b>\n\nBelum ada promo yang berjalan.`, [[HOME]]);
  await show(deps, target, `${E.promo} <b>Promo berjalan</b>\n<i>Pakai kodenya saat memilih paket untuk dapat potongan harga.</i>\n\n${promos.map((promo) => `${E.gem} <code>${esc(promo.code)}</code> — diskon <b>${promo.percent}%</b>${promo.expiresAt === null ? "" : `\n${E.clock} Berlaku sampai ${dateTime(promo.expiresAt)}`}`).join(`\n${DIV}\n`)}`, [
    ...promos.slice(0, 6).map((promo): InlineButton[] => [{ text: `📋 Salin ${promo.code}`, copy_text: { text: promo.code } }]),
    [{ text: "🛒 Beli paket", callback_data: "m:buy", style: "success" }],
    [HOME],
  ]);
}

const GUIDES: Readonly<Record<string, { readonly label: string; readonly code: (origin: string) => string }>> = {
  curl: { label: "cURL", code: (o) => `curl ${o}/v1/chat/completions \\\n  -H "Authorization: Bearer YOUR_API_KEY" \\\n  -H "Content-Type: application/json" \\\n  -d '{"model":"MODEL_ID","messages":[{"role":"user","content":"Halo"}]}'` },
  py: { label: "Python", code: (o) => `from openai import OpenAI\n\nclient = OpenAI(base_url="${o}/v1", api_key="YOUR_API_KEY")\nreply = client.chat.completions.create(\n    model="MODEL_ID",\n    messages=[{"role": "user", "content": "Halo"}],\n)\nprint(reply.choices[0].message.content)` },
  claude: { label: "Claude Code", code: (o) => `export ANTHROPIC_BASE_URL="${o}"\nexport ANTHROPIC_AUTH_TOKEN="YOUR_API_KEY"\nclaude` },
  oc: { label: "opencode", code: (o) => `// ~/.config/opencode/opencode.json\n{\n  "$schema": "https://opencode.ai/config.json",\n  "provider": {\n    "omop": {\n      "npm": "@ai-sdk/openai-compatible",\n      "name": "Oh My Omop",\n      "options": {\n        "baseURL": "${o}/v1",\n        "apiKey": "YOUR_API_KEY"\n      },\n      "models": {\n        "MODEL_ID": { "name": "MODEL_ID" }\n      }\n    }\n  }\n}\n\n// Lalu pilih model: /models -> omop/MODEL_ID` },
  cline: { label: "Cline / Roo", code: (o) => `API Provider : OpenAI Compatible\nBase URL     : ${o}/v1\nAPI Key      : YOUR_API_KEY\nModel ID     : MODEL_ID\n\n(Settings -> API Configuration)` },
  node: { label: "Node.js", code: (o) => `import OpenAI from "openai";\n\nconst client = new OpenAI({ baseURL: "${o}/v1", apiKey: "YOUR_API_KEY" });\nconst reply = await client.chat.completions.create({\n  model: "MODEL_ID",\n  messages: [{ role: "user", content: "Halo" }],\n});\nconsole.log(reply.choices[0].message.content);` },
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
  return show(deps, target, `${E.guide} <b>Panduan pakai</b>\n<i>Cukup ganti base URL &amp; API key — kodemu yang lama tetap jalan.</i>\n\n${E.globe} <b>Base URL</b>\n<code>${esc(origin)}/v1</code>\n\n${E.idea} <b>Contoh ${esc(selected?.label)}</b>\n<pre>${esc(code)}</pre>\n\n<blockquote expandable>${E.ok} <b>Format yang didukung</b>\nPOST /v1/chat/completions\nPOST /v1/responses\nPOST /v1/messages\n\n${E.brain} Ambil ID model dari menu Model, lalu ganti <code>MODEL_ID</code> &amp; <code>YOUR_API_KEY</code>.</blockquote>`, [
    ...chunk(Object.entries(GUIDES).map(([id, guide]): InlineButton => ({ text: `${guide === selected ? "✅ " : ""}${guide.label}`, callback_data: `g:guide:${id}` })), 3),
    [{ text: "📋 Salin base URL", copy_text: { text: `${origin}/v1` } }, { text: "🧠 Lihat model", callback_data: "s:models" }],
    [HOME],
  ]);
}

async function showHelp(deps: BotDeps, target: Target): Promise<void> {
  const contact = await deps.store.getSetting("support_contact");
  const faq: Array<[string, string, string]> = [
    [E.infinity, "Apa beda paket unlimited dan per token?", "Unlimited: bebas pakai sampai masa aktif habis (beberapa paket punya batas wajar harian untuk mencegah penyalahgunaan). Per token: kamu beli saldo token; key berhenti saat saldo habis dan bisa diisi ulang kapan saja dari menu Key saya, sisa saldo tetap terbawa. Token cache dihitung jauh lebih murah."],
    [E.rocket, "Kapan key saya dikirim?", "Lewat pembayaran otomatis (QRIS gateway) key langsung dikirim begitu pembayaran terdeteksi. Lewat verifikasi manual, key dikirim setelah admin mengecek bukti bayar."],
    [E.brain, "Model apa saja yang bisa dipakai?", "Semua model yang aktif di menu Model — satu key untuk semuanya, kompatibel OpenAI & Anthropic."],
    [E.gear, "Apakah kodeku perlu diubah banyak?", "Tidak. Cukup ganti base URL dan API key. Format OpenAI Chat Completions, Responses, dan Anthropic Messages didukung."],
    [E.key, "Key bocor, harus bagaimana?", "Buka Key saya → pilih key → Ganti key. Key lama langsung mati dan kamu dapat key baru dengan masa aktif yang sama."],
    [E.calendar, "Kalau masa aktif habis?", "Key berhenti bekerja. Perpanjang lewat menu Key saya untuk mengaktifkannya lagi tanpa kehilangan pengaturan."],
  ];
  await show(deps, target, `${E.help} <b>Pusat bantuan</b>\n<i>Ketuk pertanyaan untuk membuka jawabannya.</i>\n\n${faq.map(([emo, q, a]) => `<blockquote expandable>${emo} <b>${esc(q)}</b>\n${esc(a)}</blockquote>`).join("\n")}${contact === null ? "" : `\n\n${E.help} Masih bingung? Hubungi ${esc(contact)}`}`, [
    [{ text: "✉️ Tulis pesan ke admin", callback_data: "h:write", style: "primary" }],
    [{ text: "💬 Tiket saya", callback_data: "h:list" }, HOME],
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
    return toast(deps, target, "Pesan dihapus");
  }
  if (route === "k:list") return showKeys(deps, target, user.telegramId);
  if (route === "s:models") return showModels(deps, target);
  if (route === "s:status") return showModelStatus(deps, target, "buyer", Number(a ?? 0), b !== "stop");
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
    return show(deps, target, "✉️ Kirim pesanmu sekarang, nanti diteruskan ke admin.", [[{ text: "⬅️ Batal", callback_data: "h:help" }]]);
  }
  if (route === "b:pkg" && a !== undefined) return showPackage(deps, target, a, b ?? null, null, user.telegramId);
  if (route === "b:promo" && a !== undefined) {
    await deps.store.setState(user.telegramId, "promo_code", { pkgId: a, renewKeyId: b === "-" || b === undefined ? null : b });
    return show(deps, target, "🎟 Kirim kode promo kamu.", [[{ text: "⬅️ Kembali", callback_data: `b:pkg:${a}` }]]);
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
    if (closed === null) return toast(deps, target, "Pesanan ini sudah tidak bisa dibatalkan.", true);
    await toast(deps, target, "Pesanan dibatalkan");
    return send(deps, target.chatId, `${E.cancel} Pesanan <code>${esc(a)}</code> dibatalkan.`, [[{ text: "🛒 Beli paket", callback_data: "m:buy", style: "success" }], [HOME]]);
  }
  if (await handleGrowthBuyerCallback(deps, target, user, route, a)) return;
  if (scope === "k" && action !== undefined && a !== undefined) return handleKeyAction(deps, target, user, action, a);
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
        await send(deps, target.chatId, "📸 Kirim bukti pembayaran dalam bentuk <b>foto</b>.");
        return true;
      }
      const order = await deps.store.submitProof(orderId, user.telegramId, photo);
      await deps.store.setState(user.telegramId, null);
      if (order === null) {
        await send(deps, target.chatId, "Pesanan ini sudah tidak menunggu pembayaran.", [[HOME]]);
        return true;
      }
      await showOrder(deps, target, order);
      for (const adminId of await adminIds(deps)) {
        await deps.client.call("sendPhoto", {
          chat_id: adminId,
          photo,
          caption: `${E.order} <b>Bukti pembayaran baru</b>\n\n<code>${esc(order.id)}</code>\n👤 ${esc(user.firstName)} ${user.username === null ? "" : `@${esc(user.username)}`} (<code>${user.telegramId}</code>)\n📦 ${esc(order.packageName)}${order.renewApiKeyId === null ? "" : " · perpanjangan"}\n${E.money} <b>${idr(order.amountIdr)}</b>${order.promoCode === null ? "" : `\n🎟 ${esc(order.promoCode)}`}`,
          parse_mode: "HTML",
          reply_markup: { inline_keyboard: [[{ text: "✅ Setujui", callback_data: `a:ok:${order.id}`, style: "success" }, { text: "❌ Tolak", callback_data: `a:no:${order.id}`, style: "danger" }], [{ text: "👤 Lihat pembeli", callback_data: `a:u:${user.telegramId}` }]] },
        }).catch((error: unknown) => console.warn(`[telegram] proof forward failed: ${String(error)}`));
      }
      return true;
    }
    case "promo_code": {
      const pkgId = String(user.stateData.pkgId ?? "");
      const renewKeyId = typeof user.stateData.renewKeyId === "string" ? user.stateData.renewKeyId : null;
      await deps.store.setState(user.telegramId, null);
      const code = text.toUpperCase();
      if (!/^[A-Z0-9_-]{2,16}$/.test(code)) {
        await send(deps, target.chatId, `❌ ${PROMO_ERRORS.not_found}`, [[{ text: "⬅️ Kembali", callback_data: `b:pkg:${pkgId}` }]]);
        return true;
      }
      await showPackage(deps, target, pkgId, renewKeyId, code, user.telegramId);
      return true;
    }
    case "support":
      await submitTicket(deps, user, target.chatId, text);
      return true;
    case "key_name": {
      const keyId = String(user.stateData.keyId ?? "");
      const owned = await deps.store.getKey(keyId);
      await deps.store.setState(user.telegramId, null);
      if (owned === null || owned.telegramId !== user.telegramId) return true;
      const back: Keyboard = [[{ text: "⬅️ Kembali", callback_data: `k:show:${keyId}` }]];
      if (text === "" || text.length > 32) {
        await send(deps, target.chatId, "Nama harus 1 sampai 32 karakter.", back);
        return true;
      }
      await deps.store.setKeyLabel(keyId, text);
      await send(deps, target.chatId, `${E.ok} Nama key diperbarui.`, back);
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
