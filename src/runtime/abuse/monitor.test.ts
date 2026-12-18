import { describe, expect, test } from "bun:test";
import { AbuseMonitor, type AbuseEvent } from "./monitor.js";
import type { AbuseRepository, KeyAbuseState, UsageDelta } from "../../persistence/repositories/abuse.js";

interface FakeDb {
  state: Map<string, KeyAbuseState>;
  usage: UsageDelta[];
  suspended: Array<{ id: string; reason: string }>;
  settings: Record<string, string>;
  failAddUsage: boolean;
  warned: Set<string>;
}

function fakeRepo(db: FakeDb): AbuseRepository {
  return {
    loadKeyState: async (id: string, today: string) => {
      const base = db.state.get(id);
      if (base === undefined) return null;
      const used = db.usage.filter((u) => u.apiKeyId === id && u.day === today).reduce((sum, u) => sum + u.weighted, 0);
      const spent = db.usage.filter((u) => u.apiKeyId === id).reduce((sum, u) => sum + u.weighted, 0);
      return { ...base, usedToday: base.usedToday + used, tokenUsed: base.tokenUsed + spent };
    },
    addUsage: async (deltas: readonly UsageDelta[]) => {
      if (db.failAddUsage) throw new Error("db down");
      db.usage.push(...deltas);
    },
    claimWarning: async (id: string, today: string) => {
      const slot = `${today}|${id}`;
      if (db.warned.has(slot)) return false;
      db.warned.add(slot);
      return true;
    },
    suspend: async (id: string, input: { reason: string }) => {
      if (db.suspended.some((row) => row.id === id)) return false;
      db.suspended.push({ id, reason: input.reason });
      return true;
    },
    claimTokenNotice: async (id: string, level: number) => {
      const slot = `token|${id}|${level}`;
      if (db.warned.has(slot)) return false;
      db.warned.add(slot);
      return true;
    },
    settings: async () => db.settings,
  } as unknown as AbuseRepository;
}

const tick = (): Promise<void> => new Promise((resolve) => setTimeout(resolve, 0));

function setup(state: Partial<KeyAbuseState> = {}, settings: Record<string, string> = {}) {
  const db: FakeDb = { state: new Map([["k1", { budget: 1_000, suspended: false, graceDay: null, usedToday: 0, tokenQuota: null, tokenUsed: 0, ...state }]]), usage: [], suspended: [], settings, failAddUsage: false, warned: new Set() };
  let now = Date.parse("2026-12-16T03:00:00Z");
  const events: AbuseEvent[] = [];
  const changed: string[] = [];
  const monitor = new AbuseMonitor({ repo: fakeRepo(db), now: () => now, onEvent: (event) => events.push(event), onKeyChanged: (id) => changed.push(id) });
  return { db, monitor, events, changed, setNow: (value: number) => { now = value; }, getNow: () => now };
}

