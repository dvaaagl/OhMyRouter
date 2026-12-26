import type { ModelTests } from "./model-tests.js";
import { handleAdminCallback, handleAdminState } from "./admin.js";
import { loadMaintenance } from "./maintenance.js";
import { handleBuyerCallback, handleBuyerState, showHome, showLanguagePicker, type TelegramMessage } from "./buyer.js";
import { BUYER_COMMANDS, L, langOf, PROFILE, t, withLang, type Lang } from "./i18n.js";
import { plainLabel, withButtonIcons } from "./button-icons.js";
import { TelegramApiError, createTelegramClient, type TelegramClient } from "./client.js";
import { adminIds, dropMessage, isAdmin, isPublicUrl, notifyAdmins, send, sendInLang, toast, type BotDeps, type BotKeyPort, type Target } from "./context.js";
import { dateTime, esc, namedModels } from "./format.js";
import { handlePaymentWebhook, type WebhookResult } from "./orders.js";
import { createHttpPaymentGateway, type PaymentGateway } from "./payments.js";
import { handleSaweriaWebhook, saweriaConfigFrom } from "./saweria.js";
import { createShopRepository } from "./shop-repo.js";
import { createStoreRepository, type BotUser } from "./store.js";
import { trialEndedText } from "./growth.js";
import { createShopService, type ShopService } from "./shop-service.js";
import { notifyAbuseEvent } from "./abuse.js";
import { missingChats, recheckJoin, showJoinGate } from "./join-gate.js";
import type { AbuseService, AbuseNotice } from "../console/services/abuse.js";
import type { AbuseEvent } from "../runtime/abuse/monitor.js";
import { dailyReportDue, dailyReportText, jakartaClock, providerFailureAlerts, timeLeft } from "./reports.js";
import type { PostgresPool } from "../persistence/pool.js";
import type { PublicCatalogPort } from "../api/v1.js";
import type { TelemetryPipeline } from "../persistence/telemetry/pipeline.js";

interface CallbackQuery {
  readonly id: string;
  readonly from: { readonly id: number; readonly username?: string; readonly first_name?: string };
  readonly data?: string;
  readonly message?: { readonly message_id: number; readonly chat: { readonly id: number; readonly type: string } };
}

interface Update {
  readonly update_id: number;
  readonly message?: TelegramMessage;
  readonly callback_query?: CallbackQuery;
}

const RATE_WINDOW_MS = 60_000;
const RATE_MAX = 40;
const WORKER_INTERVAL_MS = 5 * 60_000;

/** Persistent bottom keyboards; each label maps to the same route as its inline button. */
const BUYER_LABELS: Readonly<Record<string, string>> = {
  "🛒 Beli paket": "m:buy",
  "🔑 Key saya": "k:list",
  "📈 Status model": "s:status",
  "📊 Pemakaian live": "u:live",
  "🧠 Model": "s:models",
  "📈 Trafik": "s:traffic",
  "🎁 Promo": "p:list",
  "🆓 Coba gratis": "f:home",
  "👥 Undang teman": "r:home",
  "🧾 Pesanan": "o:list",
  "📖 Panduan": "g:guide",
  "🆘 Bantuan": "h:help",
  "🏠 Menu": "m:home",
  "🛒 Buy a plan": "m:buy",
  "🔑 My keys": "k:list",
  "📈 Model status": "s:status",
  "📊 Live usage": "u:live",
  "🆓 Free trial": "f:home",
  "👥 Invite friends": "r:home",
  "📖 Guide": "g:guide",
  "🆘 Help": "h:help",
};
const ADMIN_LABELS: Readonly<Record<string, string>> = {
  "📥 Pesanan masuk": "a:orders",
  "👥 Pembeli": "a:users",
  "📦 Paket": "a:pkgs",
  "🎟 Kelola promo": "a:promos",
  "📣 Broadcast": "a:bc",
  "📊 Laporan": "a:stats",
  "✉️ Tiket": "a:tix",
  // Old category labels on keyboards sent before the flat menu open the panel.
  "💰 Keuangan": "a:home",
  "📦 Toko": "a:home",
  "👥 Pelanggan": "a:home",
  "🛰 Live monitor": "a:live",
  "📈 Status model": "a:status",
  "⚙️ Pengaturan": "a:set",
  "🛠 Panel": "a:home",
};
const TO_SELLER = "🛠 Mode penjual";
const TO_BUYER = "🛒 Mode pembeli";

/** Finds a bottom-menu route; labels arrive without their emoji when it is drawn as an icon. */
function routeOf(labels: Readonly<Record<string, string>>, text: string): string | undefined {
  return labels[text] ?? Object.entries(labels).find(([label]) => plainLabel(label) === text)?.[1];
}

