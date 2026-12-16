// Buyer screens for the free trial, inviting friends and support tickets.
import type { InlineButton } from "./client.js";
import { notifyAdmins, send, show, toast, type BotDeps, type Target } from "./context.js";
import { dateTime, DIV, E, esc, tokens } from "./format.js";
import { MAX_TICKET_TEXT, startTrial, trialOffer, trialStartedText, type TrialRefusal } from "./growth.js";
import { keyDeliveryButtons, keyDeliveryText } from "./orders.js";
import { referralSettings } from "./referral.js";
import type { BotUser } from "./store.js";

const HOME: InlineButton = { text: "🏠 Menu utama", callback_data: "m:home" };
const BUY: InlineButton = { text: "🛒 Beli paket", callback_data: "m:buy", style: "success" };
const REFUSALS: Readonly<Record<TrialRefusal, string>> = {
  off: "Free trial sedang tidak tersedia.",
  used: "Kamu sudah pernah memakai free trial. Setiap ID Telegram hanya bisa klaim satu kali.",
  customer: "Free trial khusus calon pembeli baru. Kamu sudah jadi pelanggan, terima kasih!",
};
const TICKET_STATUS = { OPEN: "⏳ Menunggu admin", ANSWERED: "💬 Sudah dijawab", CLOSED: "✅ Selesai" } as const;

async function showTrial(deps: BotDeps, target: Target, telegramId: number): Promise<void> {
  const offer = await trialOffer(deps, telegramId);
  if (typeof offer === "string") return show(deps, target, `${E.free} <b>Free trial</b>\n\n${REFUSALS[offer]}`, [[BUY], [HOME]]);
  await show(deps, target, `${E.free} <b>Coba gratis ${offer.hours} jam</b>\n\n<blockquote>${E.infinity} <b>Token unlimited</b> untuk semua model\n${E.bolt} ${offer.parallel} paralel · ${offer.rpm} request/menit · maks ${offer.maxIps} IP\n${E.card} Tanpa bayar</blockquote>\n\n${E.clock} Waktu <b>langsung berjalan</b> begitu kamu klaim, dan hanya bisa <b>satu kali per ID Telegram</b>. Klaim saat kamu siap mencoba.`, [
    [{ text: `🚀 Klaim sekarang (${offer.hours} jam)`, callback_data: "f:go", style: "success" }],
    [{ text: "📖 Cara pakai", callback_data: "g:guide" }, HOME],
  ]);
}

async function claimTrial(deps: BotDeps, target: Target, user: BotUser): Promise<void> {
  const result = await startTrial(deps, user.telegramId);
  if (typeof result === "string") {
    await toast(deps, target, REFUSALS[result], true);
    return showTrial(deps, target, user.telegramId);
  }
  const key = await deps.store.getKey(result.keyId);
  await toast(deps, target, "Free trial aktif!");
  await show(deps, target, `${trialStartedText(result.settings, key?.expiresAt ?? null)}\n${DIV}\n${keyDeliveryText(deps, result.secret)}\n\n<blockquote>${E.guide} Pasang base URL dan key ini di aplikasimu, lalu ambil ID model dari menu Model.</blockquote>`, [
    ...keyDeliveryButtons(deps, result.secret),
    [{ text: "📖 Cara pakai", callback_data: "g:guide" }, { text: "🧠 Pilih model", callback_data: "s:models" }],
    [HOME],
  ]);
  await notifyAdmins(deps, `${E.free} <b>Free trial diklaim</b>\n👤 ${esc(user.firstName)} ${user.username === null ? "" : `@${esc(user.username)}`} (<code>${user.telegramId}</code>)\n${E.clock} Sampai ${dateTime(key?.expiresAt ?? null)}`, [[{ text: "👤 Profil", callback_data: `a:u:${user.telegramId}` }]]);
}

async function showReferral(deps: BotDeps, target: Target, telegramId: number): Promise<void> {
  const [settings, counts] = await Promise.all([referralSettings(deps), deps.shop.referralCounts(telegramId)]);
  if (!settings.enabled || deps.config.botUsername === null) return show(deps, target, `${E.users} <b>Undang teman</b>\n\nProgram undangan sedang tidak berjalan.`, [[HOME]]);
  const link = `https://t.me/${deps.config.botUsername}?start=ref_${telegramId}`;
  await show(deps, target, `${E.users} <b>Undang teman, dapat bonus</b>\n\n<blockquote>${E.promo} <b>+${settings.days} hari</b> masa aktif untuk setiap teman baru yang masuk lewat link kamu dan membeli paket pertamanya.${settings.tokens > 0 ? `\n🎟 Key per token juga dapat <b>+${tokens(settings.tokens)} token</b>.` : ""}</blockquote>\n\n${E.link} <b>Link kamu</b>\n<code>${esc(link)}</code>\n${DIV}\nDiundang: <b>${counts.invited}</b>   Sudah membeli: <b>${counts.paid}</b>${counts.waiting === 0 ? "" : `\n${E.hourglass} ${counts.waiting} bonus menunggu, masuk otomatis begitu kamu membeli paket.`}`, [
    [{ text: "📤 Bagikan ke teman", url: `https://t.me/share/url?url=${encodeURIComponent(link)}&text=${encodeURIComponent("Satu API key untuk banyak model AI, ada free trial juga. Coba lewat link ini:")}`, style: "success" }],
    [{ text: "📋 Salin link", copy_text: { text: link } }, HOME],
  ]);
}

