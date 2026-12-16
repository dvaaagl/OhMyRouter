import { describe, expect, test } from "bun:test";

import { ApiKeyAdmission } from "./key.js";

type Key = Parameters<ApiKeyAdmission["acquire"]>[0];

const keyOf = (overrides: Partial<Record<string, unknown>> = {}): Key => ({
  id: `k-${crypto.randomUUID()}`,
  maxConcurrentRequests: 2,
  rateLimitRpm: null,
  maxIps: null,
  oneTimeTokenLimit: null,
  oneTimeTokensUsed: 0,
  dailyTokenLimit: null,
  monthlyTokenLimit: null,
  ...overrides,
}) as unknown as Key;

function hooks() {
  const rejects: string[] = [];
  return { rejects, abuse: { check: () => ({ action: "allow" as const }), recordReject: (_id: string, kind: string) => { rejects.push(kind); }, recordUsage: () => {} } };
}

describe("admission queue", () => {
  test("requests over the parallel limit wait their turn, in order, and none is refused", async () => {
    const { rejects, abuse } = hooks();
    const admission = new ApiKeyAdmission({ consumeOneTimeTokens: () => {} }, abuse);
    const key = keyOf();
    let running = 0;
    let peak = 0;
    const order: number[] = [];
    await Promise.all(Array.from({ length: 8 }, async (_, index) => {
      const lease = await admission.acquireQueued(key, 10);
      order.push(index);
      running += 1;
      peak = Math.max(peak, running);
      await Bun.sleep(10);
      running -= 1;
      lease.commit({ inputTokens: 1, outputTokens: 1 });
    }));
    expect(order).toEqual([0, 1, 2, 3, 4, 5, 6, 7]);
    expect(peak).toBe(2);
    expect(rejects).toEqual([]);
  });

  test("a failed request frees its slot too", async () => {
    const admission = new ApiKeyAdmission({ consumeOneTimeTokens: () => {} });
    const key = keyOf({ maxConcurrentRequests: 1 });
    const first = await admission.acquireQueued(key, 1);
    const second = admission.acquireQueued(key, 1);
    setTimeout(() => first.release(), 5);
    await expect(second).resolves.toBeDefined();
  });

  test("the RPM limit waits for the next minute instead of refusing", async () => {
    const { rejects, abuse } = hooks();
    const admission = new ApiKeyAdmission({ consumeOneTimeTokens: () => {} }, abuse);
    const key = keyOf({ rateLimitRpm: 1, maxConcurrentRequests: null });
    admission.acquire(key, 1, Date.now() - 59_950).commit(null);
    const started = Date.now();
    await admission.acquireQueued(key, 1);
    expect(Date.now() - started).toBeGreaterThanOrEqual(30);
    expect(rejects).toEqual([]);
  });

  test("a request still blocked after the wait is refused and counted", async () => {
    const { rejects, abuse } = hooks();
    const admission = new ApiKeyAdmission({ consumeOneTimeTokens: () => {} }, abuse);
    const key = keyOf({ maxConcurrentRequests: 1 });
    await admission.acquireQueued(key, 1);
    await expect(admission.acquireQueued(key, 1, null, undefined, 20)).rejects.toMatchObject({ statusCode: 429, kind: "concurrency_exceeded" });
    expect(rejects).toEqual(["concurrency"]);
  });

  test("a client that leaves stops waiting and is not counted as abuse", async () => {
    const { rejects, abuse } = hooks();
    const admission = new ApiKeyAdmission({ consumeOneTimeTokens: () => {} }, abuse);
    const key = keyOf({ maxConcurrentRequests: 1 });
    await admission.acquireQueued(key, 1);
    const controller = new AbortController();
    const waiting = admission.acquireQueued(key, 1, null, controller.signal);
    setTimeout(() => controller.abort(), 5);
    await expect(waiting).rejects.toMatchObject({ kind: "concurrency_exceeded" });
    expect(rejects).toEqual([]);
  });

  test("keys do not wait for each other, and other limits still answer at once", async () => {
    const admission = new ApiKeyAdmission({ consumeOneTimeTokens: () => {} });
    const busy = keyOf({ maxConcurrentRequests: 1 });
    await admission.acquireQueued(busy, 1);
    await expect(admission.acquireQueued(keyOf({ maxConcurrentRequests: 1 }), 1)).resolves.toBeDefined();
    const capped = keyOf({ dailyTokenLimit: 5 });
    const started = Date.now();
    await expect(admission.acquireQueued(capped, 100)).rejects.toMatchObject({ statusCode: 429 });
    expect(Date.now() - started).toBeLessThan(50);
  });
});
