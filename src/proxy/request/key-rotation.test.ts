import { describe, expect, test } from "bun:test";

import { ApiKeyAdmission } from "../../runtime/key.js";
import { CredentialSelector } from "../routing/account.js";
import { createRoutePlan } from "../routing/plan.js";
import { parseStoredRouting, ProviderRoutingStore } from "../routing/provider-routing.js";
import { NetworkSelector } from "../transport/network.js";
import { createInternalFailure } from "../errors.js";
import { executeProxyRequest } from "./execute.js";

const model = {
  id: "m",
  displayName: "M",
  capabilities: { surfaces: ["openai-chat"], streaming: true, reasoning: false, toolCalls: false, images: false, pdf: false, video: false, explicitCache: false },
};

const account = (accountId: string) => ({ id: accountId, accountId, providerId: "stub", credentialKind: "api_key", healthy: true, health: null, enabled: true, quotaAvailable: true, priority: 100 });

const failure = (statusCode: number, kind: string, retryable: boolean) => createInternalFailure({ kind, safeMessage: kind, statusCode, retryable, routeScope: "account" } as never);

async function send(keys: readonly string[], behavior: (secret: string) => unknown, maxAttempts = 2): Promise<{ status: number; used: string[]; code: unknown }> {
  const used: string[] = [];
  const adapter = {
    metadata: { id: "stub", displayName: "Stub", protocol: "openai", credentialKind: "api_key" },
    capabilities: model.capabilities,
    models: { list: [model], get: () => model },
    resolveTarget: () => ({ providerId: "stub", modelId: model.id, surface: "openai-chat" as const }),
    call: async (input: { credential: { secret?: string } | string }) => {
      const secret = typeof input.credential === "string" ? input.credential : String(input.credential.secret);
      used.push(secret);
      const outcome = behavior(secret);
      if (outcome !== null) throw outcome;
      return { mode: "non_stream" as const, body: { id: "r", choices: [{ message: { content: "hi" } }] }, usage: { promptTokens: 1, completionTokens: 1 } };
    },
    mapError: (error: unknown) => error as never,
  };
  const candidates = keys.map((key, index) => ({ id: `stub/m::${key}::direct`, providerId: "stub", modelId: model.id, accountId: key, proxyId: null, priority: index, target: { providerId: "stub", modelId: model.id, surface: "openai-chat" } }));
  const response = await executeProxyRequest(
    {
      request: { requestId: "r", endpoint: "/v1/chat/completions", surface: "openai-chat", headers: new Headers(), body: { model: model.id, messages: [{ role: "user", content: "hello" }] }, signal: new AbortController().signal, clientIp: null },
      authorization: { apiKeyId: "k", trustedIdentity: null },
    } as never,
    {
      requestLimits: { maxBodyBytes: 1_048_576, connectTimeoutMs: 30_000, firstByteTimeoutMs: 60_000, idleTimeoutMs: 60_000, totalTimeoutMs: 600_000 },
      maxAttempts,
      admission: new ApiKeyAdmission({ consumeOneTimeTokens: () => {} }),
      providers: { get: () => adapter },
      accounts: new CredentialSelector({ getCredential: async (id: string) => id }),
      network: new NetworkSelector(),
      resolveRoutes: async () => ({ candidates, diagnostics: [], snapshotRevision: 1, requestedModel: model.id, mappedModel: model.id, sourceSurface: "openai-chat" }),
      accountCandidates: async () => keys.map(account),
      telemetry: { start() { return { recordFirstByte() {}, recordFirstToken() {}, async finish() {} }; } },
    } as never,
  );
  return { status: response.status, used, code: (response as unknown as { body?: { value?: { error?: { code?: unknown } } } }).body?.value?.error?.code };
}

