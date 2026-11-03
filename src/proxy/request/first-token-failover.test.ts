import { describe, expect, test } from "bun:test";
import { createInternalFailure } from "../errors.js";
import { ApiKeyAdmission } from "../../runtime/key.js";
import { NetworkSelector } from "../transport/network.js";
import { awaitFirstVisibleEvent } from "./attempt.js";
import { executeProxyRequest } from "./execute.js";

const capabilities = { surfaces: ["openai-chat"], streaming: true, reasoning: false, toolCalls: false, images: false, pdf: false, video: false, explicitCache: false };
const model = { id: "m", displayName: "m", capabilities };
const truncated = () => createInternalFailure({ kind: "stream_truncated", safeMessage: "EOF", retryable: true, routeScope: null });

async function collect(events: AsyncIterable<unknown>): Promise<unknown[]> {
  const out: unknown[] = [];
  for await (const event of events) out.push(event);
  return out;
}

function send(streams: Record<string, () => AsyncGenerator<unknown>>, tokens: Array<number | null> = []) {
  const stub = (id: string) => ({
    metadata: { id, displayName: id, protocol: "openai", credentialKind: "none" },
    capabilities,
    models: { list: [model], get: () => model },
    resolveTarget: () => ({ providerId: id, modelId: "m", surface: "openai-chat" }),
    call: async () => ({ mode: "stream", events: (streams[id] as () => AsyncGenerator<unknown>)() }),
    mapError: (error: unknown) => error,
  });
  const candidates = Object.keys(streams).map((id) => ({ id, providerId: id, modelId: "m", accountId: null, proxyId: null, priority: 1, target: { providerId: id, modelId: "m", surface: "openai-chat" } }));
  return executeProxyRequest(
    {
      request: { requestId: "r", endpoint: "/v1/chat/completions", surface: "openai-chat", headers: new Headers(), body: { model: "m", stream: true, messages: [{ role: "user", content: "hi" }] }, signal: new AbortController().signal, clientIp: null },
      authorization: { apiKeyId: "k", trustedIdentity: null },
    } as never,
    {
      requestLimits: { maxBodyBytes: 1_048_576, connectTimeoutMs: 1_000, firstByteTimeoutMs: 1_000, idleTimeoutMs: 1_000, totalTimeoutMs: 60_000 },
      admission: new ApiKeyAdmission({ consumeOneTimeTokens: () => {} }),
      providers: { get: (id: string) => stub(id) },
      accounts: {},
      network: new NetworkSelector(),
      resolveRoutes: async () => ({ candidates, diagnostics: [], requestedModel: "m", mappedModel: "m", sourceSurface: "openai-chat" }),
      accountCandidates: async () => [],
      telemetry: { start: () => ({ recordFirstByte() {}, recordFirstToken() { tokens.push(Date.now()); }, async finish() {} }) },
    } as never,
  );
}

describe("failover before the first token", () => {
  test("a stream that dies before any output moves to the next route", async () => {
    const response = await send({
      broken: async function* () { yield { type: "message_start", id: "a" }; throw truncated(); },
      healthy: async function* () { yield { type: "message_start", id: "b" }; yield { type: "text_delta", text: "ok" }; yield { type: "message_stop", reason: "completed" }; },
    });
    expect(response.status).toBe(200);
    const events = await collect((response.body as { events: AsyncIterable<unknown> }).events);
    expect(events).toContainEqual({ type: "text_delta", text: "ok" });
    expect(events).toContainEqual({ type: "message_start", id: "b" });
  });

  test("a failure after visible output is not retried on another route", async () => {
    const calls: string[] = [];
    const response = await send({
      partial: async function* () { calls.push("partial"); yield { type: "text_delta", text: "half" }; throw truncated(); },
      other: async function* () { calls.push("other"); yield { type: "text_delta", text: "never" }; },
    });
    await expect(collect((response.body as { events: AsyncIterable<unknown> }).events)).rejects.toBeDefined();
    expect(calls).toEqual(["partial"]);
  });

  test("the first token is recorded for thinking output", async () => {
    const tokens: Array<number | null> = [];
    const response = await send({ thinker: async function* () { yield { type: "thinking_delta", text: "hmm" }; yield { type: "message_stop", reason: "completed" }; } }, tokens);
    await collect((response.body as { events: AsyncIterable<unknown> }).events);
    expect(tokens).toHaveLength(1);
  });
});

describe("awaitFirstVisibleEvent", () => {
  test("replays every event in order", async () => {
    const replay = await awaitFirstVisibleEvent((async function* () {
      yield { type: "message_start", id: "x" } as never;
      yield { type: "text_delta", text: "a" } as never;
      yield { type: "text_delta", text: "b" } as never;
    })());
    expect(await collect(replay)).toEqual([{ type: "message_start", id: "x" }, { type: "text_delta", text: "a" }, { type: "text_delta", text: "b" }]);
  });

  test("throws a terminal upstream error that arrives before output", async () => {
    const failure = truncated();
    await expect(awaitFirstVisibleEvent((async function* () { yield { type: "message_stop", reason: "error", error: failure } as never; })())).rejects.toBe(failure);
  });

  test("closing the replay closes the upstream stream", async () => {
    let closed = false;
    const replay = await awaitFirstVisibleEvent((async function* () {
      try { yield { type: "text_delta", text: "a" } as never; yield { type: "text_delta", text: "b" } as never; } finally { closed = true; }
    })());
    for await (const _ of replay) break;
    expect(closed).toBe(true);
  });
});
