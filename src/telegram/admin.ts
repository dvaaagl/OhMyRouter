import type { InlineButton, Keyboard } from "./client.js";
import { shopClosedSince } from "./shop-open.js";
import { TelegramApiError } from "./client.js";
import { adminIds, send, sendInLang, sendPhotoScreen, show, toast, trackScreen, type BotDeps, type Target } from "./context.js";
import { t } from "./i18n.js";
import { bar, dateTime, DIV, E, esc, idr, namedModels, parseIdr, requestLimitsLine, tokens } from "./format.js";
import type { TelegramMessage } from "./buyer.js";
import { handleGrowthAdminCallback, handleGrowthAdminState } from "./admin-growth.js";
import { approveOrder, rejectOrder } from "./growth.js";
import { fulfilOrder } from "./orders.js";
import { renderOnce, SPIN, startAutoRefresh, startLiveMonitor, showMonitorStopped, stopLive, type Frame } from "./live.js";
import type { BotUser, StoreOrder, StorePackage } from "./store.js";
import { timeLeft } from "./reports.js";
import { showModelStatus } from "./model-status.js";
import { adminKeyAbuseButtons, handleAbuseAdminCallback, reasonLabel } from "./abuse.js";

const ADMIN_HOME: InlineButton = { text: "🛠 Panel penjual", callback_data: "a:home" };
const ORDERS: InlineButton = { text: "📥 Pesanan", callback_data: "a:orders" };
const REJECT_REASONS = ["Nominal tidak sesuai", "Bukti tidak jelas", "Pembayaran belum masuk"];
const PACKAGE_FIELDS: Readonly<Record<string, { readonly label: string; readonly prompt: string }>> = {
  name: { label: "✏️ Nama", prompt: "Kirim nama paket baru." },
  price: { label: "💰 Harga", prompt: "Kirim harga dalam rupiah, misalnya 13500." },
  days: { label: "📅 Masa aktif", prompt: "Kirim masa aktif dalam hari." },
  parallel: { label: "⚡ Paralel", prompt: "Kirim jumlah request paralel." },
  rpm: { label: "🚦 RPM", prompt: "Kirim batas request per menit per key, misalnya 60. Kirim 0 untuk tanpa batas (memakai Default RPM toko kalau diatur)." },
  ips: { label: "🌐 Batas IP", prompt: "Kirim jumlah IP aktif per key. Kirim 0 untuk tanpa batas." },
  tokens: { label: "🎟 Jenis / token", prompt: "Kirim jumlah token untuk paket <b>per token</b>, misalnya 10000000 (10 juta). Pembeli bisa pakai sampai saldo habis atau masa aktif lewat.\nKirim <b>0</b> untuk paket <b>unlimited</b> (bebas pakai sampai masa aktif habis)." },
  fairuse: { label: "📏 Batas wajar", prompt: "Khusus paket unlimited. Kirim batas wajar harian dalam token berbobot, misalnya 5000000 (5 juta). Lewat batas = auto-ban. Kirim 0 untuk benar-benar bebas (tanpa batas harian)." },
  maxin: { label: "📥 Maks token/request", prompt: "Kirim batas token input per request, misalnya 64000. Request yang lebih besar ditolak dengan pesan jelas, supaya satu pembeli tidak menghabiskan jatah upstream. Kirim 0 untuk tanpa batas." },
  slots: { label: "🤝 Reseller", prompt: "Kirim jumlah sub-key yang boleh dibuat pembeli paket ini, misalnya 10. Paket jadi <b>paket reseller</b>: tampil di menu Reseller, key-nya tanpa notice anti-reseller, dan sub-key ikut batas IP paket ini.\nKirim <b>0</b> untuk menjadikannya paket biasa lagi." },
  models: { label: "🧠 Model", prompt: "Kirim nama model yang boleh dipakai, pisahkan dengan koma, misalnya:\n<code>subq-savant-latest, subq-savant-1.4</code>\nKirim <b>semua</b> untuk mengizinkan semua model yang dijual." },
};

/** One-line billing summary of a package. */
export function packageKindLine(pkg: StorePackage): string {
  if (pkg.kind === "token" && pkg.tokenQuota !== null) return `🎟 Per token: ${tokens(pkg.tokenQuota)} token`;
  return pkg.fairUseDailyTokens === null ? "♾ Unlimited, bebas pakai" : `♾ Unlimited, fair use ${tokens(pkg.fairUseDailyTokens)} token/hari`;
}

async function readiness(deps: BotDeps): Promise<string[]> {
  const [qris, models, packages, closed] = await Promise.all([deps.store.getSetting("qris_file_id"), Promise.resolve(deps.catalog.list()), deps.store.listPackages(), shopClosedSince(deps)]);
  const issues: string[] = [];
  if (deps.gateway === null && qris === null) issues.push("Gambar QRIS belum diunggah, pembeli belum bisa membayar");
  if (models.length === 0) issues.push("Belum ada model aktif untuk dijual");
  if (packages.length === 0) issues.push("Belum ada paket yang dijual");
  if (closed !== null) issues.push("Toko sedang TUTUP, pembeli tidak bisa beli");
  if ((await deps.store.getSetting("maintenance")) === "on") issues.push("Mode perawatan sedang aktif");
  return issues;
}

async function showAdminHome(deps: BotDeps, target: Target): Promise<void> {
  const closed = (await shopClosedSince(deps)) !== null;
  const [stats, issues, traffic, waiting] = await Promise.all([
    deps.store.stats(),
    readiness(deps),
    deps.telemetry.getUsageSummary({ from: new Date(Date.now() - 5 * 60_000).toISOString() }).catch(() => null),
    deps.shop.waitingTickets(),
  ]);
  const pending = stats.pendingReview;
  const badge = (count: number): string => (count > 0 ? ` (${count})` : "");
  const urgent = (count: number) => (count > 0 ? { style: "danger" as const } : {});
  const todo = [...(pending > 0 ? [`${E.order} <b>${pending}</b> pesanan menunggu dicek`] : []), ...(waiting > 0 ? [`${E.help} <b>${waiting}</b> tiket menunggu jawaban`] : []), ...issues.map((issue) => `${E.warn} ${esc(issue)}`)];
  await show(deps, target, `${E.crown} <b>Panel penjual</b>\n\n<blockquote>${E.money} Omzet hari ini <b>${idr(stats.revenueToday)}</b>\n${E.chartUp} 7 hari <b>${idr(stats.revenue7d)}</b> · 30 hari <b>${idr(stats.revenue30d)}</b>\n${E.key} Key aktif <b>${stats.activeKeys}</b>\n${E.users} Pengguna <b>${stats.users}</b> (+${stats.newUsers7d} minggu ini)\n${E.bolt} Request 5 menit <b>${traffic?.requests ?? "-"}</b></blockquote>\n\n${todo.length === 0 ? `${E.ok} <b>Semua beres, toko siap berjualan.</b>` : `<b>Perlu tindakan</b>\n${todo.join("\n")}`}`, [
    [{ text: `📥 Pesanan${badge(pending)}`, callback_data: "a:orders", ...urgent(pending) }, { text: `✉️ Tiket${badge(waiting)}`, callback_data: "a:tix", ...urgent(waiting) }],
    [closed ? { text: "🟢 Buka toko (sekarang TUTUP)", callback_data: "a:shop", style: "success" } : { text: "🔴 Tutup toko (sekarang BUKA)", callback_data: "a:shop" }],
    // Every admin tool sits on this one screen, no sub-menus.
    [{ text: "🛰 Live monitor", callback_data: "a:live", style: "success" }, { text: "📈 Status model", callback_data: "a:status", style: "success" }, { text: "📈 Trafik", callback_data: "a:traffic", style: "success" }],
    [{ text: "📦 Paket", callback_data: "a:pkgs", style: "primary" }, { text: "🎟 Promo", callback_data: "a:promos", style: "primary" }, { text: "🆓 Free trial", callback_data: "a:tri", style: "primary" }],
    [{ text: "👥 Cari pembeli", callback_data: "a:users" }, { text: "⏳ Akan habis", callback_data: "a:exp" }, { text: "🏆 Top pembeli", callback_data: "a:tb" }],
    [{ text: "📣 Broadcast", callback_data: "a:bc" }, { text: "🎁 Kompensasi", callback_data: "a:comp" }, { text: "👥 Undang teman", callback_data: "a:ref" }],
    [{ text: "📊 Laporan omzet", callback_data: "a:stats" }, { text: "💰 Untung paket", callback_data: "a:prof" }, { text: "📈 Corong", callback_data: "a:fun" }],
    [{ text: "🧠 Provider", callback_data: "a:health" }, { text: "🏆 Top model", callback_data: "a:tm:1" }, { text: "🚨 Abuse", callback_data: "a:ab" }],
    [{ text: "🛠 Maintenance", callback_data: "a:mt" }, { text: "⚙️ Pengaturan", callback_data: "a:set" }, { text: "🔄 Muat ulang", callback_data: "a:home" }],
    [{ text: "🛒 Lihat sebagai pembeli", callback_data: "m:home" }],
  ]);
}

