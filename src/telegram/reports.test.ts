import { describe, expect, test } from "bun:test";
import { dailyReportDue, dailyReportText, jakartaClock, providerFailureAlerts, timeLeft } from "./reports.js";

describe("jakartaClock", () => {
  test("shifts to UTC+7 across midnight", () => {
    expect(jakartaClock(new Date("2026-11-03T18:30:00Z"))).toEqual({ date: "2026-11-04", hour: 1 });
    expect(jakartaClock(new Date("2026-11-04T00:00:00Z"))).toEqual({ date: "2026-11-04", hour: 7 });
  });
});

describe("dailyReportDue", () => {
  const morning = new Date("2026-11-04T00:10:00Z"); // 07:10 WIB
  test("sends once a day after 07:00 WIB", () => {
    expect(dailyReportDue(morning, null, null)).toBe(true);
    expect(dailyReportDue(morning, "on", "2026-11-03")).toBe(true);
    expect(dailyReportDue(morning, null, "2026-11-04")).toBe(false);
  });
  test("waits before the hour and stays quiet when off", () => {
    expect(dailyReportDue(new Date("2026-11-03T23:00:00Z"), null, null)).toBe(false);
    expect(dailyReportDue(morning, "off", null)).toBe(false);
  });
});

describe("dailyReportText", () => {
  const base = { date: "2026-11-04", revenueYesterday: 80000, ordersYesterday: 2, revenue7d: 300000, requests: 1000, errors: 50, avgDurationMs: 1234.4, topModels: [{ name: "kimi-k3", requests: 400 }], activeKeys: 12, expiringSoon: 0, pendingReview: 0, newUsers7d: 3 };
  test("shows revenue, success rate and top model", () => {
    const text = dailyReportText(base);
    expect(text).toContain("2 pesanan");
    expect(text).toContain("95%");
    expect(text).toContain("<code>kimi-k3</code>");
    expect(text).not.toContain("Perlu tindakan");
  });
  test("lists what needs attention and escapes names", () => {
    const text = dailyReportText({ ...base, pendingReview: 1, expiringSoon: 4, topModels: [{ name: "<x>", requests: 1 }] });
    expect(text).toContain("Perlu tindakan");
    expect(text).toContain("<b>4</b> key habis");
    expect(text).toContain("&lt;x&gt;");
  });
});

describe("providerFailureAlerts", () => {
  test("flags busy providers failing most requests, worst first", () => {
    const lines = providerFailureAlerts([
      { name: "ok", requests: 50, errors: 5 },
      { name: "quiet", requests: 3, errors: 3 },
      { name: "step", requests: 20, errors: 15 },
      { name: "dead", requests: 10, errors: 10 },
    ]);
    expect(lines).toHaveLength(2);
    expect(lines[0]).toContain("dead");
    expect(lines[1]).toContain("15/20");
  });
});

describe("timeLeft", () => {
  const now = Date.parse("2026-11-04T00:00:00Z");
  test("reads days and hours", () => {
    expect(timeLeft("2026-11-06T05:00:00Z", now)).toBe("2 hari 5 jam");
    expect(timeLeft("2026-11-05T00:00:00Z", now)).toBe("1 hari");
    expect(timeLeft("2026-11-04T07:30:00Z", now)).toBe("7 jam");
    expect(timeLeft("2026-11-04T00:20:00Z", now)).toBe("kurang dari 1 jam");
  });
});