describe("abuse monitor", () => {
  test("first request after start is allowed while state loads, then the budget applies", async () => {
    const { monitor } = setup({ usedToday: 2_000 });
    expect(monitor.check("k1")).toEqual({ action: "allow" });
    await tick();
    expect(monitor.check("k1")).toEqual({ action: "suspended" });
  });

  test("crossing the budget suspends once and notifies once", async () => {
    const { monitor, db, events, changed } = setup();
    monitor.check("k1");
    await tick();
    monitor.recordUsage("k1", { inputTokens: 900, outputTokens: 200, cachedTokens: 0 });
    expect(monitor.check("k1")).toEqual({ action: "suspended" });
    expect(monitor.check("k1")).toEqual({ action: "suspended" });
    await tick();
    expect(db.suspended).toEqual([{ id: "k1", reason: "fair_use" }]);
    expect(events.filter((event) => event.type === "suspended")).toHaveLength(1);
    expect(changed).toContain("k1");
  });

  test("an unbanned key in its grace day is throttled, not suspended again", async () => {
    const { monitor, db } = setup({ usedToday: 5_000, graceDay: "2026-12-16" });
    monitor.check("k1");
    await tick();
    const verdict = monitor.check("k1");
    expect(verdict.action).toBe("throttle");
    expect(db.suspended).toHaveLength(0);
  });

  test("unmeasured usage is never charged", async () => {
    const { monitor } = setup();
    monitor.check("k1");
    await tick();
    monitor.recordUsage("k1", null);
    expect(monitor.usedToday("k1")).toBe(0);
  });

  test("usage survives a restart through the durable table", async () => {
    const first = setup();
    first.monitor.check("k1");
    await tick();
    first.monitor.recordUsage("k1", { inputTokens: 300, outputTokens: 100, cachedTokens: 0 });
    await first.monitor.flush();
    // A new process reads the same rows.
    const second = new AbuseMonitor({ repo: fakeRepo(first.db), now: first.getNow });
    second.check("k1");
    await tick();
    expect(second.usedToday("k1")).toBe(400);
  });

  test("a failed flush keeps the counts and retries", async () => {
    const { monitor, db } = setup();
    monitor.check("k1");
    await tick();
    monitor.recordUsage("k1", { inputTokens: 100, outputTokens: 0, cachedTokens: 0 });
    db.failAddUsage = true;
    await monitor.flush();
    expect(monitor.usedToday("k1")).toBe(100);
    db.failAddUsage = false;
    await monitor.flush();
    expect(db.usage.reduce((sum, u) => sum + u.weighted, 0)).toBe(100);
    expect(monitor.usedToday("k1")).toBe(100);
  });

  test("usage recorded before Jakarta midnight stays on that day", async () => {
    const { monitor, db, setNow } = setup();
    monitor.check("k1");
    await tick();
    monitor.recordUsage("k1", { inputTokens: 600, outputTokens: 0, cachedTokens: 0 });
    // Cross 00:00 WIB (17:00 UTC) before the flush runs.
    setNow(Date.parse("2026-12-16T17:00:01Z"));
    monitor.check("k1");
    await monitor.flush();
    expect(db.usage.map((u) => [u.day, u.weighted])).toEqual([["2026-12-16", 600]]);
    await tick();
    expect(monitor.usedToday("k1")).toBe(0);
  });

  test("hammering past the threshold suspends with a clear detail", async () => {
    const { monitor, db, events } = setup({ budget: null }, { abuse_hammer_rejects: "10" });
    monitor.start();
    await monitor.stop();
    monitor.check("k1");
    await tick();
    for (let i = 0; i < 10; i += 1) monitor.recordReject("k1", "concurrency");
    await tick();
    expect(db.suspended).toEqual([{ id: "k1", reason: "hammering" }]);
    const event = events.find((item) => item.type === "suspended");
    expect(event?.type === "suspended" ? event.detail : "").toContain("10x");
  });

  test("the 80% warning is claimed once per day", async () => {
    const { monitor, events } = setup();
    monitor.check("k1");
    await tick();
    monitor.recordUsage("k1", { inputTokens: 850, outputTokens: 0, cachedTokens: 0 });
    monitor.recordUsage("k1", { inputTokens: 10, outputTokens: 0, cachedTokens: 0 });
    await tick();
    await tick();
    expect(events.filter((event) => event.type === "warned")).toHaveLength(1);
  });

  test("invalidate reloads a key so an unban from the bot applies at once", async () => {
    const { monitor, db } = setup({ suspended: true });
    monitor.check("k1");
    await tick();
    expect(monitor.check("k1")).toEqual({ action: "suspended" });
    db.state.set("k1", { budget: 1_000, suspended: false, graceDay: "2026-12-16", usedToday: 0 });
    monitor.invalidate("k1");
    monitor.check("k1");
    await tick();
    expect(monitor.check("k1")).toEqual({ action: "allow" });
  });

  test("a token key runs until its balance is used up, then is refused without a ban", async () => {
    const { monitor, db, events } = setup({ budget: 50, tokenQuota: 1_000, tokenUsed: 850 });
    monitor.check("k1");
    await tick();
    expect(monitor.check("k1")).toEqual({ action: "allow" });
    monitor.recordUsage("k1", { inputTokens: 60, outputTokens: 0, cachedTokens: 0 });
    await tick();
    expect(events.filter((e) => e.type === "tokens_low")).toHaveLength(1);
    // Daily fair use (budget 50) does not apply to token keys.
    expect(db.suspended).toHaveLength(0);
    monitor.recordUsage("k1", { inputTokens: 100, outputTokens: 0, cachedTokens: 0 });
    expect(monitor.check("k1")).toEqual({ action: "exhausted", used: 1_010, quota: 1_000 });
    expect(monitor.check("k1").action).toBe("exhausted");
    await tick();
    expect(events.filter((e) => e.type === "tokens_exhausted")).toHaveLength(1);
    expect(db.suspended).toHaveLength(0);
  });

  test("token balance counts unflushed, in-flight and flushed use exactly once", async () => {
    const { monitor, db } = setup({ tokenQuota: 10_000, tokenUsed: 100 });
    monitor.check("k1");
    await tick();
    monitor.recordUsage("k1", { inputTokens: 200, outputTokens: 0, cachedTokens: 0 });
    expect(monitor.tokenBalance("k1")).toEqual({ quota: 10_000, used: 300 });
    const flushing = monitor.flush();
    expect(monitor.tokenBalance("k1")?.used).toBe(300);
    await flushing;
    expect(monitor.tokenBalance("k1")?.used).toBe(300);
    db.failAddUsage = true;
    monitor.recordUsage("k1", { inputTokens: 50, outputTokens: 0, cachedTokens: 0 });
    await monitor.flush();
    expect(monitor.tokenBalance("k1")?.used).toBe(350);
    db.failAddUsage = false;
    await monitor.flush();
    expect(monitor.tokenBalance("k1")?.used).toBe(350);
  });

  test("token use across Jakarta midnight still counts against the balance", async () => {
    const { monitor, setNow } = setup({ tokenQuota: 1_000, tokenUsed: 0 });
    setNow(Date.parse("2026-12-16T16:59:00Z"));
    monitor.check("k1");
    await tick();
    monitor.recordUsage("k1", { inputTokens: 600, outputTokens: 0, cachedTokens: 0 });
    setNow(Date.parse("2026-12-16T17:01:00Z"));
    monitor.check("k1");
    await tick();
    monitor.recordUsage("k1", { inputTokens: 500, outputTokens: 0, cachedTokens: 0 });
    await monitor.flush();
    expect(monitor.check("k1").action).toBe("exhausted");
  });
});