const nf = (value: number): string => Math.round(value).toLocaleString("id-ID");

function storeHost(deps: BotDeps): string {
  try {
    return new URL(deps.config.publicOrigin).host;
  } catch {
    return "omop";
  }
}

const TM_DEFAULT = { days: 1, label: "24 jam" };
const TM_WINDOWS: Readonly<Record<string, { readonly days: number; readonly label: string }>> = {
  "1": { days: 1, label: "24 jam" },
  "7": { days: 7, label: "7 hari" },
  "30": { days: 30, label: "30 hari" },
};

/** The most-used models leaderboard, from real router telemetry. */
async function topModelsBoard(deps: BotDeps, key: string): Promise<Frame> {
  const selKey = TM_WINDOWS[key] ? key : "1";
  const win = TM_WINDOWS[selKey] ?? TM_DEFAULT;
  const breakdown = await deps.telemetry.getBreakdown({ from: new Date(Date.now() - win.days * 86_400_000).toISOString() }, "model");
  const named = namedModels(breakdown.rows);
  const rows = [...named].sort((left, right) => right.requests - left.requests).slice(0, 10);
  const totReq = named.reduce((sum, row) => sum + row.requests, 0);
  const totTok = named.reduce((sum, row) => sum + row.total, 0);
  const header = " #  Model                       Requests          Tokens";
  const line = "──────────────────────────────────────────────────────────";
  const table = rows.length === 0
    ? "Belum ada pemakaian pada rentang ini."
    : [header, line, ...rows.map((row, index) => `${String(index + 1).padStart(2)}  ${row.name.slice(0, 25).padEnd(25)} ${nf(row.requests).padStart(9)} ${nf(row.total).padStart(15)}`)].join("\n");
  const text = `${E.trophy} <b>TOP MODEL</b>\n${DIV}\n${E.calendar} ${win.label} · ${esc(storeHost(deps))}\n\nTotal: <b>${nf(totReq)}</b> request · <b>${nf(totTok)}</b> token\n\n<pre>${esc(table)}</pre>\n${DIV}\n<i>Satu API key untuk semua model, OpenAI &amp; Anthropic compatible.</i>`;
  const keyboard: Keyboard = [
    Object.entries(TM_WINDOWS).map(([k, w]): InlineButton => ({ text: `${k === selKey ? "✅ " : ""}${w.label}`, callback_data: `a:tm:${k}` })),
    [{ text: "🔄 Muat ulang", callback_data: `a:tm:${selKey}` }, { text: "🛰 Live", callback_data: "a:live" }],
    [ADMIN_HOME],
  ];
  return { text, keyboard };
}

/** Top paying buyers in the last 30 days. */
async function topBuyersBoard(deps: BotDeps): Promise<Frame> {
  const buyers = await deps.store.topBuyers(30, 10);
  const total = buyers.reduce((sum, buyer) => sum + buyer.spent, 0);
  const body = buyers.length === 0
    ? "Belum ada pembeli berbayar 30 hari terakhir."
    : buyers.map((buyer, index) => `${["🥇", "🥈", "🥉"][index] ?? `${index + 1}.`} <b>${esc(buyer.name || "Tanpa nama")}</b>${buyer.username === null ? "" : ` @${esc(buyer.username)}`}\n   ${E.money} ${idr(buyer.spent)} · ${buyer.orders} order · <code>${buyer.telegramId}</code>`).join("\n");
  const text = `${E.trophy} <b>Top pembeli</b> <i>(30 hari)</i>\n${DIV}\n${E.money} Total: <b>${idr(total)}</b> dari ${buyers.length} pembeli teratas\n\n${body}`;
  const keyboard: Keyboard = [
    ...buyers.slice(0, 6).map((buyer): InlineButton[] => [{ text: `👤 ${buyer.name || buyer.telegramId}`, callback_data: `a:u:${buyer.telegramId}` }]),
    [{ text: "🔄 Muat ulang", callback_data: "a:tb" }, ADMIN_HOME],
  ];
  return { text, keyboard };
}

/** Live-capable traffic frame (auto-refreshes when `live`). */
async function trafficFrame(deps: BotDeps, frame: number, live: boolean): Promise<Frame> {
  const from = new Date(Date.now() - 5 * 60_000).toISOString();
  const hour = new Date(Date.now() - 3_600_000).toISOString();
  const [recent, lastHour, models] = await Promise.all([deps.telemetry.getUsageSummary({ from }), deps.telemetry.getUsageSummary({ from: hour }), deps.telemetry.getBreakdown({ from: hour }, "model")]);
  const top = [...namedModels(models.rows)].sort((left, right) => right.requests - left.requests).slice(0, 5);
  const ratio = recent.requests === 0 ? null : (recent.requests - recent.errors) / recent.requests;
  const spin = live ? SPIN[frame % SPIN.length] ?? "⠋" : "⏸";
  const text = `${E.chartUp} <b>Trafik</b> ${spin}\n\n<b>${E.clock} 5 menit</b>\nRequest ${recent.requests} · error ${recent.errors}\n${ratio === null ? "Belum ada request" : `${bar(ratio)} ${Math.round(ratio * 100)}% sukses`}\nRata-rata ${Math.round(recent.avgDurationMs)} ms · p95 ${Math.round(recent.p95DurationMs)} ms\n${DIV}\n<b>${E.calendar} 1 jam</b>\nRequest ${lastHour.requests} · error ${lastHour.errors} · token ${tokens(lastHour.totalTokens)}\n${DIV}\n<b>${E.brain} Model teratas (1 jam)</b>\n${top.length === 0 ? "-" : top.map((row) => `<code>${esc(row.name)}</code> · ${row.requests} req · ${row.errors} err`).join("\n")}`;
  const keyboard: Keyboard = [
    [live ? { text: "⏹ Hentikan live", callback_data: "a:traffic:stop", style: "danger" } : { text: "🛰 Live", callback_data: "a:traffic:live", style: "success" }],
    [{ text: "🔄 Muat ulang", callback_data: "a:traffic" }, ADMIN_HOME],
  ];
  return { text, keyboard };
}

/** Live-capable orders-to-review frame (auto-refreshes when `live`). */
async function ordersFrame(deps: BotDeps, frame: number, live: boolean): Promise<Frame> {
  const orders = await deps.store.ordersToReview();
  const spin = live ? SPIN[frame % SPIN.length] ?? "⠋" : "⏸";
  const text = orders.length === 0
    ? `${E.order} <b>Pesanan</b> ${spin}\n\n${E.ok} Semua pesanan sudah diproses.`
    : `${E.order} <b>Pesanan perlu dicek</b> (${orders.length}) ${spin}\n<i>Pilih pesanan untuk melihat bukti pembayarannya.</i>`;
  const keyboard: Keyboard = [
    ...orders.map((order): InlineButton[] => [{ text: `${order.status === "fulfilling" ? "⚠️" : "🧾"} ${order.id} · ${order.packageName} · ${idr(order.amountIdr)}`, callback_data: `a:ord:${order.id}` }]),
    [live ? { text: "⏹ Hentikan live", callback_data: "a:orders:stop", style: "danger" } : { text: "🛰 Live", callback_data: "a:orders:live", style: "success" }],
    [{ text: "🔄 Muat ulang", callback_data: "a:orders" }, ADMIN_HOME],
  ];
  return { text, keyboard };
}

