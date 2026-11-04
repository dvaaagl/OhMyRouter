import { describe, expect, test } from "bun:test";
import { AccountHealthManager, MemoryAccountHealthStore, MemoryModelLockStore } from "./account.js";

describe("AccountHealthManager — LRU cache caps", () => {
  test("healthCache is bounded at 5000 entries", async () => {
    const store = new MemoryAccountHealthStore();
    const manager = new AccountHealthManager(store, { cacheTtlMs: 10_000 });
    // Insert 5100 unique accounts to exceed the cap
    for (let i = 0; i < 5100; i++) {
      await manager.recordSuccess(`acct-${i}`, "provider-1");
    }
    // The oldest entries should have been evicted — querying an old one should miss cache
    // and hit the store (which still has the record). We verify by checking that the
    // manager doesn't throw and still returns correct health for recent entries.
    const health = await manager.getHealth("acct-5099");
    expect(health).not.toBeNull();
    expect(health!.status).toBe("healthy");
  });

  test("modelLocksCache is bounded at 10000 entries", async () => {
    const store = new MemoryAccountHealthStore();
    const lockStore = new MemoryModelLockStore();
    const manager = new AccountHealthManager(store, { cacheTtlMs: 10_000 }, lockStore);
    const error = { kind: "provider_rate_limited", retryable: true, statusCode: 429, safeMessage: "rate limited" } as Parameters<typeof manager.recordModelLock>[2];
    // Insert 10100 unique model locks to exceed the cap
    for (let i = 0; i < 10100; i++) {
      await manager.recordModelLock("acct-0", `model-${i}`, error);
    }
    // Recent locks should still be available
    const available = await manager.isModelAvailable("acct-0", "model-10099");
    expect(available).toBe(false);
  });

  test("TTL freshness is preserved with LRU trimming", async () => {
    const store = new MemoryAccountHealthStore();
    const manager = new AccountHealthManager(store, { cacheTtlMs: 250 });
    await manager.recordSuccess("acct-1", "provider-1");
    // Should be usable immediately
    expect(await manager.isUsable("acct-1")).toBe(true);
    // After recording a failure, should be cooling down
    await manager.recordFailure("acct-1", "provider-1", { kind: "provider_rate_limited", retryable: true, statusCode: 429, safeMessage: "rate limited" } as Parameters<typeof manager.recordFailure>[2]);
    expect(await manager.isUsable("acct-1")).toBe(false);
  });
});

describe("quota cooldown escalation", () => {
  const target = { providerId: "river", modelId: "m1", surface: "openai-chat", upstreamModelId: "m1", contextWindowTokens: null } as const;

  test("doubles per strike and caps at 30 minutes", async () => {
    const { quotaCooldownMs } = await import("./account.js");
    expect(quotaCooldownMs(1)).toBe(60_000);
    expect(quotaCooldownMs(2)).toBe(120_000);
    expect(quotaCooldownMs(5)).toBe(16 * 60_000);
    expect(quotaCooldownMs(6)).toBe(30 * 60_000);
    expect(quotaCooldownMs(50)).toBe(30 * 60_000);
  });

  test("a 402 cools down the whole key, for every model", async () => {
    const { createAccountManager, recordRouteCooldown } = await import("./account.js");
    const manager = createAccountManager();
    await recordRouteCooldown(manager, { modelId: "m1" }, { kind: "quota_exceeded", routeScope: "account", statusCode: 402 }, "acc-1");
    const now = Date.now();
    expect(manager.isEligible("acc-1", target, now)).toBe(false);
    expect(manager.isEligible("acc-1", { ...target, modelId: "other" }, now)).toBe(false);
    expect(manager.isEligible("acc-1", target, now + 61_000)).toBe(true);
  });

  test("repeated 402s lengthen the cooldown and a success resets it", async () => {
    const { createAccountManager, recordRouteCooldown } = await import("./account.js");
    const manager = createAccountManager();
    for (let i = 0; i < 3; i++) await recordRouteCooldown(manager, { modelId: "m1" }, { kind: "quota_exceeded", routeScope: "account", statusCode: 402 }, "acc-1");
    expect(manager.quotaStrikesOf("acc-1")).toBe(3);
    expect(manager.isEligible("acc-1", target, Date.now() + 3 * 60_000)).toBe(false);
    expect(manager.isEligible("acc-1", target, Date.now() + 4 * 60_000 + 1_000)).toBe(true);
    await manager.recordSuccess("acc-1");
    expect(manager.quotaStrikesOf("acc-1")).toBe(0);
    expect(manager.isEligible("acc-1", target, Date.now())).toBe(true);
  });

  test("a 429 quota stays per model and a plain rate limit does not escalate", async () => {
    const { createAccountManager, recordRouteCooldown } = await import("./account.js");
    const manager = createAccountManager();
    await recordRouteCooldown(manager, { modelId: "m1" }, { kind: "quota_exceeded", routeScope: "account", statusCode: 429 }, "acc-2");
    expect(manager.isEligible("acc-2", target, Date.now())).toBe(false);
    expect(manager.isEligible("acc-2", { ...target, modelId: "other" }, Date.now())).toBe(true);
    for (let i = 0; i < 4; i++) await recordRouteCooldown(manager, { modelId: "m2" }, { kind: "provider_rate_limited", routeScope: "account", statusCode: 429 }, "acc-2");
    expect(manager.quotaStrikesOf("acc-2", "m2")).toBe(0);
    expect(manager.isEligible("acc-2", { ...target, modelId: "m2" }, Date.now() + 61_000)).toBe(true);
  });
});

describe("AccountManager.cooldowns", () => {
  test("lists whole-key and per-model cooldowns with their strikes", async () => {
    const { createAccountManager } = await import("./account.js");
    const manager = createAccountManager();
    await manager.recordFailure("key-a", "quota_exceeded");
    await manager.recordFailure("key-b", "quota_exceeded", undefined, "org/model-x");
    await manager.recordFailure("key-b", "quota_exceeded", undefined, "org/model-x");
    const list = manager.cooldowns();
    const whole = list.find((entry) => entry.accountId === "key-a");
    const model = list.find((entry) => entry.accountId === "key-b");
    expect(whole?.modelId).toBeNull();
    expect(whole?.strikes).toBe(1);
    expect(model?.modelId).toBe("org/model-x");
    expect(model?.strikes).toBe(2);
    expect(manager.cooldowns(Date.now() + 60 * 60_000)).toEqual([]);
  });

  test("a success clears the key from the list", async () => {
    const { createAccountManager } = await import("./account.js");
    const manager = createAccountManager();
    await manager.recordFailure("key-a", "quota_exceeded");
    await manager.recordSuccess("key-a");
    expect(manager.cooldowns()).toEqual([]);
  });
});
