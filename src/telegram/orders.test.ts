import { describe, expect, test } from "bun:test";

import { paymentMethod, purchaseNoticeText } from "./orders.js";
import type { StoreOrder } from "./store.js";

const ORDER: StoreOrder = {
  id: "OMTEST01",
  telegramId: 995518976,
  packageId: "reguler",
  packageName: "Reguler",
  activeDays: 3,
  maxConcurrent: 3,
  rateLimitRpm: 100,
  maxIps: 5,
  amountIdr: 8500,
  discountIdr: 0,
  promoCode: null,
  renewApiKeyId: null,
  gatewayTxId: "tx-1",
  apiKeyId: null,
  proofFileId: null,
  status: "fulfilling",
  createdAt: "2026-11-06T01:00:00.000Z",
};

describe("purchaseNoticeText", () => {
  test("lists the buyer, package, payment and key", () => {
    const text = purchaseNoticeText({
      order: ORDER,
      user: { telegramId: 995518976, username: "Nicolaslaws", firstName: "Nico", isBanned: false, isBlocked: false, state: null, stateData: {}, createdAt: "2026-11-01T00:00:00.000Z" },
      key: { apiKeyId: "tg-OMTEST01", telegramId: 995518976, packageName: "Reguler", label: null, keyPrefix: "omp-abcd", active: true, maxConcurrent: 3, expiresAt: "2026-11-09T01:00:00.000Z", expiredAt: null, lastUsedAt: null },
      paidOrders: 1,
      totalSpent: 8500,
      now: new Date("2026-11-06T01:00:00.000Z"),
    });
    expect(text).toContain("Pembelian baru");
    expect(text).toContain("@Nicolaslaws");
    expect(text).toContain("<code>995518976</code>");
    expect(text).toContain("Reguler");
    expect(text).toContain("3 hari · 3 paralel · 100 RPM · maks 5 IP");
    expect(text).toContain("QRIS otomatis");
    expect(text).toContain("<code>OMTEST01</code>");
    expect(text).toContain("omp-abcd…");
    expect(text).toContain("pembelian pertama");
  });

  test("marks renewals, promos and missing usernames", () => {
    const text = purchaseNoticeText({
      order: { ...ORDER, renewApiKeyId: "tg-OLD", promoCode: "HEMAT", discountIdr: 1500, amountIdr: 7000 },
      user: { telegramId: 1, username: null, firstName: "<b>x</b>", isBanned: false, isBlocked: false, state: null, stateData: {}, createdAt: "2026-11-01T00:00:00.000Z" },
      key: null,
      paidOrders: 3,
      totalSpent: 20000,
      now: new Date("2026-11-06T01:00:00.000Z"),
    });
    expect(text).toContain("Perpanjangan baru");
    expect(text).toContain("(tanpa username)");
    expect(text).toContain("&lt;b&gt;x&lt;/b&gt;");
    expect(text).toContain("<code>HEMAT</code>");
    expect(text).toContain("hemat");
    expect(text).toContain("pesanan ke-3");
  });
});

describe("paymentMethod", () => {
  test("names each settlement path", () => {
    expect(paymentMethod({ ...ORDER, amountIdr: 0 })).toBe("Gratis (diberi admin)");
    expect(paymentMethod({ ...ORDER, amountIdr: 0, promoCode: "FREE" })).toBe("Gratis (promo 100%)");
    expect(paymentMethod(ORDER)).toBe("QRIS otomatis");
    expect(paymentMethod({ ...ORDER, gatewayTxId: null, proofFileId: "f" })).toBe("Transfer manual (bukti dicek admin)");
    expect(paymentMethod({ ...ORDER, gatewayTxId: null })).toBe("Disetujui manual oleh admin");
  });
});