function reviewButtons(order: StoreOrder): Keyboard {
  return [
    [{ text: order.status === "fulfilling" ? "🔁 Coba proses lagi" : "✅ Setujui", callback_data: `a:ok:${order.id}`, style: "success" }, { text: "❌ Tolak", callback_data: `a:no:${order.id}`, style: "danger" }],
    [{ text: "👤 Lihat pembeli", callback_data: `a:u:${order.telegramId}` }],
    [ORDERS],
  ];
}

function orderCaption(order: StoreOrder): string {
  return `${E.order} <b>Pesanan</b> <code>${esc(order.id)}</code>\n\n${E.users} <code>${order.telegramId}</code>\n${E.buy} ${esc(order.packageName)}${order.renewApiKeyId === null ? "" : " · perpanjangan"}\n${E.money} <b>${idr(order.amountIdr)}</b>${order.promoCode === null ? "" : `\n${E.promo} ${esc(order.promoCode)}`}\n${E.clock} ${dateTime(order.createdAt)}${order.status === "fulfilling" ? `\n\n${E.warn} Proses sempat tertahan. Coba lagi aman, key tidak akan dobel.` : ""}`;
}

async function showOrderReview(deps: BotDeps, target: Target, orderId: string): Promise<void> {
  const order = await deps.store.getOrder(orderId);
  if (order === null) return show(deps, target, "Pesanan tidak ditemukan.", [[ORDERS]]);
  if (order.proofFileId !== null && order.proofFileId !== "free-promo") {
    await trackScreen(deps, target, await sendPhotoScreen(deps, target.chatId, order.proofFileId, orderCaption(order), reviewButtons(order)));
    return;
  }
  await show(deps, target, orderCaption(order), reviewButtons(order));
}

/** Marks a review card as finished, so no admin acts on it again. */
async function closeReviewCard(deps: BotDeps, target: Target, line: string): Promise<void> {
  if (target.messageId === null) return;
  await deps.client.call("editMessageReplyMarkup", { chat_id: target.chatId, message_id: target.messageId, reply_markup: { inline_keyboard: [[{ text: line, callback_data: "a:orders" }]] } }).catch(() => undefined);
}

async function reviewApprove(deps: BotDeps, target: Target, orderId: string, adminId: number): Promise<void> {
  const result = await approveOrder(deps, orderId, adminId);
  const id = `<code>${esc(orderId)}</code>`;
  if (result === "taken") {
    await closeReviewCard(deps, target, "ℹ️ Sudah diproses");
    return send(deps, target.chatId, `Pesanan ${id} sudah diproses admin lain atau tidak bisa disetujui.`, [[ORDERS]]);
  }
  if (result === "failed") return send(deps, target.chatId, `❌ Pesanan ${id} gagal diproses. Tekan Coba proses lagi dari menu Pesanan; key tidak akan dobel.`, [[ORDERS]]);
  await closeReviewCard(deps, target, "✅ Disetujui");
  if (result === "undelivered") return send(deps, target.chatId, `${E.warn} Pesanan ${id} lunas dan key aktif, tapi pesan ke pembeli gagal terkirim. Pembeli bisa membukanya dari menu Key saya.`, [[ORDERS, ADMIN_HOME]]);
  await toast(deps, target, "Pesanan disetujui, key terkirim");
  await send(deps, target.chatId, `${E.party} Pesanan ${id} selesai. Key sudah dikirim ke pembeli.`, [[ORDERS, ADMIN_HOME]]);
}

async function reviewReject(deps: BotDeps, target: Target, orderId: string, reason: string, adminId: number): Promise<void> {
  if (!(await rejectOrder(deps, orderId, reason, adminId))) return send(deps, target.chatId, "Pesanan sudah diproses dan tidak bisa ditolak.", [[ORDERS]]);
  await send(deps, target.chatId, `Pesanan <code>${esc(orderId)}</code> ditolak. Pembeli sudah diberi tahu.`, [[ORDERS, ADMIN_HOME]]);
}

async function showPackages(deps: BotDeps, target: Target): Promise<void> {
  const packages = await deps.store.listPackages(true);
  await show(deps, target, `${E.buy} <b>Paket</b>\n<i>Perubahan langsung tampil di bot &amp; website.</i>\n♾ Unlimited = bebas pakai sampai masa aktif habis. 🎟 Per token = saldo token, habis ya berhenti.`, [
    ...packages.map((pkg): InlineButton[] => [{ text: `${pkg.active ? "🟢" : "⚪️"}${pkg.recommended ? "⭐" : ""} ${pkg.resellerSlots !== null ? `🤝${pkg.resellerSlots}` : pkg.kind === "token" && pkg.tokenQuota !== null ? `🎟${tokens(pkg.tokenQuota)}` : "♾"} ${pkg.name} · ${idr(pkg.priceIdr)} · ${pkg.activeDays} hari`, callback_data: `a:pkg:${pkg.id}` }]),
    [{ text: "➕ Paket baru", callback_data: "a:pnew", style: "success" }],
    [ADMIN_HOME],
  ]);
}

async function showPackage(deps: BotDeps, target: Target, pkg: StorePackage): Promise<void> {
  await show(deps, target, `${E.gem} <b>${esc(pkg.name)}</b>   ${pkg.active ? "🟢 dijual" : "⚪️ disembunyikan"}${pkg.recommended ? ` · ${E.crown} rekomendasi` : ""}\n\n${E.money} ${idr(pkg.priceIdr)}\n${packageKindLine(pkg)}${pkg.resellerSlots === null ? "" : `\n🤝 Paket reseller: ${pkg.resellerSlots} sub-key, tanpa notice anti-reseller`}\n${E.calendar} ${pkg.activeDays} hari\n${E.bolt} ${pkg.maxConcurrent} request paralel\n🚦 ${pkg.rateLimitRpm === null ? "Tanpa batas RPM" : `${pkg.rateLimitRpm} request/menit`}\n${E.globe} ${pkg.maxIps === null ? "Tanpa batas IP" : `${pkg.maxIps} IP aktif`}\n${requestLimitsLine(pkg.maxInputTokens, pkg.models) ?? "📥 Tanpa batas token per request · 🧠 Semua model"}\n\n<i>Perubahan berlaku untuk pesanan berikutnya.</i>`, [
    ...Object.entries(PACKAGE_FIELDS).reduce<InlineButton[][]>((rows, [field, meta], index) => {
      const button: InlineButton = { text: meta.label, callback_data: `a:pe:${pkg.id}:${field}` };
      if (index % 2 === 0) rows.push([button]);
      else rows.at(-1)?.push(button);
      return rows;
    }, []),
    [{ text: pkg.active ? "🙈 Sembunyikan" : "👁 Jual lagi", callback_data: `a:pt:${pkg.id}:active` }, { text: pkg.recommended ? "☆ Lepas ⭐" : "⭐ Rekomendasi", callback_data: `a:pt:${pkg.id}:recommended` }],
    [{ text: "⬅️ Paket", callback_data: "a:pkgs" }],
  ]);
}

async function showPromos(deps: BotDeps, target: Target): Promise<void> {
  const promos = await deps.store.listPromos(false);
  const names = new Map((await deps.store.listPackages(true)).map((pkg) => [pkg.id, pkg.name] as const));
  await show(deps, target, `${E.promo} <b>Promo</b>\n<i>Kelola kode diskon buat pembeli. Tiap pembeli hanya bisa memakai satu kode sekali. Promo 100% langsung mengirim key tanpa bayar.</i>\n\n${promos.length === 0 ? "Belum ada promo." : promos.map((promo) => `${promo.active ? "🟢" : "⚪️"} <code>${esc(promo.code)}</code> · <b>${promo.percent >= 100 ? "GRATIS" : `${promo.percent}%`}</b> · dipakai ${promo.used}${promo.maxUses === null ? "" : `/${promo.maxUses}`}${promo.isPublic ? "" : " · 🤫 rahasia"}\n   📦 ${promo.packageIds === null ? "Semua paket" : esc(promo.packageIds.map((id) => names.get(id) ?? id).join(", "))}${promo.expiresAt === null ? "" : `\n   ${E.clock} sampai ${dateTime(promo.expiresAt)}`}`).join(`\n${DIV}\n`)}`, [
    ...promos.slice(0, 10).map((promo): InlineButton[] => [{ text: `${promo.active ? "⏸ Matikan" : "▶️ Aktifkan"} ${promo.code}`, callback_data: `a:pmt:${promo.code}` }, { text: "📋 Salin", copy_text: { text: promo.code } }]),
    [{ text: "➕ Promo baru", callback_data: "a:pmn", style: "success" }],
    [ADMIN_HOME],
  ]);
}

