import { generateApiKeySecret } from "../console/services/api-keys.js";
import type { Keyboard } from "./client.js";
import { notifyAdmins, send, type BotDeps } from "./context.js";
import { dateTime, E, esc, idr } from "./format.js";
import { parsePaymentEvent, verifySignature } from "./payments.js";
import type { StoreOrder } from "./store.js";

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
    [{ text: "📋 Salin key", copy_text: { text: secret }, style: "primary" }, { text: "📋 Salin base URL", copy_text: { text: `${deps.config.publicOrigin.replace(/\/$/, "")}/v1` } }],
    [{ text: "🧹 Hapus pesan ini", callback_data: "m:drop" }],
  ];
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
    const key = await deps.store.getKey(order.renewApiKeyId);
    await send(deps, order.telegramId, `${E.ok} <b>Perpanjangan berhasil</b>\n\nPesanan <code>${esc(order.id)}</code>\nKey <code>${esc(key?.keyPrefix ?? "")}…</code> diperpanjang.\nAktif sampai ${dateTime(key?.expiresAt ?? null)}.`, [[{ text: "🔑 Key saya", callback_data: "k:list" }]]);
    return;
  }
  const keyId = `tg-${order.id}`;
  const existing = await deps.apiKeys.credential(keyId);
  let secret = existing?.key ?? null;
  if (existing === null) {
    secret = generateApiKeySecret();
    const created = await deps.apiKeys.create({
      id: keyId,
      name: `Telegram ${order.telegramId} ${order.packageName}`,
      key: secret,
      maxConcurrentRequests: order.maxConcurrent,
      rateLimitRpm: order.rateLimitRpm,
    });
    if (!created.ok) throw new Error(`api key creation failed: ${created.message ?? "unknown"}`);
    if (order.maxIps !== null) await deps.apiKeys.update(keyId, { maxIps: order.maxIps });
  }
  await deps.store.completeNewKey(order, keyId);
  const key = await deps.store.getKey(keyId);
  await send(
    deps,
    order.telegramId,
    `${E.ok} <b>Pembayaran diterima</b>\n\nPesanan <code>${esc(order.id)}</code>, paket ${esc(order.packageName)}.\n${E.infinity} Token unlimited, aktif sampai ${dateTime(key?.expiresAt ?? null)}.\n\n${keyDeliveryText(deps, secret ?? "(buka menu Key saya)")}\n\n<blockquote>${E.guide} <b>Mulai cepat:</b> pasang base URL di atas + key ini ke SDK OpenAI/Anthropic, lalu ambil ID model dari menu Model.</blockquote>\n🔒 Ketuk key untuk membukanya. Simpan baik-baik dan jangan bagikan.`,
    [...keyDeliveryButtons(deps, secret ?? ""), [{ text: "🔑 Kelola key", callback_data: `k:show:${keyId}` }, { text: "📖 Cara pakai", callback_data: "g:guide" }]],
  );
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
    if (closed !== null) await send(deps, order.telegramId, `⌛ Pesanan <code>${esc(order.id)}</code> ${event.event === "payment.expired" ? "kedaluwarsa karena belum dibayar" : "dibatalkan"}.`, [[{ text: "🛒 Beli lagi", callback_data: "m:buy" }]]);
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