function buyerKeyboard(admin: boolean, lang: Lang = "id"): Readonly<Record<string, unknown>> {
  return {
    keyboard: [
      [{ text: L(lang, "🛒 Beli paket", "🛒 Buy a plan"), style: "success" }, { text: L(lang, "🔑 Key saya", "🔑 My keys"), style: "primary" }],
      [{ text: L(lang, "📈 Status model", "📈 Model status") }, { text: L(lang, "📊 Pemakaian live", "📊 Live usage") }],
      [{ text: L(lang, "🆓 Coba gratis", "🆓 Free trial") }, { text: L(lang, "👥 Undang teman", "👥 Invite friends") }],
      [{ text: "🏠 Menu" }, { text: L(lang, "📖 Panduan", "📖 Guide") }, { text: L(lang, "🆘 Bantuan", "🆘 Help"), style: "danger" }],
      ...(admin ? [[{ text: TO_SELLER, style: "primary" }]] : []),
    ],
    is_persistent: true,
    resize_keyboard: true,
    input_field_placeholder: L(lang, "Pilih menu di bawah", "Pick a menu below"),
  };
}

const SELLER_KEYBOARD: Readonly<Record<string, unknown>> = {
  keyboard: [
    [{ text: "📥 Pesanan masuk", style: "primary" }, { text: "✉️ Tiket", style: "primary" }],
    [{ text: "🛰 Live monitor", style: "success" }, { text: "📈 Status model", style: "success" }],
    [{ text: "📦 Paket" }, { text: "👥 Pembeli" }, { text: "📊 Laporan" }],
    [{ text: "🛠 Panel" }, { text: "⚙️ Pengaturan" }, { text: TO_BUYER }],
  ],
  is_persistent: true,
  resize_keyboard: true,
  input_field_placeholder: "Menu penjual",
};

/** The last message that carried each chat's bottom keyboard; replaced, never piled up. */
const keyboardMessages = new Map<number, number>();

async function setKeyboard(deps: BotDeps, chatId: number, text: string, markup: Readonly<Record<string, unknown>>): Promise<void> {
  const sent = await deps.client.call<{ message_id?: number } | null>("sendMessage", { chat_id: chatId, text, reply_markup: markup });
  const previous = keyboardMessages.get(chatId);
  if (previous !== undefined) void dropMessage(deps, chatId, previous);
  keyboardMessages.delete(chatId);
  if (sent?.message_id !== undefined) keyboardMessages.set(chatId, sent.message_id);
  if (keyboardMessages.size > 50_000) keyboardMessages.delete(keyboardMessages.keys().next().value as number);
}

/** Opens the bot after /start or a language pick: the bottom keyboard, then the deep-linked screen or home. */
async function openStart(deps: BotDeps, target: Target, user: BotUser, admin: boolean, argument: string | undefined): Promise<void> {
  const lang = langOf(user);
  await setKeyboard(deps, target.chatId, L(lang, "Selamat datang di Oh My Router 👋", "Welcome to Oh My Router 👋"), buyerKeyboard(admin, lang));
  // Deep links from the website: /start buy_<package>.
  if (argument?.startsWith("buy_")) return handleBuyerCallback(deps, target, user, `b:pkg:${argument.slice(4)}`, admin);
  if (argument === "key") return handleBuyerCallback(deps, target, user, "k:list", admin);
  if (argument === "trial") return handleBuyerCallback(deps, target, user, "f:home", admin);
  if (argument === "status") return handleBuyerCallback(deps, target, user, "s:status", admin);
  return showHome(deps, target, user, admin);
}

const ADMIN_COMMANDS = [{ command: "admin", description: "Panel penjual" }, { command: "monitor", description: "Live monitor semua trafik" }, { command: "cari", description: "Cari pembeli: /cari ID atau @username" }, { command: "grant", description: "Beri paket: /grant ID atau @username" }, { command: "tutup", description: "Tutup toko: semua pembelian ditolak" }, { command: "buka", description: "Buka toko lagi" }, { command: "id", description: "Lihat ID Telegram" }, ...BUYER_COMMANDS.id];

/**
 * Processes one Telegram update. Only private chats are served, because keys are sent in messages.
 *
 * @param deps Bot dependencies.
 * @param update The update.
 * @param allow Rate limiter; returns false when the user is over the limit.
 * @returns Resolves once handled.
 */
export async function handleUpdate(deps: BotDeps, update: Update, allow: (telegramId: number) => boolean = () => true): Promise<void> {
  // Every reply to this update speaks the sender's chosen language.
  const fromId = update.callback_query?.from.id ?? update.message?.from?.id;
  const lang = fromId === undefined ? "id" : langOf(await deps.store.getUser(fromId).catch(() => null));
  return withLang(lang, () => handleUpdateIn(deps, update, allow));
}