/** Promo wizard: each step picks one value with a button; the callback carries the choices so far. */
async function promoWizard(deps: BotDeps, target: Target, admin: BotUser, args: readonly string[]): Promise<void> {
  const [code, percent, plan, uses, days, visibility] = args;
  const back: InlineButton = { text: "⬅️ Batal", callback_data: "a:promos" };
  const header = `🎟 <b>Promo baru</b> <code>${esc(code)}</code>`;
  const off = percent === "100" ? "GRATIS (100%)" : `${percent}%`;
  if (percent === undefined) {
    return show(deps, target, `${header}\nLangkah 2 dari 6: besar diskon\n<i>100% = gratis, key langsung dikirim tanpa bayar.</i>`, [[10, 20, 30, 50].map((value): InlineButton => ({ text: `${value}%`, callback_data: `a:pmw:${code}:${value}` })), [{ text: "🎁 100% (gratis)", callback_data: `a:pmw:${code}:100`, style: "success" }], [back]]);
  }
  const packages = await deps.store.listPackages(true);
  const planName = plan === undefined || plan === "*" ? "Semua paket" : (packages.find((pkg) => pkg.id === plan)?.name ?? plan);
  if (plan === undefined) {
    return show(deps, target, `${header} · ${off}\nLangkah 3 dari 6: berlaku untuk paket apa?`, [
      [{ text: "📦 Semua paket", callback_data: `a:pmw:${code}:${percent}:*`, style: "primary" }],
      ...packages.slice(0, 20).map((pkg): InlineButton[] => [{ text: `${pkg.name} · ${idr(pkg.priceIdr)}`, callback_data: `a:pmw:${code}:${percent}:${pkg.id}` }]),
      [back],
    ]);
  }
  const head = `${header} · ${off} · ${esc(planName)}`;
  if (uses === undefined) {
    return show(deps, target, `${head}\nLangkah 4 dari 6: batas total pemakaian\n<i>Tiap pembeli tetap hanya bisa memakai sekali.</i>`, [[1, 10, 50, 100].map((value): InlineButton => ({ text: `${value}x`, callback_data: `a:pmw:${code}:${percent}:${plan}:${value}` })).concat({ text: "Tanpa batas", callback_data: `a:pmw:${code}:${percent}:${plan}:-` }), [back]]);
  }
  if (days === undefined) {
    return show(deps, target, `${head}\nLangkah 5 dari 6: durasi promo`, [[1, 3, 7, 30].map((value): InlineButton => ({ text: `${value} hari`, callback_data: `a:pmw:${code}:${percent}:${plan}:${uses}:${value}` })), [{ text: "Tanpa batas waktu", callback_data: `a:pmw:${code}:${percent}:${plan}:${uses}:-` }], [back]]);
  }
  if (visibility === undefined) {
    return show(deps, target, `${head}\nLangkah 6 dari 6: tampilkan di menu Promo?`, [[{ text: "📢 Publik", callback_data: `a:pmw:${code}:${percent}:${plan}:${uses}:${days}:public`, style: "success" }, { text: "🤫 Rahasia", callback_data: `a:pmw:${code}:${percent}:${plan}:${uses}:${days}:secret` }], [back]]);
  }
  const created = await deps.store.createPromo({ code: code ?? "", percent: Number(percent), maxUses: uses === "-" ? null : Number(uses), days: days === "-" ? null : Number(days), isPublic: visibility === "public", packageIds: plan === "*" ? null : [plan] });
  await toast(deps, target, created ? `Promo ${code} dibuat` : "Kode sudah dipakai", !created);
  await deps.store.setState(admin.telegramId, null);
  return showPromos(deps, target);
}

async function showUsers(deps: BotDeps, target: Target, admin: BotUser): Promise<void> {
  const users = await deps.store.recentUsers(8);
  await deps.store.setState(admin.telegramId, "user_find");
  await show(deps, target, `${E.users} <b>Pembeli</b>\n\n${E.search} Kirim <b>ID Telegram</b> atau <b>@username</b> untuk mencari, atau pilih dari pengguna terbaru di bawah.`, [
    ...users.map((user): InlineButton[] => [{ text: `${user.isBanned ? "🚫 " : ""}${user.firstName || "Tanpa nama"}${user.username === null ? "" : ` @${user.username}`}`, callback_data: `a:u:${user.telegramId}` }]),
    [ADMIN_HOME],
  ]);
}

async function showUser(deps: BotDeps, target: Target, user: BotUser): Promise<void> {
  const [keys, orders] = await Promise.all([deps.store.keysOf(user.telegramId), deps.store.ordersOf(user.telegramId, 5)]);
  const paid = orders.filter((order) => order.status === "paid").reduce((sum, order) => sum + order.amountIdr, 0);
  await show(deps, target, `${E.users} <b>${esc(user.firstName || "Tanpa nama")}</b> ${user.username === null ? "" : `@${esc(user.username)}`}\n<code>${user.telegramId}</code>${user.isBanned ? `\n${E.cancel} Diblokir` : ""}${user.isBlocked ? "\n🔕 Memblokir bot" : ""}\n${E.calendar} Bergabung ${dateTime(user.createdAt)}\n${E.money} Belanja 5 pesanan terakhir: <b>${idr(paid)}</b>\n${DIV}\n<b>${E.key} Key</b>\n${keys.length === 0 ? "-" : keys.map((key) => `${key.suspended ? "🚫" : key.expiredAt === null ? (key.active ? "🟢" : "⏸") : "⌛"} <code>${esc(key.keyPrefix)}…</code> ${esc(key.packageName)} · s/d ${dateTime(key.expiresAt)}${key.suspended ? `\n   🚫 ${esc(reasonLabel(key.suspendReason))}` : ""}\n   ${key.tokenQuota !== null ? `🎟 sisa ${tokens(Math.max(0, (deps.abuse?.tokenBalance(key.apiKeyId)?.quota ?? key.tokenQuota) - (deps.abuse?.tokenBalance(key.apiKeyId)?.used ?? key.tokenUsed)))} / ${tokens(key.tokenQuota)} token` : key.fairUseDailyTokens === null ? "♾ unlimited" : `📏 ${tokens(deps.abuse?.liveUsage(key.apiKeyId) ?? 0)} / ${tokens(key.fairUseDailyTokens)} hari ini`} · unban mandiri ${key.selfUnbanCount}x`).join("\n")}\n\n<b>${E.order} Pesanan terakhir</b>\n${orders.length === 0 ? "-" : orders.map((order) => `<code>${esc(order.id)}</code> ${esc(order.packageName)} · ${order.status}`).join("\n")}`, [
    ...keys.slice(0, 4).flatMap((key): InlineButton[][] => [
      [{ text: `➕ Hari ${key.keyPrefix}…`, callback_data: `a:kadd:${key.apiKeyId}` }, { text: "⛔ Cabut", callback_data: `a:krev:${key.apiKeyId}`, style: "danger" }],
      adminKeyAbuseButtons(key),
    ]),
    [{ text: "🎁 Beri paket", callback_data: `a:gift:${user.telegramId}`, style: "success" }, { text: "✉️ Kirim pesan", callback_data: `a:msg:${user.telegramId}` }],
    [user.isBanned ? { text: "✅ Buka blokir", callback_data: `a:unban:${user.telegramId}` } : { text: "🚫 Blokir", callback_data: `a:ban:${user.telegramId}`, style: "danger" }],
    [{ text: "⬅️ Pembeli", callback_data: "a:users" }, ADMIN_HOME],
  ]);
}

