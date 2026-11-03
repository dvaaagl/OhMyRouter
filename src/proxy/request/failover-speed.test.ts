import { describe, expect, test } from "bun:test";
import { createInternalFailure } from "../errors.js";
import { ApiKeyAdmission } from "../../runtime/key.js";
import { createAccountManager, deprioritizeCoolingCandidates, recordRouteCooldown } from "../routing/account.js";
import { NetworkSelector } from "../transport/network.js";
import { executeProxyRequest } from "./execute.js";

const capabilities = { surfaces: ["openai-chat"], streaming: true, reasoning: false, toolCalls: false, images: false, pdf: false, video: false, explicitCache: false };
const model = { id: "m", displayName: "m", capabilities };
const success = { mode: "non_stream", body: { choices: [] } };

function adapter(id: string, kind: string, call: (credential: string) => unknown) {
  return {
    metadata: { id, displayName: id, protocol: "openai", credentialKind: kind },
    capabilities,
    models: { list: [model], get: () => model },
    resolveTarget: () => ({ providerId: id, modelId: "m", surface: "openai-chat" }),
    call: async (input: { credential: string }) => call(input.credential),
    mapError: (error: unknown) => error,
  };
}

const candidate = (providerId: string, accountId: string | null) => ({ id: `${providerId}/${accountId}`, providerId, modelId: "m", accountId, proxyId: null, priority: 1, target: { providerId, modelId: "m", surface: "openai-chat" as const } });

function send(adapters: ReadonlyMap<string, unknown>, candidates: readonly unknown[]) {
  return executeProxyRequest(
    {
      request: { requestId: "r", endpoint: "/v1/chat/completions", surface: "openai-chat", headers: new Headers(), body: { model: "m", messages: [{ role: "user", content: "hi" }] }, signal: new AbortController().signal, clientIp: null },
      authorization: { apiKeyId: "k", trustedIdentity: null },
    } as never,
    {
      requestLimits: { maxBodyBytes: 1_048_576, connectTimeoutMs: 1_000, firstByteTimeoutMs: 1_000, idleTimeoutMs: 1_000, totalTimeoutMs: 60_000 },
      admission: new ApiKeyAdmission({ consumeOneTimeTokens: () => {} }),
      providers: { get: (id: string) => adapters.get(id) },
      accounts: {
        select: async (input: { preferredAccountId: string }) => ({ selection: { leaseId: input.preferredAccountId, accountId: input.preferredAccountId, secret: input.preferredAccountId }, account: { credentialKind: "api_key" } }),
        release: async () => {},
      },
      network: new NetworkSelector(),
      resolveRoutes: async () => ({ candidates, diagnostics: [], requestedModel: "m", mappedModel: "m", sourceSurface: "openai-chat" }),
      accountCandidates: async () => [],
    } as never,
  );
}

const rateLimited = (retryInMs: number) => createInternalFailure({ kind: "provider_rate_limited", safeMessage: "slow", statusCode: 429, retryable: true, routeScope: "account", retryAt: new Date(Date.now() + retryInMs).toISOString() });

