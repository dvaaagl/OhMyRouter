import { classicView } from "./rich-calls.js";
import { afterAll, beforeAll, beforeEach, describe, expect, test } from "bun:test";

import { createApiKeysServices } from "../src/console/services/api-keys.js";
import { createPostgresPool, resetPoolForTests } from "../src/persistence/pool.js";
import { runMigrations } from "../src/persistence/migrate.js";
import { handleUpdate, runMaintenance } from "../src/telegram/bot.js";
import { TelegramApiError, type TelegramClient } from "../src/telegram/client.js";
import type { BotDeps } from "../src/telegram/context.js";
import { profitReport, startTrial } from "../src/telegram/growth.js";
import { createShopRepository } from "../src/telegram/shop-repo.js";
import { createShopService } from "../src/telegram/shop-service.js";
import { createStoreRepository } from "../src/telegram/store.js";
import { blockedByMaintenance } from "../src/runtime/maintenance.js";

const url = Bun.env.TEST_DATABASE_URL;
const ADMIN = 1000;
const BUYER = 2000;
const FRIEND = 2001;

interface Sent {
  readonly method: string;
  readonly params: Record<string, any>; // Assertions read arbitrary Bot API fields.
}

describe.skipIf(url === undefined)("shop growth features against PostgreSQL", () => {
  const sent: Sent[] = [];
  let blocked: number | null = null;
  const client: TelegramClient = {
    async call<T>(method: string, params: Readonly<Record<string, unknown>> = {}) {
      if (method === "getChatMember") return { status: "member" } as T;
      if (params.chat_id === blocked) throw new TelegramApiError(method, 403, "bot was blocked by the user", null);
      sent.push(classicView(method, params));
      return { message_id: sent.length } as T;
    },
    async download() { return new Uint8Array([0xff, 0xd8, 0xff]); },
  };
  resetPoolForTests(); // Each file closes its own pool.
  const pool = url === undefined ? (null as never) : createPostgresPool({ url });
  const store = url === undefined ? (null as never) : createStoreRepository(pool);
  const shop = url === undefined ? (null as never) : createShopRepository(pool);
  const apiKeys = url === undefined ? (null as never) : createApiKeysServices(pool);
  const usage: Record<string, Array<{ name: string; input: number; output: number; cached: number }>> = {};
  const row = (name: string, input: number, output: number, cached: number) => ({ name, requests: 1, input, output, cached, total: input + output, errors: 0, costUsd: null });
  const deps: BotDeps = {
    client,
    store,
    shop,
    apiKeys: apiKeys?.consoleApiKeys as unknown as BotDeps["apiKeys"],
    catalog: { list: () => [{ id: "demo/model-a", provider: "demo", name: null, contextTokens: null }] },
    telemetry: {
      getUsageSummary: async () => ({ requests: 0, errors: 0, avgDurationMs: 0, p95DurationMs: 0, inputTokens: 0, cachedTokens: 0, outputTokens: 0, totalTokens: 0, estimatedCostUsd: 0 }) as never,
      getBreakdown: async (filter, dimension) => dimension === "provider"
        ? { rows: Object.entries(usage).map(([provider, keys]) => row(provider, keys.reduce((sum, key) => sum + key.input, 0), keys.reduce((sum, key) => sum + key.output, 0), 0)) }
        : { rows: (usage[filter.provider ?? ""] ?? []).map((key) => row(key.name, key.input, key.output, key.cached)) },
      getRequestSamples: async () => [],
      getApiKeyTotals: async () => ({ totalTokens: 0, totalRequests: 0 }) as never,
    },
    gateway: null,
    abuse: null,
    config: { adminIds: [ADMIN], botUsername: "test_bot", publicOrigin: "https://example.test" },
  };
  const web = createShopService(deps, true);

  let updateId = 1;
  const text = (from: number, value: string) => handleUpdate(deps, { update_id: updateId++, message: { message_id: updateId, chat: { id: from, type: "private" }, from: { id: from, first_name: `U${from}` }, text: value } });
  const press = (from: number, data: string) => handleUpdate(deps, { update_id: updateId++, callback_query: { id: "q", from: { id: from, first_name: `U${from}` }, data, message: { message_id: 1, chat: { id: from, type: "private" } } } });
  const photo = (from: number) => handleUpdate(deps, { update_id: updateId++, message: { message_id: updateId, chat: { id: from, type: "private" }, from: { id: from, first_name: `U${from}` }, photo: [{ file_id: "proof" }] } });
  const textsTo = (chatId: number): string[] => sent.filter((entry) => entry.params.chat_id === chatId).map((entry) => String(entry.params.text ?? entry.params.caption ?? ""));
  // Rich-message screens carry some buttons inside their HTML as <tg-button data="...">.
  const buttons = (chatId: number): Array<{ text: string; callback_data?: string }> => {
    const entry = [...sent].reverse().find((item) => item.params.chat_id === chatId && item.params.reply_markup?.inline_keyboard !== undefined);
    const inline = (entry?.params.reply_markup.inline_keyboard.flat() ?? []) as Array<{ text: string; callback_data?: string }>;
    const rich = [...String(entry?.params.rich_message?.html ?? "").matchAll(/<tg-button type="callback_data" data="([^"]*)"[^>]*>(.*?)<\/tg-button>/g)].map((match) => ({ text: match[2] ?? "", callback_data: match[1] }));
    return [...inline, ...rich];
  };
  /** Creates an order that waits for review, and returns its id. */
  const order = async (from: number, pkg = "starter", keyId = "-"): Promise<string> => {
    await press(from, `b:pay:${pkg}:-:${keyId}`);
    const open = await store.openOrderOf(from);
    await photo(from);
    return open?.id ?? "";
  };
  const buy = async (from: number, pkg = "starter", keyId = "-"): Promise<string> => {
    const id = await order(from, pkg, keyId);
    expect((await web.approve(id)).ok).toBe(true);
    return `tg-${id}`;
  };
  const expiry = async (keyId: string): Promise<number> => Date.parse((await store.getKey(keyId))?.expiresAt ?? "");
  const until = async (done: () => boolean): Promise<void> => {
    for (let i = 0; i < 100 && !done(); i += 1) await Bun.sleep(20);
    expect(done()).toBe(true);
  };

  const DAY = 86_400_000;

  beforeAll(async () => { await runMigrations(pool); });
  afterAll(async () => { await pool.close(); });
  beforeEach(async () => {
    blocked = null;
    for (const key of Object.keys(usage)) delete usage[key];
    for (const table of ["trial_claims", "referrals", "support_tickets", "compensations", "funnel_events", "store_keys", "store_orders", "store_promos", "store_settings", "telegram_users"]) await pool.unsafe(`DELETE FROM ${table}`);
    await pool`DELETE FROM api_keys WHERE id LIKE 'tg-%'`;
    await store.setSetting("qris_file_id", "qris-file");
    await text(ADMIN, "/start");
    await text(BUYER, "/start");
    sent.length = 0;
  });

  // ── Free trial ────────────────────────────────────────────────────────────
  test("a first /start asks for a language, then opens the home in it and clears the command", async () => {
    const NEWBIE = 777_000_111;
    const before = sent.length;
    await text(NEWBIE, "/start");
    const picker = sent.slice(before).find((entry) => entry.params.rich_message !== undefined && entry.params.chat_id === NEWBIE);
    expect(String(picker?.params.rich_message?.html)).toContain('data="l:en"');
    expect(sent.slice(before).some((entry) => entry.method === "deleteMessage" && entry.params.chat_id === NEWBIE)).toBe(true);
    await press(NEWBIE, "l:en");
    expect((await store.getUser(NEWBIE))?.language).toBe("en");
    const home = [...sent].reverse().find((entry) => entry.params.chat_id === NEWBIE && entry.params.rich_message !== undefined);
    expect(String(home?.params.rich_message?.html)).toContain("One API key, dozens of AI models.");
    expect(buttons(NEWBIE).some((button) => button.callback_data === "m:buy")).toBe(true);
    // Every screen after the pick speaks English.
    const screen = (): string => { const hit = [...sent].reverse().find((entry) => entry.params.chat_id === NEWBIE && (entry.params.rich_message !== undefined || entry.params.text !== undefined)); return String(hit?.params.rich_message?.html ?? hit?.params.text ?? ""); };
    await press(NEWBIE, "m:buy");
    expect(screen()).toContain("Choose a plan");
    await press(NEWBIE, "k:list");
    expect(screen()).toContain("My keys");
    await press(NEWBIE, "h:help");
    expect(screen()).toContain("Help center");
    await press(NEWBIE, "f:home");
    expect(screen()).not.toContain("Coba gratis");
    // A second /start goes straight home.
    const again = sent.length;
    await text(NEWBIE, "/start");
    expect(sent.slice(again).some((entry) => String(entry.params.rich_message?.html ?? "").includes('data="l:en"'))).toBe(false);
  });

  test("a trial gives unlimited tokens for five hours, once", async () => {
    await press(BUYER, "f:go");
    const key = await store.getKey(`tg-trial-${BUYER}`);
    expect(key).toMatchObject({ isTrial: true, tokenQuota: null, fairUseDailyTokens: null, active: true });
    expect(Math.abs(Date.parse(key?.expiresAt ?? "") - Date.now() - 5 * 3_600_000)).toBeLessThan(10_000);
    expect(textsTo(BUYER).join()).toContain("omp-");
    sent.length = 0;
    await press(BUYER, "f:go");
    expect(textsTo(BUYER).join()).not.toContain("omp-");
    expect(textsTo(BUYER).join()).toContain("hanya bisa klaim satu kali");
    expect(await store.keysOf(BUYER)).toHaveLength(1);
  });

  test("ten simultaneous claims produce one key", async () => {
    const results = await Promise.allSettled(Array.from({ length: 10 }, () => startTrial(deps, BUYER)));
    expect(results.filter((result) => result.status === "fulfilled" && typeof result.value === "object")).toHaveLength(1);
    expect(Number((await pool`SELECT count(*) AS n FROM api_keys WHERE id LIKE 'tg-trial-%'`)[0].n)).toBe(1);
  });

  test("different users claiming at once each get their own key, private to them", async () => {
    const users = Array.from({ length: 20 }, (_, index) => 5000 + index);
    for (const user of users) await text(user, "/start");
    sent.length = 0;
    // Every user taps twice at the same moment.
    await Promise.all(users.flatMap((user) => [press(user, "f:go"), press(user, "f:go")]));
    const secrets = users.map((user) => {
      const found = new Set(textsTo(user).join("\n").match(/omp-[A-Za-z0-9_-]{20,}/g) ?? []);
      expect(found.size).toBe(1);
      return [...found][0] as string;
    });
    expect(new Set(secrets).size).toBe(users.length);
    for (const [index, user] of users.entries()) {
      const keys = await store.keysOf(user);
      expect(keys.map((key) => key.apiKeyId)).toEqual([`tg-trial-${user}`]);
      expect((await deps.apiKeys.credential(`tg-trial-${user}`))?.key).toBe(secrets[index] as string);
    }
    expect(Number((await pool`SELECT count(*) AS n FROM trial_claims`)[0].n)).toBe(users.length);

    sent.length = 0;
    const [owner, stranger] = users as [number, number];
    for (const action of ["show", "reveal", "delY"]) await press(stranger, `k:${action}:tg-trial-${owner}`);
    expect(textsTo(stranger).join()).not.toContain(secrets[0] as string);
    expect(await store.keysOf(owner)).toHaveLength(1);
  });

  test("maintenance pauses customer keys, keeps admin keys, and tells buyers once", async () => {
    await pool`DELETE FROM api_keys WHERE id = 'admin-unlimited'`;
    expect((await apiKeys.consoleApiKeys.create({ id: "admin-unlimited", name: "Admin (unlimited)" })).ok).toBe(true);
    const customer = await buy(BUYER);
    sent.length = 0;
    const on = await web.setMaintenance({ enabled: true, message: "Pindah server" });
    expect(on.ok).toBe(true);
    expect((on.data as { allowKeyIds: string[] }).allowKeyIds).toEqual(["admin-unlimited"]);
    expect(blockedByMaintenance(customer)).toBe(true);
    expect(blockedByMaintenance("admin-unlimited")).toBe(false);
    await until(() => textsTo(BUYER).some((value) => value.includes("Pindah server")));
    expect(textsTo(ADMIN).some((value) => value.includes("berhenti sementara"))).toBe(false);
    // Repeating the same state sends nothing new.
    const before = sent.length;
    expect((await web.setMaintenance({ enabled: true })).data).toMatchObject({ changed: false, recipients: 0 });
    await Bun.sleep(50);
    expect(textsTo(BUYER).filter((value) => value.includes("berhenti sementara"))).toHaveLength(1);
    expect(sent.length).toBeLessThanOrEqual(before + 1);
    // The bot's switch is the same switch.
    await press(ADMIN, "a:mt");
    expect(buttons(ADMIN).map((button) => button.callback_data)).toContain("a:mtoff");
    await press(ADMIN, "a:mtoff");
    await press(ADMIN, "a:mtN");
    expect(blockedByMaintenance(customer)).toBe(false);
    await until(() => textsTo(BUYER).some((value) => value.includes("Maintenance selesai")));
    expect((await web.maintenance()).data).toMatchObject({ enabled: false });
    expect((await web.setMaintenance({ enabled: true, allowKeyIds: [customer] })).status).toBe(400);
    await web.setMaintenance({ enabled: false });
  });

  test("deleting, expiring or losing the key never unlocks a second trial", async () => {
    await press(BUYER, "f:go");
    await press(BUYER, `k:delY:tg-trial-${BUYER}`);
    expect(await startTrial(deps, BUYER)).toBe("used");
    await pool`DELETE FROM api_keys WHERE id = ${`tg-trial-${BUYER}`}`;
    expect(await startTrial(deps, BUYER)).toBe("used");
  });

  test("an interrupted claim resumes instead of locking the user out", async () => {
    await shop.claimTrial(BUYER, `tg-trial-${BUYER}`);
    expect(typeof (await startTrial(deps, BUYER))).toBe("object");
    expect(await startTrial(deps, BUYER)).toBe("used");
  });

  test("customers and a switched-off trial are refused, and the home screen hides the button", async () => {
    await press(BUYER, "m:home");
    expect(buttons(BUYER).some((button) => button.callback_data === "f:home")).toBe(true);
    await press(ADMIN, "a:trt");
    expect(await startTrial(deps, BUYER)).toBe("off");
    await press(ADMIN, "a:trt");
    await buy(BUYER);
    expect(await startTrial(deps, BUYER)).toBe("customer");
    await press(BUYER, "m:home");
    expect(buttons(BUYER).some((button) => button.callback_data === "f:home")).toBe(false);
  });

  test("a trial gets no expiry warning, ends with one message, and continues as a paid key", async () => {
    await press(BUYER, "f:go");
    const keyId = `tg-trial-${BUYER}`;
    const secret = (await apiKeys.consoleApiKeys.credential(keyId))?.key;
    sent.length = 0;
    await runMaintenance(deps);
    expect(textsTo(BUYER)).toHaveLength(0);
    await pool`UPDATE store_keys SET expires_at = now() - interval '1 minute' WHERE api_key_id = ${keyId}`;
    await runMaintenance(deps);
    await runMaintenance(deps);
    expect(textsTo(BUYER).filter((line) => line.includes("Free trial selesai"))).toHaveLength(1);
    expect((await store.getKey(keyId))?.active).toBe(false);
    await buy(BUYER, "starter", keyId);
    expect(await store.getKey(keyId)).toMatchObject({ isTrial: false, active: true, expiredAt: null });
    expect((await apiKeys.consoleApiKeys.credential(keyId))?.key).toBe(secret as string);
    expect((await store.stats()).activeKeys).toBe(1);
  });

  // ── Referrals ─────────────────────────────────────────────────────────────
  test("a friend's first payment rewards the referrer once", async () => {
    const keyId = await buy(BUYER);
    const before = await expiry(keyId);
    await text(FRIEND, `/start ref_${BUYER}`);
    expect(await expiry(keyId)).toBe(before);
    await buy(FRIEND);
    expect(await expiry(keyId)).toBe(before + 3 * DAY);
    await buy(FRIEND);
    expect(await expiry(keyId)).toBe(before + 3 * DAY);
    expect(textsTo(BUYER).join()).toContain("Bonus undangan masuk");
  });

  test("self, existing and free-order referrals earn nothing; a bonus waits for a key", async () => {
    await text(BUYER, `/start ref_${BUYER}`);
    await text(ADMIN, `/start ref_${BUYER}`);
    expect((await shop.referralCounts(BUYER)).invited).toBe(0);
    await text(FRIEND, `/start ref_${BUYER}`);
    await press(ADMIN, `a:gp:${FRIEND}:starter`);
    expect((await shop.referralCounts(BUYER)).paid).toBe(0);
    await buy(FRIEND);
    expect(await shop.referralCounts(BUYER)).toEqual({ invited: 1, paid: 1, waiting: 1 });
    const keyId = await buy(BUYER);
    const days = (await store.getPackage("starter"))?.activeDays ?? 0;
    expect(Math.abs(await expiry(keyId) - Date.now() - (days + 3) * DAY)).toBeLessThan(10_000);
    expect((await shop.referralCounts(BUYER)).waiting).toBe(0);
  });

  // ── Tickets ───────────────────────────────────────────────────────────────
  test("a ticket is one conversation across bot and console, private to its buyer", async () => {
    await press(BUYER, "h:write");
    await text(BUYER, "Key saya <error>");
    const [ticket] = await shop.listTickets();
    const id = ticket?.id ?? "";
    expect(textsTo(ADMIN).join()).toContain("Key saya &lt;error&gt;");
    expect((await web.replyTicket(id, { text: "Coba lagi" })).data).toEqual({ delivered: true });
    expect(textsTo(BUYER).join()).toContain("Coba lagi");
    await press(BUYER, "h:write");
    await text(BUYER, "Sudah bisa");
    await press(ADMIN, `a:tkr:${id}`);
    await text(ADMIN, "Sip");
    const detail = (await web.ticket(id)).data as { ticket: { status: string }; messages: Array<{ fromAdmin: boolean; body: string }> };
    expect(detail.ticket.status).toBe("ANSWERED");
    expect(detail.messages.map((message) => message.body)).toEqual(["Key saya <error>", "Coba lagi", "Sudah bisa", "Sip"]);
    await text(FRIEND, "/start");
    await press(FRIEND, `h:t:${id}`);
    await press(FRIEND, `h:done:${id}`);
    expect(textsTo(FRIEND).join()).not.toContain("Sudah bisa");
    expect((await shop.getTicket(id))?.ticket.status).toBe("ANSWERED");
    expect((await web.closeTicket(id)).ok).toBe(true);
    expect((await web.replyTicket(id, { text: "x" })).status).toBe(409);
    blocked = BUYER;
    await shop.buyerMessage(BUYER, "lagi");
    const reopened = (await shop.listTickets())[0]?.id ?? "";
    expect(reopened).not.toBe(id);
    expect((await web.replyTicket(reopened, { text: "halo" })).data).toEqual({ delivered: false });
  });

  // ── Orders and promos from the console ────────────────────────────────────
  test("console and bot approvals of one order send one key", async () => {
    const id = await order(BUYER);
    const results = await Promise.all([web.approve(id), web.approve(id), press(ADMIN, `a:ok:${id}`)]);
    expect(await store.keysOf(BUYER)).toHaveLength(1);
    expect(Number((await pool`SELECT count(*) AS n FROM store_orders WHERE status = 'paid'`)[0].n)).toBe(1);
    expect(results).toHaveLength(3);
    expect((await web.approve(id)).status).toBe(409);
    expect((await web.reject(id, { reason: "x" })).status).toBe(409);
    expect((await web.proof(id))?.[0]).toBe(0xff);
    expect(await web.proof("missing")).toBeNull();
  });

  test("orders are listed, searched and rejected with a reason", async () => {
    const id = await order(BUYER);
    const list = (await web.orders({ status: "awaiting_review", search: "u2000" })).data as { items: Array<{ id: string; hasProof: boolean }>; counts: Record<string, number> };
    expect(list.items).toMatchObject([{ id, hasProof: true }]);
    expect(list.counts).toEqual({ awaiting_review: 1 });
    expect(((await web.orders({ search: "%" })).data as { items: unknown[] }).items).toHaveLength(0);
    expect((await web.orders({ status: "nope" })).status).toBe(400);
    expect((await web.reject(id, { reason: " " })).status).toBe(400);
    expect((await web.reject(id, { reason: "Nominal kurang" })).ok).toBe(true);
    expect(textsTo(BUYER).join()).toContain("Nominal kurang");
  });

  test("an approval the buyer cannot receive still counts as paid", async () => {
    const id = await order(BUYER);
    blocked = BUYER;
    expect((await web.approve(id)).data).toEqual({ delivered: false });
    expect((await store.getOrder(id))?.status).toBe("paid");
  });

  test("console promos work in the bot", async () => {
    expect((await web.createPromo({ code: "hemat", percent: 50, maxUses: "", days: 7 })).ok).toBe(true);
    expect((await web.createPromo({ code: "HEMAT", percent: 10 })).status).toBe(409);
    expect((await web.createPromo({ code: "X Y", percent: 10 })).status).toBe(400);
    expect((await web.createPromo({ code: "OK2", percent: 101 })).status).toBe(400);
    expect(typeof (await store.checkPromo("HEMAT", BUYER))).toBe("object");
    expect((await web.setPromoActive("HEMAT", { active: false })).ok).toBe(true);
    expect(await store.checkPromo("HEMAT", BUYER)).toBe("inactive");
  });

  // ── Compensation ──────────────────────────────────────────────────────────
  test("compensation extends running paid keys once and tells each buyer once", async () => {
    const first = await buy(BUYER);
    const second = await buy(BUYER);
    await text(FRIEND, "/start");
    await press(FRIEND, "f:go");
    const before = [await expiry(first), await expiry(second), await expiry(`tg-trial-${FRIEND}`)];
    sent.length = 0;
    const body = { id: "comp-0001", days: 2, message: "Maaf gangguan" };
    const results = await Promise.all([web.compensate(body), web.compensate(body)]);
    expect(results.map((result) => result.status).sort()).toEqual([200, 409]);
    expect(await expiry(first)).toBe((before[0] ?? 0) + 2 * DAY);
    expect(await expiry(second)).toBe((before[1] ?? 0) + 2 * DAY);
    expect(await expiry(`tg-trial-${FRIEND}`)).toBe(before[2] ?? 0);
    await until(() => textsTo(BUYER).some((line) => line.includes("Maaf gangguan")));
    await Bun.sleep(100);
    expect(textsTo(BUYER).filter((line) => line.includes("Maaf gangguan"))).toHaveLength(1);
    expect(textsTo(FRIEND)).toHaveLength(0);
    expect((await web.compensate({ id: "comp-0002", days: 0, message: "x" })).status).toBe(400);
  });

  test("token-only compensation reaches per-token keys and leaves unlimited ones alone", async () => {
    const plain = await buy(BUYER);
    const metered = await buy(BUYER);
    await pool`UPDATE api_keys SET token_quota = 100 WHERE id = ${metered}`;
    expect((await web.compensate({ id: "comp-tokens", days: 0, tokens: 50, message: "x" })).data).toEqual({ keys: 1, buyers: 1 });
    expect((await store.getKey(metered))?.tokenQuota).toBe(150);
    expect((await store.getKey(plain))?.tokenQuota).toBeNull();
  });

  test("the bot's compensation wizard applies only the confirmed draft", async () => {
    const keyId = await buy(BUYER);
    const before = await expiry(keyId);
    await press(ADMIN, "a:cmp:3");
    await text(ADMIN, "Maaf ya");
    const confirm = buttons(ADMIN).find((button) => button.callback_data?.startsWith("a:cmpY:"))?.callback_data ?? "";
    await press(ADMIN, "a:cmpY:bot-stale-id");
    expect(await expiry(keyId)).toBe(before);
    await press(ADMIN, "a:cmp:3");
    await text(ADMIN, "Maaf ya");
    const fresh = buttons(ADMIN).find((button) => button.callback_data?.startsWith("a:cmpY:"))?.callback_data ?? "";
    expect(fresh).not.toBe(confirm);
    await press(ADMIN, fresh);
    await press(ADMIN, fresh);
    expect(await expiry(keyId)).toBe(before + 3 * DAY);
  });

  // ── Funnel and profit ─────────────────────────────────────────────────────
  test("the funnel counts people and leaves admins out", async () => {
    await press(BUYER, "f:go");
    await press(BUYER, "m:buy");
    await buy(BUYER);
    await text(FRIEND, "/start");
    const { funnel } = (await web.growth("30")).data as { funnel: Record<string, number> };
    expect(funnel).toEqual({ users: 2, joined: 1, viewed: 1, trial: 1, ordered: 1, paid: 1, trialPaid: 1 });
  });

  test("profit splits provider cost by weighted tokens and flags missing prices", async () => {
    const keyId = await buy(BUYER);
    const price = (await store.getPackage("starter"))?.priceIdr ?? 0;
    await text(FRIEND, "/start");
    await press(FRIEND, "f:go");
    usage.alpha = [{ name: keyId, input: 2_000_000, output: 1_000_000, cached: 0 }, { name: `tg-trial-${FRIEND}`, input: 1_000_000, output: 0, cached: 0 }];
    usage.beta = [{ name: "admin-key", input: 1_000_000, output: 0, cached: 1_000_000 }];
    expect((await web.saveCosts({ costs: { alpha: { monthlyIdr: 40_000, perMillionIdr: 1_000 }, idle: { monthlyIdr: 9_000, perMillionIdr: 0 } } })).ok).toBe(true);
    expect((await web.saveCosts({ costs: { alpha: { monthlyIdr: -1, perMillionIdr: 0 } } })).status).toBe(400);
    const report = await profitReport(deps, 30);
    const named = (kind: string) => report.rows.find((entry) => entry.kind === kind);
    expect(named("package")).toMatchObject({ revenueIdr: price, costIdr: 33_000, profitIdr: price - 33_000 });
    expect(named("trial")).toMatchObject({ revenueIdr: 0, costIdr: 11_000 });
    expect(named("internal")).toMatchObject({ weightedTokens: 100_000, costIdr: 0 });
    expect(named("unused")).toMatchObject({ costIdr: 9_000 });
    expect(report.unpriced).toEqual(["beta"]);
    expect(report.profitIdr).toBe(price - 53_000);
  });

  test("settings are validated and shared with the bot", async () => {
    expect((await web.saveSettings({ trial: { hours: 0 } })).status).toBe(400);
    expect((await web.saveSettings({ trial: { hours: "6" } })).status).toBe(400);
    expect((await web.saveSettings({ trial: { hours: 6 }, referral: { days: 5 } })).ok).toBe(true);
    await press(BUYER, "f:go");
    expect(Math.abs(await expiry(`tg-trial-${BUYER}`) - Date.now() - 6 * 3_600_000)).toBeLessThan(10_000);
  });

  test("every admin and buyer screen renders, with valid buttons", async () => {
    await buy(BUYER);
    await press(BUYER, "h:write");
    await text(BUYER, "halo");
    const ticket = (await shop.listTickets())[0]?.id ?? "";
    sent.length = 0;
    for (const data of ["home", "m:shop", "m:buyers", "m:money", "m:system", "orders", "tix", `tk:${ticket}`, "fun", "fun:all", "prof", "prof:7", "tri", "ref", "comp", "stats", "pkgs", "promos", "users", "exp", "set", "tb", "tm:1", "health", "traffic", "ab"]) await press(ADMIN, `a:${data}`);
    for (const data of ["m:home", "m:buy", "b:pkg:starter", "k:list", "f:home", "r:home", "h:help", "h:list", `h:t:${ticket}`, "o:list", "p:list", "s:models"]) await press(BUYER, data);
    expect(sent.filter((entry) => String(entry.params.text).includes("Terjadi kendala"))).toHaveLength(0);
    for (const entry of sent) {
      for (const button of entry.params.reply_markup?.inline_keyboard?.flat() ?? []) {
        expect(Buffer.byteLength(button.callback_data ?? "")).toBeLessThanOrEqual(64);
        expect(String(button.text).trim()).not.toBe("");
      }
      const markup = String(entry.params.text ?? "");
      for (const tag of ["b", "i", "blockquote", "code", "tg-emoji"]) expect((markup.match(new RegExp(`<${tag}[ >]`, "g")) ?? []).length).toBe((markup.match(new RegExp(`</${tag}>`, "g")) ?? []).length);
    }
  });
});