async function showSettings(deps: BotDeps, target: Target): Promise<void> {
  const [qris, maintenance, note, support, welcome, report, banner] = await Promise.all(["qris_file_id", "maintenance", "payment_note", "support_contact", "welcome_text", "daily_report", "welcome_banner"].map((key) => deps.store.getSetting(key)));
  const check = (ok: boolean): string => (ok ? "✅" : "▫️");
  await show(deps, target, `${E.gear} <b>Pengaturan</b>\n\n${E.card} Pembayaran: <b>${deps.gateway !== null ? "QRIS gateway otomatis" : deps.saweria != null ? `Saweria otomatis (saweria.co/${esc(deps.saweria.username)})` : "QRIS statis + cek admin"}</b>\n${check(qris !== null)} Gambar QRIS\n${check(note !== null)} Instruksi bayar custom\n${check(welcome !== null)} Teks sambutan custom\n${check(banner !== null)} Banner /start\n${check(support !== null)} Kontak bantuan${support === null ? "" : `: ${esc(support)}`}\n${DIV}\n${maintenance === "on" ? `🔴 <b>Mode perawatan aktif</b>` : `🟢 <b>Bot melayani pembeli</b>`}\n${check(report !== "off")} Laporan harian jam 07.00 WIB`, [
    [{ text: "🖼 Gambar QRIS", callback_data: "a:sqris" }, { text: "📝 Instruksi bayar", callback_data: "a:spay" }],
    [{ text: "👋 Teks sambutan", callback_data: "a:swel" }, { text: "☎️ Kontak", callback_data: "a:ssup" }],
    [{ text: "🎞 Banner /start", callback_data: "a:sban" }, ...(banner !== null ? [{ text: "🗑 Hapus banner", callback_data: "a:sbandel" }] : [])],
    [maintenance === "on" ? { text: "🟢 Matikan perawatan", callback_data: "a:smt", style: "success" } : { text: "🔴 Mode perawatan", callback_data: "a:smt", style: "danger" }],
    [{ text: report === "off" ? "📊 Nyalakan laporan harian" : "📊 Matikan laporan harian", callback_data: "a:sdr" }],
    [{ text: "👮 Kelola admin", callback_data: "a:admins" }],
    [ADMIN_HOME],
  ]);
}

async function showExpiring(deps: BotDeps, target: Target): Promise<void> {
  const keys = await deps.store.expiringKeys(3, 15);
  const users = new Map((await Promise.all([...new Set(keys.map((key) => key.telegramId))].map((id) => deps.store.getUser(id)))).flatMap((user) => (user === null ? [] : [[user.telegramId, user] as const])));
  const who = (telegramId: number): string => {
    const user = users.get(telegramId);
    return user?.username != null ? `@${user.username}` : user?.firstName || String(telegramId);
  };
  await show(deps, target, `${E.hourglass} <b>Key akan habis</b> <i>(3 hari ke depan)</i>\n\n${keys.length === 0 ? "Tidak ada key yang habis dalam 3 hari." : keys.map((key) => `${E.key} <code>${esc(key.keyPrefix)}…</code> · ${esc(who(key.telegramId))}\n${esc(key.packageName)} · sisa <b>${timeLeft(key.expiresAt)}</b>`).join(`\n${DIV}\n`)}\n\n<i>${E.info} Pembeli otomatis diingatkan H-3 dan H-1. Tombol di bawah mengirim pengingat tambahan.</i>`, [
    ...keys.slice(0, 10).map((key): InlineButton[] => [{ text: `🔔 Ingatkan ${who(key.telegramId)}`.slice(0, 60), callback_data: `a:remind:${key.apiKeyId}` }, { text: "👤", callback_data: `a:u:${key.telegramId}` }]),
    [{ text: "🔄 Muat ulang", callback_data: "a:exp" }, ADMIN_HOME],
  ]);
}

async function showAdmins(deps: BotDeps, target: Target): Promise<void> {
  const ids = await adminIds(deps);
  await show(deps, target, `${E.shield} <b>Admin</b>\n<i>Siapa saja yang bisa membuka panel penjual.</i>\n\n${ids.map((id) => `${E.users} <code>${id}</code>${deps.config.adminIds.includes(id) ? ` · ${E.crown} pemilik` : ""}`).join("\n")}`, [
    ...ids.filter((id) => !deps.config.adminIds.includes(id)).map((id): InlineButton[] => [{ text: `➖ Hapus ${id}`, callback_data: `a:adm-:${id}`, style: "danger" }]),
    [{ text: "➕ Tambah admin", callback_data: "a:adm+" }],
    [{ text: "⬅️ Pengaturan", callback_data: "a:set" }],
  ]);
}

async function runBroadcast(deps: BotDeps, adminChat: number, fromChat: number, messageId: number, audience: "all" | "active"): Promise<void> {
  const recipients = await deps.store.broadcastAudience(audience);
  const progress = await deps.client.call<{ message_id: number }>("sendMessage", { chat_id: adminChat, text: `📣 Mengirim broadcast…\n${bar(0)} 0/${recipients.length}` });
  let delivered = 0;
  let failed = 0;
  for (const [index, chatId] of recipients.entries()) {
    try {
      await deps.client.call("copyMessage", { chat_id: chatId, from_chat_id: fromChat, message_id: messageId });
      delivered += 1;
    } catch (error) {
      failed += 1;
      if (error instanceof TelegramApiError && error.code === 403) await deps.store.setBlocked(chatId);
      if (error instanceof TelegramApiError && error.retryAfterSeconds !== null) await Bun.sleep(error.retryAfterSeconds * 1000);
    }
    if ((index + 1) % 25 === 0) {
      await deps.client.call("editMessageText", { chat_id: adminChat, message_id: progress.message_id, text: `📣 Mengirim broadcast…\n${bar((index + 1) / recipients.length)} ${index + 1}/${recipients.length}` }).catch(() => undefined);
    }
    await Bun.sleep(40); // Stays under Telegram's limit of about 30 messages per second.
  }
  await show(deps, { chatId: adminChat, messageId: progress.message_id }, `${E.broadcast} <b>Broadcast selesai</b>\n\n${E.ok} Terkirim: <b>${delivered}</b>\n${E.reject} Gagal: <b>${failed}</b>`, [[ADMIN_HOME]]);
}

/**
 * Routes an admin callback. The caller has already verified admin rights.
 *
 * @param deps Bot dependencies.
 * @param target Where to respond.
 * @param admin The acting admin.
 * @param data Callback data.
 * @returns Resolves once handled.
 */
