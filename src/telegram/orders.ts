import { generateApiKeySecret } from "../console/services/api-keys.js";
import type { Keyboard } from "./client.js";
import { notifyAdmins, send, sendInLang, type BotDeps } from "./context.js";
import { dateTime, DIV, E, esc, idr, tokens } from "./format.js";
import { parsePaymentEvent, verifySignature } from "./payments.js";
import { settleReferrals } from "./referral.js";
import type { BotUser, OwnedKey, StoreOrder } from "./store.js";
import { t } from "./i18n.js";

/**
 * Formats the base URL and key for delivery in chat.
 *
 * @param deps Bot dependencies.
 * @param secret The API key.
 * @returns HTML lines.
 */
export function keyDeliveryText(deps: BotDeps, secret: string): string {
  return `${E.key} <b>API key</b>\n<tg-spoiler><code>${esc(secret)}</code></tg-spoiler>\n\n${E.web} <b>Base URL</b>\n<code>${esc(deps.config.publicOrigin.replace(/\/$/, ""))}/v1</code>`;
}

/**
 * Buttons that accompany a delivered key.
 *
 * @param deps Bot dependencies.
 * @param secret The API key.
 * @returns Copy buttons and a button that removes the message from the chat.
 */
export function keyDeliveryButtons(deps: BotDeps, secret: string): Keyboard {
  return [
    [{ text: t("📋 Salin key", "📋 Copy key"), copy_text: { text: secret }, style: "primary" }, { text: t("📋 Salin base URL", "📋 Copy base URL"), copy_text: { text: `${deps.config.publicOrigin.replace(/\/$/, "")}/v1` } }],
    [{ text: t("🧹 Hapus pesan ini", "🧹 Delete this message"), callback_data: "m:drop" }],
  ];
}

/** What admins are told about one fulfilled order. */
export interface PurchaseNotice {
  readonly order: StoreOrder;
  readonly user: BotUser | null;
  readonly key: OwnedKey | null;
  /** Paid orders this buyer has, this one included. */
  readonly paidOrders: number;
  /** Rupiah this buyer has paid in total, this order included. */
  readonly totalSpent: number;
  readonly now: Date;
}

/**
 * How an order was settled, for the admin notice.
 *
 * @param order The order.
 * @returns Short Indonesian label.
 */
export function paymentMethod(order: StoreOrder): string {
  if (order.amountIdr === 0) return order.promoCode === null ? "Gratis (diberi admin)" : "Gratis (promo 100%)";
  if (order.gatewayTxId?.startsWith("saweria:") === true) return "Saweria (otomatis lewat webhook)";
  if (order.gatewayTxId !== null) return "QRIS otomatis";
  if (order.proofFileId !== null) return "Transfer manual (bukti dicek admin)";
  return "Disetujui manual oleh admin";
}

/**
 * The admin notice for a fulfilled order: who bought, which package, how it was paid, and the key.
 *
 * @param notice Order, buyer and key details.
 * @returns HTML message.
 */