describe("failover through keys", () => {
  test("an empty key moves to the next, in order, past the old two-attempt limit", async () => {
    const result = await send(["key1", "key2", "key3", "key4"], (secret) => (secret === "key4" ? null : failure(402, "quota_exceeded", true)));
    expect(result.status).toBe(200);
    expect(result.used).toEqual(["key1", "key2", "key3", "key4"]);
  });

  test("a rejected API key moves to the next key", async () => {
    const result = await send(["key1", "key2"], (secret) => (secret === "key1" ? failure(401, "authentication_failed", false) : null));
    expect(result.status).toBe(200);
    expect(result.used).toEqual(["key1", "key2"]);
  });

  test("when every key is empty the client gets a retryable 503, once per key", async () => {
    const result = await send(["key1", "key2", "key3"], () => failure(402, "quota_exceeded", true));
    // Upstream credit is the seller's problem: the buyer is told to retry, not that their own quota is gone.
    expect(result.status).toBe(503);
    expect(new Set(result.used)).toEqual(new Set(["key1", "key2", "key3"]));
  });

  test("a bad request stops immediately instead of burning every key", async () => {
    const result = await send(["key1", "key2", "key3"], () => createInternalFailure({ kind: "invalid_request", safeMessage: "bad", statusCode: 400, retryable: false, routeScope: null } as never));
    expect(result.status).toBe(400);
    expect(result.used).toEqual(["key1"]);
  });

  test("a provider outage keeps the short retry budget", async () => {
    const result = await send(["key1", "key2", "key3", "key4"], () => createInternalFailure({ kind: "provider_unavailable", safeMessage: "down", statusCode: 503, retryable: true, routeScope: "provider" } as never));
    expect(result.status).toBeGreaterThanOrEqual(500);
    expect(result.used.length).toBeLessThanOrEqual(2);
  });
});

describe("provider routing store", () => {
  const storeWith = (routing: unknown) => {
    const writes: string[] = [];
    const pool = (async (strings: TemplateStringsArray, ...values: unknown[]) => {
      if (strings.join("").includes("UPDATE settings")) writes.push(String(values[0]));
      return [{ settings_json: { routing } }];
    }) as never;
    return { store: new ProviderRoutingStore(pool), writes };
  };

  test("round-robin moves the starting key each request and wraps around", async () => {
    const { store } = storeWith(undefined);
    await store.load();
    const keys = ["a", "b", "c"];
    expect(store.orderAccounts("p", keys)).toEqual(["a", "b", "c"]);
    expect(store.orderAccounts("p", keys)).toEqual(["b", "c", "a"]);
    expect(store.orderAccounts("p", keys)).toEqual(["c", "a", "b"]);
    expect(store.orderAccounts("p", keys)).toEqual(["a", "b", "c"]);
  });

  test("off keeps key order, and a provider can still opt in", async () => {
    const { store } = storeWith({ roundRobinAll: false, providers: { rr: { strategy: "round-robin" } } });
    await store.load();
    const keys = ["a", "b"];
    expect(store.orderAccounts("p", keys)).toEqual(["a", "b"]);
    expect(store.orderAccounts("p", keys)).toEqual(["a", "b"]);
    store.orderAccounts("rr", keys);
    expect(store.orderAccounts("rr", keys)).toEqual(["b", "a"]);
  });

  test("the toggle applies to new providers and is saved", async () => {
    const { store, writes } = storeWith({ roundRobinAll: false });
    await store.load();
    expect(store.get("new").strategy).toBe("priority");
    await store.setRoundRobinAll(true);
    expect(store.get("new").strategy).toBe("round-robin");
    expect(JSON.parse(writes[0] as string).roundRobinAll).toBe(true);
  });

  test("drops malformed stored values", () => {
    expect(parseStoredRouting({ providers: { p: { strategy: "x", stickyLimit: 0, sticky: "yes" } } })).toEqual({ roundRobinAll: true, stickyAll: false, providers: { p: {} } });
  });
});

