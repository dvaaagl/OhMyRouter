import { handleAdminCallback, handleAdminState } from "./admin.js";
import { loadMaintenance } from "./maintenance.js";
import { handleBuyerCallback, handleBuyerState, showHome, type TelegramMessage } from "./buyer.js";
import { plainLabel, withButtonIcons } from "./button-icons.js";
import { TelegramApiError, createTelegramClient, type TelegramClient } from "./client.js";
import { adminIds, isAdmin, isPublicUrl, notifyAdmins, send, toast, type BotDeps, type BotKeyPort, type Target } from "./context.js";
import { dateTime, esc } from "./format.js";
import { handlePaymentWebhook, type WebhookResult } from "./orders.js";
import { createHttpPaymentGateway, type PaymentGateway } from "./payments.js";
import { handleSaweriaWebhook, saweriaConfigFrom } from "./saweria.js";
import { createShopRepository } from "./shop-repo.js";
import { createStoreRepository } from "./store.js";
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
};
const ADMIN_LABELS: Readonly<Record<string, string>> = {
  "📥 Pesanan masuk": "a:orders",
  "👥 Pembeli": "a:users",
  "📦 Paket": "a:pkgs",
  "🎟 Kelola promo": "a:promos",
  "📣 Broadcast": "a:bc",
  "📊 Laporan": "a:stats",
  "✉️ Tiket": "a:tix",
  "💰 Keuangan": "a:m:money",
  "📦 Toko": "a:m:shop",
  "👥 Pelanggan": "a:m:buyers",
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

function buyerKeyboard(admin: boolean): Readonly<Record<string, unknown>> {
  return {
    keyboard: [
      [{ text: "🛒 Beli paket", style: "success" }, { text: "🔑 Key saya" }],
      [{ text: "📈 Status model", style: "primary" }, { text: "📊 Pemakaian live", style: "primary" }],
      [{ text: "🆓 Coba gratis" }, { text: "👥 Undang teman" }],
      [{ text: "🏠 Menu" }, { text: "📖 Panduan" }, { text: "🆘 Bantuan" }],
      ...(admin ? [[{ text: TO_SELLER, style: "primary" }]] : []),
    ],
    is_persistent: true,
    resize_keyboard: true,
    input_field_placeholder: "Pilih menu di bawah",
  };
}

const SELLER_KEYBOARD: Readonly<Record<string, unknown>> = {
  keyboard: [
    [{ text: "📥 Pesanan masuk", style: "primary" }, { text: "✉️ Tiket", style: "primary" }],
    [{ text: "🛰 Live monitor", style: "success" }, { text: "📈 Status model", style: "success" }],
    [{ text: "📦 Toko" }, { text: "👥 Pelanggan" }, { text: "💰 Keuangan" }],
    [{ text: "🛠 Panel" }, { text: "⚙️ Pengaturan" }, { text: TO_BUYER }],
  ],
  is_persistent: true,
  resize_keyboard: true,
  input_field_placeholder: "Menu penjual",
};

async function setKeyboard(deps: BotDeps, chatId: number, text: string, markup: Readonly<Record<string, unknown>>): Promise<void> {
  await deps.client.call("sendMessage", { chat_id: chatId, text, reply_markup: markup });
}

const BUYER_COMMANDS = [
  { command: "start", description: "🏠 Mulai & menu utama" },
  { command: "beli", description: "🛒 Lihat & beli paket" },
  { command: "trial", description: "🆓 Coba gratis, token unlimited" },
  { command: "key", description: "🔑 Kelola API key kamu" },
  { command: "statusmodel", description: "📈 Status semua model, realtime" },
  { command: "live", description: "📊 Pemakaian key kamu, realtime" },
  { command: "model", description: "🧠 Daftar & ID model" },
  { command: "promo", description: "🎁 Promo yang berjalan" },
  { command: "undang", description: "👥 Undang teman, dapat bonus" },
  { command: "tiket", description: "💬 Percakapan dengan admin" },
  { command: "bantuan", description: "🆘 Hubungi admin" },
  { command: "batal", description: "↩️ Batalkan proses input" },
];
const ADMIN_COMMANDS = [{ command: "admin", description: "Panel penjual" }, { command: "monitor", description: "Live monitor semua trafik" }, { command: "cari", description: "Cari pembeli: /cari ID atau @username" }, { command: "grant", description: "Beri paket: /grant ID atau @username" }, { command: "id", description: "Lihat ID Telegram" }, ...BUYER_COMMANDS];

/**
 * Processes one Telegram update. Only private chats are served, because keys are sent in messages.
 *
 * @param deps Bot dependencies.
 * @param update The update.
 * @param allow Rate limiter; returns false when the user is over the limit.
 * @returns Resolves once handled.
 */
export async function handleUpdate(deps: BotDeps, update: Update, allow: (telegramId: number) => boolean = () => true): Promise<void> {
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

  if (command === "/admin" || (admin && plainLabel(text) === plainLabel(TO_SELLER))) {
    if (!admin) return;
    await deps.store.setState(user.telegramId, null);
    await setKeyboard(deps, target.chatId, "🛠 Mode penjual aktif.", SELLER_KEYBOARD);
    await handleAdminCallback(deps, target, user, "a:home");
    return;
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
    await setKeyboard(deps, target.chatId, "🛒 Mode pembeli aktif.", buyerKeyboard(true));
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
        await setKeyboard(deps, target.chatId, "Selamat datang di Oh My Router 👋", buyerKeyboard(admin));
        // Deep links from the website: /start buy_<package>.
        if (argument?.startsWith("buy_")) return handleBuyerCallback(deps, target, user, `b:pkg:${argument.slice(4)}`, admin);
        if (argument === "key") return handleBuyerCallback(deps, target, user, "k:list", admin);
        if (argument === "trial") return handleBuyerCallback(deps, target, user, "f:home", admin);
        if (argument === "status") return handleBuyerCallback(deps, target, user, "s:status", admin);
        return showHome(deps, target, user, admin);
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
  const notify = async (telegramId: number, text: string, renewKeyId: string, label = "🔁 Perpanjang"): Promise<void> => {
    await send(deps, telegramId, text, [[{ text: label, callback_data: `k:renew:${renewKeyId}` }]]).catch(async (error: unknown) => {
      if (error instanceof TelegramApiError && error.code === 403) await deps.store.setBlocked(telegramId);
    });
  };
  for (const key of await deps.store.keysPastExpiry()) {
    await deps.apiKeys.revoke(key.apiKeyId);
    if (!(await deps.store.markKeyExpired(key.apiKeyId))) continue;
    if (key.isTrial) {
      await notify(key.telegramId, trialEndedText(key.keyPrefix), key.apiKeyId, "🛒 Lanjut dengan paket");
      continue;
    }
    await notify(key.telegramId, `⌛ Masa aktif key <code>${esc(key.keyPrefix)}…</code> sudah berakhir dan key dinonaktifkan.`, key.apiKeyId);
  }
  // The last-day claim runs first, so a key with under a day left is warned once, not twice.
  for (const key of await deps.store.claimLastDayWarnings()) {
    await notify(key.telegramId, `⏰ <b>Besok habis!</b> Key <code>${esc(key.keyPrefix)}…</code> tinggal ${timeLeft(key.expiresAt)} (berakhir ${dateTime(key.expiresAt)}).\nPerpanjang sekarang supaya aplikasimu tidak berhenti; sisa hari tetap terbawa.`, key.apiKeyId);
  }
  for (const key of await deps.store.claimExpiryWarnings(3)) {
    await notify(key.telegramId, `⏰ Key <code>${esc(key.keyPrefix)}…</code> tinggal ${timeLeft(key.expiresAt)} (berakhir ${dateTime(key.expiresAt)}).\nPerpanjang lebih awal tidak memotong sisa hari.`, key.apiKeyId);
  }
  for (const stale of await deps.store.staleUnpaidOrders(24)) {
    const closed = await deps.store.closeOrder(stale.id, ["awaiting_payment"], "expired", null);
    if (closed !== null) await send(deps, closed.telegramId, `⌛ Pesanan <code>${esc(closed.id)}</code> kedaluwarsa karena belum dibayar.`).catch(() => undefined);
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
      topModels: [...models.rows].sort((left, right) => right.requests - left.requests),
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
  readonly packages: ReadonlyArray<{ readonly id: string; readonly name: string; readonly priceIdr: number; readonly activeDays: number; readonly parallelRequests: number; readonly recommended: boolean; readonly kind: "unlimited" | "token"; readonly tokenQuota: number | null; readonly fairUseDailyTokens: number | null }>;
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
    await client.call("setMyCommands", { commands: BUYER_COMMANDS });
    for (const id of await adminIds(deps)) {
      await client.call("setMyCommands", { commands: ADMIN_COMMANDS, scope: { type: "chat", chat_id: id } }).catch(() => undefined);
    }
    await client.call("setMyShortDescription", { short_description: "Satu API key untuk puluhan model AI. Unlimited mulai Rp5.000, kompatibel OpenAI & Anthropic, bayar QRIS." });
    await client.call("setMyDescription", { description: "Oh My Router - AI Gateway\n\nSatu API key, puluhan model AI. Satu endpoint yang langsung jalan di SDK OpenAI & Anthropic.\n\n♾️ Unlimited - pakai sepuasnya sampai masa aktif habis\n⚡️ Cukup ganti base URL + key, kodemu langsung jalan\n🧠 Semua model di satu tempat, tanpa ganti-ganti akun\n💳 Bayar QRIS, key dikirim ke chat ini\n🔑 Cek pemakaian, kelola & perpanjang key dari sini\n\nMulai Rp5.000/hari. Tekan Mulai untuk lihat paket." });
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
        packages: packages.map((pkg) => ({ id: pkg.id, name: pkg.name, priceIdr: pkg.priceIdr, activeDays: pkg.activeDays, parallelRequests: pkg.maxConcurrent, recommended: pkg.recommended, kind: pkg.kind, tokenQuota: pkg.tokenQuota, fairUseDailyTokens: pkg.kind === "token" ? null : pkg.fairUseDailyTokens })),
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