export function purchaseNoticeText(notice: PurchaseNotice): string {
  const { order, user, key } = notice;
  const renewal = order.renewApiKeyId !== null;
  const title = order.amountIdr === 0 ? `${E.promo} <b>Paket gratis diberikan</b>` : renewal ? `${E.refresh} <b>Perpanjangan baru</b>` : `${E.buy} <b>Pembelian baru</b>`;
  const username = user?.username ? `@${esc(user.username)}` : "<i>(tanpa username)</i>";
  const name = user === null ? "-" : esc(user.firstName);
  const limits = [`${order.activeDays} hari`, `${order.maxConcurrent} paralel`, order.rateLimitRpm === null ? null : `${order.rateLimitRpm} RPM`, order.maxIps === null ? null : `maks ${order.maxIps} IP`].filter((part): part is string => part !== null).join(" · ");
  const price = order.discountIdr > 0
    ? `<b>${idr(order.amountIdr)}</b> <s>${idr(order.amountIdr + order.discountIdr)}</s> (hemat ${idr(order.discountIdr)})`
    : `<b>${idr(order.amountIdr)}</b>`;
  const lines = [
    title,
    "",
    `👤 <b>Username:</b> ${username}`,
    `🪪 <b>Nama:</b> ${name}`,
    `🆔 <b>ID Telegram:</b> <code>${order.telegramId}</code>`,
    DIV,
    `📦 <b>Paket:</b> ${esc(order.packageName)}${renewal ? " (perpanjangan)" : ""}`,
    `${E.gear} <b>Batas:</b> ${limits}`,
    `${E.money} <b>Dibayar:</b> ${price}`,
    ...(order.promoCode === null ? [] : [`${E.tag} <b>Promo:</b> <code>${esc(order.promoCode)}</code>`]),
    `${E.card} <b>Metode:</b> ${paymentMethod(order)}`,
    `${E.order} <b>Pesanan:</b> <code>${esc(order.id)}</code>`,
    DIV,
    `${E.key} <b>Key:</b> ${key === null ? "-" : `<code>${esc(key.keyPrefix)}…</code>`}`,
    `${E.calendar} <b>Aktif s/d:</b> ${dateTime(key?.expiresAt ?? null)}`,
    `${E.chartUp} <b>Riwayat pembeli:</b> ${notice.paidOrders === 1 ? "pembelian pertama" : `pesanan ke-${notice.paidOrders}`} · total ${idr(notice.totalSpent)}`,
    `${E.clock} <b>Waktu:</b> ${dateTime(notice.now)}`,
  ];
  return lines.join("\n");
}

/**
 * Tells every admin about a fulfilled order. Never throws: the buyer already has the key.
 *
 * @param deps Bot dependencies.
 * @param order The fulfilled order.
 * @param apiKeyId Key that was created or renewed.
 */
async function notifyPurchase(deps: BotDeps, order: StoreOrder, apiKeyId: string): Promise<void> {
  try {
    const [user, key, history] = await Promise.all([deps.store.getUser(order.telegramId), deps.store.getKey(apiKeyId), deps.store.ordersOf(order.telegramId, 200)]);
    const paid = history.filter((row) => row.status === "paid" || row.id === order.id);
    const text = purchaseNoticeText({
      order,
      user,
      key,
      paidOrders: paid.length,
      totalSpent: paid.reduce((sum, row) => sum + row.amountIdr, 0),
      now: new Date(),
    });
    await notifyAdmins(deps, text, [[{ text: "👤 Profil pembeli", callback_data: `a:u:${order.telegramId}`, style: "primary" }, { text: "🧾 Pesanan", callback_data: "a:orders" }]]);
  } catch (error) {
    console.warn(`[telegram] purchase notice failed for ${order.id}: ${String(error)}`);
  }
}

/**
 * Fulfils an order already claimed as `fulfilling`, then tells the buyer.
 * Safe to retry: the key id derives from the order, and renewals apply at most once.
 *
 * @param deps Bot dependencies.
 * @param order The claimed order.
 * @returns Resolves once the order is paid and the buyer was messaged.
 */
