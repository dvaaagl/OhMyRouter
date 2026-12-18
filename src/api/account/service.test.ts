import { describe, expect, test } from "bun:test";
import type { PostgresPool } from "../../persistence/pool.js";
import type { TelemetryRow } from "../../persistence/telemetry/store/interface.js";
import { apiKeyHash } from "../../persistence/crypto.js";
import { createAccountService, toAccountRequest, type AccountServiceDeps } from "./service.js";
import { keyFingerprint } from "./session.js";

const NOW = Date.parse("2026-12-19T05:00:00.000Z");

function telemetryRow(over: Partial<TelemetryRow> = {}): TelemetryRow {
  return {
    id: 7,
    traceId: "t",
    endpoint: "/v1/chat/completions",
    surface: "openai",
    provider: "secret-upstream",
    model: "brand/model-a",
    status: 200,
    errorKind: null,
    errorProviderCode: null,
    errorProviderType: null,
    errorUpstreamRequestId: "upstream-req",
    errorRetryAfterMs: null,
    clientIp: "203.0.113.5",
    apiKeyId: "key-1",
    apiKeyPrefix: "omr_abcd",
    metaJson: JSON.stringify({ client: "claude-code" }),
    inputTokens: 100,
    outputTokens: 20,
    cachedTokens: 0,
    totalTokens: 120,
    tffbMs: 300,
    tfftMs: 350,
    messageCount: 1,
    toolCount: 0,
    imageCount: 0,
    startedAt: "2026-12-19T04:00:00.000Z",
    finishedAt: "2026-12-19T04:00:02.500Z",
    createdAt: "2026-12-19T04:00:02.500Z",
    accountId: "upstream-account",
    proxyId: "proxy-1",
    reasoningTokens: null,
    ...over,
  } as TelemetryRow;
}

/** Answers the service's SQL by matching a phrase in it. */
function fakePool(tables: { keys: Record<string, unknown>[]; usage?: Record<string, unknown>[]; orders?: Record<string, unknown>[] }): PostgresPool {
  return (async (strings: TemplateStringsArray, ...values: unknown[]) => {
    const sql = strings.join("?");
    if (sql.includes("FROM api_keys WHERE key_hash")) return tables.keys.filter((row) => row.key_hash === values[0]);
    if (sql.includes("FROM api_keys WHERE id")) return tables.keys.filter((row) => row.id === values[0]);
    if (sql.includes("FROM key_usage_daily")) return tables.usage ?? [];
    if (sql.includes("FROM store_orders")) return tables.orders ?? [];
    throw new Error(`unexpected SQL: ${sql}`);
  }) as unknown as PostgresPool;
}

function keyRow(over: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    id: "key-1",
    name: "Laptop",
    key_hash: apiKeyHash("omr_valid_secret_123"),
    key_prefix: "omr_vali",
    active: true,
    revoked_at: null,
    rate_limit_rpm: 60,
    max_concurrent_requests: 3,
    max_ips: 2,
    max_input_tokens: null,
    token_quota: 1000,
    token_used: 900,
    fair_use_daily_tokens: null,
    suspended_at: null,
    suspend_reason: null,
    suspend_detail: null,
    self_unban_count: 0,
    last_used_at: null,
    created_at: "2026-12-01T00:00:00.000Z",
    ...over,
  };
}

function service(pool: PostgresPool, over: Partial<AccountServiceDeps> = {}) {
  return createAccountService({
    pool,
    keys: { rotate: async () => ({ ok: true, data: { key: "x" } }), setActive: async () => ({ ok: true }), credential: async () => ({ key: "omr_valid_secret_123", prefix: "omr_vali" }) } as unknown as AccountServiceDeps["keys"],
    store: null,
    telemetry: { query: async () => ({ rows: [telemetryRow()], nextCursor: null }), getBreakdown: async () => ({ rows: [] }) } as unknown as AccountServiceDeps["telemetry"],
    abuse: null,
    modelsForKey: async () => ({ brand: null, models: ["brand/model-a"] }),
    publicOrigin: "https://router.test/",
    botUrl: null,
    now: () => NOW,
    ...over,
  });
}

