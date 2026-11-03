import { describe, expect, test } from "bun:test";

import { aggregateChatCompletion } from "./aggregate-stream.js";
import type { ProviderOutput } from "../types/request.js";
import type { StreamEvent } from "../types/stream.js";

async function* stream(events: readonly StreamEvent[]): AsyncGenerator<StreamEvent> {
  for (const event of events) yield event;
}

describe("aggregateChatCompletion", () => {
  test("collects text and usage into a chat.completion body", async () => {
    const output: ProviderOutput = { mode: "stream", events: stream([
      { type: "message_start", id: "cmpl-1" },
      { type: "text_delta", text: "Hello" },
      { type: "text_delta", text: " world" },
      { type: "usage", usage: { promptTokens: 3, completionTokens: 2, totalTokens: 5 } },
      { type: "message_stop", reason: "completed" },
    ]) };
    const result = await aggregateChatCompletion(output, "glm-5.2");
    expect(result.mode).toBe("non_stream");
    const body = (result as { body: Record<string, any> }).body;
    expect(body.id).toBe("cmpl-1");
    expect(body.object).toBe("chat.completion");
    expect(body.model).toBe("glm-5.2");
    expect(body.choices[0].message.content).toBe("Hello world");
    expect(body.choices[0].finish_reason).toBe("stop");
    expect(body.usage).toEqual({ prompt_tokens: 3, completion_tokens: 2, total_tokens: 5 });
  });

  test("assembles tool calls in order", async () => {
    const output: ProviderOutput = { mode: "stream", events: stream([
      { type: "tool_call_start", callId: "a", name: "get_time" },
      { type: "tool_call_delta", callId: "a", delta: "{\"zone\":" },
      { type: "tool_call_delta", callId: "a", delta: "\"utc\"}" },
      { type: "tool_call_end", callId: "a" },
      { type: "message_stop", reason: "tool_call" },
    ]) };
    const body = (await aggregateChatCompletion(output, "m") as { body: Record<string, any> }).body;
    expect(body.choices[0].finish_reason).toBe("tool_calls");
    expect(body.choices[0].message.tool_calls).toEqual([{ id: "a", type: "function", function: { name: "get_time", arguments: "{\"zone\":\"utc\"}" } }]);
    expect(body.choices[0].message.content).toBeNull();
  });

  test("throws when the stream ends in an error", async () => {
    const output: ProviderOutput = { mode: "stream", events: stream([
      { type: "message_stop", reason: "error", error: { kind: "provider_finish_error", statusCode: 502, routeScope: null, safeMessage: "boom" } as never },
    ]) };
    await expect(aggregateChatCompletion(output, "m")).rejects.toThrow();
  });

  test("passes a non-stream output through unchanged", async () => {
    const output: ProviderOutput = { mode: "non_stream", body: { ok: true } };
    expect(await aggregateChatCompletion(output, "m")).toBe(output);
  });
});