export async function fulfilOrder(deps: BotDeps, order: StoreOrder): Promise<void> {
  if (order.renewApiKeyId !== null) {
    const applied = await deps.store.completeRenewal(order, order.renewApiKeyId);
    if (!applied) return;
    deps.abuse?.invalidate(order.renewApiKeyId);
    const key = await deps.store.getKey(order.renewApiKeyId);
    await sendInLang(deps, order.telegramId, () => {
      const balance = key !== null && key.tokenQuota !== null ? t(`\n🎟 +${tokens(order.tokenQuota ?? 0)} token. Sisa saldo: <b>${tokens(Math.max(0, key.tokenQuota - key.tokenUsed))}</b> dari ${tokens(key.tokenQuota)}.`, `\n🎟 +${tokens(order.tokenQuota ?? 0)} tokens. Balance: <b>${tokens(Math.max(0, key.tokenQuota - key.tokenUsed))}</b> of ${tokens(key.tokenQuota)}.`) : "";
      const title = order.kind === "token" ? t("Isi ulang berhasil", "Top-up complete") : t("Perpanjangan berhasil", "Renewal complete");
      return [t(`${E.ok} <b>${title}</b>\n\nPesanan <code>${esc(order.id)}</code>\nKey <code>${esc(key?.keyPrefix ?? "")}…</code> diperpanjang.${balance}\nAktif sampai ${dateTime(key?.expiresAt ?? null)}.`, `${E.ok} <b>${title}</b>\n\nOrder <code>${esc(order.id)}</code>\nKey <code>${esc(key?.keyPrefix ?? "")}…</code> extended.${balance}\nActive until ${dateTime(key?.expiresAt ?? null)}.`), [[{ text: t("🔑 Key saya", "🔑 My keys"), callback_data: "k:list" }]]] as const;
    });
    await notifyPurchase(deps, order, order.renewApiKeyId);
    await settleReferrals(deps, order);
    return;
  }
  const keyId = `tg-${order.id}`;
  const existing = await deps.apiKeys.credential(keyId);
  let secret = existing?.key ?? null;
  if (existing === null) {
    secret = generateApiKeySecret();
    const created = await deps.apiKeys.create({
      id: keyId,
      // Key names are unique, and a buyer may own several keys of the same package.
      name: `Telegram ${order.telegramId} ${order.packageName} ${order.id}`,
      key: secret,
      maxConcurrentRequests: order.maxConcurrent,
      rateLimitRpm: order.rateLimitRpm,
    });
    if (!created.ok) throw new Error(`api key creation failed: ${created.message ?? "unknown"}`);
    if (order.maxIps !== null) await deps.apiKeys.update(keyId, { maxIps: order.maxIps });
  }
  await deps.store.completeNewKey(order, keyId);
  deps.abuse?.invalidate(keyId);
  const key = await deps.store.getKey(keyId);
  await sendInLang(deps, order.telegramId, () => {
    const until = dateTime(key?.expiresAt ?? null);
    const terms = order.kind === "token" && order.tokenQuota !== null
      ? t(`🎟 Saldo <b>${tokens(order.tokenQuota)} token</b>, berlaku sampai ${until}.`, `🎟 <b>${tokens(order.tokenQuota)} tokens</b>, valid until ${until}.`)
      : `${E.infinity} Unlimited${order.fairUseDailyTokens === null ? "" : ` (fair use ${tokens(order.fairUseDailyTokens)} ${t("token/hari", "tokens/day")})`}, ${t("aktif sampai", "active until")} ${until}.`;
    return [
      t(
        `${E.ok} <b>Pembayaran diterima</b>\n\nPesanan <code>${esc(order.id)}</code>, paket ${esc(order.packageName)}.\n${terms}\n\n${keyDeliveryText(deps, secret ?? "(buka menu Key saya)")}\n\n<blockquote>${E.guide} <b>Mulai cepat:</b> pasang base URL di atas + key ini ke SDK OpenAI/Anthropic, lalu ambil ID model dari menu Model.</blockquote>\n🔒 Ketuk key untuk membukanya. Simpan baik-baik dan jangan bagikan.`,
        `${E.ok} <b>Payment received</b>\n\nOrder <code>${esc(order.id)}</code>, plan ${esc(order.packageName)}.\n${terms}\n\n${keyDeliveryText(deps, secret ?? "(open My keys)")}\n\n<blockquote>${E.guide} <b>Quick start:</b> put the base URL above + this key in the OpenAI/Anthropic SDK, then get a model ID from the Models menu.</blockquote>\n🔒 Tap the key to reveal it. Keep it safe and never share it.`,
      ),
      [
        ...keyDeliveryButtons(deps, secret ?? ""),
        ...(order.resellerSlots === null ? [] : [[{ text: t(`🤝 Buat sub-key pelanggan (${order.resellerSlots} jatah)`, `🤝 Make customer sub-keys (${order.resellerSlots} slots)`), callback_data: `rs:panel:${keyId}`, style: "success" as const }]]),
        [{ text: t("🔑 Kelola key", "🔑 Manage key"), callback_data: `k:show:${keyId}` }, { text: t("📖 Cara pakai", "📖 How to use"), callback_data: "g:guide" }],
      ],
    ] as const;
  });
  await notifyPurchase(deps, order, keyId);
  await settleReferrals(deps, order);
}

