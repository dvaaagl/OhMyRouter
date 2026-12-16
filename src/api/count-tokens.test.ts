import { expect, test } from "bun:test";
import { countMessageTokens } from "./count-tokens.js";

const message = (content: unknown) => ({ model: "m", messages: [{ role: "user", content }] });

test("longer requests count more, and system and tools are included", () => {
  const short = countMessageTokens(message("hi")) as number;
  expect(countMessageTokens(message("hi ".repeat(1_000)))).toBeGreaterThan(short + 700);
  expect(countMessageTokens({ ...message("hi"), system: "x".repeat(4_000) })).toBeGreaterThan(short + 900);
});

test("an image is not counted by its base64 size", () => {
  const tokens = countMessageTokens(message([{ type: "image", source: { type: "base64", data: "A".repeat(4_000_000) } }])) as number;
  expect(tokens).toBeGreaterThan(1_600);
  expect(tokens).toBeLessThan(2_000);
});

test("rejects bodies that are not Messages requests", () => {
  expect(countMessageTokens([])).toBeString();
  expect(countMessageTokens({ messages: [{}] })).toBeString();
  expect(countMessageTokens({ model: "m", messages: [] })).toBeString();
});