describe("failover speed", () => {
  test("a rate-limited key moves to a healthy key without waiting for Retry-After", async () => {
    const used: string[] = [];
    const stub = adapter("p", "api_key", (credential) => {
      used.push(credential);
      if (credential === "A") throw rateLimited(3_000);
      return success;
    });
    const startedAt = performance.now();
    const response = await send(new Map([["p", stub]]), [candidate("p", "A"), candidate("p", "B")]);
    expect(response.status).toBe(200);
    expect(used).toEqual(["A", "B"]);
    expect(performance.now() - startedAt).toBeLessThan(1_000);
  });

  test("a lone key still honors Retry-After before repeating", async () => {
    let calls = 0;
    const stub = adapter("p", "api_key", () => {
      calls += 1;
      if (calls === 1) throw rateLimited(300);
      return success;
    });
    const startedAt = performance.now();
    const response = await send(new Map([["p", stub]]), [candidate("p", "A")]);
    expect(response.status).toBe(200);
    expect(calls).toBe(2);
    expect(performance.now() - startedAt).toBeGreaterThanOrEqual(250);
  });

  test("a fallback combo reaches every provider while each one is down", async () => {
    const tried: string[] = [];
    const down = (id: string) => adapter(id, "none", () => {
      tried.push(id);
      if (id === "d") return success;
      throw createInternalFailure({ kind: "provider_unavailable", safeMessage: "down", statusCode: 503, retryable: true, routeScope: null });
    });
    const adapters = new Map(["a", "b", "c", "d"].map((id) => [id, down(id)]));
    const response = await send(adapters, ["a", "b", "c", "d"].map((id) => candidate(id, null)));
    expect(response.status).toBe(200);
    expect(tried).toEqual(["a", "b", "c", "d"]);
  });

  test("an outage on one provider skips its other keys and reaches the next provider", async () => {
    const used: string[] = [];
    const down = adapter("a", "api_key", (credential) => {
      used.push(credential);
      throw createInternalFailure({ kind: "provider_unavailable", safeMessage: "down", statusCode: 503, retryable: true, routeScope: null });
    });
    const healthy = adapter("b", "api_key", (credential) => {
      used.push(credential);
      return success;
    });
    const response = await send(new Map([["a", down], ["b", healthy]]), [candidate("a", "a1"), candidate("a", "a2"), candidate("a", "a3"), candidate("a", "a4"), candidate("b", "b1")]);
    expect(response.status).toBe(200);
    expect(used).toEqual(["a1", "a2", "b1"]);
  });
});

describe("key cooldown", () => {
  const route = (accountId: string | null) => ({ accountId, target: { providerId: "p", modelId: "m", surface: "openai-chat" as const } });

  test("a rate-limited key goes last for that model only", async () => {
    const manager = createAccountManager();
    await recordRouteCooldown(manager, { modelId: "m" }, { kind: "provider_rate_limited", routeScope: "account" }, "a");
    const order = deprioritizeCoolingCandidates([route("a"), route("b"), route("c")], manager).map((item) => item.accountId);
    expect(order).toEqual(["b", "c", "a"]);
    const otherModel = { accountId: "a", target: { providerId: "p", modelId: "other", surface: "openai-chat" as const } };
    expect(deprioritizeCoolingCandidates([otherModel, route("b")], manager)[0]?.accountId).toBe("a");
  });

  test("a lone cooling key stays available as a last resort", async () => {
    const manager = createAccountManager();
    await recordRouteCooldown(manager, { modelId: "m" }, { kind: "quota_exceeded", routeScope: "account" }, "a");
    expect(deprioritizeCoolingCandidates([route("a")], manager).map((item) => item.accountId)).toEqual(["a"]);
  });

  test("the cooldown ends when the key succeeds or the time passes", async () => {
    const manager = createAccountManager();
    await recordRouteCooldown(manager, { modelId: "m" }, { kind: "provider_rate_limited", routeScope: "account" }, "a");
    expect(deprioritizeCoolingCandidates([route("a"), route("b")], manager, Date.now() + 120_000)[0]?.accountId).toBe("a");
    await manager.clearModelLock("a", "m");
    expect(deprioritizeCoolingCandidates([route("a"), route("b")], manager)[0]?.accountId).toBe("a");
  });

  test("auth and provider-wide failures do not lock a key", async () => {
    const manager = createAccountManager();
    await recordRouteCooldown(manager, { modelId: "m" }, { kind: "authentication_failed", routeScope: "account" }, "a");
    await recordRouteCooldown(manager, { modelId: "m" }, { kind: "provider_rate_limited", routeScope: null }, "a");
    expect(deprioritizeCoolingCandidates([route("a"), route("b")], manager)[0]?.accountId).toBe("a");
  });
});