/** The result of a webhook call, mapped to HTTP by the public router. */
export interface WebhookResult {
  readonly status: number;
  readonly body: Readonly<Record<string, unknown>>;
}

/**
 * Handles a signed payment webhook. Repeated deliveries are harmless, and a payment that
 * does not exactly match its order is escalated to admins rather than fulfilled.
 *
 * @param deps Bot dependencies.
 * @param secret Shared webhook secret.
 * @param rawBody Exact request body.
 * @param signature Signature header value.
 * @returns Response status and body.
 */
export async function handlePaymentWebhook(deps: BotDeps, secret: string, rawBody: string, signature: string | null): Promise<WebhookResult> {
  if (!verifySignature(rawBody, signature, secret)) return { status: 401, body: { error: "invalid signature" } };
  const event = parsePaymentEvent(rawBody);
  if (event === null) return { status: 400, body: { error: "invalid payload" } };
  const order = await deps.store.getOrder(event.orderId);
  if (order === null) return { status: 200, body: { ignored: "unknown order" } };
  if (order.gatewayTxId !== event.transactionId) {
    await notifyAdmins(deps, `⚠️ Webhook pembayaran tidak cocok untuk pesanan <code>${esc(order.id)}</code>: ID transaksi berbeda. Key tidak dikirim.`);
    return { status: 200, body: { ignored: "transaction mismatch" } };
  }
  if (event.event !== "payment.paid") {
    const closed = await deps.store.closeOrder(order.id, ["awaiting_payment"], event.event === "payment.expired" ? "expired" : "cancelled", null);
    if (closed !== null) await sendInLang(deps, order.telegramId, () => [t(`⌛ Pesanan <code>${esc(order.id)}</code> ${event.event === "payment.expired" ? "kedaluwarsa karena belum dibayar" : "dibatalkan"}.`, `⌛ Order <code>${esc(order.id)}</code> ${event.event === "payment.expired" ? "expired before payment" : "was cancelled"}.`), [[{ text: t("🛒 Beli lagi", "🛒 Buy again"), callback_data: "m:buy" }]]] as const);
    return { status: 200, body: { ok: true } };
  }
  if (event.amount !== order.amountIdr) {
    await notifyAdmins(deps, `⚠️ Nominal tidak cocok untuk pesanan <code>${esc(order.id)}</code>: dibayar ${idr(event.amount)}, seharusnya ${idr(order.amountIdr)}. Key tidak dikirim, mohon cek manual.`);
    return { status: 200, body: { ignored: "amount mismatch" } };
  }
  const claimed = await deps.store.claimPaidByGateway(order.id);
  if (claimed === null) return { status: 200, body: { ok: true, duplicate: true } };
  try {
    await fulfilOrder(deps, claimed);
  } catch (error) {
    console.error(`[telegram] fulfilment failed for ${order.id}: ${String(error)}`);
    await notifyAdmins(deps, `❌ Pesanan <code>${esc(order.id)}</code> sudah dibayar tapi key gagal dibuat. Buka menu admin Pesanan untuk mencoba lagi.`);
  }
  return { status: 200, body: { ok: true } };
}
