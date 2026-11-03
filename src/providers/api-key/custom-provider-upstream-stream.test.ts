import { afterEach, expect, test } from "bun:test";
import { CustomProviderAdapter, type CustomProviderRecord } from "./custom-provider.js";
import { compatibilityProfileFrom } from "./compatibility-profile.js";
import { normalizeChatRequest } from "../../proxy/normalize/openai/chat.js";
import type { ProviderRequest } from "../../proxy/types/request.js";

const originalFetch = globalThis.fetch;
afterEach(() => { globalThis.fetch = originalFetch; });

const limits = { maxBodyBytes: 1_000_000, connectTimeoutMs: 5_000, firstByteTimeoutMs: 5_000, idleTimeoutMs: 5_000, totalTimeoutMs: 10_000 };

function adapterFor(profile: unknown): CustomProviderAdapter {
  const record: CustomProviderRecord = {
    slug: "stepish",
    name: "Stepish",
    baseUrl: "https://api.stepfun.ai/v1",
    type: "openai-compatible",
    models: [],
    customHeaders: {},
    timeoutSeconds: 30,
    compatibility: compatibilityProfileFrom(profile),
  };
  return new CustomProviderAdapter(record, { list: () => [record], getBySlug: (slug) => (slug === record.slug ? record : null) });
}

function chatRequest(stream: boolean): ProviderRequest {
  const normalized = normalizeChatRequest({ model: "step-5-preview", stream, messages: [{ role: "user", content: "hi" }] }, { signal: new AbortController().signal, limits });
  if (!normalized.ok) throw new Error("fixture did not normalize");
  return {
    target: { providerId: "stepish", modelId: "step-5-preview", surface: "openai-chat", upstreamModelId: "step-5-preview" },
    request: normalized.request,
    credential: "secret",
    network: null,
    signal: new AbortController().signal,
    headers: new Headers(),
  } as unknown as ProviderRequest;
}

const SSE = [
  `data: {"id":"c1","choices":[{"index":0,"delta":{"role":"assistant","content":"Hel"}}]}`,
  `data: {"id":"c1","choices":[{"index":0,"delta":{"content":"lo"},"finish_reason":"stop"}]}`,
  `data: {"id":"c1","choices":[],"usage":{"prompt_tokens":3,"completion_tokens":2,"total_tokens":5}}`,
  "data: [DONE]",
  "",
].join("\n\n");

test("compatibility profile keeps upstreamStream only when explicitly true", () => {
  expect(compatibilityProfileFrom({ upstreamStream: true })?.upstreamStream).toBe(true);
  expect(compatibilityProfileFrom({ upstreamStream: "yes" })).toBeUndefined();
});

test("upstreamStream streams upstream and returns one body to a non-stream client", async () => {
  let sentBody: Record<string, unknown> | null = null;
  globalThis.fetch = (async (_url: string | URL | Request, init?: RequestInit) => {
    sentBody = JSON.parse(String(init?.body)) as Record<string, unknown>;
    return new Response(SSE, { headers: { "content-type": "text/event-stream" } });
  }) as unknown as typeof fetch;

  const output = await adapterFor({ upstreamStream: true }).call(chatRequest(false));

  expect(sentBody!.stream).toBe(true);
  expect(output.mode).toBe("non_stream");
  const body = (output as { body: { choices: Array<{ message: { content: string } }> } }).body;
  expect(body.choices[0]!.message.content).toBe("Hello");
});

test("without upstreamStream a non-stream client stays non-stream upstream", async () => {
  let sentBody: Record<string, unknown> | null = null;
  globalThis.fetch = (async (_url: string | URL | Request, init?: RequestInit) => {
    sentBody = JSON.parse(String(init?.body)) as Record<string, unknown>;
    return Response.json({ id: "c1", object: "chat.completion", choices: [{ index: 0, message: { role: "assistant", content: "Hello" }, finish_reason: "stop" }] });
  }) as unknown as typeof fetch;

  const output = await adapterFor({}).call(chatRequest(false));

  expect(sentBody!.stream === true).toBe(false);
  expect(output.mode).toBe("non_stream");
});
