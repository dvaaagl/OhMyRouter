import { describe, expect, test } from "bun:test";
import { handleAccountRequest, type AccountRouterOptions } from "./routes.js";
import type { AccountKeyRow, AccountService } from "./service.js";
import { accountSigningKey, keyFingerprint } from "./session.js";

const SIGNING = accountSigningKey(Buffer.alloc(32, 3));

const ROW = { id: "key-1", keyHash: "hash-1", keyPrefix: "omr_abcd" } as unknown as AccountKeyRow;

function harness(overrides: Partial<Record<keyof AccountService, unknown>> = {}) {
  let hash = "hash-1";
  const touches = new Map<string, number>();
  const service = {
    login: async (secret: string) => (secret === "omr_valid_secret_123" ? { apiKeyId: "key-1", fingerprint: keyFingerprint(hash) } : null),
    resolve: async (claims: { apiKeyId: string; fingerprint: string }) => (claims.apiKeyId === "key-1" && claims.fingerprint === keyFingerprint(hash) ? ROW : null),
    overview: async () => ({ key: { id: "key-1" } }),
    exportCsv: async () => "time\n",
    rotate: async () => {
      hash = "hash-2";
      return { ok: true, key: "omr_new", fingerprint: keyFingerprint(hash) };
    },
    setActive: async () => ({ ok: false, code: "not_managed", message: "admin" }),
    ...overrides,
  } as unknown as AccountService;
  const options: AccountRouterOptions = {
    service,
    signingKey: SIGNING,
    guard: {
      clientIp: () => "203.0.113.9",
      isBanned: async () => false,
      touch: async (ip, scope) => {
        const key = `${ip}:${scope}`;
        const count = (touches.get(key) ?? 0) + 1;
        touches.set(key, count);
        return { count };
      },
    },
  };
  return {
    options,
    rotateHash: (next: string) => { hash = next; },
    send: (path: string, init: { method?: string; body?: unknown; cookie?: string; origin?: string; contentType?: string } = {}) =>
      handleAccountRequest(
        options,
        new Request(`http://router.test/account/api${path}`, {
          method: init.method ?? "GET",
          headers: {
            host: "router.test",
            ...(init.cookie ? { cookie: init.cookie } : {}),
            ...(init.origin ? { origin: init.origin } : {}),
            ...(init.method === "POST" ? { "content-type": init.contentType ?? "application/json" } : {}),
          },
          body: init.method === "POST" ? JSON.stringify(init.body ?? {}) : undefined,
        }),
      ),
  };
}

const cookieOf = (response: Response): string => (response.headers.get("set-cookie") ?? "").split(";")[0] ?? "";

describe("customer portal API", () => {
  test("unbinds one IP and maps the daily limit to 429", async () => {
    const calls: Array<string | null> = [];
    const h = harness({
      unbindIp: async (_row: unknown, ip: string | null) => {
        calls.push(ip);
        return ip === "198.51.100.7" ? { ok: true, removed: 1, left: 4 } : { ok: false, code: "limit_reached", message: "limit" };
      },
    });
    const login = await h.send("/login", { method: "POST", body: { key: "omr_valid_secret_123" } });
    const cookie = cookieOf(login);
    const one = await h.send("/key/unbind-ip", { method: "POST", cookie, origin: "http://router.test", body: { ip: "198.51.100.7" } });
    expect(one.status).toBe(200);
    expect(await one.json()).toEqual({ ok: true, removed: 1, left: 4 });
    const all = await h.send("/key/unbind-ip", { method: "POST", cookie, origin: "http://router.test", body: {} });
    expect(all.status).toBe(429);
    expect(calls).toEqual(["198.51.100.7", null]);
  });

  test("signs in with a valid key and serves the overview to that session", async () => {
    const h = harness();
    const login = await h.send("/login", { method: "POST", body: { key: "omr_valid_secret_123" } });
    expect(login.status).toBe(200);
    expect(login.headers.get("set-cookie")).toContain("HttpOnly");
    const me = await h.send("/me", { cookie: cookieOf(login) });
    expect(me.status).toBe(200);
    expect(me.headers.get("cache-control")).toBe("no-store");
    expect(await me.json()).toEqual({ key: { id: "key-1" } });
  });

  test("gives one generic answer for an unknown key", async () => {
    const h = harness();
    const response = await h.send("/login", { method: "POST", body: { key: "omr_wrong_secret_456" } });
    expect(response.status).toBe(401);
    expect(((await response.json()) as { error: { code: string } }).error.code).toBe("invalid_key");
  });

  test("throttles login guesses per IP", async () => {
    const h = harness();
    let last = 0;
    for (let i = 0; i < 9; i += 1) last = (await h.send("/login", { method: "POST", body: { key: "nope-nope-nope-nope" } })).status;
    expect(last).toBe(429);
  });

  test("refuses data without a session and clears a stale cookie", async () => {
    const h = harness();
    expect((await h.send("/me")).status).toBe(401);
    const stale = await h.send("/me", { cookie: "omr_account=forged.token" });
    expect(stale.status).toBe(401);
    expect(stale.headers.get("set-cookie")).toContain("Max-Age=0");
  });

  test("rotating the key elsewhere ends this session", async () => {
    const h = harness();
    const cookie = cookieOf(await h.send("/login", { method: "POST", body: { key: "omr_valid_secret_123" } }));
    h.rotateHash("hash-rotated");
    expect((await h.send("/me", { cookie })).status).toBe(401);
  });

  test("rotate from the portal keeps this browser signed in with a fresh cookie", async () => {
    const h = harness();
    const cookie = cookieOf(await h.send("/login", { method: "POST", body: { key: "omr_valid_secret_123" } }));
    const rotated = await h.send("/key/rotate", { method: "POST", cookie });
    expect(rotated.status).toBe(200);
    expect(await rotated.json()).toEqual({ ok: true, key: "omr_new" });
    expect((await h.send("/me", { cookie })).status).toBe(401);
    expect((await h.send("/me", { cookie: cookieOf(rotated) })).status).toBe(200);
  });

  test("blocks cross-site and non-JSON writes", async () => {
    const h = harness();
    const cookie = cookieOf(await h.send("/login", { method: "POST", body: { key: "omr_valid_secret_123" } }));
    expect((await h.send("/key/pause", { method: "POST", cookie, origin: "https://evil.example" })).status).toBe(403);
    expect((await h.send("/key/pause", { method: "POST", cookie, contentType: "text/plain" })).status).toBe(415);
  });

  test("admin-made keys are view-only", async () => {
    const h = harness();
    const cookie = cookieOf(await h.send("/login", { method: "POST", body: { key: "omr_valid_secret_123" } }));
    const paused = await h.send("/key/pause", { method: "POST", cookie, origin: "http://router.test" });
    expect(paused.status).toBe(403);
  });

  test("exports CSV as a download", async () => {
    const h = harness();
    const cookie = cookieOf(await h.send("/login", { method: "POST", body: { key: "omr_valid_secret_123" } }));
    const csv = await h.send("/export.csv", { cookie });
    expect(csv.headers.get("content-type")).toContain("text/csv");
    expect(csv.headers.get("content-disposition")).toContain("oh-my-router-omr_abcd-requests.csv");
  });

  test("refuses banned IPs before anything else", async () => {
    const h = harness();
    const options = { ...h.options, guard: { ...h.options.guard, isBanned: async () => true } };
    const response = await handleAccountRequest(options, new Request("http://router.test/account/api/me"));
    expect(response.status).toBe(403);
  });
});