async function handleUpdateIn(deps: BotDeps, update: Update, allow: (telegramId: number) => boolean): Promise<void> {
  const query = update.callback_query;
  if (query !== undefined) {
    const message = query.message;
    const press = { id: query.id, answered: false };
    const target: Target = { chatId: message?.chat.id ?? query.from.id, messageId: message?.message_id ?? null, press };
    try {
      if (message === undefined || message.chat.type !== "private" || query.data === undefined) return;
      if (!allow(query.from.id)) return await toast(deps, target, "Terlalu cepat. Tunggu sebentar ya.");
      const user = await deps.store.touchUser(query.from.id, query.from.username ?? null, query.from.first_name ?? "");
      const admin = await isAdmin(deps, user.telegramId);
      if (query.data.startsWith("a:")) {
        if (!admin) {
          console.warn(`[telegram] non-admin ${user.telegramId} attempted an admin action`);
          return await toast(deps, target, "Menu ini khusus admin.", true);
        }
        return await handleAdminCallback(deps, target, user, query.data);
      }
      if (query.data === "l:pick") return await showLanguagePicker(deps, target);
      const picked = /^l:(id|en)(?::(.*))?$/.exec(query.data);
      if (picked !== null) {
        const language = picked[1] as Lang;
        await deps.store.setLanguage(user.telegramId, language);
        // Buyers get the "/" menu in their language; admins keep their admin command list.
        if (!admin) await deps.client.call("setMyCommands", { commands: BUYER_COMMANDS[language], scope: { type: "chat", chat_id: user.telegramId } }).catch(() => undefined);
        await toast(deps, target, language === "en" ? "English selected" : "Bahasa Indonesia dipilih");
        const chosen = { ...user, language };
        if (!admin) {
          const missing = await missingChats(deps, user.telegramId);
          if (missing.length > 0) return await showJoinGate(deps, target, missing);
        }
        // A fresh home below the bottom-keyboard greeting; the picker is replaced as the old screen.
        return await withLang(language, () => openStart(deps, { chatId: target.chatId, messageId: null, press: target.press }, chosen, admin, picked[2]));
      }
      if (user.isBanned && !admin) return await toast(deps, target, "Akun kamu diblokir.", true);
      if (!admin && (await deps.store.getSetting("maintenance")) === "on") return await toast(deps, target, "🛠 Bot sedang dalam perawatan. Coba lagi nanti.", true);
      if (!admin) {
        if (query.data === "j:check") {
          if (await recheckJoin(deps, target, user.telegramId)) {
            await deps.store.recordFunnel(user.telegramId, "JOINED").catch(() => undefined);
            return await showHome(deps, target, user, false);
          }
          return;
        }
        const missing = await missingChats(deps, user.telegramId);
        if (missing.length > 0) return await showJoinGate(deps, target, missing);
      }
      return await handleBuyerCallback(deps, target, user, query.data, admin);
    } catch (error) {
      console.error(`[telegram] callback failed: ${String(error)}`);
      await toast(deps, target, "Terjadi kendala. Coba lagi sebentar lagi.", true);
    } finally {
      // Answering last keeps the button's loading state while the handler works.
      if (!press.answered) await deps.client.call("answerCallbackQuery", { callback_query_id: query.id }).catch(() => undefined);
    }
    return;
  }

  const message = update.message;
  if (message?.from === undefined || message.chat.type !== "private" || message.from.is_bot === true || !allow(message.from.id)) return;
  const user = await deps.store.touchUser(message.from.id, message.from.username ?? null, message.from.first_name ?? "");
  const admin = await isAdmin(deps, user.telegramId);
  const target: Target = { chatId: message.chat.id, messageId: null };
  if (user.isBanned && !admin) {
    await send(deps, target.chatId, "Akun kamu diblokir. Hubungi admin jika ini keliru.");
    return;
  }
  const text = message.text?.trim() ?? "";
  const [command, argument] = text.split(/\s+/, 2);
  const isCommand = command?.startsWith("/") === true;
  // Commands and bottom-keyboard taps are navigation, not conversation: remove them so the
  // chat holds only the current menu and real notices.
  const navigation = isCommand || routeOf(BUYER_LABELS, text) !== undefined || (admin && (routeOf(ADMIN_LABELS, text) !== undefined || plainLabel(text) === plainLabel(TO_SELLER) || plainLabel(text) === plainLabel(TO_BUYER)));
  if (navigation) void dropMessage(deps, target.chatId, message.message_id);

  if (command === "/admin" || (admin && plainLabel(text) === plainLabel(TO_SELLER))) {
    if (!admin) return;
    await deps.store.setState(user.telegramId, null);
    await setKeyboard(deps, target.chatId, "🛠 Mode penjual aktif.", SELLER_KEYBOARD);
    await handleAdminCallback(deps, target, user, "a:home");
    return;
  }
  if (admin && (command === "/tutup" || command === "/buka")) {
    await deps.store.setState(user.telegramId, null);
    return handleAdminCallback(deps, target, user, command === "/buka" ? "a:shopY" : "a:shopN");
  }
  if (admin && (command === "/grant" || command === "/cari")) {
    await deps.store.setState(user.telegramId, null);
    if (argument === undefined || argument.length === 0) return send(deps, target.chatId, `Pakai: <code>${command} 536225972</code> atau <code>${command} @username</code>`);
    const found = await deps.store.findUser(argument);
    if (found === null) return send(deps, target.chatId, `Pengguna <code>${esc(argument)}</code> tidak ditemukan. Pembeli harus pernah menekan Start di bot.`);
    return handleAdminCallback(deps, target, user, command === "/grant" ? `a:gift:${found.telegramId}` : `a:u:${found.telegramId}`);
  }
  if (admin && plainLabel(text) === plainLabel(TO_BUYER)) {
    await deps.store.setState(user.telegramId, null);
    await setKeyboard(deps, target.chatId, "🛒 Mode pembeli aktif.", buyerKeyboard(true, langOf(user)));
    return showHome(deps, target, user, true);
  }
  // Bottom keyboard labels navigate from anywhere and cancel any pending prompt.
  const adminRoute = admin ? routeOf(ADMIN_LABELS, text) : undefined;
  if (adminRoute !== undefined) {
    await deps.store.setState(user.telegramId, null);
    return handleAdminCallback(deps, target, user, adminRoute);
  }
  if (!admin && (await deps.store.getSetting("maintenance")) === "on") {
    await send(deps, target.chatId, "🛠 Bot sedang dalam perawatan. Silakan coba lagi nanti.");
    return;
  }
  if (command === "/start") await deps.store.recordFunnel(user.telegramId, "START").catch(() => undefined);
  // Before the join gate, which drops the link's argument. Only accounts new to the bot count.
  const referrer = command === "/start" && user.isNew ? /^ref_(\d{1,15})$/.exec(argument ?? "")?.[1] : undefined;
  if (referrer !== undefined) await deps.shop.addReferral(user.telegramId, Number(referrer)).catch(() => undefined);
  // First /start: pick a language before anything else, keeping a deep link to resume after.
  if ((command === "/start" && user.language === null) || command === "/bahasa" || command === "/language") {
    await deps.store.setState(user.telegramId, null);
    return showLanguagePicker(deps, target, command === "/start" && argument !== undefined && !argument.startsWith("ref_") ? argument : "");
  }
  if (!admin) {
    const missing = await missingChats(deps, user.telegramId);
    if (missing.length > 0) {
      await showJoinGate(deps, target, missing, true);
      return;
    }
  }
  const buyerRoute = routeOf(BUYER_LABELS, text);
  if (buyerRoute !== undefined) {
    await deps.store.setState(user.telegramId, null);
    return handleBuyerCallback(deps, target, user, buyerRoute, admin);
  }
  if (isCommand) {
    await deps.store.setState(user.telegramId, null);
    switch (command) {
      case "/start":
        return openStart(deps, target, user, admin, argument);
      case "/menu":
        return showHome(deps, target, user, admin);
      case "/beli":
        return handleBuyerCallback(deps, target, user, "m:buy", admin);
      case "/trial":
        return handleBuyerCallback(deps, target, user, "f:home", admin);
      case "/undang":
        return handleBuyerCallback(deps, target, user, "r:home", admin);
      case "/tiket":
        return admin ? handleAdminCallback(deps, target, user, "a:tix") : handleBuyerCallback(deps, target, user, "h:list", admin);
      case "/key":
        return handleBuyerCallback(deps, target, user, "k:list", admin);
      case "/statusmodel":
      case "/status":
        return admin ? handleAdminCallback(deps, target, user, "a:status") : handleBuyerCallback(deps, target, user, "s:status", admin);
      case "/live":
        return handleBuyerCallback(deps, target, user, "u:live", admin);
      case "/monitor":
        return admin ? handleAdminCallback(deps, target, user, "a:live") : handleBuyerCallback(deps, target, user, "u:live", admin);
      case "/model":
        return handleBuyerCallback(deps, target, user, "s:models", admin);
      case "/promo":
        return handleBuyerCallback(deps, target, user, "p:list", admin);
      case "/bantuan":
        return handleBuyerCallback(deps, target, user, "h:help", admin);
      case "/id":
        return send(deps, target.chatId, `ID Telegram kamu: <code>${user.telegramId}</code>`);
      case "/batal":
        return send(deps, target.chatId, "Dibatalkan.", [[{ text: "🏠 Menu utama", callback_data: "m:home" }]]);
      default:
        return showHome(deps, target, user, admin);
    }
  }
  if (user.state !== null) {
    if (admin && (await handleAdminState(deps, user, message))) return;
    if (await handleBuyerState(deps, user, message)) return;
    await deps.store.setState(user.telegramId, null);
  }
  await showHome(deps, target, user, admin);
}

