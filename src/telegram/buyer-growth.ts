// Buyer screens for the free trial, inviting friends and support tickets.
import type { InlineButton } from "./client.js";
import { notifyAdmins, send, show, toast, type BotDeps, type Target } from "./context.js";
import { dateTime, DIV, E, esc, tokens } from "./format.js";
import { MAX_TICKET_TEXT, startTrial, trialOffer, trialStartedText, type TrialRefusal } from "./growth.js";
import { keyDeliveryButtons, keyDeliveryText } from "./orders.js";
import { referralSettings } from "./referral.js";
import type { BotUser } from "./store.js";
import { t } from "./i18n.js";

const home = (): InlineButton => ({ text: t("🏠 Menu utama", "🏠 Main menu"), callback_data: "m:home" });
const buy = (): InlineButton => ({ text: t("🛒 Beli paket", "🛒 Buy a plan"), callback_data: "m:buy", style: "success" });
function refusal(reason: TrialRefusal): string {
  switch (reason) {
    case "off": return t("Free trial sedang tidak tersedia.", "The free trial is not available right now.");
    case "used": return t("Kamu sudah pernah memakai free trial. Setiap ID Telegram hanya bisa klaim satu kali.", "You have already used the free trial. Each Telegram ID can claim it once.");
    case "customer": return t("Free trial khusus calon pembeli baru. Kamu sudah jadi pelanggan, terima kasih!", "The free trial is for new buyers. You are already a customer, thank you!");
  }
}
function ticketStatus(status: "OPEN" | "ANSWERED" | "CLOSED"): string {
  return status === "OPEN" ? t("⏳ Menunggu admin", "⏳ Waiting for admin") : status === "ANSWERED" ? t("💬 Sudah dijawab", "💬 Answered") : t("✅ Selesai", "✅ Closed");
}

async function showTrial(deps: BotDeps, target: Target, telegramId: number): Promise<void> {
  const offer = await trialOffer(deps, telegramId);
  if (typeof offer === "string") return show(deps, target, `${E.free} <b>Free trial</b>\n\n${refusal(offer)}`, [[buy()], [home()]]);
  await show(deps, target, t(
    `${E.free} <b>Coba gratis ${offer.hours} jam</b>\n\n<blockquote>${E.infinity} <b>Token unlimited</b> untuk semua model\n${E.bolt} ${offer.parallel} paralel · ${offer.rpm} request/menit · maks ${offer.maxIps} IP\n${E.card} Tanpa bayar</blockquote>\n\n${E.clock} Waktu <b>langsung berjalan</b> begitu kamu klaim, dan hanya bisa <b>satu kali per ID Telegram</b>. Klaim saat kamu siap mencoba.`,
    `${E.free} <b>Try it free for ${offer.hours} hours</b>\n\n<blockquote>${E.infinity} <b>Unlimited tokens</b> on every model\n${E.bolt} ${offer.parallel} parallel · ${offer.rpm} requests/min · max ${offer.maxIps} IP\n${E.card} No payment</blockquote>\n\n${E.clock} The clock <b>starts right away</b> when you claim, and it is <b>once per Telegram ID</b>. Claim when you are ready to try.`,
  ), [
    [{ text: t(`🚀 Klaim sekarang (${offer.hours} jam)`, `🚀 Claim now (${offer.hours}h)`), callback_data: "f:go", style: "success" }],
    [{ text: t("📖 Cara pakai", "📖 How to use"), callback_data: "g:guide" }, home()],
  ]);
}

