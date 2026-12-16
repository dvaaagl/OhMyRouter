import { describe, expect, test } from "bun:test";
import { DEFAULT_ABUSE_POLICY, RejectWindow, crossedWarning, decideQuota, decideRejectAbuse, jakartaDay, msUntilJakartaMidnight, parseAbusePolicy, weightedTokens } from "./policy.js";

describe("abuse policy", () => {
  test("Jakarta day turns over at 17:00 UTC, not at UTC midnight", () => {
    expect(jakartaDay(Date.parse("2026-12-16T16:59:59Z"))).toBe("2026-12-16");
    expect(jakartaDay(Date.parse("2026-12-16T17:00:00Z"))).toBe("2026-12-17");
    expect(msUntilJakartaMidnight(Date.parse("2026-12-16T16:00:00Z"))).toBe(60 * 60_000);
  });

  test("cache reads count at their weight; reasoning inside output counts fully", () => {
    // 10k input of which 8k cache reads, 2k output (incl. reasoning).
    expect(weightedTokens({ inputTokens: 10_000, outputTokens: 2_000, cachedTokens: 8_000 }, 0.1)).toBe(2_000 + 800 + 2_000);
    expect(weightedTokens({ inputTokens: 10_000, outputTokens: 2_000, cachedTokens: 8_000 }, 1)).toBe(12_000);
    // Cached can never exceed input, and negatives are clamped.
    expect(weightedTokens({ inputTokens: 100, outputTokens: -5, cachedTokens: 500 }, 0)).toBe(0);
  });

  test("over budget suspends, but only once per grace day", () => {
    const base = { budget: 1_000, used: 1_000, today: "2026-12-16", autoSuspend: true, now: Date.parse("2026-12-16T05:00:00Z") };
    expect(decideQuota({ ...base, graceDay: null })).toEqual({ action: "suspend" });
    const graced = decideQuota({ ...base, graceDay: "2026-12-16" });
    expect(graced.action).toBe("throttle");
    // The grace day is over tomorrow.
    expect(decideQuota({ ...base, today: "2026-12-17", graceDay: "2026-12-16" })).toEqual({ action: "suspend" });
    expect(decideQuota({ ...base, used: 999, graceDay: null })).toEqual({ action: "allow" });
    expect(decideQuota({ ...base, budget: null, graceDay: null })).toEqual({ action: "allow" });
    // Auto-suspend off still enforces the budget with 429.
    expect(decideQuota({ ...base, autoSuspend: false, graceDay: null }).action).toBe("throttle");
  });

  test("warning fires exactly when the line is crossed", () => {
    expect(crossedWarning(700, 800, 1_000, 0.8)).toBe(true);
    expect(crossedWarning(800, 900, 1_000, 0.8)).toBe(false);
    expect(crossedWarning(100, 200, 1_000, 0.8)).toBe(false);
    expect(crossedWarning(0, 5_000, null, 0.8)).toBe(false);
  });

  test("reject window slides and separates sharing from hammering", () => {
    const window = new RejectWindow();
    const policy = { ...DEFAULT_ABUSE_POLICY, hammerRejects: 3, sharingRejects: 2, windowMs: 60_000 };
    const t0 = 1_000_000;
    window.add("concurrency", t0, policy.windowMs);
    window.add("rpm", t0 + 1, policy.windowMs);
    expect(decideRejectAbuse(window, policy, t0 + 2)).toBeNull();
    window.add("concurrency", t0 + 2, policy.windowMs);
    expect(decideRejectAbuse(window, policy, t0 + 3)).toBe("hammering");
    // Old hits fall out of the window.
    expect(decideRejectAbuse(window, policy, t0 + 61_000)).toBeNull();
    window.add("ip_limit", t0 + 61_000, policy.windowMs);
    window.add("ip_limit", t0 + 61_001, policy.windowMs);
    expect(decideRejectAbuse(window, policy, t0 + 61_002)).toBe("key_sharing");
    expect(decideRejectAbuse(window, { ...policy, autoSuspend: false }, t0 + 61_002)).toBeNull();
  });

  test("stored settings are parsed with clamping and defaults", () => {
    const policy = parseAbusePolicy({ abuse_auto_suspend: "off", abuse_cached_weight: "5", abuse_hammer_rejects: "abc", abuse_window_minutes: "0", abuse_self_unban_max: "3" });
    expect(policy.autoSuspend).toBe(false);
    expect(policy.cachedWeight).toBe(1);
    expect(policy.hammerRejects).toBe(DEFAULT_ABUSE_POLICY.hammerRejects);
    expect(policy.windowMs).toBe(60_000);
    expect(policy.selfUnbanMax).toBe(3);
  });
});