/**
 * Runs one maintenance pass: expires keys, warns about expiry, and closes stale orders.
 *
 * @param deps Bot dependencies.
 * @returns Resolves once done.
 */
export async function runMaintenance(deps: BotDeps): Promise<void> {
  // Each notice is composed in its buyer's language.
  const notify = async (telegramId: number, text: () => string, renewKeyId: string, label = (): string => t("🔁 Perpanjang", "🔁 Renew")): Promise<void> => {
    await sendInLang(deps, telegramId, () => [text(), [[{ text: label(), callback_data: `k:renew:${renewKeyId}` }]]] as const).catch(async (error: unknown) => {
      if (error instanceof TelegramApiError && error.code === 403) await deps.store.setBlocked(telegramId);
    });
  };
  for (const key of await deps.store.keysPastExpiry()) {
    await deps.apiKeys.revoke(key.apiKeyId);
    if (!(await deps.store.markKeyExpired(key.apiKeyId))) continue;
    if (key.parentApiKeyId !== null) {
      // Sub-keys that follow the plan end with it, and the plan's own message covers them.
      if (!key.followsParent) await notify(key.telegramId, () => t(`⌛ Sub-key <b>${esc(key.label ?? key.keyPrefix)}</b> (<code>${esc(key.keyPrefix)}…</code>) sudah habis masa aktifnya. Atur masa aktif baru dari Panel reseller.`, `⌛ Sub-key <b>${esc(key.label ?? key.keyPrefix)}</b> (<code>${esc(key.keyPrefix)}…</code>) has ended. Set a new term from the Reseller panel.`), key.apiKeyId, () => t("⏳ Atur masa aktif", "⏳ Set term"));
      continue;
    }
    if (key.isTrial) {
      await notify(key.telegramId, () => trialEndedText(key.keyPrefix), key.apiKeyId, () => t("🛒 Lanjut dengan paket", "🛒 Continue with a plan"));
      continue;
    }
    const subs = (): string => key.resellerSlots === null ? "" : t(" Sub-key pelanggan yang ikut paket ikut berhenti, dan hidup lagi begitu paket diperpanjang.", " Customer sub-keys that follow the plan stopped too, and come back as soon as you renew.");
    await notify(key.telegramId, () => t(`⌛ Masa aktif key <code>${esc(key.keyPrefix)}…</code> sudah berakhir dan key dinonaktifkan.${subs()}`, `⌛ Key <code>${esc(key.keyPrefix)}…</code> has ended and was switched off.${subs()}`), key.apiKeyId);
  }
  // The last-day claim runs first, so a key with under a day left is warned once, not twice.
  for (const key of await deps.store.claimLastDayWarnings()) {
    await notify(key.telegramId, () => t(`⏰ <b>Besok habis!</b> Key <code>${esc(key.keyPrefix)}…</code> tinggal ${timeLeft(key.expiresAt)} (berakhir ${dateTime(key.expiresAt)}).\nPerpanjang sekarang supaya aplikasimu tidak berhenti; sisa hari tetap terbawa.`, `⏰ <b>Ends tomorrow!</b> Key <code>${esc(key.keyPrefix)}…</code> has ${timeLeft(key.expiresAt)} left (ends ${dateTime(key.expiresAt)}).\nRenew now so your apps keep running; the remaining time carries over.`), key.apiKeyId);
  }
  for (const key of await deps.store.claimExpiryWarnings(3)) {
    await notify(key.telegramId, () => t(`⏰ Key <code>${esc(key.keyPrefix)}…</code> tinggal ${timeLeft(key.expiresAt)} (berakhir ${dateTime(key.expiresAt)}).\nPerpanjang lebih awal tidak memotong sisa hari.`, `⏰ Key <code>${esc(key.keyPrefix)}…</code> has ${timeLeft(key.expiresAt)} left (ends ${dateTime(key.expiresAt)}).\nRenewing early keeps the remaining time.`), key.apiKeyId);
  }
  for (const stale of await deps.store.staleUnpaidOrders(24)) {
    const closed = await deps.store.closeOrder(stale.id, ["awaiting_payment"], "expired", null);
    if (closed !== null) await sendInLang(deps, closed.telegramId, () => [t(`⌛ Pesanan <code>${esc(closed.id)}</code> kedaluwarsa karena belum dibayar.`, `⌛ Order <code>${esc(closed.id)}</code> expired before payment.`)] as const).catch(() => undefined);
  }
  await checkAlerts(deps);
  await sendDailyReport(deps);
}

