import { createHmac, timingSafeEqual } from "node:crypto";
import { notifyAdmins, send, type BotDeps } from "./context.js";
import { esc, idr } from "./format.js";
import { fulfilOrder, type WebhookResult } from "./orders.js";
import type { StoreOrder } from "./store.js";

/**
 * Payment through the owner's own Saweria page, confirmed by Saweria's official webhook
 * (Saweria → Integrasi → Webhook). The buyer pays on saweria.co/<username> and writes the
 * order code in the message; Saweria then posts the donation to the router, signed with the
 * stream key. Nothing here calls Saweria: the router only receives.
 */
export interface SaweriaConfig {
  readonly username: string;
  readonly streamKey: string;
}

/** A verified donation from the Saweria webhook. */
export interface SaweriaDonation {
  readonly id: string;
  readonly amount: number;
  readonly donatorName: string;
  readonly message: string;
}

/** Fields Saweria signs, in order, joined without separators. */
const SIGNED_FIELDS = ["version", "id", "amount_raw", "donator_name", "donator_email"] as const;

/** Order ids look like OM + 8 characters from an alphabet without 0/O/1/I. */
const ORDER_CODE = /\bOM[A-HJ-NP-Z2-9]{8}\b/i;

/** How far back an order without a code in the message can still be matched by its exact amount. */
const AMOUNT_MATCH_HOURS = 24;

/**
 * Reads Saweria settings from the environment.
 *
 * @param env Process environment.
 * @returns The config, or null when either variable is missing.
 */
export function saweriaConfigFrom(env: Readonly<Record<string, string | undefined>>): SaweriaConfig | null {
  const username = env.SAWERIA_USERNAME?.trim().replace(/^@/, "") ?? "";
  const streamKey = env.SAWERIA_STREAM_KEY?.trim() ?? "";
  return username === "" || streamKey === "" ? null : { username, streamKey };
}

/**
 * The buyer-facing payment page.
 *
 * @param config Saweria settings.
 * @returns The saweria.co URL.
 */
export function saweriaPageUrl(config: SaweriaConfig): string {
  return `https://saweria.co/${encodeURIComponent(config.username)}`;
}

/**
 * Computes the Saweria-Callback-Signature for a webhook body.
 *
 * @param payload Parsed webhook body.
 * @param streamKey Saweria stream key.
 * @returns Lowercase hex HMAC-SHA256.
 */
export function saweriaSignature(payload: Readonly<Record<string, unknown>>, streamKey: string): string {
  const data = SIGNED_FIELDS.map((field) => String(payload[field] ?? "")).join("");
  return createHmac("sha256", streamKey).update(data).digest("hex");
}

/**
 * Verifies and parses a Saweria webhook body.
 *
 * @param rawBody Exact request body.
 * @param signature Value of the Saweria-Callback-Signature header.
 * @param streamKey Saweria stream key.
 * @returns The donation, "unsigned" for a bad or missing signature, "invalid" for a wrong shape, or "ignored" for non-donation events.
 */
export function parseSaweriaWebhook(rawBody: string, signature: string | null, streamKey: string): SaweriaDonation | "unsigned" | "invalid" | "ignored" {
  let value: unknown;
  try {
    value = JSON.parse(rawBody);
  } catch {
    return "invalid";
  }
  if (typeof value !== "object" || value === null || Array.isArray(value)) return "invalid";
  const payload = value as Record<string, unknown>;
  if (signature === null) return "unsigned";
  const expected = Buffer.from(saweriaSignature(payload, streamKey));
  const received = Buffer.from(signature.trim().toLowerCase());
  if (expected.length !== received.length || !timingSafeEqual(expected, received)) return "unsigned";
  if (payload.type !== undefined && payload.type !== "donation") return "ignored";
  const amount = Number(payload.amount_raw);
  if (typeof payload.id !== "string" || payload.id === "" || !Number.isSafeInteger(amount) || amount <= 0) return "invalid";
  return {
    id: payload.id,
    amount,
    donatorName: typeof payload.donator_name === "string" ? payload.donator_name : "",
    message: typeof payload.message === "string" ? payload.message : "",
  };
}

/**
 * Finds the order code a buyer wrote in the Saweria message.
 *
 * @param message Donation message.
 * @returns Upper-case order id, or null.
 */
export function orderCodeIn(message: string): string | null {
  const match = ORDER_CODE.exec(message);
  return match === null ? null : match[0].toUpperCase();
}

const donationLine = (donation: SaweriaDonation): string =>
  `${idr(donation.amount)} dari <b>${esc(donation.donatorName || "-")}</b>\nPesan: <i>${esc(donation.message.slice(0, 200) || "(kosong)")}</i>\nID donasi <code>${esc(donation.id)}</code>`;

