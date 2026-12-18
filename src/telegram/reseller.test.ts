import { describe, expect, test } from "bun:test";

import type { BotDeps, Target } from "./context.js";
import { handleResellerCallback, handleSubKeyName } from "./reseller.js";
import type { BotUser, OwnedKey } from "./store.js";

const DAY = 86_400_000;

function key(overrides: Partial<OwnedKey>): OwnedKey {
  return {
    apiKeyId: "tg-PARENT",
    telegramId: 7,
    packageName: "Pro Seller",
    label: null,
    keyPrefix: "omp-pare",
    active: true,
    maxConcurrent: 5,
    expiresAt: new Date(Date.now() + 10 * DAY).toISOString(),
    expiredAt: null,
    lastUsedAt: null,
    suspended: false,
    suspendReason: null,
    suspendDetail: null,
    selfUnbanCount: 0,
    fairUseDailyTokens: null,
    tokenQuota: null,
    tokenUsed: 0,
    isTrial: false,
    resellerSlots: 2,
    parentApiKeyId: null,
    followsParent: false,
    ...overrides,
  };
}

function user(state: string | null = null, stateData: Record<string, unknown> = {}): BotUser {
  return { telegramId: 7, username: "seller", firstName: "Seller", isBanned: false, isBlocked: false, state, stateData, createdAt: "2026-12-01T00:00:00.000Z", isNew: false, language: "id" } as BotUser;
}

function harness(parent: OwnedKey, subs: OwnedKey[] = []) {
  const calls: Array<{ method: string; body: string }> = [];
  const created: string[] = [];
  const states: Array<{ state: string | null; data: unknown }> = [];
  const keys = new Map<string, OwnedKey>([[parent.apiKeyId, parent], ...subs.map((sub): [string, OwnedKey] => [sub.apiKeyId, sub])]);
  const minted: Array<{ days: number | null; label: string }> = [];
  const deps = {
    client: { call: async (method: string, body: unknown) => { calls.push({ method, body: JSON.stringify(body) }); return { message_id: 1 }; } },
    config: { publicOrigin: "https://router.example", adminIds: [] },
    telemetry: { getApiKeyTotals: async () => null },
    apiKeys: {
      create: async (body: { id: string }) => { created.push(body.id); return { ok: true }; },
      revoke: async () => undefined,
      credential: async () => null,
    },
    store: {
      getKey: async (id: string) => keys.get(id) ?? null,
      keysOf: async () => [parent],
      subKeysOf: async () => subs,
      setState: async (_id: number, state: string | null, data: unknown = {}) => { states.push({ state, data }); },
      createSubKey: async (input: { apiKeyId: string; days: number | null; label: string }) => {
        minted.push({ days: input.days, label: input.label });
        keys.set(input.apiKeyId, key({ apiKeyId: input.apiKeyId, parentApiKeyId: parent.apiKeyId, label: input.label, followsParent: input.days === null, resellerSlots: null }));
        return "ok" as const;
      },
      extendSubKey: async () => true,
    },
  } as unknown as BotDeps;
  const target: Target = { chatId: 7, messageId: null };
  const text = (): string => calls.map((call) => call.body).join("\n");
  return { deps, target, calls, created, states, minted, text };
}

const noPlans = (): Promise<void> => Promise.resolve();

describe("reseller sub-keys", () => {
  test("a name moves to the term step, then a sub-key follows the plan", async () => {
    const parent = key({});
    const h = harness(parent);
    await handleSubKeyName(h.deps, user("sub_name", { parentId: parent.apiKeyId }), 7, "Budi");
    expect(h.states.at(-1)).toEqual({ state: "sub_term", data: { parentId: parent.apiKeyId, label: "Budi" } });
    expect(h.text()).toContain(`rs:mk:${parent.apiKeyId}:p`);
    await handleResellerCallback(h.deps, h.target, user("sub_term", { parentId: parent.apiKeyId, label: "Budi" }), "mk", parent.apiKeyId, "p", noPlans);
    expect(h.created).toHaveLength(1);
    expect(h.minted).toEqual([{ days: null, label: "Budi" }]);
    expect(h.text()).toContain("Sub-key siap");
  });

  test("terms longer than the plan has left are not offered", async () => {
    const parent = key({ expiresAt: new Date(Date.now() + 5 * DAY).toISOString() });
    const h = harness(parent);
    await handleSubKeyName(h.deps, user("sub_name", { parentId: parent.apiKeyId }), 7, "Sari");
    expect(h.text()).toContain(`rs:mk:${parent.apiKeyId}:1`);
    expect(h.text()).not.toContain(`rs:mk:${parent.apiKeyId}:7`);
    // A forged term is refused even when sent directly.
    await handleResellerCallback(h.deps, h.target, user("sub_term", { parentId: parent.apiKeyId, label: "Sari" }), "mk", parent.apiKeyId, "3", noPlans);
    expect(h.created).toHaveLength(0);
  });

  test("a full plan mints nothing", async () => {
    const parent = key({ resellerSlots: 1 });
    const h = harness(parent, [key({ apiKeyId: "rs-1", parentApiKeyId: parent.apiKeyId, resellerSlots: null })]);
    await handleResellerCallback(h.deps, h.target, user("sub_term", { parentId: parent.apiKeyId, label: "Extra" }), "mk", parent.apiKeyId, "p", noPlans);
    expect(h.created).toHaveLength(0);
    expect(h.text()).toContain("penuh");
  });

  test("a sub-key cannot be minted without the name step", async () => {
    const parent = key({});
    const h = harness(parent);
    await handleResellerCallback(h.deps, h.target, user(null), "mk", parent.apiKeyId, "p", noPlans);
    expect(h.created).toHaveLength(0);
  });

  test("another user's reseller key is not shown", async () => {
    const parent = key({ telegramId: 99 });
    const h = harness(parent);
    await handleResellerCallback(h.deps, h.target, user(null), "panel", parent.apiKeyId, undefined, noPlans);
    expect(h.text()).toContain("tidak ditemukan");
    expect(h.text()).not.toContain("omp-pare");
  });

  test("an ended plan offers no new sub-keys", async () => {
    const parent = key({ expiresAt: new Date(Date.now() - DAY).toISOString() });
    const h = harness(parent);
    await handleResellerCallback(h.deps, h.target, user(null), "new", parent.apiKeyId, undefined, noPlans);
    expect(h.states).toHaveLength(0);
  });
});