/**
 * Sends admins the morning report once a day after 07:00 Jakarta time, unless turned off.
 *
 * @param deps Bot dependencies.
 * @param now Current time.
 * @returns Resolves once sent or skipped.
 */
export async function sendDailyReport(deps: BotDeps, now = new Date()): Promise<void> {
  try {
    const [setting, lastSent] = await Promise.all([deps.store.getSetting("daily_report"), deps.store.getSetting("daily_report_sent")]);
    if (!dailyReportDue(now, setting, lastSent)) return;
    const today = jakartaClock(now).date;
    // Claim the day first, so a slow or failing send never repeats the report every pass.
    await deps.store.setSetting("daily_report_sent", today);
    const yesterday = jakartaClock(new Date(now.getTime() - 86_400_000)).date;
    const from = new Date(now.getTime() - 86_400_000).toISOString();
    const [stats, daily, usage, models, expiring] = await Promise.all([
      deps.store.stats(),
      deps.store.revenueByDay(7),
      deps.telemetry.getUsageSummary({ from }),
      deps.telemetry.getBreakdown({ from }, "model").catch(() => ({ rows: [] as Array<{ name: string; requests: number }> })),
      deps.store.expiringKeys(3, 100),
    ]);
    const day = daily.find((row) => row.day === yesterday);
    const text = dailyReportText({
      date: today,
      revenueYesterday: day?.revenue ?? 0,
      ordersYesterday: day?.orders ?? 0,
      revenue7d: stats.revenue7d,
      requests: usage.requests,
      errors: usage.errors,
      avgDurationMs: usage.avgDurationMs,
      topModels: [...namedModels(models.rows)].sort((left, right) => right.requests - left.requests),
      activeKeys: stats.activeKeys,
      expiringSoon: expiring.length,
      pendingReview: stats.pendingReview,
      newUsers7d: stats.newUsers7d,
    });
    await notifyAdmins(deps, text, [[{ text: "📊 Laporan lengkap", callback_data: "a:stats" }, { text: "⏳ Akan habis", callback_data: "a:exp" }]]);
  } catch (error) {
    console.warn(`[telegram] daily report failed: ${String(error)}`);
  }
}

