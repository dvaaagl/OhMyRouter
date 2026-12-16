import { expect, test } from "bun:test";
import { ModelPrompts, modelPromptsFor, parseModelPrompts, withModelPrompt } from "./model-prompts.js";

const entry = { model: "glm", label: "", prompt: "Be brief.", enabled: true };

test("rejects duplicate, empty and oversized prompts", () => {
  expect(parseModelPrompts({ entries: [{ ...entry, model: " glm " }] })).toEqual([entry]);
  expect(parseModelPrompts({ entries: [entry, entry] })).toContain("more than one");
  expect(parseModelPrompts({ entries: [{ ...entry, prompt: " " }] })).toContain("empty");
  expect(parseModelPrompts({ entries: [{ ...entry, prompt: "x".repeat(32_001) }] })).toContain("longer");
  expect(parseModelPrompts(null)).toBeString();
});

test("the prompt comes first and the client's system message stays", () => {
  const messages = [{ role: "system", content: [{ type: "text", text: "client" }] }] as unknown as Parameters<typeof withModelPrompt>[0];
  const result = withModelPrompt(messages, "ours");
  expect(result.map((message) => (message.content[0] as { text: string }).text)).toEqual(["ours", "client"]);
  expect(withModelPrompt(messages, null)).toBe(messages);
});

test("matches the requested name before the real one, and skips disabled prompts", async () => {
  const rows: Array<Record<string, unknown>> = [];
  const pool = async (_strings: TemplateStringsArray, ...values: unknown[]) => {
    if (values.length === 2) rows[0] = { value: values[1] };
    return rows;
  };
  const prompts = new ModelPrompts(pool);
  await prompts.save([entry, { ...entry, model: "p/real", prompt: "real" }, { ...entry, model: "off", enabled: false }]);
  expect(prompts.promptFor("glm", "p/real")).toBe("Be brief.");
  expect(prompts.promptFor("other", "p/real")).toBe("real");
  expect(prompts.promptFor("off", null)).toBeNull();
  const second = new ModelPrompts(pool);
  expect((await second.load()).length).toBe(3);
  expect(modelPromptsFor(pool)).toBe(modelPromptsFor(pool));
});
