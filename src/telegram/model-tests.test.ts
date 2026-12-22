import { expect, test } from "bun:test";

import { statusTable, withTestResults, type ModelStatus } from "./model-status.js";
import { createModelTests } from "./model-tests.js";

const status = (id: string, level: ModelStatus["level"], ok: number, total: number): ModelStatus => ({ id, contextTokens: null, level, ok, total, p50Ms: 40_000, p95Ms: null, ttftMs: null, tokensPerSecond: null, reasoningTokens: 0, lastError: null });

test("a passing live test turns a model green, a failing one red, others keep their traffic level", () => {
  const rows = [status("slow-one", "dead", 3, 8), status("idle", "unknown", 0, 0), status("broken", "good", 9, 9), status("untested", "slow", 7, 9)];
  const tests = new Map([["slow-one", { ok: true, latencyMs: 2_000, at: 0 }], ["idle", { ok: true, latencyMs: 3_000, at: 0 }], ["broken", { ok: false, latencyMs: 30_000, at: 0 }]]);
  const out = withTestResults(rows, tests);
  expect(out.map((row) => [row.id, row.level])).toEqual([["slow-one", "good"], ["idle", "good"], ["untested", "slow"], ["broken", "dead"]]);
  expect(statusTable(out.slice(0, 1), 8)).toBe("slow-one    ✓   2.0s");
  expect(statusTable([out[3] as ModelStatus], 8)).toBe("broken      ✗    30s");
});

test("tests every rebranded model in the background, at most once per max age", async () => {
  let clock = 0;
  const calls: string[] = [];
  const tests = createModelTests({
    targets: () => [{ id: "a", target: "p/m1" }, { id: "b", target: "q/m/2" }, { id: "bad", target: "noslash" }],
    test: async (provider, model) => {
      calls.push(`${provider}|${model}`);
      return provider === "p";
    },
    maxAgeMs: 1_000,
    now: () => clock,
  });
  tests.refresh();
  tests.refresh();
  await new Promise((resolve) => setTimeout(resolve, 0));
  expect(calls.sort()).toEqual(["p|m1", "q|m/2"]);
  expect(tests.results().get("a")?.ok).toBe(true);
  expect(tests.results().get("b")?.ok).toBe(false);
  expect(tests.results().has("bad")).toBe(false);
  tests.refresh();
  expect(calls).toHaveLength(2);
  clock = 2_000;
  tests.refresh();
  await new Promise((resolve) => setTimeout(resolve, 0));
  expect(calls).toHaveLength(4);
});