/**
 * Warns admins about an error spike or a down provider, at most once every 30 minutes.
 *
 * @param deps Bot dependencies.
 * @returns Resolves once any alert is sent.
 */
async function checkAlerts(deps: BotDeps): Promise<void> {
  try {
    const mutedUntil = await deps.store.getSetting("alert_muted_until");
    if (mutedUntil !== null && Date.parse(mutedUntil) > Date.now()) return;
    const from = new Date(Date.now() - 15 * 60_000).toISOString();
    const [recent, health, byProvider] = await Promise.all([
      deps.telemetry.getUsageSummary({ from }),
      deps.store.providerHealth(),
      deps.telemetry.getBreakdown({ from }, "provider").catch(() => ({ rows: [] as Array<{ name: string; requests: number; errors: number }> })),
    ]);
    const alerts: string[] = [];
    if (recent.requests >= 20 && recent.errors / recent.requests >= 0.3) {
      alerts.push(`⚠️ Error tinggi: <b>${recent.errors}</b>/${recent.requests} request gagal dalam 15 menit.`);
    }
    for (const provider of health.filter((row) => row.accounts > 0 && row.healthy === 0)) {
      alerts.push(`🔴 Provider <b>${esc(provider.provider)}</b> down: 0/${provider.accounts} akun sehat.`);
    }
    const down = new Set(health.filter((row) => row.accounts > 0 && row.healthy === 0).map((row) => row.provider));
    alerts.push(...providerFailureAlerts(byProvider.rows.filter((row) => !down.has(row.name))));
    if (alerts.length === 0) return;
    await notifyAdmins(deps, `🔔 <b>Peringatan sistem</b>\n\n${alerts.join("\n")}\n\n<i>Cek Live monitor / Provider di panel.</i>`);
    await deps.store.setSetting("alert_muted_until", new Date(Date.now() + 30 * 60_000).toISOString());
  } catch (error) {
    console.warn(`[telegram] alert check failed: ${String(error)}`);
  }
}

