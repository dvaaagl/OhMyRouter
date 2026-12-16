import { expect, test } from "bun:test";
import { classifyContextAnswer, fillerPrompt, isLengthRejection, parseContextLimit, parseOutputLimit, sharedWindowLimit } from "./context-probe.js";

const err = (message: string) => JSON.stringify({ error: { message, type: "invalid_request_error" } });

test("reads the context limit from common upstream rejections", () => {
  expect(parseContextLimit("This model's maximum context length is 131072 tokens. However, you requested 1048592 tokens (1048576 in the messages, 16 in the completion).", 1_048_576)).toBe(131072);
  expect(parseContextLimit("prompt is too long: 1048600 tokens > 200000 maximum", 1_048_576)).toBe(200000);
  expect(parseContextLimit("The input token count (1048600) exceeds the maximum number of tokens allowed (1,048,576).", 2_097_152)).toBe(1048576);
  expect(parseContextLimit("Input is too long. Context window: 262144", 1_048_576)).toBe(262144);
  expect(parseContextLimit("Request too long", 1_048_576)).toBeNull();
  // The request size itself is never mistaken for the limit.
  expect(parseContextLimit("you sent 1048576 tokens which is too many", 1_048_576)).toBeNull();
});

test("reads the output cap from a max_tokens rejection", () => {
  expect(parseOutputLimit("max_tokens: 10000000 > 16384, which is the maximum allowed number of output tokens", 10_000_000)).toBe(16384);
  expect(parseOutputLimit("max_completion_tokens must be less than or equal to 32768", 10_000_000)).toBe(32768);
  expect(parseOutputLimit("Unsupported value: 'temperature' must be 1.", 10_000_000)).toBeNull();
});

test("a max_tokens rejection that names a shared window gives the context for free", () => {
  // SubQ's real answer, captured in prod.
  const subq = "max_tokens (10000000) plus the input messages (~4 tokens estimated) cannot fit within subq-savant-latest's context window of 4194304 tokens. The window is shared between input and output — with this input, max_tokens can be at most ~4194300.";
  expect(sharedWindowLimit(subq, 10_000_000)).toBe(4194304);
  expect(sharedWindowLimit("max_tokens: 10000000 > 16384, which is the maximum allowed number of output tokens", 10_000_000)).toBeNull();
});

test("classifies upstream answers", () => {
  expect(classifyContextAnswer(200, JSON.stringify({ usage: { prompt_tokens: 1310 } }), 1300)).toEqual({ kind: "ok", promptTokens: 1310 });
  expect(classifyContextAnswer(200, JSON.stringify({ usage: { input_tokens: 10, cache_read_input_tokens: 5 } }), 15)).toEqual({ kind: "ok", promptTokens: 15 });
  expect(classifyContextAnswer(400, err("This model's maximum context length is 32768 tokens."), 1_048_576)).toEqual({ kind: "overflow", limit: 32768, status: 400 });
  expect(classifyContextAnswer(413, "Payload Too Large", 1_048_576)).toEqual({ kind: "overflow", limit: null, status: 413 });
  expect(classifyContextAnswer(401, err("invalid api key"), 1_000).kind).toBe("error");
  expect(isLengthRejection(400, "Unsupported value: 'temperature' must be 1.")).toBe(false);
});

test("filler prompt has the requested word count", () => {
  expect(fillerPrompt(500).split(" ").length).toBe(500 + 9);
});
