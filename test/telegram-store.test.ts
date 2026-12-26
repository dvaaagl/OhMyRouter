import { classicView } from "./rich-calls.js";
import { afterAll, beforeAll, describe, expect, test } from "bun:test";

import { createApiKeysServices } from "../src/console/services/api-keys.js";
import { createCustomersService, type CustomerKeyPort } from "../src/console/services/customers.js";
import { createPostgresPool, resetPoolForTests } from "../src/persistence/pool.js";
import { runMigrations } from "../src/persistence/migrate.js";
import { handleUpdate, runMaintenance } from "../src/telegram/bot.js";
import type { TelegramClient } from "../src/telegram/client.js";
import type { BotDeps } from "../src/telegram/context.js";
import { handlePaymentWebhook } from "../src/telegram/orders.js";
import { signBody, type PaymentGateway } from "../src/telegram/payments.js";
import { createShopRepository } from "../src/telegram/shop-repo.js";
import { createStoreRepository, modelsOrNull } from "../src/telegram/store.js";
import { handleSaweriaWebhook, orderCodeIn, saweriaSignature } from "../src/telegram/saweria.js";

const url = Bun.env.TEST_DATABASE_URL;
const ADMIN = 1000;
const BUYER = 2000;
const STRANGER = 3000;
const SECRET = "x".repeat(32);

interface Sent {
  readonly method: string;
  readonly params: Record<string, any>; // Assertions read arbitrary Bot API fields.
}