/** A running-or-idle bot plus the store surfaces shared with the web. */
export interface TelegramRuntime {
  readonly enabled: boolean;
  /** Orders, promos, tickets, trials, compensation and profit for the web console. */
  readonly shop: ShopService;
  /** Restores maintenance mode after a restart. */
  loadMaintenance(): Promise<unknown>;
  /** Public store data for the website. */
  publicStore(): Promise<PublicStore>;
  /** Null until a webhook secret is configured. */
  readonly paymentWebhook: ((rawBody: string, signature: string | null) => Promise<WebhookResult>) | null;
  /** Saweria's official donation webhook; null until SAWERIA_USERNAME and SAWERIA_STREAM_KEY are set. */
  readonly saweriaWebhook: ((rawBody: string, signature: string | null) => Promise<WebhookResult>) | null;
  /** Sends an HTML alert to every admin; does nothing without a bot token. */
  notifyAdmins(text: string): Promise<void>;
  /** Tells the buyer and admins about a suspension, warning or unban. */
  onAbuse(event: AbuseEvent | AbuseNotice): Promise<void>;
  start(): void;
  stop(): Promise<void>;
}

/** What the website shows, from the same tables the bot sells from. */
export interface PublicStore {
  readonly packages: ReadonlyArray<{ readonly id: string; readonly name: string; readonly priceIdr: number; readonly activeDays: number; readonly parallelRequests: number; readonly recommended: boolean; readonly kind: "unlimited" | "token"; readonly tokenQuota: number | null; readonly fairUseDailyTokens: number | null; readonly resellerSlots: number | null; readonly maxIps: number | null }>;
  readonly botUrl: string | null;
}

/**
 * Parses the comma-separated admin id list.
 *
 * @param value Environment value.
 * @returns Valid Telegram ids.
 */
export function parseAdminIds(value: string | undefined): number[] {
  return (value ?? "").split(",").map((part) => Number(part.trim())).filter((id) => Number.isSafeInteger(id) && id > 0);
}

/**
 * Creates the Telegram runtime. It never polls until `start()` runs and a token is configured.
 *
 * @param input Environment, database, and application ports.
 * @returns The runtime.
 */