export async function handleAdminCallback(deps: BotDeps, target: Target, admin: BotUser, data: string): Promise<void> {
  const [, action, a, b, ...rest] = data.split(":");
  const prompt = async (state: string, text: string, stateData: Readonly<Record<string, unknown>> = {}, back = "a:home"): Promise<void> => {
    await deps.store.setState(admin.telegramId, state, stateData);
    await show(deps, target, text, [[{ text: "⬅️ Batal", callback_data: back }]]);
  };
  await deps.store.setState(admin.telegramId, null);
  stopLive(target.chatId);
  const showUserById = async (telegramId: number): Promise<void> => {
    const user = await deps.store.getUser(telegramId);
    if (user === null) await show(deps, target, "Pengguna tidak ditemukan.", [[ADMIN_HOME]]);
    else await showUser(deps, target, user);
  };
  if (await handleAbuseAdminCallback(deps, target, admin.telegramId, action ?? "", [a, b, ...rest].filter((part): part is string => part !== undefined), showUserById)) return;
  if (await handleGrowthAdminCallback(deps, target, admin, action ?? "", a)) return;
  switch (action) {
    case "home":
      return showAdminHome(deps, target);
    case "live":
      return a === "stop" ? showMonitorStopped(deps, target) : startLiveMonitor(deps, target);
    case "orders":
      return a === "live"
        ? startAutoRefresh(deps, target, (f, l) => ordersFrame(deps, f, l))
        : renderOnce(deps, target, (f, l) => ordersFrame(deps, f, l));
    case "status":
      return showModelStatus(deps, target, "admin", Number(a ?? 0), b);
    case "tm":
      return renderOnce(deps, target, () => topModelsBoard(deps, a ?? "1"));
    case "tb":
      return renderOnce(deps, target, () => topBuyersBoard(deps));
    case "ord":
      return showOrderReview(deps, target, a ?? "");
    case "ok":
      return reviewApprove(deps, target, a ?? "", admin.telegramId);
    case "no":
      return show(deps, target, `${E.reject} <b>Tolak pesanan</b> <code>${esc(a)}</code>\n<i>Alasan akan dikirim ke pembeli.</i>`, [
        ...REJECT_REASONS.map((reason, index): InlineButton[] => [{ text: reason, callback_data: `a:nr:${a}:${index}` }]),
        [{ text: "✍️ Tulis alasan lain", callback_data: `a:nw:${a}` }],
        [{ text: "⬅️ Batal", callback_data: `a:ord:${a}` }],
      ]);
    case "nr":
      await closeReviewCard(deps, target, "❌ Ditolak");
      return reviewReject(deps, target, a ?? "", REJECT_REASONS[Number(b)] ?? "-", admin.telegramId);
    case "nw":
      return prompt("reject_reason", `✍️ Kirim alasan penolakan pesanan <code>${esc(a)}</code>.`, { orderId: a }, "a:orders");
    case "stats": {
      const [stats, sales, daily] = await Promise.all([deps.store.stats(), deps.store.salesByPackage(30), deps.store.revenueByDay(7)]);
      const top = sales[0]?.revenue ?? 0;
      const byDay = new Map(daily.map((row) => [row.day, row.revenue]));
      const last7: Array<{ label: string; revenue: number }> = [];
      for (let i = 6; i >= 0; i--) {
        const key = new Date(Date.now() - i * 86_400_000).toLocaleDateString("en-CA", { timeZone: "Asia/Jakarta" });
        last7.push({ label: key.slice(5), revenue: byDay.get(key) ?? 0 });
      }
      const maxRev = Math.max(1, ...last7.map((day) => day.revenue));
      const chart = last7.map((day) => `<code>${day.label}</code> ${bar(day.revenue / maxRev)} ${idr(day.revenue)}`).join("\n");
      return show(deps, target, `${E.stats} <b>Laporan</b>\n\n<b>${E.money} Omzet</b>\nHari ini   ${idr(stats.revenueToday)}\n7 hari     ${idr(stats.revenue7d)}\n30 hari    <b>${idr(stats.revenue30d)}</b>\nPesanan lunas 30 hari: <b>${stats.ordersPaid30d}</b>\n${DIV}\n<b>${E.chartUp} Omzet 7 hari</b>\n${chart}\n${DIV}\n<b>${E.trophy} Paket terlaris (30 hari)</b>\n${sales.length === 0 ? "-" : sales.map((row, index) => `${["🥇", "🥈", "🥉"][index] ?? "•"} ${esc(row.name)} · ${row.orders}x · ${idr(row.revenue)}\n${bar(top === 0 ? 0 : row.revenue / top)}`).join("\n")}\n${DIV}\n<b>${E.users} Pelanggan</b>\nPengguna ${stats.users} · baru 7 hari ${stats.newUsers7d}\nKey aktif ${stats.activeKeys}`, [[{ text: "🏆 Top model", callback_data: "a:tm:7" }, { text: "🏆 Top pembeli", callback_data: "a:tb" }], [{ text: "🔄 Muat ulang", callback_data: "a:stats" }, ADMIN_HOME]]);
    }
    case "traffic":
      return a === "live"
        ? startAutoRefresh(deps, target, (f, l) => trafficFrame(deps, f, l))
        : renderOnce(deps, target, (f, l) => trafficFrame(deps, f, l));
    case "health": {
      const [health, models] = await Promise.all([deps.store.providerHealth(), deps.catalog.list()]);
      return show(deps, target, `${E.brain} <b>Provider</b>\n${E.gem} Model dijual: <b>${models.length}</b>\n\n${health.length === 0 ? "Belum ada akun provider aktif." : health.map((row) => `${row.healthy > 0 ? "🟢" : "🟠"} <b>${esc(row.provider)}</b>\n${E.shield} ${row.healthy}/${row.accounts} akun sehat · ${models.filter((model) => model.provider === row.provider).length} model`).join(`\n${DIV}\n`)}\n\n<i>${E.info} Tambah provider lewat console web.</i>`, [[{ text: "🔄 Muat ulang", callback_data: "a:health" }, ADMIN_HOME]]);
    }
    case "pkgs":
      return showPackages(deps, target);
    case "pkg": {
      const pkg = await deps.store.getPackage(a ?? "");
      return pkg === null ? showPackages(deps, target) : showPackage(deps, target, pkg);
    }
    case "pt": {
      await deps.store.togglePackage(a ?? "", b === "recommended" ? "recommended" : "active");
      const pkg = await deps.store.getPackage(a ?? "");
      await toast(deps, target, "Paket diperbarui");
      return pkg === null ? showPackages(deps, target) : showPackage(deps, target, pkg);
    }
    case "pe": {
      const field = PACKAGE_FIELDS[b ?? ""];
      if (field === undefined) return showPackages(deps, target);
      return prompt("pkg_field", field.prompt, { pkgId: a, field: b }, `a:pkg:${a}`);
    }
    case "pnew":
      return prompt("pkg_new", "📦 <b>Paket baru</b>\nLangkah 1 dari 5: kirim nama paket.", { step: "name" }, "a:pkgs");
    case "promos":
      return showPromos(deps, target);
    case "pmt":
      await deps.store.togglePromo(a ?? "");
      await toast(deps, target, "Promo diperbarui");
      return showPromos(deps, target);
    case "pmn":
      return prompt("promo_new", "🎟 <b>Promo baru</b>\nLangkah 1 dari 6: kirim kode promo, misalnya <code>MERDEKA</code>.", {}, "a:promos");
    case "pmw":
      return promoWizard(deps, target, admin, [a ?? "", ...(b === undefined ? [] : [b]), ...rest]);
    case "bc":
      return prompt("broadcast", "📣 <b>Broadcast</b>\n\nKirim pesannya sekarang. Teks, foto, atau media lain bisa dipakai. Pesan dipreview dulu sebelum dikirim.");
    case "bcall":
    case "bcact": {
      const fromChat = Number(a);
      const messageId = Number(b);
      if (!Number.isSafeInteger(fromChat) || !Number.isSafeInteger(messageId)) return;
      await toast(deps, target, "Broadcast dimulai");
      // Runs in the background so the bot keeps answering during a long broadcast.
      void runBroadcast(deps, target.chatId, fromChat, messageId, action === "bcall" ? "all" : "active").catch((error: unknown) => console.error(`[telegram] broadcast failed: ${String(error)}`));
      return;
    }
    case "users":
      return showUsers(deps, target, admin);
    case "u": {
      const user = await deps.store.getUser(Number(a));
      return user === null ? show(deps, target, "Pengguna tidak ditemukan.", [[ADMIN_HOME]]) : showUser(deps, target, user);
    }
    case "ban":
    case "unban": {
      await deps.store.setBanned(Number(a), action === "ban");
      await toast(deps, target, action === "ban" ? "Pengguna diblokir" : "Blokir dibuka");
      const user = await deps.store.getUser(Number(a));
      return user === null ? showAdminHome(deps, target) : showUser(deps, target, user);
    }
    case "gift": {
      const packages = await deps.store.listPackages(true);
      return show(deps, target, `${E.promo} <b>Beri paket gratis</b>\nUntuk <code>${esc(a)}</code>. Key langsung dikirim ke pembeli.`, [...packages.map((pkg): InlineButton[] => [{ text: pkg.name, callback_data: `a:gp:${a}:${pkg.id}` }]), [{ text: "⬅️ Kembali", callback_data: `a:u:${a}` }]]);
    }
    case "gp": {
      const pkg = await deps.store.getPackage(b ?? "");
      if (pkg === null) return;
      const order = await deps.store.createOrder({ telegramId: Number(a), pkg, free: true });
      if (typeof order === "string") return;
      await fulfilOrder(deps, order);
      await toast(deps, target, "Paket terkirim");
      return send(deps, target.chatId, `${E.party} Paket ${esc(pkg.name)} sudah dikirim ke <code>${esc(a)}</code>.`, [[{ text: "👤 Lihat pembeli", callback_data: `a:u:${a}` }]]);
    }
    case "msg":
      return prompt("user_message", `✉️ Kirim pesan untuk <code>${esc(a)}</code>.`, { userId: Number(a) });
    case "kadd":
      return prompt("key_adjust", "📅 Kirim jumlah hari tambahan, misalnya <code>7</code>.", { keyId: a });
    case "krev": {
      const key = await deps.store.getKey(a ?? "");
      if (key === null) return;
      return show(deps, target, `⛔ <b>Cabut key</b> <code>${esc(key.keyPrefix)}…</code>?\nKey langsung berhenti bekerja dan pembeli diberi tahu.`, [[{ text: "⚠️ Ya, cabut", callback_data: `a:krevY:${a}`, style: "danger" }], [{ text: "⬅️ Batal", callback_data: `a:u:${key.telegramId}` }]]);
    }
    case "krevY": {
      const key = await deps.store.getKey(a ?? "");
      if (key === null) return;
      await deps.apiKeys.revoke(key.apiKeyId);
      await deps.store.markKeyExpired(key.apiKeyId);
      await sendInLang(deps, key.telegramId, () => [t(`⛔ Key <code>${esc(key.keyPrefix)}…</code> dicabut oleh admin. Hubungi bantuan jika ada pertanyaan.`, `⛔ The admin revoked key <code>${esc(key.keyPrefix)}…</code>. Contact support if you have questions.`), [[{ text: t("🆘 Bantuan", "🆘 Help"), callback_data: "h:help" }]]] as const).catch(() => undefined);
      await toast(deps, target, "Key dicabut");
      return send(deps, target.chatId, "Key sudah dicabut.", [[{ text: "👤 Lihat pembeli", callback_data: `a:u:${key.telegramId}` }]]);
    }
    case "set":
      return showSettings(deps, target);
    case "sban":
      return prompt("set_banner", "🎞 Kirim banner untuk /start: foto, GIF, atau video pendek. Tampil ke semua pembeli dan admin setiap menekan /start.\n\n<i>Banner di BotFather hanya muncul sebelum orang pertama kali menekan Start, jadi kirim ulang file yang sama di sini.</i>", {}, "a:set");
    case "sbandel":
      await deps.store.setSetting("welcome_banner", null);
      await toast(deps, target, "Banner dihapus");
      return showSettings(deps, target);
    case "sqris":
      return prompt("set_qris", "🖼 Kirim foto QRIS statis. Dipakai saat gateway Saweria mati atau belum dipasang.", {}, "a:set");
    case "spay":
      return prompt("set_text", "📝 Kirim instruksi pembayaran baru.", { key: "payment_note" }, "a:set");
    case "swel":
      return prompt("set_text", "👋 Kirim teks sambutan baru.", { key: "welcome_text" }, "a:set");
    case "ssup":
      return prompt("set_text", "☎️ Kirim kontak bantuan, misalnya @username.", { key: "support_contact" }, "a:set");
    case "sdr": {
      const current = await deps.store.getSetting("daily_report");
      await deps.store.setSetting("daily_report", current === "off" ? null : "off");
      await toast(deps, target, current === "off" ? "Laporan harian aktif" : "Laporan harian dimatikan");
      return showSettings(deps, target);
    }
    case "exp":
      return showExpiring(deps, target);
    case "remind": {
      const key = await deps.store.getKey(a ?? "");
      if (key === null || key.expiredAt !== null) return toast(deps, target, "Key sudah tidak aktif", true);
      try {
        await sendInLang(deps, key.telegramId, () => [t(`⏰ <b>Pengingat</b>\nKey <code>${esc(key.keyPrefix)}…</code> tinggal ${timeLeft(key.expiresAt)} (berakhir ${dateTime(key.expiresAt)}).\nPerpanjang sekarang supaya aplikasimu tidak berhenti; sisa hari tetap terbawa.`, `⏰ <b>Reminder</b>\nKey <code>${esc(key.keyPrefix)}…</code> has ${timeLeft(key.expiresAt)} left (ends ${dateTime(key.expiresAt)}).\nRenew now so your apps keep running; the remaining time carries over.`), [[{ text: t("🔁 Perpanjang", "🔁 Renew"), callback_data: `k:renew:${key.apiKeyId}` }]]] as const);
        return await toast(deps, target, "Pengingat terkirim");
      } catch {
        return toast(deps, target, "Gagal terkirim, pembeli mungkin memblokir bot", true);
      }
    }
    case "smt": {
      const current = await deps.store.getSetting("maintenance");
      await deps.store.setSetting("maintenance", current === "on" ? null : "on");
      await toast(deps, target, current === "on" ? "Bot melayani pembeli lagi" : "Mode perawatan aktif", true);
      return showSettings(deps, target);
    }
    case "admins":
      return showAdmins(deps, target);
    case "adm+":
      return prompt("admin_add", "👮 Kirim ID Telegram admin baru. Orang itu bisa melihat ID-nya dengan /id di bot ini.", {}, "a:admins");
    case "adm-": {
      const removed = Number(a);
      const extra = (await adminIds(deps)).filter((id) => id !== removed && !deps.config.adminIds.includes(id));
      await deps.store.setSetting("admin_ids", extra.length === 0 ? null : extra.join(","));
      await toast(deps, target, "Admin dihapus");
      return showAdmins(deps, target);
    }
    default:
      return showAdminHome(deps, target);
  }
}