describe("shared and resold keys", () => {
  test("three networks inside the window suspend at once as resale", async () => {
    const { monitor, db, events } = setup({ budget: null });
    monitor.check("k1");
    await tick();
    expect(monitor.observe("k1", "203.0.113.5")).toBe(false);
    expect(monitor.observe("k1", "203.0.113.77")).toBe(false); // same /24: same network
    expect(monitor.observe("k1", "198.51.100.9")).toBe(false);
    expect(monitor.observe("k1", "192.0.2.44")).toBe(true);
    await tick();
    expect(db.suspended).toEqual([{ id: "k1", reason: "reseller" }]);
    expect(events[0]).toMatchObject({ type: "suspended", reason: "reseller" });
  });

  test("an exempt owner's key is never suspended automatically", async () => {
    const { monitor, db } = setup({ budget: 10, usedToday: 50, exempt: true });
    monitor.check("k1");
    await tick();
    expect(monitor.check("k1")).toEqual({ action: "throttle", retryAfterMs: expect.any(Number) });
    for (const ip of ["203.0.113.5", "198.51.100.9", "192.0.2.44", "100.64.1.1"]) expect(monitor.observe("k1", ip)).toBe(false);
    for (let i = 0; i < 500; i += 1) monitor.recordReject("k1", "rpm");
    await tick();
    expect(db.suspended).toEqual([]);
  });

  test("traffic from before the last unban does not count again", async () => {
    const setupResult = setup({ budget: null, unbannedAt: Date.parse("2026-12-16T02:30:00Z") });
    const history = async () => [
      { ip: "203.0.113.5", at: Date.parse("2026-12-16T02:00:00Z") },
      { ip: "198.51.100.9", at: Date.parse("2026-12-16T02:10:00Z") },
    ];
    const monitor = new AbuseMonitor({ repo: fakeRepo(setupResult.db), now: setupResult.getNow, history });
    monitor.check("k1");
    await tick();
    await tick();
    expect(monitor.observe("k1", "192.0.2.44")).toBe(false);
  });

  test("history from before a restart still counts", async () => {
    const { db, getNow } = setup({ budget: null });
    const history = async () => [
      { ip: "203.0.113.5", at: getNow() - 60_000 },
      { ip: "198.51.100.9", at: getNow() - 120_000 },
    ];
    const monitor = new AbuseMonitor({ repo: fakeRepo(db), now: getNow, history });
    monitor.check("k1");
    await tick();
    await tick();
    expect(monitor.observe("k1", "192.0.2.44")).toBe(true);
  });
});

