import { describe, expect, test } from "bun:test";

import { ContextLimitStore, contextExceededMessage, fitsContext, parseContextLimit } from "./context-limits.js";

function memoryStore(): ContextLimitStore {
  const pool = async () => [] as Array<Record<string, unknown>>;
  return new ContextLimitStore(pool as never);
}

describe("context limits", () => {
  test("parses edits, with an empty model as the provider default", () => {
    expect(parseContextLimit({ provider: "SubQ", model: "", contextTokens: "200000", maxOutputTokens: 32000 })).toEqual({ provider: "SubQ", modelId: "*", contextTokens: 200000, maxOutputTokens: 32000 });
    expect(parseContextLimit({ provider: "SubQ", model: "m", contextTokens: 0, maxOutputTokens: "" })).toEqual({ provider: "SubQ", modelId: "m", contextTokens: null, maxOutputTokens: null });
    expect(typeof parseContextLimit({ provider: "", contextTokens: 1 })).toBe("string");
    expect(typeof parseContextLimit({ provider: "p", contextTokens: 1.5 })).toBe("string");
    expect(typeof parseContextLimit({ provider: "p", contextTokens: 1000, maxOutputTokens: 1000 })).toBe("string");
  });

  test("a model's own value wins, each field falls back to the provider default", async () => {
    const store = memoryStore();
    await store.save({ provider: "p", modelId: "*", contextTokens: 128000, maxOutputTokens: 8000 });
    await store.save({ provider: "p", modelId: "big", contextTokens: 1000000, maxOutputTokens: null });
    expect(store.get("p", "big")).toEqual({ contextTokens: 1000000, maxOutputTokens: 8000 });
    expect(store.get("p", "other")).toEqual({ contextTokens: 128000, maxOutputTokens: 8000 });
    expect(store.get("q", "big")).toEqual({ contextTokens: null, maxOutputTokens: null });
    await store.save({ provider: "p", modelId: "big", contextTokens: null, maxOutputTokens: null });
    expect(store.get("p", "big").contextTokens).toBe(128000);
  });

  test("a request fits when prompt plus capped output stays inside the context", () => {
    expect(fitsContext({ contextTokens: null, maxOutputTokens: null }, 10_000_000, 0)).toBe(true);
    expect(fitsContext({ contextTokens: 100_000, maxOutputTokens: null }, 90_000, 10_000)).toBe(true);
    expect(fitsContext({ contextTokens: 100_000, maxOutputTokens: null }, 90_000, 10_001)).toBe(false);
    // Asking for more output than the model can write only counts up to its cap.
    expect(fitsContext({ contextTokens: 100_000, maxOutputTokens: 8_000 }, 90_000, 64_000)).toBe(true);
    expect(contextExceededMessage("m", 100_000, 120_000, 0)).toContain("maximum context length is 100,000 tokens");
  });
});
