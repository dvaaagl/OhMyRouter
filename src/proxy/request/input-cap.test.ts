import { describe, expect, test } from "bun:test";
import { inputTokenCapRejection } from "./execute.js";
import { DEFAULT_TRIAL, trialError } from "../../telegram/growth.js";
import { modelsOrNull } from "../../telegram/store.js";

describe("per-request input cap", () => {
  test("no cap, or a request within it, passes", () => {
    expect(inputTokenCapRejection(null, 500_000)).toBeNull();
    expect(inputTokenCapRejection(32_000, 32_000)).toBeNull();
  });

  test("a request above the cap is refused with 413 and both numbers", () => {
    const failure = inputTokenCapRejection(32_000, 117_461);
    expect(failure?.statusCode).toBe(413);
    expect(failure?.kind).toBe("invalid_request");
    expect(failure?.retryable).toBe(false);
    expect(failure?.safeMessage).toContain("32,000");
    expect(failure?.safeMessage).toContain("117,461");
  });
});

describe("trial request limits", () => {
  test("defaults mean no cap and every model", () => {
    expect(trialError(DEFAULT_TRIAL)).toBeNull();
    expect(DEFAULT_TRIAL.maxInputTokens).toBe(0);
    expect(DEFAULT_TRIAL.models).toEqual([]);
  });

  test("bad caps and model lists are refused", () => {
    expect(trialError({ ...DEFAULT_TRIAL, maxInputTokens: -1 })).not.toBeNull();
    expect(trialError({ ...DEFAULT_TRIAL, models: [""] })).not.toBeNull();
    expect(trialError({ ...DEFAULT_TRIAL, maxInputTokens: 64_000, models: ["subq-savant-latest"] })).toBeNull();
  });
});

describe("stored model lists", () => {
  test("empty or malformed lists mean every model", () => {
    expect(modelsOrNull(null)).toBeNull();
    expect(modelsOrNull([])).toBeNull();
    expect(modelsOrNull("not json")).toBeNull();
    expect(modelsOrNull(["a", " ", 3, "b "])).toEqual(["a", "b"]);
    expect(modelsOrNull('["x"]')).toEqual(["x"]);
  });
});
