import { describe, expect, test } from "bun:test";

import { TelegramApiError, createTelegramClient } from "./client.js";
import { parseIdr } from "./format.js";
import { parsePaymentEvent, signBody, verifySignature } from "./payments.js";

const ok = (): Response => Response.json({ ok: true, result: { message_id: 1 } });

describe("telegram client", () => {
  test("uploads generated images as multipart without the base64 field", async () => {
    let body: unknown;
    const client = createTelegramClient("T", (async (_url: string, init: RequestInit) => {
      body = init.body;
      return ok();
    }) as unknown as typeof fetch);
    await client.call("sendPhoto", { chat_id: 1, photoBase64: "iVBOR", reply_markup: { inline_keyboard: [] } });

    expect(body).toBeInstanceOf(FormData);
    const form = body as FormData;
    expect(form.get("photo")).toBeInstanceOf(Blob);
    expect(form.get("photoBase64")).toBeNull();
    expect(form.get("reply_markup")).toBe('{"inline_keyboard":[]}');
  });

  test("errors never expose the token", async () => {
    const client = createTelegramClient("SECRET-TOKEN", (async () => {
      throw new Error("connect failed https://api.telegram.org/botSECRET-TOKEN/getMe");
    }) as unknown as typeof fetch);
    const error = await client.call("getMe").catch((caught: unknown) => caught);

    expect(error).toBeInstanceOf(TelegramApiError);
    expect(String(error)).not.toContain("SECRET-TOKEN");
  });

  test("surfaces the retry delay on rate limits", async () => {
    const client = createTelegramClient("T", (async () => Response.json({ ok: false, error_code: 429, description: "slow", parameters: { retry_after: 7 } }, { status: 429 })) as unknown as typeof fetch);
    const error = (await client.call("sendMessage").catch((caught: unknown) => caught)) as TelegramApiError;

    expect(error.retryAfterSeconds).toBe(7);
  });
});

describe("payment signatures", () => {
  const secret = "s".repeat(32);

  test("accepts only the exact body and secret", () => {
    const body = '{"a":1}';
    const signature = signBody(body, secret);
    expect(verifySignature(body, signature, secret)).toBe(true);
    expect(verifySignature('{"a":2}', signature, secret)).toBe(false);
    expect(verifySignature(body, signature, "x".repeat(32))).toBe(false);
    expect(verifySignature(body, null, secret)).toBe(false);
    expect(verifySignature(body, "sha256=short", secret)).toBe(false);
  });

  test("rejects malformed events", () => {
    expect(parsePaymentEvent("not json")).toBeNull();
    expect(parsePaymentEvent('{"event":"payment.refund","transactionId":"t","orderId":"o","amount":1}')).toBeNull();
    expect(parsePaymentEvent('{"event":"payment.paid","transactionId":"t","orderId":"o","amount":"1"}')).toBeNull();
    expect(parsePaymentEvent('{"event":"payment.paid","transactionId":"t","orderId":"o","amount":1}')?.amount).toBe(1);
  });
});

describe("admin input parsing", () => {
  test("parses rupiah with separators and refuses junk", () => {
    expect(parseIdr("13.500")).toBe(13500);
    expect(parseIdr("Rp20,000")).toBe(20000);
    expect(parseIdr("abc")).toBeNull();
  });
});
