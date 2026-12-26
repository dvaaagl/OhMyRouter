import { afterEach, expect, test } from "bun:test";
import { CustomProviderAdapter, type CustomProviderRecord } from "./custom-provider.js";
import { normalizeChatRequest } from "../../proxy/normalize/openai/chat.js";
import type { ProviderRequest } from "../../proxy/types/request.js";

const originalFetch = globalThis.fetch;
afterEach(() => { globalThis.fetch = originalFetch; });

const limits = { maxBodyBytes: 1_000_000, connectTimeoutMs: 5_000, firstByteTimeoutMs: 5_000, idleTimeoutMs: 5_000, totalTimeoutMs: 10_000 };
const record: CustomProviderRecord = { slug: "SubQ", name: "SubQ", baseUrl: "https://api.subq.ai/v1", type: "openai-compatible", models: [], customHeaders: {}, timeoutSeconds: 30 };
const adapter = new CustomProviderAdapter(record, { list: () => [record], getBySlug: (slug) => (slug === record.slug ? record : null) });

function request(extra: Record<string, unknown>): ProviderRequest {
  const normalized = normalizeChatRequest({ model: "subq-savant-latest", messages: [{ role: "user", content: "hi" }], ...extra }, { signal: new AbortController().signal, limits });
  if (!normalized.ok) throw new Error("fixture did not normalize");
  return { target: { providerId: "SubQ", modelId: "subq-savant-latest", surface: "openai-chat", upstreamModelId: "subq-savant-latest" }, request: normalized.request, credential: "secret", network: null, signal: new AbortController().signal, headers: new Headers() } as unknown as ProviderRequest;
}

const OK = { id: "c1", object: "chat.completion", choices: [{ index: 0, message: { role: "assistant", content: "ok" }, finish_reason: "stop" }] };

test("an upstream that only accepts temperature 1 is retried without temperature", async () => {
  const sent: Array<Record<string, unknown>> = [];
  globalThis.fetch = (async (_url: string | URL | Request, init?: RequestInit) => {
    const body = JSON.parse(String(init?.body)) as Record<string, unknown>;
    sent.push(body);
    if (body.temperature !== undefined && body.temperature !== 1) {
      return Response.json({ error: { message: "Unsupported value: 'temperature' must be 1.", type: "invalid_request_error", code: "unsupported_value", param: "temperature" } }, { status: 400 });
    }
    return Response.json(OK);
  }) as unknown as typeof fetch;

  const output = await adapter.call(request({ temperature: 0.2, top_p: 0.9 }));

  expect(output.mode).toBe("non_stream");
  expect(sent).toHaveLength(2);
  expect(sent[0]!.temperature).toBe(0.2);
  expect("temperature" in sent[1]!).toBe(false);
  // Only the rejected field is dropped.
  expect(sent[1]!.top_p).toBe(0.9);
});

test("a reasoning effort the upstream does not know is dropped and retried", async () => {
  for (const message of ["reasoning_effort must be one of: none, low, high, max (request id: 1)", "Thinking cannot be disabled for this model."]) {
    const sent: Array<Record<string, unknown>> = [];
    globalThis.fetch = (async (_url: string | URL | Request, init?: RequestInit) => {
      const body = JSON.parse(String(init?.body)) as Record<string, unknown>;
      sent.push(body);
      if (body.reasoning_effort !== undefined) return Response.json({ error: { message, type: "invalid_request_error", param: "reasoning_effort", code: "invalid_parameter" } }, { status: 400 });
      return Response.json(OK);
    }) as unknown as typeof fetch;
    const output = await adapter.call(request({ reasoning_effort: "medium", temperature: 0.2 }));
    expect(output.mode).toBe("non_stream");
    expect(sent).toHaveLength(2);
    expect(sent[0]!.reasoning_effort).toBe("medium");
    expect("reasoning_effort" in sent[1]!).toBe(false);
    expect(sent[1]!.temperature).toBe(0.2);
  }
});

test("a rejected required field is not silently dropped", async () => {
  let calls = 0;
  globalThis.fetch = (async () => {
    calls += 1;
    return Response.json({ error: { message: "Unsupported value: 'messages' must not be empty.", type: "invalid_request_error", param: "messages" } }, { status: 400 });
  }) as unknown as typeof fetch;

  await expect(adapter.call(request({ temperature: 0.2 }))).rejects.toBeDefined();
  expect(calls).toBe(1);
});