/**
 * Handles a message while an admin is in a prompt state.
 *
 * @param deps Bot dependencies.
 * @param admin The acting admin, including state.
 * @param message Raw Telegram message.
 * @returns Whether the message was consumed.
 */
export async function handleAdminState(deps: BotDeps, admin: BotUser, message: TelegramMessage): Promise<boolean> {
  const chatId = message.chat.id;
  const target: Target = { chatId, messageId: null };
  const text = message.text?.trim() ?? "";
  const data = admin.stateData;
  const invalid = (hint: string): Promise<void> => send(deps, chatId, `❌ Format tidak valid. ${hint}`, [[{ text: "⬅️ Batal", callback_data: "a:home" }]]);
  if (await handleGrowthAdminState(deps, admin, chatId, text)) return true;
  switch (admin.state) {
    case "reject_reason": {
      await deps.store.setState(admin.telegramId, null);
      await reviewReject(deps, target, String(data.orderId ?? ""), text || "-", admin.telegramId);
      return true;
    }
    case "pkg_field": {
      const pkgId = String(data.pkgId ?? "");
      const field = String(data.field ?? "") as "name" | "price" | "days" | "parallel" | "rpm" | "ips" | "fairuse" | "tokens" | "maxin" | "models" | "slots";
      if (field === "models") {
        const parsed = await parseModelList(deps, text);
        if (typeof parsed === "string") {
          await invalid(`${parsed}\n\n${PACKAGE_FIELDS.models?.prompt ?? ""}`);
          return true;
        }
        await deps.store.setState(admin.telegramId, null);
        await deps.store.updatePackage(pkgId, "models", parsed);
        const pkg = await deps.store.getPackage(pkgId);
        if (pkg !== null) await showPackage(deps, target, pkg);
        return true;
      }
      let value: string | number | null;
      if (field === "name") value = text.length >= 1 && text.length <= 40 ? text : null;
      else if (field === "price") value = parseIdr(text);
      else if (field === "maxin") {
        const parsed = /^\d+$/.test(text.replace(/[._\s]/g, "")) ? Number(text.replace(/[._\s]/g, "")) : null;
        value = parsed !== null && (parsed === 0 || (parsed >= 1_000 && parsed <= 10_000_000)) ? parsed : null;
      } else if (field === "fairuse" || field === "tokens") {
        const parsed = /^\d+$/.test(text.replace(/[._\s]/g, "")) ? Number(text.replace(/[._\s]/g, "")) : null;
        value = parsed !== null && parsed <= 100_000_000_000 ? parsed : null;
      } else {
        const parsed = /^\d+$/.test(text) ? Number(text) : null;
        value = parsed !== null && (parsed > 0 || field === "rpm" || field === "ips" || field === "slots") && parsed <= 100_000 ? parsed : null;
      }
      if (value === null) {
        await invalid(PACKAGE_FIELDS[field]?.prompt ?? "");
        return true;
      }
      await deps.store.setState(admin.telegramId, null);
      await deps.store.updatePackage(pkgId, field, (field === "rpm" || field === "ips" || field === "fairuse" || field === "tokens" || field === "maxin" || field === "slots") && value === 0 ? null : value);
      const pkg = await deps.store.getPackage(pkgId);
      if (pkg !== null) await showPackage(deps, target, pkg);
      return true;
    }
    case "pkg_new": {
      const cancel: Keyboard = [[{ text: "⬅️ Batal", callback_data: "a:pkgs" }]];
      const step = String(data.step ?? "name");
      if (step === "name") {
        if (text === "" || text.length > 40) {
          await invalid("Nama 1 sampai 40 karakter.");
          return true;
        }
        await deps.store.setState(admin.telegramId, "pkg_new", { step: "price", name: text });
        await send(deps, chatId, `📦 <b>${esc(text)}</b>\nLangkah 2 dari 5: kirim harga, misalnya <code>13500</code>.`, cancel);
        return true;
      }
      if (step === "price") {
        const price = parseIdr(text);
        if (price === null) {
          await invalid("Contoh: <code>13500</code>.");
          return true;
        }
        await deps.store.setState(admin.telegramId, "pkg_new", { ...data, step: "days", price });
        await send(deps, chatId, "📦 Langkah 3 dari 5: kirim masa aktif dalam hari.", cancel);
        return true;
      }
      const number = /^\d+$/.test(text) ? Number(text) : -1;
      if (number < (step === "rpm" ? 0 : 1) || number > 100_000) {
        await invalid(step === "rpm" ? "Kirim angka RPM, atau 0 untuk tanpa batas." : "Kirim angka lebih dari 0.");
        return true;
      }
      if (step === "days") {
        await deps.store.setState(admin.telegramId, "pkg_new", { ...data, step: "parallel", days: number });
        await send(deps, chatId, "📦 Langkah 4 dari 5: kirim jumlah request paralel.", cancel);
        return true;
      }
      if (step === "parallel") {
        await deps.store.setState(admin.telegramId, "pkg_new", { ...data, step: "rpm", parallel: number });
        await send(deps, chatId, "📦 Langkah 5 dari 5: kirim batas <b>RPM</b> (request per menit per key), misalnya <code>60</code>.\nKirim <code>0</code> untuk tanpa batas (memakai Default RPM toko kalau diatur).", cancel);
        return true;
      }
      await deps.store.setState(admin.telegramId, null);
      const name = String(data.name);
      const id = `${name.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "").slice(0, 10) || "paket"}-${crypto.randomUUID().slice(0, 4)}`;
      await deps.store.createPackage({ id, name, priceIdr: Number(data.price), activeDays: Number(data.days), maxConcurrent: Number(data.parallel) });
      if (number > 0) await deps.store.updatePackage(id, "rpm", number);
      const pkg = await deps.store.getPackage(id);
      if (pkg !== null) {
        await send(deps, chatId, "✅ Paket dibuat sebagai <b>♾ Unlimited</b>. Untuk menjual per token, tekan <b>🎟 Jenis / token</b>.");
        await showPackage(deps, target, pkg);
      }
      return true;
    }
    case "promo_new": {
      const code = text.toUpperCase();
      if (!/^[A-Z0-9_-]{2,16}$/.test(code)) {
        await invalid("Kode 2 sampai 16 huruf atau angka, tanpa spasi.");
        return true;
      }
      await deps.store.setState(admin.telegramId, null);
      await promoWizard(deps, target, admin, [code]);
      return true;
    }
    case "broadcast": {
      await deps.store.setState(admin.telegramId, null);
      await deps.client.call("copyMessage", { chat_id: chatId, from_chat_id: chatId, message_id: message.message_id });
      const [all, active] = await Promise.all([deps.store.broadcastAudience("all"), deps.store.broadcastAudience("active")]);
      await send(deps, chatId, "👆 <b>Preview broadcast</b>\nKirim ke siapa?", [
        [{ text: `👥 Semua pengguna (${all.length})`, callback_data: `a:bcall:${chatId}:${message.message_id}`, style: "primary" }],
        [{ text: `🔑 Pemilik key aktif (${active.length})`, callback_data: `a:bcact:${chatId}:${message.message_id}` }],
        [{ text: "⬅️ Batal", callback_data: "a:home" }],
      ]);
      return true;
    }
    case "user_find": {
      await deps.store.setState(admin.telegramId, null);
      const user = await deps.store.findUser(text);
      if (user === null) await send(deps, chatId, "Pengguna tidak ditemukan. Pembeli harus pernah memulai bot.", [[{ text: "🔎 Cari lagi", callback_data: "a:users" }, ADMIN_HOME]]);
      else await showUser(deps, target, user);
      return true;
    }
    case "user_message": {
      await deps.store.setState(admin.telegramId, null);
      const userId = Number(data.userId);
      try {
        await send(deps, userId, `💬 <b>Pesan dari admin</b>\n\n<blockquote>${esc(text)}</blockquote>`, [[{ text: "↩️ Balas", callback_data: "h:write" }]]);
        await send(deps, chatId, "✅ Pesan terkirim.", [[{ text: "👤 Lihat pembeli", callback_data: `a:u:${userId}` }, ADMIN_HOME]]);
      } catch {
        await send(deps, chatId, "❌ Pesan gagal terkirim. Pengguna mungkin memblokir bot.", [[ADMIN_HOME]]);
      }
      return true;
    }
    case "key_adjust": {
      const days = Number(text);
      if (!Number.isInteger(days) || days <= 0) {
        await invalid("Contoh: <code>7</code>");
        return true;
      }
      await deps.store.setState(admin.telegramId, null);
      const keyId = String(data.keyId ?? "");
      await deps.store.extendKey(keyId, days);
      const key = await deps.store.getKey(keyId);
      if (key !== null) await sendInLang(deps, key.telegramId, () => [t(`🎁 Key <code>${esc(key.keyPrefix)}…</code> diperpanjang ${days} hari oleh admin.`, `🎁 The admin extended key <code>${esc(key.keyPrefix)}…</code> by ${days} days.`)] as const).catch(() => undefined);
      await send(deps, chatId, "✅ Key diperbarui.", [[ADMIN_HOME]]);
      return true;
    }
    case "set_banner": {
      const banner = message.photo?.at(-1)?.file_id !== undefined
        ? `photo:${message.photo.at(-1)?.file_id}`
        : message.animation !== undefined
          ? `animation:${message.animation.file_id}`
          : message.video !== undefined
            ? `video:${message.video.file_id}`
            : null;
      if (banner === null) {
        await invalid("Kirim foto, GIF, atau video.");
        return true;
      }
      await deps.store.setState(admin.telegramId, null);
      await deps.store.setSetting("welcome_banner", banner);
      await send(deps, chatId, "✅ Banner tersimpan. Coba tekan /start untuk melihatnya.");
      await showSettings(deps, target);
      return true;
    }
    case "set_qris": {
      const photo = message.photo?.at(-1)?.file_id;
      if (photo === undefined) {
        await invalid("Kirim dalam bentuk foto.");
        return true;
      }
      await deps.store.setState(admin.telegramId, null);
      await deps.store.setSetting("qris_file_id", photo);
      await showSettings(deps, target);
      return true;
    }
    case "set_text": {
      if (text === "") {
        await invalid("Kirim teks.");
        return true;
      }
      await deps.store.setState(admin.telegramId, null);
      await deps.store.setSetting(String(data.key ?? ""), text);
      await showSettings(deps, target);
      return true;
    }
    case "admin_add": {
      if (!/^\d+$/.test(text)) {
        await invalid("Kirim ID angka.");
        return true;
      }
      await deps.store.setState(admin.telegramId, null);
      const extra = (await adminIds(deps)).filter((id) => !deps.config.adminIds.includes(id));
      await deps.store.setSetting("admin_ids", [...new Set([...extra, Number(text)])].join(","));
      await showAdmins(deps, target);
      return true;
    }
    default:
      return false;
  }
}

/**
 * Reads a comma-separated model list typed by an admin and checks each name against the models for sale.
 *
 * @param deps Bot dependencies.
 * @param text Admin's message.
 * @returns The list (null = every model), or a reason it was refused.
 */
export async function parseModelList(deps: BotDeps, text: string): Promise<readonly string[] | null | string> {
  const trimmed = text.trim();
  if (/^(semua|all|0|-)$/i.test(trimmed)) return null;
  const names = [...new Set(trimmed.split(/[,\n]/).map((name) => name.trim()).filter((name) => name !== ""))];
  if (names.length === 0) return "Daftar model kosong.";
  if (names.length > 100) return "Maksimal 100 model.";
  const forSale = new Set((await deps.catalog.list()).map((entry) => entry.id));
  const unknown = names.filter((name) => !forSale.has(name));
  if (unknown.length > 0) return `Model tidak dikenal: ${unknown.map((name) => `<code>${esc(name)}</code>`).join(", ")}. Pakai nama persis seperti di daftar model yang dijual.`;
  return names;
}