async function claimTrial(deps: BotDeps, target: Target, user: BotUser): Promise<void> {
  const result = await startTrial(deps, user.telegramId);
  if (typeof result === "string") {
    await toast(deps, target, refusal(result), true);
    return showTrial(deps, target, user.telegramId);
  }
  const key = await deps.store.getKey(result.keyId);
  await toast(deps, target, t("Free trial aktif!", "Free trial is on!"));
  await show(deps, target, `${trialStartedText(result.settings, key?.expiresAt ?? null)}\n${DIV}\n${keyDeliveryText(deps, result.secret)}\n\n<blockquote>${E.guide} ${t("Pasang base URL dan key ini di aplikasimu, lalu ambil ID model dari menu Model.", "Put this base URL and key in your app, then get a model ID from the Models menu.")}</blockquote>`, [
    ...keyDeliveryButtons(deps, result.secret),
    [{ text: t("📖 Cara pakai", "📖 How to use"), callback_data: "g:guide" }, { text: t("🧠 Pilih model", "🧠 Pick a model"), callback_data: "s:models" }],
    [home()],
  ]);
  await notifyAdmins(deps, `${E.free} <b>Free trial diklaim</b>\n👤 ${esc(user.firstName)} ${user.username === null ? "" : `@${esc(user.username)}`} (<code>${user.telegramId}</code>)\n${E.clock} Sampai ${dateTime(key?.expiresAt ?? null)}`, [[{ text: "👤 Profil", callback_data: `a:u:${user.telegramId}` }]]);
}

async function showReferral(deps: BotDeps, target: Target, telegramId: number): Promise<void> {
  const [settings, counts] = await Promise.all([referralSettings(deps), deps.shop.referralCounts(telegramId)]);
  if (!settings.enabled || deps.config.botUsername === null) return show(deps, target, `${E.users} <b>${t("Undang teman", "Invite friends")}</b>\n\n${t("Program undangan sedang tidak berjalan.", "The invite program is not running right now.")}`, [[home()]]);
  const link = `https://t.me/${deps.config.botUsername}?start=ref_${telegramId}`;
  const bonus = t(
    `${E.promo} <b>+${settings.days} hari</b> masa aktif untuk setiap teman baru yang masuk lewat link kamu dan membeli paket pertamanya.${settings.tokens > 0 ? `\n🎟 Key per token juga dapat <b>+${tokens(settings.tokens)} token</b>.` : ""}`,
    `${E.promo} <b>+${settings.days} days</b> for every new friend who joins through your link and buys their first plan.${settings.tokens > 0 ? `\n🎟 Per-token keys also get <b>+${tokens(settings.tokens)} tokens</b>.` : ""}`,
  );
  await show(deps, target, `${E.users} <b>${t("Undang teman, dapat bonus", "Invite friends, earn a bonus")}</b>\n\n<blockquote>${bonus}</blockquote>\n\n${E.link} <b>${t("Link kamu", "Your link")}</b>\n<code>${esc(link)}</code>\n${DIV}\n${t("Diundang", "Invited")}: <b>${counts.invited}</b>   ${t("Sudah membeli", "Bought")}: <b>${counts.paid}</b>${counts.waiting === 0 ? "" : `\n${E.hourglass} ${t(`${counts.waiting} bonus menunggu, masuk otomatis begitu kamu membeli paket.`, `${counts.waiting} bonus waiting, added automatically once you buy a plan.`)}`}`, [
    [{ text: t("📤 Bagikan ke teman", "📤 Share with friends"), url: `https://t.me/share/url?url=${encodeURIComponent(link)}&text=${encodeURIComponent(t("Satu API key untuk banyak model AI, ada free trial juga. Coba lewat link ini:", "One API key for many AI models, with a free trial too. Try it with this link:"))}`, style: "success" }],
    [{ text: t("📋 Salin link", "📋 Copy link"), copy_text: { text: link } }, home()],
  ]);
}

