import { createHmac, timingSafeEqual } from "node:crypto";

/** A QRIS invoice created by the payment gateway. */
export interface PaymentInvoice {
  readonly transactionId: string;
  /** Exact amount to pay; the gateway may add unique digits to the requested amount. */
  readonly amount: number;
  readonly qrPngBase64: string;
  readonly expiresAt: string | null;
}

/** Creates payment invoices. Absent when the store runs on manual QRIS review. */
export interface PaymentGateway {
  createInvoice(input: { readonly orderId: string; readonly amount: number; readonly meta: Readonly<Record<string, unknown>> }): Promise<PaymentInvoice>;
}

/** A verified payment notification. */
export interface PaymentEvent {
  readonly event: "payment.paid" | "payment.expired" | "payment.cancelled";
  readonly transactionId: string;
  readonly orderId: string;
  readonly amount: number;
}

/**
 * Signs a raw body the way the Saweria webhook package does.
 *
 * @param rawBody Exact request body.
 * @param secret Shared secret.
 * @returns The `sha256=<hex>` signature.
 */
export function signBody(rawBody: string, secret: string): string {
  return `sha256=${createHmac("sha256", secret).update(rawBody).digest("hex")}`;
}

/**
 * Verifies a webhook signature in constant time.
 *
 * @param rawBody Exact request body, never a re-serialized object.
 * @param signature Value of the `x-saweria-webhook-signature` header.
 * @param secret Shared secret.
 * @returns Whether the signature is valid.
 */
export function verifySignature(rawBody: string, signature: string | null, secret: string): boolean {
  if (signature === null) return false;
  const expected = Buffer.from(signBody(rawBody, secret));
  const received = Buffer.from(signature);
  return expected.length === received.length && timingSafeEqual(expected, received);
}

/**
 * Parses a webhook body into a typed event.
 *
 * @param rawBody Verified request body.
 * @returns The event, or null when the shape is wrong.
 */
export function parsePaymentEvent(rawBody: string): PaymentEvent | null {
  let value: unknown;
  try {
    value = JSON.parse(rawBody);
  } catch {
    return null;
  }
  if (typeof value !== "object" || value === null) return null;
  const { event, transactionId, orderId, amount } = value as Record<string, unknown>;
  if (event !== "payment.paid" && event !== "payment.expired" && event !== "payment.cancelled") return null;
  if (typeof transactionId !== "string" || typeof orderId !== "string" || typeof amount !== "number") return null;
  return { event, transactionId, orderId, amount };
}

/**
 * Creates a gateway client for the sidecar in `deploy/saweria-gateway`.
 *
 * @param url Sidecar base URL.
 * @param secret Shared secret; requests are signed with it.
 * @param fetchImpl Injectable fetch for tests.
 * @returns The gateway.
 */
export function createHttpPaymentGateway(url: string, secret: string, fetchImpl: typeof fetch = fetch): PaymentGateway {
  return {
    async createInvoice(input) {
      const rawBody = JSON.stringify(input);
      const response = await fetchImpl(`${url.replace(/\/$/, "")}/invoices`, {
        method: "POST",
        headers: { "content-type": "application/json", "x-omop-signature": signBody(rawBody, secret) },
        body: rawBody,
        signal: AbortSignal.timeout(30_000),
      });
      if (!response.ok) throw new Error(`payment gateway responded ${response.status}`);
      const body = (await response.json()) as Partial<PaymentInvoice>;
      if (typeof body.transactionId !== "string" || typeof body.amount !== "number" || typeof body.qrPngBase64 !== "string") {
        throw new Error("payment gateway returned an invalid invoice");
      }
      return { transactionId: body.transactionId, amount: body.amount, qrPngBase64: body.qrPngBase64, expiresAt: body.expiresAt ?? null };
    },
  };
}