async function settle(deps: BotDeps, order: StoreOrder, donation: SaweriaDonation): Promise<WebhookResult> {
  const claimed = await deps.store.claimPaidBySaweria(order.id, donation.id);
  if (claimed === null) return { status: 200, body: { ok: true, duplicate: true } };
  try {
    await fulfilOrder(deps, claimed);
  } catch (error) {
    console.error(`[saweria] fulfilment failed for ${order.id}: ${String(error)}`);
    await notifyAdmins(deps, `❌ Pesanan <code>${esc(order.id)}</code> sudah dibayar lewat Saweria tapi key gagal dibuat. Buka menu admin Pesanan untuk mencoba lagi.`);
  }
  return { status: 200, body: { ok: true } };
}

async function escalate(deps: BotDeps, order: StoreOrder, donation: SaweriaDonation, reason: string): Promise<WebhookResult> {
  const flagged = await deps.store.flagSaweriaForReview(order.id, donation.id);
  if (flagged === null) return { status: 200, body: { ok: true, duplicate: true } };
  await notifyAdmins(
    deps,
    `⚠️ <b>Saweria perlu dicek</b>\nPesanan <code>${esc(order.id)}</code> (${esc(order.packageName)}, ${idr(order.amountIdr)}): ${reason}\n\n${donationLine(donation)}`,
    [[{ text: "✅ Setujui", callback_data: `a:ok:${order.id}`, style: "success" }, { text: "❌ Tolak", callback_data: `a:no:${order.id}`, style: "danger" }]],
  );
  await send(deps, order.telegramId, `🔎 Pembayaran Saweria untuk pesanan <code>${esc(order.id)}</code> masuk, tapi ${reason}. Admin akan mengecek dan mengirim key secepatnya.`).catch(() => undefined);
  return { status: 200, body: { ok: true, review: true } };
}

/**
 * Handles one Saweria webhook delivery. A donation is matched to an order by the order code in
 * its message, or, when the message has none, by an exact amount that only one open order has.
 * Short payments and donations for closed orders go to admins; nothing is fulfilled twice.
 *
 * @param deps Bot dependencies.
 * @param config Saweria settings.
 * @param rawBody Exact request body.
 * @param signature Saweria-Callback-Signature header value.
 * @returns Response status and body.
 */
export async function handleSaweriaWebhook(deps: BotDeps, config: SaweriaConfig, rawBody: string, signature: string | null): Promise<WebhookResult> {
  const donation = parseSaweriaWebhook(rawBody, signature, config.streamKey);
  if (donation === "unsigned") {
    console.warn(`[saweria] rejected webhook: ${signature === null ? "missing" : "invalid"} signature`);
    return { status: 401, body: { error: "invalid signature" } };
  }
  if (donation === "invalid") return { status: 400, body: { error: "invalid payload" } };
  if (donation === "ignored") return { status: 200, body: { ignored: "not a donation" } };

  const code = orderCodeIn(donation.message);
  let order = code === null ? null : await deps.store.getOrder(code);
  if (order === null) {
    const candidates = await deps.store.openOrdersWithAmount(donation.amount, AMOUNT_MATCH_HOURS);
    if (candidates.length === 1) order = candidates[0] ?? null;
  }
  if (order === null) {
    await notifyAdmins(deps, `💸 <b>Donasi Saweria tanpa pesanan cocok</b>\n${code === null ? "Tidak ada kode pesanan di pesan, dan nominalnya tidak cocok dengan tepat satu pesanan terbuka." : `Kode <code>${esc(code)}</code> tidak ditemukan.`}\n\n${donationLine(donation)}\n\nCocokkan manual lewat menu admin Pesanan.`);
    return { status: 200, body: { ignored: "no matching order" } };
  }
  if (order.gatewayTxId === `saweria:${donation.id}`) return { status: 200, body: { ok: true, duplicate: true } };
  if (order.status !== "awaiting_payment" && order.status !== "awaiting_review") {
    await notifyAdmins(deps, `💸 <b>Donasi Saweria untuk pesanan yang sudah ditutup</b>\nPesanan <code>${esc(order.id)}</code> berstatus <b>${esc(order.status)}</b>, key tidak dikirim otomatis.\n\n${donationLine(donation)}`);
    return { status: 200, body: { ignored: "order closed" } };
  }
  if (donation.amount < order.amountIdr) return escalate(deps, order, donation, `nominalnya kurang (${idr(donation.amount)} dari ${idr(order.amountIdr)})`);
  return settle(deps, order, donation);
}
