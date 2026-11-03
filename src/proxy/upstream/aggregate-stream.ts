import type { ProviderOutput } from "../types/request.js";
import type { ProviderUsage } from "../types/telemetry.js";
import type { StopReason } from "../types/stream.js";
import { UpstreamError } from "../transport/errors.js";

/** OpenAI `finish_reason` for the internal stop reasons that differ from the "stop" default. */
const FINISH_REASON: Readonly<Partial<Record<StopReason, string>>> = {
  length: "length",
  tool_call: "tool_calls",
  content_filter: "content_filter",
  refusal: "content_filter",
  safety: "content_filter",
};

/**
 * Collects a streamed completion into a single OpenAI `chat.completion` body.
 *
 * Some upstreams (CodeBuddy) only accept streaming requests, so the adapter always
 * streams and uses this to answer a client that asked for a non-stream response.
 *
 * @param output The provider output; returned unchanged when it is already non-stream.
 * @param model The model id to echo back in the body.
 * @returns A non-stream provider output.
 */
export async function aggregateChatCompletion(output: ProviderOutput, model: string): Promise<ProviderOutput> {
  if (output.mode !== "stream") return output;
  let id = "";
  let text = "";
  let reasoning = "";
  let finish: StopReason = "completed";
  let usage: ProviderUsage | undefined = output.usage;
  const toolOrder: string[] = [];
  const tools = new Map<string, { name: string; args: string }>();
  for await (const event of output.events) {
    switch (event.type) {
      case "message_start": id = event.id; break;
      case "text_delta": text += event.text; break;
      case "thinking_delta": reasoning += event.text; break;
      case "tool_call_start":
        if (!tools.has(event.callId)) { toolOrder.push(event.callId); tools.set(event.callId, { name: event.name, args: "" }); }
        break;
      case "tool_call_delta": { const tool = tools.get(event.callId); if (tool !== undefined) tool.args += event.delta; break; }
      case "usage": usage = event.usage; break;
      case "message_stop":
        finish = event.reason;
        if (event.error !== undefined) {
          throw new UpstreamError({
            kind: event.error.kind ?? "provider_finish_error",
            message: event.error.safeMessage ?? "Upstream stream ended with an error.",
            statusCode: event.error.statusCode ?? 502,
            routeScope: event.error.routeScope ?? null,
          });
        }
        break;
      default: break;
    }
  }
  const toolCalls = toolOrder.map((callId) => {
    const tool = tools.get(callId)!;
    return { id: callId, type: "function", function: { name: tool.name, arguments: tool.args } };
  });
  const message: Record<string, unknown> = { role: "assistant", content: text.length > 0 ? text : null };
  if (reasoning.length > 0) message.reasoning_content = reasoning;
  if (toolCalls.length > 0) message.tool_calls = toolCalls;
  const body: Record<string, unknown> = {
    id: id.length > 0 ? id : `chatcmpl-${crypto.randomUUID()}`,
    object: "chat.completion",
    created: Math.floor(Date.now() / 1000),
    model,
    choices: [{ index: 0, message, finish_reason: FINISH_REASON[finish] ?? "stop" }],
  };
  if (usage !== undefined) {
    body.usage = {
      prompt_tokens: usage.promptTokens ?? usage.inputTokens ?? 0,
      completion_tokens: usage.completionTokens ?? usage.outputTokens ?? 0,
      total_tokens: usage.totalTokens ?? (usage.promptTokens ?? 0) + (usage.completionTokens ?? 0),
    };
  }
  return { mode: "non_stream", body, ...(usage === undefined ? {} : { usage }) };
}

/**
 * Dispatches with upstream streaming forced on, then shapes the result to the client's
 * requested mode. For an upstream that rejects non-stream requests.
 *
 * @param wantsStream Whether the client asked for a streaming response.
 * @param model Model id echoed back when a stream is collapsed to a body.
 * @param dispatch Runs the upstream call; receives whether to stream upstream (always true here).
 * @returns The client-facing provider output.
 */
export async function streamingOnlyDispatch(wantsStream: boolean, model: string, dispatch: () => Promise<ProviderOutput>): Promise<ProviderOutput> {
  const output = await dispatch();
  return wantsStream ? output : aggregateChatCompletion(output, model);
}
