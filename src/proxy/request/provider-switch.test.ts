import { afterEach, describe, expect, test } from "bun:test";
import { CredentialSelector } from "../routing/account.js";
import { NetworkSelector } from "../transport/network.js";
import { executeProxyRequest } from "./execute.js";
import { ApiKeyAdmission } from "../../runtime/key.js";
import { disabledProviders, isProviderOff, parseProviderSwitch, setDisabledProvidersForTests } from "../routing/provider-switch.js";

const MODEL = {
  id: "switch-model",
  displayName: "Switch Model",
  capabilities: { surfaces: ["openai-chat"], streaming: true, reasoning: false, toolCalls: false, images: false, pdf: false, video: false, explicitCache: false },
};

type CallImpl = () => Promise<unknown>;

/** A stub provider whose upstream call is supplied by the test. */
function stubAdapter(providerId: string, call: CallImpl, calls: string[]) {
  return {
    metadata: { id: providerId, displayName: providerId, protocol: "openai", credentialKind: "api_key" },
    capabilities: MODEL.capabilities,
    models: { list: [MODEL], get: (modelId: string) => (modelId === MODEL.id ? MODEL : null) },
    resolveTarget: () => ({ providerId, modelId: MODEL.id, surface: "openai-chat" as const }),
    call: async () => {
      calls.push(providerId);
      return call();
    },
    mapError: (error: unknown) => error as never,
  };
}

const ok = async () => ({ mode: "non_stream" as const, body: { id: "resp", ok: true }, usage: { promptTokens: 4, completionTokens: 2, totalTokens: 6, source: "provider" as const } });

/** Runs one request through the real executor against the given providers, in plan order. */
function run(providers: ReadonlyArray<{ readonly id: string; readonly call: CallImpl }>, calls: string[]) {
  const adapters = new Map(providers.map((provider) => [provider.id, stubAdapter(provider.id, provider.call, calls)]));
  const plan = {
    candidates: providers.map((provider, index) => ({ id: `candidate-${provider.id}`, providerId: provider.id, modelId: MODEL.id, accountId: `acc-${provider.id}`, proxyId: null, priority: index + 1, target: { providerId: provider.id, modelId: MODEL.id, surface: "openai-chat" as const } })),
    diagnostics: [],
    snapshotRevision: 1,
    requestedModel: MODEL.id,
    mappedModel: MODEL.id,
    sourceSurface: "openai-chat" as const,
  };
  return executeProxyRequest(
    {
      request: { requestId: crypto.randomUUID(), endpoint: "/v1/chat/completions" as const, surface: "openai-chat" as const, headers: new Headers(), body: { model: MODEL.id, messages: [{ role: "user", content: "hello" }] }, signal: new AbortController().signal, clientIp: null },
      authorization: { apiKeyId: "key-1", trustedIdentity: null, apiKey: { id: "key-1", name: "Test", keyPrefix: "sk-test", active: true, rateLimitRpm: null, dailyTokenLimit: null, monthlyTokenLimit: null, oneTimeTokenLimit: null, oneTimeTokensUsed: 0, maxConcurrentRequests: null, providerAllowlist: null, modelAllowlist: null, modelDenylist: null, lastUsedAt: null, createdAt: new Date().toISOString(), revokedAt: null } },
    } as never,
    {
      requestLimits: { maxBodyBytes: 1_048_576, connectTimeoutMs: 30_000, firstByteTimeoutMs: 60_000, idleTimeoutMs: 60_000, totalTimeoutMs: 600_000 },
      admission: new ApiKeyAdmission({ consumeOneTimeTokens: () => {} }),
      providers: { get: (providerId: string) => adapters.get(providerId) as never },
      accounts: new CredentialSelector({ getCredential: async () => "secret" }),
      network: new NetworkSelector(),
      resolveRoutes: async () => plan as never,
      accountCandidates: async (providerId: string) => [{ id: `acc-${providerId}`, accountId: `acc-${providerId}`, providerId, credentialKind: "api_key", healthy: true, health: null, enabled: true, quotaAvailable: true, modelLocks: null, priority: 1 }] as never,
      telemetry: { start() { return { recordFirstByte() {}, recordFirstToken() {}, async finish() {} }; } } as never,
    } as never,
  );
}

function errorType(response: { readonly body: unknown }): string | null {
  const body = response.body as { mode?: string; value?: { error?: { type?: string } } };
  return body.value?.error?.type ?? null;
}

afterEach(() => setDisabledProvidersForTests([]));

describe("provider switch", () => {
  test("a switched-off provider gets no new requests and the client is told why", async () => {
    setDisabledProvidersForTests(["stub"]);
    const calls: string[] = [];
    const response = await run([{ id: "stub", call: ok }], calls);
    expect(response.status).toBe(503);
    expect(errorType(response)).toBe("provider_unavailable");
    expect(calls).toEqual([]);
  });

  test("a request skips the switched-off provider and uses the next one in its plan", async () => {
    setDisabledProvidersForTests(["first"]);
    const calls: string[] = [];
    const response = await run([{ id: "first", call: ok }, { id: "second", call: ok }], calls);
    expect(response.status).toBe(200);
    expect(calls).toEqual(["second"]);
  });

  test("switching a provider off does not cut a request that is already upstream", async () => {
    const calls: string[] = [];
    let release: () => void = () => {};
    const upstream = new Promise<void>((resolve) => { release = resolve; });
    let started: () => void = () => {};
    const reachedUpstream = new Promise<void>((resolve) => { started = resolve; });
    const slow: CallImpl = async () => {
      started();
      await upstream;
      return ok();
    };
    const inFlight = run([{ id: "stub", call: slow }], calls);
    await reachedUpstream;
    setDisabledProvidersForTests(["stub"]);
    release();
    const finished = await inFlight;
    expect(finished.status).toBe(200);

    const next = await run([{ id: "stub", call: ok }], calls);
    expect(next.status).toBe(503);
    expect(calls).toEqual(["stub"]);
  });

  test("turning the provider back on lets requests through again", async () => {
    setDisabledProvidersForTests(["stub"]);
    setDisabledProvidersForTests([]);
    const calls: string[] = [];
    const response = await run([{ id: "stub", call: ok }], calls);
    expect(response.status).toBe(200);
    expect(isProviderOff("stub")).toBe(false);
  });

  test("stored state is cleaned: bad ids dropped, duplicates merged, sorted", () => {
    expect(parseProviderSwitch({ disabled: ["zai", "agness", "agness", "", "bad id", 7, "../x"] })).toEqual({ disabled: ["agness", "zai"] });
    expect(parseProviderSwitch("garbage")).toEqual({ disabled: [] });
    expect(parseProviderSwitch({ disabled: "agness" })).toEqual({ disabled: [] });
    setDisabledProvidersForTests(["b", "a"]);
    expect(disabledProviders()).toEqual(["a", "b"]);
  });
});
