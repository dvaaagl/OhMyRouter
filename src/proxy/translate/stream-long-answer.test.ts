import { describe, expect, test } from "bun:test";
import { createSurfaceStream } from "./stream.js";

async function answer(surface: "openai-chat" | "openai-responses" | "anthropic-messages", tokens: number): Promise<string> {
  const events = (async function* () {
    yield { type: "message_start", id: "x" };
    for (let index = 0; index < tokens; index += 1) yield { type: "text_delta", text: "t" };
    yield { type: "message_stop", reason: "completed" };
  })();
  return new Response(createSurfaceStream(surface, events as never, "m")).text();
}

describe("long answers", () => {
  for (const surface of ["openai-chat", "openai-responses", "anthropic-messages"] as const) {
    test(`${surface} delivers an answer longer than the per-event frame bound`, async () => {
      const text = await answer(surface, 5_000);
      expect(text).not.toContain("Stream interrupted");
      expect(text.split('"t"').length - 1).toBeGreaterThanOrEqual(5_000);
    });
  }
});