async function showTickets(deps: BotDeps, target: Target, telegramId: number): Promise<void> {
  const list = await deps.shop.listTickets({ telegramId, closed: true, limit: 8 });
  await show(deps, target, `${E.help} <b>Tiket saya</b>\n\n${list.length === 0 ? "Kamu belum pernah mengirim pesan ke admin." : "Pilih tiket untuk melihat percakapannya."}`, [
    ...list.map((ticket): InlineButton[] => [{ text: `${TICKET_STATUS[ticket.status].split(" ")[0]} ${ticket.subject}`.slice(0, 60), callback_data: `h:t:${ticket.id}` }]),
    [{ text: "✉️ Tulis pesan ke admin", callback_data: "h:write", style: "primary" }],
    [{ text: "🆘 Bantuan", callback_data: "h:help" }, HOME],
  ]);
}

async function showTicket(deps: BotDeps, target: Target, telegramId: number, ticketId: string): Promise<void> {
  const found = await deps.shop.getTicket(ticketId);
  if (found === null || found.ticket.telegramId !== telegramId) return show(deps, target, "Tiket tidak ditemukan.", [[HOME]]);
  const recent = found.messages.slice(-6).map((message) => `${message.fromAdmin ? "🛠 <b>Admin</b>" : "👤 <b>Kamu</b>"} · ${dateTime(message.createdAt)}\n<blockquote>${esc(message.body.slice(0, 400))}${message.body.length > 400 ? "…" : ""}</blockquote>`);
  await show(deps, target, `${E.help} <b>Tiket</b> <code>${esc(ticketId)}</code>\n${TICKET_STATUS[found.ticket.status]}\n\n${recent.join("\n")}`, [
    ...(found.ticket.status === "CLOSED" ? [] : [[{ text: "↩️ Balas", callback_data: "h:write", style: "primary" as const }, { text: "✅ Sudah beres", callback_data: `h:done:${ticketId}` }]]),
    [{ text: "⬅️ Tiket saya", callback_data: "h:list" }, HOME],
  ]);
}

/**
 * Routes trial, invitation and ticket buttons.
 *
 * @param deps Bot dependencies.
 * @param target Where to respond.
 * @param user Current user.
 * @param route `scope:action` of the callback.
 * @param a First argument.
 * @returns Whether the route was handled.
 */
export async function handleGrowthBuyerCallback(deps: BotDeps, target: Target, user: BotUser, route: string, a: string | undefined): Promise<boolean> {
  switch (route) {
    case "f:home": await showTrial(deps, target, user.telegramId); return true;
    case "f:go": await claimTrial(deps, target, user); return true;
    case "r:home": await showReferral(deps, target, user.telegramId); return true;
    case "h:list": await showTickets(deps, target, user.telegramId); return true;
    case "h:t": await showTicket(deps, target, user.telegramId, a ?? ""); return true;
    case "h:done":
      await toast(deps, target, (await deps.shop.closeTicket(a ?? "", user.telegramId)) === null ? "Tiket sudah ditutup" : "Terima kasih, tiket ditutup");
      await showTickets(deps, target, user.telegramId);
      return true;
    default: return false;
  }
}

/**
 * Saves a buyer's support message and forwards it to admins.
 *
 * @param deps Bot dependencies.
 * @param user The buyer.
 * @param chatId Buyer chat.
 * @param text Message text.
 * @returns Resolves once forwarded.
 */
export async function submitTicket(deps: BotDeps, user: BotUser, chatId: number, text: string): Promise<void> {
  if (text === "" || text.length > MAX_TICKET_TEXT) return send(deps, chatId, `Kirim pesan bantuan dalam bentuk teks, maksimal ${MAX_TICKET_TEXT} karakter.`);
  await deps.store.setState(user.telegramId, null);
  const ticket = await deps.shop.buyerMessage(user.telegramId, text);
  await notifyAdmins(deps, `${E.help} <b>${ticket.created ? "Tiket baru" : "Balasan tiket"}</b> <code>${esc(ticket.id)}</code>\n👤 ${esc(user.firstName)} ${user.username === null ? "" : `@${esc(user.username)}`} (<code>${user.telegramId}</code>)\n\n<blockquote>${esc(text)}</blockquote>`, [
    [{ text: "↩️ Balas", callback_data: `a:tkr:${ticket.id}`, style: "primary" }, { text: "✅ Tutup", callback_data: `a:tkc:${ticket.id}` }],
    [{ text: "💬 Riwayat", callback_data: `a:tk:${ticket.id}` }, { text: "👤 Profil", callback_data: `a:u:${user.telegramId}` }],
  ]);
  await send(deps, chatId, `${E.ok} <b>Pesan terkirim ke admin</b>\nNomor tiket: <code>${esc(ticket.id)}</code>\n\nBalasannya akan masuk ke chat ini.`, [[{ text: "💬 Lihat tiket", callback_data: `h:t:${ticket.id}` }, HOME]]);
}