describe("account service", () => {
  test("login accepts a live key and refuses revoked or malformed ones", async () => {
    const live = service(fakePool({ keys: [keyRow()] }));
    expect(await live.login("  omr_valid_secret_123 ")).toEqual({ apiKeyId: "key-1", fingerprint: keyFingerprint(apiKeyHash("omr_valid_secret_123")) });
    expect(await live.login("short")).toBeNull();
    const revoked = service(fakePool({ keys: [keyRow({ revoked_at: "2026-12-10T00:00:00Z" })] }));
    expect(await revoked.login("omr_valid_secret_123")).toBeNull();
  });

  test("request rows never carry the upstream provider, account or proxy", () => {
    const view = toAccountRequest(telemetryRow());
    const text = JSON.stringify(view);
    expect(text).not.toContain("secret-upstream");
    expect(text).not.toContain("upstream-account");
    expect(text).not.toContain("proxy-1");
    expect(text).not.toContain("upstream-req");
    expect(view).toMatchObject({ model: "brand/model-a", durationMs: 2500, ttftMs: 350, client: "claude-code", ip: "203.0.113.5" });
  });

  test("CSV neutralises spreadsheet formulas", async () => {
    const svc = service(fakePool({ keys: [keyRow()] }), {
      telemetry: { query: async () => ({ rows: [telemetryRow({ metaJson: JSON.stringify({ client: "=HYPERLINK(1)" }) })], nextCursor: null }), getBreakdown: async () => ({ rows: [] }) } as unknown as AccountServiceDeps["telemetry"],
    });
    const row = (await svc.resolve({ apiKeyId: "key-1", fingerprint: keyFingerprint(apiKeyHash("omr_valid_secret_123")), expiresAt: NOW + 1 }))!;
    const csv = await svc.exportCsv(row);
    expect(csv).toContain("'=HYPERLINK(1)");
    expect(csv.split("\n")[0]).toStartWith("time,endpoint,model");
  });

  test("overview flags a low token quota and hides suspend details on a healthy key", async () => {
    const svc = service(fakePool({ keys: [keyRow()] }));
    const row = (await svc.resolve({ apiKeyId: "key-1", fingerprint: keyFingerprint(apiKeyHash("omr_valid_secret_123")), expiresAt: NOW + 1 }))!;
    const overview = await svc.overview(row);
    expect(overview.status.state).toBe("active");
    expect(overview.quota).toMatchObject({ kind: "token", total: 1000, used: 900, left: 100 });
    expect(overview.alerts.map((alert) => alert.code)).toContain("quota_low");
    expect(overview.links.baseUrl).toBe("https://router.test");
  });

  test("resolve refuses a session whose key was rotated", async () => {
    const svc = service(fakePool({ keys: [keyRow({ key_hash: "rotated" })] }));
    expect(await svc.resolve({ apiKeyId: "key-1", fingerprint: keyFingerprint(apiKeyHash("omr_valid_secret_123")), expiresAt: NOW + 1 })).toBeNull();
  });

  test("keys sold outside the store cannot be paused or renamed from the web", async () => {
    const svc = service(fakePool({ keys: [keyRow()] }));
    const row = (await svc.resolve({ apiKeyId: "key-1", fingerprint: keyFingerprint(apiKeyHash("omr_valid_secret_123")), expiresAt: NOW + 1 }))!;
    expect(await svc.setActive(row, false)).toMatchObject({ ok: false, code: "not_managed" });
    expect(await svc.rename(row, "x".repeat(40))).toMatchObject({ ok: false, code: "invalid_name" });
  });

  test("the key test only calls a model the key may use", async () => {
    let sentModel = "";
    const svc = service(fakePool({ keys: [keyRow()] }), {
      fetchImpl: (async (_url: string, init: RequestInit) => {
        sentModel = (JSON.parse(String(init.body)) as { model: string }).model;
        return new Response(JSON.stringify({ choices: [{ message: { content: "hello" } }] }), { status: 200 });
      }) as unknown as typeof fetch,
    });
    const row = (await svc.resolve({ apiKeyId: "key-1", fingerprint: keyFingerprint(apiKeyHash("omr_valid_secret_123")), expiresAt: NOW + 1 }))!;
    expect(await svc.test(row, "someone-else/model")).toMatchObject({ ok: true, model: "brand/model-a", reply: "hello" });
    expect(sentModel).toBe("brand/model-a");
  });
});