describe.skipIf(url === undefined)("telegram store against PostgreSQL", () => {
  const sent: Sent[] = [];
  const client: TelegramClient = {
    async call<T>(method: string, params: Readonly<Record<string, unknown>> = {}) {
      // Everyone has joined the required channels; join-gate.test.ts covers the gate itself.
      if (method === "getChatMember") return { status: "member" } as T;
      sent.push(classicView(method, params));
      return { message_id: sent.length } as T;
    },
  };
  resetPoolForTests(); // Each file closes its own pool.
  const pool = url === undefined ? (null as never) : createPostgresPool({ url });
  const store = url === undefined ? (null as never) : createStoreRepository(pool);
  const apiKeys = url === undefined ? (null as never) : createApiKeysServices(pool);
  let updateId = 1;
  let invoiceCounter = 0;
  const gateway: PaymentGateway = {
    async createInvoice({ amount }) {
      invoiceCounter += 1;
      return { transactionId: `tx-${invoiceCounter}`, amount: amount + 123, qrPngBase64: "iVBOR", expiresAt: new Date(Date.now() + 900_000).toISOString() };
    },
  };
  const makeDeps = (withGateway: boolean): BotDeps => ({
    client,
    store,
    shop: createShopRepository(pool),
    abuse: null,
    apiKeys: apiKeys.consoleApiKeys as unknown as BotDeps["apiKeys"],
    catalog: { list: () => [{ id: "demo/model-a", provider: "demo", name: null, contextTokens: null }] },
    telemetry: {
      getUsageSummary: async () => ({ requests: 10, errors: 1, avgDurationMs: 100, p95DurationMs: 200, inputTokens: 0, cachedTokens: 0, outputTokens: 0, totalTokens: 0, estimatedCostUsd: 0 }),
      getBreakdown: async () => ({ rows: [] }),
      getRequestSamples: async () => [],
      getApiKeyTotals: async () => ({ totalTokens: 1200, totalRequests: 3 }),
    },
    gateway: withGateway ? gateway : null,
    config: { adminIds: [ADMIN], botUsername: "test_bot", publicOrigin: "https://example.test" },
  });
  const deps = url === undefined ? (null as never) : makeDeps(false);

  const text = (from: number, value: string) => handleUpdate(deps, { update_id: updateId++, message: { message_id: updateId, chat: { id: from, type: "private" }, from: { id: from, first_name: "T" }, text: value } });
  const press = (from: number, data: string, d: BotDeps = deps) => handleUpdate(d, { update_id: updateId++, callback_query: { id: "q", from: { id: from, first_name: "T" }, data, message: { message_id: 1, chat: { id: from, type: "private" } } } });
  const photo = (from: number, fileId: string) => handleUpdate(deps, { update_id: updateId++, message: { message_id: updateId, chat: { id: from, type: "private" }, from: { id: from, first_name: "T" }, photo: [{ file_id: fileId }] } });
  const lastText = (chatId: number): string => {
    const hit = [...sent].reverse().find((entry) => entry.params.chat_id === chatId && (entry.method === "sendMessage" || entry.method === "editMessageText" || entry.method === "sendPhoto" || entry.method === "sendRichMessage"));
    return String(hit?.params.text ?? hit?.params.caption ?? hit?.params.rich_message?.html ?? "");
  };
  const reset = async () => {
    sent.length = 0;
    await pool`DELETE FROM store_keys`;
    await pool`DELETE FROM store_orders`;
    await pool`DELETE FROM store_promos`;
    await pool`DELETE FROM store_settings`;
    for (const table of ["trial_claims", "referrals", "support_tickets"]) await pool.unsafe(`DELETE FROM ${table}`);
    await pool`DELETE FROM telegram_users`;
    await pool`DELETE FROM api_keys WHERE id LIKE 'tg-%'`;
    await text(BUYER, "/start");
    await text(ADMIN, "/start");
    await store.setSetting("qris_file_id", "qris-file");
  };
  const buyAndApprove = async (): Promise<string> => {
    await press(BUYER, "b:pay:starter:-:-");
    const order = await store.openOrderOf(BUYER);
    await photo(BUYER, "proof-file");
    await press(ADMIN, `a:ok:${order?.id}`);
    return `tg-${order?.id}`;
  };

  beforeAll(async () => {
    await runMigrations(pool);
  });
  afterAll(async () => {
    await pool.close();
  });

  test("manual flow: proof, approval, and exactly one key", async () => {
    await reset();
    const keyId = await buyAndApprove();
    const key = await store.getKey(keyId);
    expect(key?.telegramId).toBe(BUYER);
    const row = await pool`SELECT one_time_token_limit, daily_token_limit, monthly_token_limit FROM api_keys WHERE id = ${keyId}`;
    expect(row[0]).toEqual({ one_time_token_limit: null, daily_token_limit: null, monthly_token_limit: null });
    expect(lastText(BUYER)).toContain("omp-");
    await press(ADMIN, `a:ok:${keyId.slice(3)}`);
    expect(lastText(ADMIN)).toContain("sudah diproses");
    expect((await store.keysOf(BUYER)).length).toBe(1);
  });

  test("a closed shop refuses every purchase but keeps keys, open orders and admin grants", async () => {
    await reset();
    const keyId = await buyAndApprove();
    await press(BUYER, "b:pay:starter:-:-");
    const open = await store.openOrderOf(BUYER);
    await press(BUYER, "a:shopN");
    expect(await store.getSetting("shop_closed")).toBeNull();
    await text(ADMIN, "/tutup");
    expect(lastText(ADMIN)).toContain("Toko TUTUP");
    await press(ADMIN, "a:home");
    expect(lastText(ADMIN)).toContain("Toko sedang TUTUP");
    await photo(BUYER, "proof-late");
    await press(ADMIN, `a:ok:${open?.id}`);
    expect((await store.keysOf(BUYER)).length).toBe(2);
    await store.createPromo({ code: "FREE100", percent: 100, maxUses: null, days: null, isPublic: false });
    for (const route of ["m:buy", "rs:plans", "b:pkg:starter", "b:pay:starter:-:-", "b:pay:starter:FREE100:-", `k:renew:${keyId}`, `b:pay:starter:-:${keyId}`]) {
      await press(BUYER, route);
      expect(lastText(BUYER)).toContain("Toko sedang tutup");
      expect(await store.openOrderOf(BUYER)).toBeNull();
    }
    expect((await store.keysOf(BUYER)).length).toBe(2);
    expect((await pool`SELECT active FROM api_keys WHERE id = ${keyId}`)[0]?.active).toBe(true);
    await press(ADMIN, `a:gp:${BUYER}:starter`);
    expect((await store.keysOf(BUYER)).length).toBe(3);
    await press(ADMIN, "a:shopY");
    await press(BUYER, "b:pay:starter:-:-");
    expect(await store.openOrderOf(BUYER)).not.toBeNull();
  });

  test("package request limits reach the key on purchase and on renewal, and the bot editor validates models", async () => {
    await reset();
    await store.updatePackage("starter", "maxin", 64_000);
    await store.updatePackage("starter", "models", ["demo/model-a"]);
    const keyId = await buyAndApprove();
    const row = (await pool`SELECT max_input_tokens, model_allowlist FROM api_keys WHERE id = ${keyId}`)[0];
    expect(row?.max_input_tokens).toBe(64_000);
    // Stored the way the API-key service stores lists; every reader parses both shapes.
    expect(modelsOrNull(row?.model_allowlist)).toEqual(["demo/model-a"]);
    // The admin types an unknown model: refused, package unchanged. "semua" clears the list.
    await press(ADMIN, "a:pe:starter:models");
    await text(ADMIN, "demo/model-a, ghost/model");
    expect(lastText(ADMIN)).toContain("ghost/model");
    expect((await store.getPackage("starter"))?.models).toEqual(["demo/model-a"]);
    await text(ADMIN, "semua");
    expect((await store.getPackage("starter"))?.models).toBeNull();
    await store.updatePackage("starter", "maxin", null);
    // Renewing on the cleared package lifts both limits from the key.
    await press(BUYER, `b:pay:starter:-:${keyId}`);
    const renewal = await store.openOrderOf(BUYER);
    await photo(BUYER, "proof-renew");
    await press(ADMIN, `a:ok:${renewal?.id}`);
    const renewed = (await pool`SELECT max_input_tokens, model_allowlist FROM api_keys WHERE id = ${keyId}`)[0];
    expect(renewed?.max_input_tokens).toBeNull();
    expect(modelsOrNull(renewed?.model_allowlist)).toBeNull();
  });

  test("a buyer can own two keys of the same package", async () => {
    await reset();
    const first = await buyAndApprove();
    const second = await buyAndApprove();
    expect(second).not.toBe(first);
    expect(await store.keysOf(BUYER)).toHaveLength(2);
  });

  test("admin actions and other users' keys are refused", async () => {
    await reset();
    const keyId = await buyAndApprove();
    await text(STRANGER, "/start");
    sent.length = 0;
    await press(STRANGER, "a:stats");
    await press(STRANGER, `a:krev:${keyId}`);
    expect(sent.filter((entry) => entry.method !== "answerCallbackQuery")).toHaveLength(0);
    await press(STRANGER, `k:reveal:${keyId}`);
    expect(lastText(STRANGER)).toContain("Key tidak ditemukan");
    expect(JSON.stringify(sent)).not.toContain("omp-");
    expect((await store.getKey(keyId))?.active).toBe(true);
  });

  test("rotating a key kills the old secret at once and keeps quota", async () => {
    await reset();
    const keyId = await buyAndApprove();
    const before = (await apiKeys.consoleApiKeys.credential(keyId))?.key as string;
    expect((await apiKeys.publicApiKeys.getBySecret(before))?.id).toBe(keyId);
    await press(BUYER, `k:rotY:${keyId}`);
    const after = (await apiKeys.consoleApiKeys.credential(keyId))?.key as string;
    expect(after).not.toBe(before);
    expect(await apiKeys.publicApiKeys.getBySecret(before)).toBeNull();
    expect((await apiKeys.publicApiKeys.getBySecret(after))?.id).toBe(keyId);
    expect((await store.getKey(keyId))?.expiresAt).toBeDefined();
    expect(lastText(BUYER)).toContain(after);
  });

  test("pause, resume, rename, and delete", async () => {
    await reset();
    const keyId = await buyAndApprove();
    await press(BUYER, `k:pause:${keyId}`);
    expect((await store.getKey(keyId))?.active).toBe(false);
    await press(BUYER, `k:resume:${keyId}`);
    expect((await store.getKey(keyId))?.active).toBe(true);
    await press(BUYER, `k:name:${keyId}`);
    await text(BUYER, "Laptop <b>");
    expect((await store.getKey(keyId))?.label).toBe("Laptop <b>");
    await press(BUYER, `k:delY:${keyId}`);
    expect(await store.getKey(keyId)).toBeNull();
    expect(await store.keysOf(BUYER)).toHaveLength(0);
    const rows = await pool`SELECT active, revoked_at FROM api_keys WHERE id = ${keyId}`;
    expect(rows[0].active).toBe(false);
  });

  test("expiry revokes the key and renewal revives it", async () => {
    await reset();
    const keyId = await buyAndApprove();
    await pool`UPDATE store_keys SET expires_at = now() - interval '1 minute' WHERE api_key_id = ${keyId}`;
    await runMaintenance(deps);
    const expired = await store.getKey(keyId);
    expect(expired?.active).toBe(false);
    expect(expired?.expiredAt).not.toBeNull();
    await press(BUYER, `k:rot:${keyId}`);
    expect(lastText(BUYER)).toContain("sudah berakhir");

    await press(BUYER, `b:pay:starter:-:${keyId}`);
    const order = await store.openOrderOf(BUYER);
    await photo(BUYER, "proof-2");
    await press(ADMIN, `a:ok:${order?.id}`);
    const renewed = await store.getKey(keyId);
    expect(renewed?.active).toBe(true);
    expect(renewed?.expiredAt).toBeNull();
    expect(Date.parse(renewed?.expiresAt ?? "")).toBeGreaterThan(Date.now());
  });

  test("a 100% promo delivers the key at once, only on its plans, once per buyer", async () => {
    await reset();
    await store.createPromo({ code: "GRATIS", percent: 100, maxUses: null, days: null, isPublic: true, packageIds: ["starter"] });
    await press(BUYER, "b:pay:reguler:GRATIS:-");
    expect(JSON.stringify(sent)).toContain("tidak berlaku untuk paket ini");
    expect(await store.openOrderOf(BUYER)).toBeNull();
    sent.length = 0;
    await press(BUYER, "b:pay:starter:GRATIS:-");
    const orders = await store.ordersOf(BUYER, 5);
    expect(orders).toHaveLength(1);
    expect(orders[0]).toMatchObject({ status: "paid", amountIdr: 0, promoCode: "GRATIS" });
    const keys = await store.keysOf(BUYER);
    expect(keys).toHaveLength(1);
    expect(keys[0]?.packageName).toBe("Starter");
    sent.length = 0;
    await press(BUYER, "b:pay:starter:GRATIS:-");
    expect(JSON.stringify(sent)).toContain("sudah pernah memakai");
    expect(await store.ordersOf(BUYER, 5)).toHaveLength(1);
    expect((await store.listPromos(false))[0]?.used).toBe(1);
  });

  test("the database refuses a second use of a code by one buyer", async () => {
    await reset();
    await store.createPromo({ code: "SEKALI", percent: 10, maxUses: null, days: null, isPublic: true });
    const pkg = await store.getPackage("starter");
    const first = await store.createOrder({ telegramId: BUYER, pkg: pkg!, promoCode: "SEKALI" });
    expect(typeof first).toBe("object");
    // Bypass the app check to prove the index holds on its own.
    await expect(pool`INSERT INTO store_orders (id, telegram_id, package_id, package_name, active_days, max_concurrent, amount_idr, promo_code) VALUES ('OMRACE', ${BUYER}, 'starter', 'Starter', 14, 2, 4500, 'SEKALI')`).rejects.toThrow();
  });

  test("promos discount, limit one use per buyer, and return uses on cancel", async () => {
    await reset();
    await store.createPromo({ code: "HEMAT", percent: 50, maxUses: 1, days: null, isPublic: true });
    await press(BUYER, "b:pay:starter:HEMAT:-");
    const order = await store.openOrderOf(BUYER);
    expect(order?.amountIdr).toBe(2500);
    expect((await store.listPromos(false))[0]?.used).toBe(1);
    await press(BUYER, `o:cancel:${order?.id}`);
    expect((await store.listPromos(false))[0]?.used).toBe(0);
    await press(BUYER, "b:pay:starter:HEMAT:-");
    const second = await store.openOrderOf(BUYER);
    await photo(BUYER, "proof");
    await press(ADMIN, `a:ok:${second?.id}`);
    await press(BUYER, "b:pay:starter:HEMAT:-");
    expect(await store.openOrderOf(BUYER)).toBeNull();
  });

  test("gateway webhook: signature, exact amount, and idempotent delivery", async () => {
    await reset();
    const auto = makeDeps(true);
    await press(BUYER, "b:pay:starter:-:-", auto);
    const order = await store.openOrderOf(BUYER);
    expect(order?.amountIdr).toBe(5123);
    expect(order?.gatewayTxId).not.toBeNull();
    const call = (body: object, secret = SECRET) => {
      const raw = JSON.stringify(body);
      return handlePaymentWebhook(auto, SECRET, raw, signBody(raw, secret));
    };
    const base = { event: "payment.paid", orderId: order?.id, transactionId: order?.gatewayTxId };
    expect((await call({ ...base, amount: 5123 }, "wrong-secret")).status).toBe(401);
    expect((await handlePaymentWebhook(auto, SECRET, "{}", null)).status).toBe(401);
    await call({ ...base, amount: 5000 });
    expect(await store.keysOf(BUYER)).toHaveLength(0);
    expect(lastText(ADMIN)).toContain("Nominal tidak cocok");
    await call({ ...base, transactionId: "other", amount: 5123 });
    expect(await store.keysOf(BUYER)).toHaveLength(0);
    expect((await call({ ...base, amount: 5123 })).status).toBe(200);
    expect(await store.keysOf(BUYER)).toHaveLength(1);
    await call({ ...base, amount: 5123 });
    expect(await store.keysOf(BUYER)).toHaveLength(1);
    expect((await store.getOrder(order?.id ?? ""))?.status).toBe("paid");
  });

  test("expired gateway invoice closes the order without a key", async () => {
    await reset();
    const auto = makeDeps(true);
    await press(BUYER, "b:pay:starter:-:-", auto);
    const order = await store.openOrderOf(BUYER);
    const raw = JSON.stringify({ event: "payment.expired", orderId: order?.id, transactionId: order?.gatewayTxId, amount: order?.amountIdr });
    await handlePaymentWebhook(auto, SECRET, raw, signBody(raw, SECRET));
    expect((await store.getOrder(order?.id ?? ""))?.status).toBe("expired");
    expect(await store.keysOf(BUYER)).toHaveLength(0);
  });

  test("saweria webhook: signed donations match by code or unique amount, short payments go to review, nothing pays twice", async () => {
    await reset();
    const saweria = { username: "omop", streamKey: "stream-key-test" };
    const sw: BotDeps = { ...makeDeps(false), saweria };
    let donation = 0;
    const call = (fields: Record<string, unknown>, key = saweria.streamKey) => {
      const payload = { version: "2022.01", created_at: new Date().toISOString(), id: `don-${++donation}`, type: "donation", amount_raw: 5000, cut: 250, donator_name: "Budi", donator_email: "budi@example.test", message: "", ...fields };
      return handleSaweriaWebhook(sw, saweria, JSON.stringify(payload), saweriaSignature(payload, key));
    };

    await press(BUYER, "b:pay:starter:-:-", sw);
    const order = await store.openOrderOf(BUYER);
    expect(order?.amountIdr).toBe(5000);
    expect(lastText(BUYER)).toContain("Bayar lewat Saweria");
    expect(lastText(BUYER)).toContain(order?.id ?? "?");
    expect(orderCodeIn(`makasih ${order?.id.toLowerCase()} ya`)).toBe(order?.id ?? null);

    expect((await call({ message: order?.id }, "wrong-key")).status).toBe(401);
    expect((await handleSaweriaWebhook(sw, saweria, "{}", null)).status).toBe(401);
    expect(await store.keysOf(BUYER)).toHaveLength(0);

    // Short payment: review, buyer told, no key.
    await call({ message: `kode ${order?.id}`, amount_raw: 4000 });
    expect((await store.getOrder(order?.id ?? ""))?.status).toBe("awaiting_review");
    expect(lastText(ADMIN)).toContain("nominalnya kurang");
    expect(await store.keysOf(BUYER)).toHaveLength(0);

    // Full payment with the code delivers the key; the same delivery again does nothing.
    const payload = { version: "2022.01", id: "don-full", type: "donation", amount_raw: 5000, donator_name: "Budi", donator_email: "budi@example.test", message: `bayar ${order?.id}` };
    const raw = JSON.stringify(payload);
    expect((await handleSaweriaWebhook(sw, saweria, raw, saweriaSignature(payload, saweria.streamKey))).status).toBe(200);
    expect(await store.keysOf(BUYER)).toHaveLength(1);
    expect((await store.getOrder(order?.id ?? ""))?.status).toBe("paid");
    await handleSaweriaWebhook(sw, saweria, raw, saweriaSignature(payload, saweria.streamKey));
    expect(await store.keysOf(BUYER)).toHaveLength(1);

    // A second donation for a paid order is reported, not fulfilled.
    await call({ message: order?.id });
    expect(lastText(ADMIN)).toContain("sudah ditutup");
    expect(await store.keysOf(BUYER)).toHaveLength(1);

    // No code: a unique exact amount still matches.
    await press(BUYER, "b:pay:starter:-:-", sw);
    const second = await store.openOrderOf(BUYER);
    await call({ message: "lupa kode" });
    expect((await store.getOrder(second?.id ?? ""))?.status).toBe("paid");
    expect(await store.keysOf(BUYER)).toHaveLength(2);

    // No code and no unique amount: admins are told, nothing is delivered.
    await call({ message: "halo", amount_raw: 7777 });
    expect(lastText(ADMIN)).toContain("tanpa pesanan cocok");
    expect(await store.keysOf(BUYER)).toHaveLength(2);
  });

  test("delivered keys are hidden behind a spoiler and offer copy and delete buttons", async () => {
    await reset();
    const keyId = await buyAndApprove();
    const secret = (await apiKeys.consoleApiKeys.credential(keyId))?.key as string;
    const delivery = [...sent].reverse().find((entry) => entry.params.chat_id === BUYER && String(entry.params.text).includes(secret));
    expect(String(delivery?.params.text)).toContain(`<tg-spoiler><code>${secret}</code></tg-spoiler>`);
    const buttons = delivery?.params.reply_markup.inline_keyboard.flat();
    expect(buttons.some((button: any) => button.copy_text?.text === secret)).toBe(true);
    expect(buttons.some((button: any) => button.callback_data === "m:drop")).toBe(true);
  });

  test("bottom keyboard labels navigate and cancel prompts, and admin labels stay admin-only", async () => {
    await reset();
    await press(BUYER, "b:promo:starter:-");
    expect((await store.getUser(BUYER))?.state).toBe("promo_code");
    await text(BUYER, "🔑 Key saya");
    expect((await store.getUser(BUYER))?.state).toBeNull();
    expect(lastText(BUYER)).toContain("Key saya");
    await text(BUYER, "📊 Laporan");
    expect(lastText(BUYER)).not.toContain("Omzet");
    await text(ADMIN, "📊 Laporan");
    expect(lastText(ADMIN)).toContain("Omzet");
    await text(ADMIN, "🛠 Mode penjual");
    expect(lastText(ADMIN)).toContain("Panel penjual");
    await text(BUYER, "🛠 Mode penjual");
    expect(lastText(BUYER)).not.toContain("Panel penjual");
  });

  test("buttons answer with toasts, including when a handler fails", async () => {
    await reset();
    sent.length = 0;
    await press(STRANGER, "a:stats");
    const denied = sent.find((entry) => entry.method === "answerCallbackQuery");
    expect(denied?.params.text).toContain("khusus admin");
    sent.length = 0;
    const broken = { ...deps, catalog: { list: () => { throw new Error("boom"); } } };
    await press(BUYER, "m:home", broken);
    expect(sent.find((entry) => entry.method === "answerCallbackQuery")?.params.text).toContain("kendala");
    expect(JSON.stringify(sent)).not.toContain("boom");
  });

  test("the promo wizard and package wizard create records step by step", async () => {
    await reset();
    await press(ADMIN, "a:pmn");
    await text(ADMIN, "kilat");
    await press(ADMIN, "a:pmw:KILAT:20");
    await press(ADMIN, "a:pmw:KILAT:20:starter");
    await press(ADMIN, "a:pmw:KILAT:20:starter:50");
    await press(ADMIN, "a:pmw:KILAT:20:starter:50:7");
    await press(ADMIN, "a:pmw:KILAT:20:starter:50:7:public");
    const promo = (await store.listPromos(false)).find((row) => row.code === "KILAT");
    expect(promo).toMatchObject({ percent: 20, maxUses: 50, isPublic: true, packageIds: ["starter"] });
    await press(ADMIN, "a:pnew");
    for (const value of ["Ultra Max", "50.000", "30", "10", "0"]) await text(ADMIN, value);
    const created = (await store.listPackages(true)).find((pkg) => pkg.name === "Ultra Max");
    expect(created).toMatchObject({ priceIdr: 50000, activeDays: 30, maxConcurrent: 10 });
    await pool`DELETE FROM store_packages WHERE id = ${created?.id ?? ""}`;
  });

  test("bulk customer changes extend paused keys without resuming them and report unknown ids", async () => {
    await reset();
    const keyId = await buyAndApprove();
    const customers = createCustomersService(pool, apiKeys.consoleApiKeys as unknown as CustomerKeyPort);
    await customers.update(keyId, { active: false });
    const before = Date.parse((await store.getKey(keyId))?.expiresAt ?? "");
    const result = await customers.bulk({ ids: [keyId, "missing"], extendDays: 3, rateLimitRpm: 77, maxIps: 0 });
    expect(result.data).toEqual({ updated: 1, failed: [{ id: "missing", message: "customer key not found" }] });
    expect(Math.abs(Date.parse((await store.getKey(keyId))?.expiresAt ?? "") - before - 3 * 86_400_000)).toBeLessThan(2_000);
    const row = (await pool`SELECT active, rate_limit_rpm, max_ips FROM api_keys WHERE id = ${keyId}`)[0];
    expect(row).toEqual({ active: false, rate_limit_rpm: 77, max_ips: null });
    expect((await customers.bulk({ ids: [keyId], rateLimitRpm: -5 })).ok).toBe(false);
    expect((await customers.bulk({ ids: [keyId] })).ok).toBe(false);
  });

  test("bulk keys are distinct, numbered and usable", async () => {
    const made = await apiKeys.consoleApiKeys.createBulk({ name: "batch", count: 12, rateLimitRpm: 5 });
    const items = made.ok ? made.data.items : [];
    expect(items.map((item) => item.name).slice(0, 2)).toEqual(["batch-01", "batch-02"]);
    expect(new Set(items.map((item) => item.key)).size).toBe(12);
    expect((await createApiKeysServices(pool).publicApiKeys.getBySecret(items[11]?.key ?? ""))?.id).toBe(items[11]?.id);
    expect((await apiKeys.consoleApiKeys.createBulk({ name: "x", count: 201 })).ok).toBe(false);
    for (const item of items) await apiKeys.consoleApiKeys.revoke(item.id);
  });

  test("models are paged per provider with copy buttons", async () => {
    await reset();
    const many = { ...deps, catalog: { list: () => Array.from({ length: 20 }, (_, index) => ({ id: `demo/m-${index}`, provider: "demo", name: null, contextTokens: null })) } };
    sent.length = 0;
    await press(BUYER, "s:prov:0:1", many);
    const screen = [...sent].reverse().find((entry) => entry.params.reply_markup !== undefined);
    const buttons = screen?.params.reply_markup.inline_keyboard.flat();
    expect(buttons.filter((button: any) => button.copy_text !== undefined)).toHaveLength(8);
    expect(buttons.some((button: any) => button.text === "2/3")).toBe(true);
  });

  test("admin edits reach the public package list; banned users and groups are ignored", async () => {
    await reset();
    await press(ADMIN, "a:pe:starter:price");
    await text(ADMIN, "7.500");
    expect((await store.getPackage("starter"))?.priceIdr).toBe(7500);
    await store.updatePackage("starter", "price", 5000);
    await store.setBanned(BUYER, true);
    sent.length = 0;
    await press(BUYER, "m:buy");
    expect(sent.filter((entry) => entry.method !== "answerCallbackQuery")).toHaveLength(0);
    await handleUpdate(deps, { update_id: updateId++, message: { message_id: 9, chat: { id: -5, type: "group" }, from: { id: ADMIN, first_name: "A" }, text: "/admin" } });
    expect(sent.filter((entry) => entry.params.chat_id === -5)).toHaveLength(0);
  });
});
