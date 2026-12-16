import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { SqliteTelemetryStore } from "./sqlite/writer.js";

function event(overrides: Record<string, unknown> = {}) {
  return {
    requestId: crypto.randomUUID(),
    endpoint: "/v1/chat/completions",
    surface: "openai-chat",
    providerId: "SubQ",
    model: "subq-savant-latest",
    statusCode: 200,
    clientIp: "127.0.0.1",
    usage: { promptTokens: 10, completionTokens: 5, cachedTokens: 2, totalTokens: 15 },
    startedAt: new Date(Date.now() - 1000).toISOString(),
    finishedAt: new Date().toISOString(),
    ...overrides,
  };
}

const minutesAgo = (minutes: number): string => new Date(Date.now() - minutes * 60_000).toISOString();

describe("telemetry windows", () => {
  let dir: string;
  let store: SqliteTelemetryStore;
  beforeEach(async () => {
    dir = mkdtempSync(join(tmpdir(), "model-health-"));
    store = await SqliteTelemetryStore.create(join(dir, "t.db"));
  });
  afterEach(() => {
    store.close();
    rmSync(dir, { recursive: true, force: true });
  });

  test("an ISO `from` a few minutes ago includes requests made just now", async () => {
    await store.writeBatch([event(), event()]);
    expect((await store.getUsageSummary({ from: minutesAgo(5) })).requests).toBe(2);
    expect((await store.getBreakdown({ from: minutesAgo(5) }, "model")).rows[0]?.requests).toBe(2);
    expect((await store.getUsageSummary({ from: new Date(Date.now() + 60_000).toISOString() })).requests).toBe(0);
    expect((await store.getUsageSummary({ to: minutesAgo(5) })).requests).toBe(0);
  });
});

describe("request samples", () => {
  test("caps each model, filters by key, and measures time", async () => {
    const dir = mkdtempSync(join(tmpdir(), "samples-"));
    const store = await SqliteTelemetryStore.create(join(dir, "t.db"));
    try {
      await store.writeBatch([event({ model: "quiet", apiKeyId: "k1", tfftMs: 300 }), ...Array.from({ length: 5 }, () => event({ model: "busy", apiKeyId: "k2" }))]);
      const all = await store.getRequestSamples({ from: minutesAgo(5), perModel: 2 });
      expect(all.map((row) => row.model).sort()).toEqual(["busy", "busy", "quiet"]);
      const own = await store.getRequestSamples({ from: minutesAgo(5), apiKeyIds: ["k1"] });
      expect(own.length).toBe(1);
      expect(own[0]?.ttftMs).toBe(300);
      expect(own[0]?.durationMs).toBeGreaterThan(900);
      expect(Math.abs(Date.now() - Date.parse(own[0]?.at ?? ""))).toBeLessThan(10_000);
      expect(await store.getRequestSamples({ from: minutesAgo(5), apiKeyIds: [] })).toEqual([]);
    } finally {
      store.close();
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