describe("stronger anomaly signals", () => {
  test("four client programs from two networks within an hour suspend", async () => {
    const { monitor, db } = setup({ budget: null });
    monitor.check("k1");
    await tick();
    expect(monitor.observe("k1", "203.0.113.5", "claude-cli/1.0.3 (external, cli)")).toBe(false);
    expect(monitor.observe("k1", "203.0.113.5", "Cline/3.2")).toBe(false);
    expect(monitor.observe("k1", "203.0.113.5", "codex_cli_rs/0.40")).toBe(false);
    expect(monitor.observe("k1", "203.0.113.5", "curl/8.5")).toBe(false); // one network: one person with four tools
    expect(monitor.observe("k1", "198.51.100.9", "python-requests/2.31")).toBe(true);
    await tick();
    expect(db.suspended).toEqual([{ id: "k1", reason: "reseller" }]);
  });

  test("a second trial on the same IP from another Telegram account is suspended", async () => {
    const { monitor, db } = setup({ budget: null, isTrial: true, ownerTelegramId: 1 });
    db.state.set("k2", { budget: null, suspended: false, graceDay: null, usedToday: 0, tokenQuota: null, tokenUsed: 0, isTrial: true, ownerTelegramId: 2 });
    monitor.check("k1");
    monitor.check("k2");
    await tick();
    expect(monitor.observe("k1", "203.0.113.5")).toBe(false);
    expect(monitor.observe("k2", "203.0.113.5")).toBe(true);
    await tick();
    expect(db.suspended).toEqual([{ id: "k2", reason: "trial_abuse" }]);
  });

  test("the same owner's trial and a paid key never count as trial abuse", async () => {
    const { monitor, db } = setup({ budget: null, isTrial: true, ownerTelegramId: 1 });
    db.state.set("k2", { budget: null, suspended: false, graceDay: null, usedToday: 0, tokenQuota: null, tokenUsed: 0, isTrial: true, ownerTelegramId: 1 });
    monitor.check("k1");
    monitor.check("k2");
    await tick();
    expect(monitor.observe("k1", "203.0.113.5")).toBe(false);
    expect(monitor.observe("k2", "203.0.113.5")).toBe(false);
  });

  test("an unban grants no free day: new hammering suspends again", async () => {
    const today = "2026-12-16";
    const { monitor, db } = setup({ budget: null, graceDay: today }, { abuse_hammer_rejects: "10" });
    monitor.check("k1");
    await tick();
    await (monitor as unknown as { reloadPolicy(): Promise<void> }).reloadPolicy();
    for (let i = 0; i < 10; i += 1) monitor.recordReject("k1", "rpm");
    await tick();
    expect(db.suspended).toEqual([{ id: "k1", reason: "hammering" }]);
  });
});
