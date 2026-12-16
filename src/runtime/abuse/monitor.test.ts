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