describe("sticky round-robin", () => {
  const storeWith = (routing: unknown) => {
    const writes: string[] = [];
    const pool = (async (strings: TemplateStringsArray, ...values: unknown[]) => {
      if (strings.join("").includes("UPDATE settings")) writes.push(String(values[0]));
      return [{ settings_json: { routing } }];
    }) as never;
    return { store: new ProviderRoutingStore(pool), writes };
  };
  const keys = (...ids: string[]) => ids.map((accountId) => ({ accountId }));
  const order = (store: ProviderRoutingStore, ...ids: string[]) => store.orderAccounts("p", keys(...ids)).map((key) => key.accountId);

  test("stays on one key until it is used up, then stays on the next one", async () => {
    const { store } = storeWith({ stickyAll: true });
    await store.load();
    expect(order(store, "a", "b", "c")).toEqual(["a", "b", "c"]);
    expect(order(store, "a", "b", "c")).toEqual(["a", "b", "c"]);
    // a is rate limited or cooling down, so it is not offered: b takes over.
    expect(order(store, "b", "c")).toEqual(["b", "c"]);
    // a is back, but b keeps the traffic until b runs out too.
    expect(order(store, "a", "b", "c")).toEqual(["b", "c", "a"]);
    expect(order(store, "a", "c")).toEqual(["c", "a"]);
    expect(order(store, "a", "b", "c")).toEqual(["c", "a", "b"]);
    // After the last key it wraps around to the first.
    expect(order(store, "a", "b")).toEqual(["a", "b"]);
    expect(store.stickyKeys()).toEqual({ p: "a" });
  });

  test("the global mode switch saves, and sticky reports plain key order to callers", async () => {
    const { store, writes } = storeWith({ roundRobinAll: true });
    await store.load();
    expect(store.mode).toBe("round-robin");
    await store.setMode("sticky");
    expect(store.mode).toBe("sticky");
    expect(store.get("any")).toMatchObject({ sticky: true, strategy: "priority" });
    expect(JSON.parse(writes.at(-1) as string)).toMatchObject({ stickyAll: true, roundRobinAll: false });
    await store.setRoundRobinAll(true);
    expect(store.mode).toBe("round-robin");
    expect(store.get("any").sticky).toBe(false);
    await store.setMode("priority");
    expect(store.get("any")).toMatchObject({ sticky: false, strategy: "priority" });
  });

  test("one provider can opt in when the global mode is priority", async () => {
    const { store } = storeWith({ roundRobinAll: false, providers: { p: { sticky: true } } });
    await store.load();
    expect(store.get("p").sticky).toBe(true);
    expect(store.get("other").sticky).toBe(false);
    expect(order(store, "a", "b")).toEqual(["a", "b"]);
    expect(order(store, "b")).toEqual(["b"]);
    expect(order(store, "a", "b")).toEqual(["b", "a"]);
  });

  test("a stored sticky flag beats a stored round-robin flag", () => {
    expect(parseStoredRouting({ roundRobinAll: true, stickyAll: true })).toMatchObject({ roundRobinAll: false, stickyAll: true });
  });

  test("route plans put the sticky key first and keep the others as failover", async () => {
    const { store } = storeWith({ stickyAll: true });
    await store.load();
    const plan = (healthy: readonly string[]) => createRoutePlan({
      requestedModel: "stub/m",
      affinityKey: { namespace: "api_key", value: "customer" },
      orderAccounts: (provider, list) => store.orderAccounts(provider, list),
      snapshot: { revision: 1, createdAt: "", aliases: new Map(), combos: new Map(), providerPrefixes: new Map([["stub", "stub"]]), proxies: [], accounts: ["key1", "key2", "key3"].map((accountId) => ({ ...account(accountId), healthy: healthy.includes(accountId) })), models: [{ providerId: "stub", modelId: "m", enabled: true, displayName: "M", caps: model.capabilities, contextWindowTokens: null, protocol: "openai", credentialKinds: ["api_key"] }] },
    } as never).candidates.map((candidate) => candidate.accountId);
    expect(plan(["key1", "key2", "key3"])).toEqual(["key1", "key2", "key3"]);
    expect(plan(["key2", "key3"])).toEqual(["key2", "key3"]);
    expect(plan(["key1", "key2", "key3"])).toEqual(["key2", "key3", "key1"]);
  });
});

describe("route plan ordering", () => {
  test("uses key order instead of per-customer hashing", () => {
    const accounts = ["z-key1", "a-key2", "m-key3"].map((accountId) => ({ ...account(accountId), providerId: "stub" }));
    const plan = createRoutePlan({
      requestedModel: "stub/m",
      affinityKey: { namespace: "api_key", value: "customer" },
      orderAccounts: (_provider, list) => list,
      snapshot: { revision: 1, createdAt: "", aliases: new Map(), combos: new Map(), providerPrefixes: new Map([["stub", "stub"]]), proxies: [], accounts, models: [{ providerId: "stub", modelId: "m", enabled: true, displayName: "M", caps: model.capabilities, contextWindowTokens: null, protocol: "openai", credentialKinds: ["api_key"] }] },
    } as never);
    expect(plan.candidates.map((candidate) => candidate.accountId)).toEqual(["z-key1", "a-key2", "m-key3"]);
  });
});