export function createTelegramRuntime(input: {
  readonly env: Record<string, string | undefined>;
  readonly pool: PostgresPool;
  readonly apiKeys: BotKeyPort;
  readonly catalog: PublicCatalogPort;
  readonly telemetry: TelemetryPipeline;
  readonly client?: TelegramClient;
  readonly gateway?: PaymentGateway | null;
  readonly abuse?: AbuseService | null;
  readonly modelTests?: ModelTests;
}): TelegramRuntime {
  const { env } = input;
  const token = env.TELEGRAM_BOT_TOKEN?.trim() || null;
  const botUsername = env.TELEGRAM_BOT_USERNAME?.trim().replace(/^@/, "") || null;
  const webhookSecret = env.PAYMENT_WEBHOOK_SECRET?.trim() || null;
  const gatewayUrl = env.PAYMENT_GATEWAY_URL?.trim() || null;
  if (webhookSecret !== null && webhookSecret.length < 32) throw new Error("PAYMENT_WEBHOOK_SECRET must be at least 32 characters");
  const store = createStoreRepository(input.pool);
  const client = withButtonIcons(input.client ?? createTelegramClient(token ?? ""));
  const saweria = saweriaConfigFrom(env);
  const gateway = input.gateway !== undefined ? input.gateway : gatewayUrl !== null && webhookSecret !== null ? createHttpPaymentGateway(gatewayUrl, webhookSecret) : null;
  const deps: BotDeps = {
    client,
    store,
    shop: createShopRepository(input.pool),
    apiKeys: input.apiKeys,
    catalog: input.catalog,
    telemetry: input.telemetry,
    gateway,
    saweria,
    config: { adminIds: parseAdminIds(env.TELEGRAM_ADMIN_IDS), botUsername, publicOrigin: env.PUBLIC_ORIGIN?.trim() || "http://127.0.0.1:12800" },
    abuse: input.abuse ?? null,
    ...(input.modelTests === undefined ? {} : { modelTests: input.modelTests }),
  };

  const controller = new AbortController();
  let loop: Promise<void> | null = null;
  let worker: ReturnType<typeof setInterval> | null = null;

  const hits = new Map<number, { count: number; resetAt: number }>();
  const allow = (telegramId: number): boolean => {
    const now = Date.now();
    const hit = hits.get(telegramId);
    if (hit === undefined || hit.resetAt <= now) {
      if (hits.size > 10_000) hits.clear();
      hits.set(telegramId, { count: 1, resetAt: now + RATE_WINDOW_MS });
      return true;
    }
    hit.count += 1;
    return hit.count <= RATE_MAX;
  };

  const configureProfile = async (): Promise<void> => {
    await client.call("setMyCommands", { commands: BUYER_COMMANDS.id });
    await client.call("setMyCommands", { commands: BUYER_COMMANDS.en, language_code: "en" }).catch(() => undefined);
    for (const id of await adminIds(deps)) {
      await client.call("setMyCommands", { commands: ADMIN_COMMANDS, scope: { type: "chat", chat_id: id } }).catch(() => undefined);
    }
    await client.call("setMyShortDescription", { short_description: PROFILE.id.short });
    await client.call("setMyDescription", { description: PROFILE.id.description });
    await client.call("setMyShortDescription", { short_description: PROFILE.en.short, language_code: "en" }).catch(() => undefined);
    await client.call("setMyDescription", { description: PROFILE.en.description, language_code: "en" }).catch(() => undefined);
    if (isPublicUrl(deps.config.publicOrigin)) {
      await client.call("setChatMenuButton", { menu_button: { type: "web_app", text: "Website", web_app: { url: deps.config.publicOrigin } } });
    }
  };

  const poll = async (): Promise<void> => {
    let offset = 0;
    let delay = 1000;
    while (!controller.signal.aborted) {
      try {
        const updates = await client.call<Update[]>("getUpdates", { offset, timeout: 30, allowed_updates: ["message", "callback_query"] }, controller.signal);
        delay = 1000;
        for (const update of updates) {
          offset = update.update_id + 1;
          // One failing update must not block the queue or be retried forever.
          await handleUpdate(deps, update, allow).catch((error: unknown) => console.error(`[telegram] update ${update.update_id} failed: ${String(error)}`));
        }
      } catch (error) {
        if (controller.signal.aborted) return;
        console.warn(`[telegram] polling error: ${String(error)}`);
        await Bun.sleep(error instanceof TelegramApiError && error.retryAfterSeconds !== null ? error.retryAfterSeconds * 1000 : delay);
        delay = Math.min(delay * 2, 60_000);
      }
    }
  };

  return {
    enabled: token !== null,
    shop: createShopService(deps, token !== null),
    /** Restores maintenance mode after a restart. */
    loadMaintenance: () => loadMaintenance(deps),
    async publicStore() {
      const packages = await store.listPackages();
      return {
        packages: packages.map((pkg) => ({ id: pkg.id, name: pkg.name, priceIdr: pkg.priceIdr, activeDays: pkg.activeDays, parallelRequests: pkg.maxConcurrent, recommended: pkg.recommended, kind: pkg.kind, tokenQuota: pkg.tokenQuota, fairUseDailyTokens: pkg.kind === "token" ? null : pkg.fairUseDailyTokens, resellerSlots: pkg.resellerSlots, maxIps: pkg.maxIps })),
        botUrl: botUsername === null ? null : `https://t.me/${botUsername}`,
      };
    },
    paymentWebhook: webhookSecret === null ? null : (rawBody, signature) => handlePaymentWebhook(deps, webhookSecret, rawBody, signature),
    saweriaWebhook: saweria === null ? null : (rawBody, signature) => handleSaweriaWebhook(deps, saweria, rawBody, signature),
    async onAbuse(event) {
      if (token === null) return;
      await notifyAbuseEvent(deps, event);
    },
    async notifyAdmins(text) {
      if (token === null) return;
      for (const id of await adminIds(deps).catch(() => deps.config.adminIds)) {
        await send(deps, id, text).catch((error: unknown) => console.warn(`[telegram] admin alert to ${id} failed: ${String(error)}`));
      }
    },
    start() {
      if (token === null || loop !== null) return;
      if (deps.config.adminIds.length === 0) console.warn("[telegram] TELEGRAM_ADMIN_IDS is empty; nobody can open the admin panel");
      void client.call("deleteWebhook", {}).catch(() => undefined);
      void configureProfile().catch((error: unknown) => console.warn(`[telegram] profile setup failed: ${String(error)}`));
      loop = poll();
      const tick = (): void => void runMaintenance(deps).catch((error: unknown) => console.error(`[telegram] maintenance failed: ${String(error)}`));
      tick();
      worker = setInterval(tick, WORKER_INTERVAL_MS);
      worker.unref();
      console.log(`[telegram] bot started${botUsername === null ? "" : ` @${botUsername}`} payments=${gateway !== null ? "gateway" : saweria !== null ? "saweria" : "manual"}`);
    },
    async stop() {
      controller.abort();
      if (worker !== null) clearInterval(worker);
      await loop?.catch(() => undefined);
    },
  };
}
