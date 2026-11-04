import { describe, expect, test } from "bun:test";
import { describeRoutingState, parseClearCooldown } from "./routing.js";

describe("describeRoutingState", () => {
  test("names keys, keeps unknown ones, and puts open circuits first", () => {
    const view = describeRoutingState({
      circuits: [
        { providerId: "calm", open: false, openUntil: null, attempts: 4, failures: 0 },
        { providerId: "idle", open: false, openUntil: null, attempts: 0, failures: 0 },
        { providerId: "bad", open: true, openUntil: "2026-11-04T10:01:00.000Z", attempts: 9, failures: 8 },
      ],
      cooldowns: [
        { accountId: "a1", modelId: null, until: "2026-11-04T10:05:00.000Z", strikes: 2, failures: 1 },
        { accountId: "gone", modelId: "m", until: "2026-11-04T10:06:00.000Z", strikes: 1, failures: null },
      ],
      generatedAt: "2026-11-04T10:00:00.000Z",
    }, new Map([["a1", { name: "step-1", provider: "step" }]]));
    expect(view.circuits.map((circuit) => circuit.providerId)).toEqual(["bad", "calm"]);
    expect(view.cooldowns[0]).toEqual({ accountId: "a1", accountName: "step-1", provider: "step", modelId: null, until: "2026-11-04T10:05:00.000Z", strikes: 2 });
    expect(view.cooldowns[1]?.accountName).toBeNull();
  });
});

describe("parseClearCooldown", () => {
  test("accepts a key alone or a key and model", () => {
    expect(parseClearCooldown({ accountId: " a1 " })).toEqual({ accountId: "a1", modelId: null });
    expect(parseClearCooldown({ accountId: "a1", modelId: "org/m" })).toEqual({ accountId: "a1", modelId: "org/m" });
  });

  test("rejects a missing key or a bad model", () => {
    expect(parseClearCooldown({})).toBeNull();
    expect(parseClearCooldown({ accountId: "a1", modelId: 5 })).toBeNull();
    expect(parseClearCooldown("a1")).toBeNull();
  });
});