async function showTickets(deps: BotDeps, target: Target, telegramId: number): Promise<void> {
  const list = await deps.shop.listTickets({ telegramId, closed: true, limit: 8 });
  await show(deps, target, `${E.help} <b>${t("Tiket saya", "My tickets")}</b>\n\n${list.length === 0 ? t("Kamu belum pernah mengirim pesan ke admin.", "You have not messaged the admin yet.") : t("Pilih tiket untuk melihat percakapannya.", "Pick a ticket to see the conversation.")}`, [
    ...list.map((ticket): InlineButton[] => [{ text: `${ticketStatus(ticket.status).split(" ")[0]} ${ticket.subject}`.slice(0, 60), callback_data: `h:t:${ticket.id}` }]),
    [{ text: t("✉️ Tulis pesan ke admin", "✉️ Message the admin"), callback_data: "h:write", style: "primary" }],
    [{ text: t("🆘 Bantuan", "🆘 Help"), callback_data: "h:help" }, home()],
  ]);
}

async function showTicket(deps: BotDeps, target: Target, telegramId: number, ticketId: string): Promise<void> {
  const found = await deps.shop.getTicket(ticketId);
  if (found === null || found.ticket.telegramId !== telegramId) return show(deps, target, t("Tiket tidak ditemukan.", "Ticket not found."), [[home()]]);
  const recent = found.messages.slice(-6).map((message) => `${message.fromAdmin ? "🛠 <b>Admin</b>" : `👤 <b>${t("Kamu", "You")}</b>`} · ${dateTime(message.createdAt)}\n<blockquote>${esc(message.body.slice(0, 400))}${message.body.length > 400 ? "…" : ""}</blockquote>`);
  await show(deps, target, `${E.help} <b>${t("Tiket", "Ticket")}</b> <code>${esc(ticketId)}</code>\n${ticketStatus(found.ticket.status)}\n\n${recent.join("\n")}`, [
    ...(found.ticket.status === "CLOSED" ? [] : [[{ text: t("↩️ Balas", "↩️ Reply"), callback_data: "h:write", style: "primary" as const }, { text: t("✅ Sudah beres", "✅ Solved"), callback_data: `h:done:${ticketId}` }]]),
    [{ text: t("⬅️ Tiket saya", "⬅️ My tickets"), callback_data: "h:list" }, home()],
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
      await toast(deps, target, (await deps.shop.closeTicket(a ?? "", user.telegramId)) === null ? t("Tiket sudah ditutup", "Ticket already closed") : t("Terima kasih, tiket ditutup", "Thanks, ticket closed"));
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
  if (text === "" || text.length > MAX_TICKET_TEXT) return send(deps, chatId, t(`Kirim pesan bantuan dalam bentuk teks, maksimal ${MAX_TICKET_TEXT} karakter.`, `Send your message as text, up to ${MAX_TICKET_TEXT} characters.`));
  await deps.store.setState(user.telegramId, null);
  const ticket = await deps.shop.buyerMessage(user.telegramId, text);
  await notifyAdmins(deps, `${E.help} <b>${ticket.created ? "Tiket baru" : "Balasan tiket"}</b> <code>${esc(ticket.id)}</code>\n👤 ${esc(user.firstName)} ${user.username === null ? "" : `@${esc(user.username)}`} (<code>${user.telegramId}</code>)\n\n<blockquote>${esc(text)}</blockquote>`, [
    [{ text: "↩️ Balas", callback_data: `a:tkr:${ticket.id}`, style: "primary" }, { text: "✅ Tutup", callback_data: `a:tkc:${ticket.id}` }],
    [{ text: "💬 Riwayat", callback_data: `a:tk:${ticket.id}` }, { text: "👤 Profil", callback_data: `a:u:${user.telegramId}` }],
  ]);
  await send(deps, chatId, t(`${E.ok} <b>Pesan terkirim ke admin</b>\nNomor tiket: <code>${esc(ticket.id)}</code>\n\nBalasannya akan masuk ke chat ini.`, `${E.ok} <b>Message sent to the admin</b>\nTicket number: <code>${esc(ticket.id)}</code>\n\nThe reply will arrive in this chat.`), [[{ text: t("💬 Lihat tiket", "💬 View ticket"), callback_data: `h:t:${ticket.id}` }, home()]]);
}
