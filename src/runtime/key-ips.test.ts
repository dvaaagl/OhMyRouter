import { describe, expect, test } from "bun:test";
import { KeyIpTracker, SELF_UNBIND_DAILY } from "./key-ips.js";

describe("KeyIpTracker self-unbind", () => {
  test("lists active IPs newest first and frees one slot", () => {
    const tracker = new KeyIpTracker();
    expect(tracker.admit("k", "1.1.1.1", 2, 1_000)).toBe(true);
    expect(tracker.admit("k", "2.2.2.2", 2, 2_000)).toBe(true);
    expect(tracker.admit("k", "3.3.3.3", 2, 3_000)).toBe(false);
    expect(tracker.entries("k", 3_000).map((entry) => entry.ip)).toEqual(["2.2.2.2", "1.1.1.1"]);
    const result = tracker.selfUnbind("k", "1.1.1.1", 3_000);
    expect(result).toEqual({ ok: true, removed: 1, left: SELF_UNBIND_DAILY - 1 });
    expect(tracker.admit("k", "3.3.3.3", 2, 4_000)).toBe(true);
  });

  test("unbinds every IP at once and counts once", () => {
    const tracker = new KeyIpTracker();
    tracker.admit("k", "1.1.1.1", null, 1_000);
    tracker.admit("k", "2.2.2.2", null, 1_000);
    expect(tracker.selfUnbind("k", null, 2_000)).toEqual({ ok: true, removed: 2, left: SELF_UNBIND_DAILY - 1 });
    expect(tracker.entries("k", 2_000)).toEqual([]);
  });

  test("refuses an IP that holds no slot without spending an unbind", () => {
    const tracker = new KeyIpTracker();
    tracker.admit("k", "1.1.1.1", null, 1_000);
    expect(tracker.selfUnbind("k", "9.9.9.9", 2_000)).toEqual({ ok: false, reason: "not_active", left: SELF_UNBIND_DAILY });
  });

  test("caps unbinds per 24 hours, then allows again", () => {
    const tracker = new KeyIpTracker();
    for (let index = 0; index < SELF_UNBIND_DAILY; index += 1) {
      tracker.admit("k", "1.1.1.1", null, 1_000 + index);
      expect(tracker.selfUnbind("k", "1.1.1.1", 1_000 + index).ok).toBe(true);
    }
    tracker.admit("k", "1.1.1.1", null, 10_000);
    expect(tracker.selfUnbind("k", "1.1.1.1", 10_000)).toEqual({ ok: false, reason: "limit_reached", left: 0 });
    const nextDay = 1_000 + 24 * 60 * 60 * 1000 + SELF_UNBIND_DAILY;
    tracker.admit("k", "1.1.1.1", null, nextDay);
    expect(tracker.selfUnbind("k", "1.1.1.1", nextDay).ok).toBe(true);
  });
});
