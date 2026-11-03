import { describe, expect, test } from "bun:test";
import { buildCachePlan, conversationAffinityKey } from "./cache.js";
import { orderAccountsForConversation } from "../routing/plan.js";
import type { ProxyRequest } from "../types/request.js";

/** The original BigInt digest. Stored and upstream cache keys depend on this exact output. */
function referenceDigest(parts: readonly string[]): string {
  let hash = 0xcbf29ce484222325n;
  const prime = 0x100000001b3n;
  const mask = 0xffffffffffffffffn;
  parts.forEach((part, partIndex) => {
    if (partIndex > 0) {
      hash = (hash * prime) & mask;
      hash = (hash * prime) & mask;
    }
    for (let index = 0; index < part.length; index += 1) {
      const code = part.charCodeAt(index);
      hash ^= BigInt(code & 0xff);
      hash = (hash * prime) & mask;
      hash ^= BigInt(code >> 8);
      hash = (hash * prime) & mask;
    }
  });
  return hash.toString(16).padStart(16, "0");
}

const text = (role: string, value: string) => ({ role, content: [{ type: "text", text: value }] });
const request = (messages: readonly unknown[], model = "m") => ({ model, tools: [], messages, sourceSurface: "openai-chat" }) as unknown as ProxyRequest;

describe("cache digest", () => {
  for (const sample of ["hello", "Halo dunia 你好 🌸 \u0000￿", "x".repeat(5_000)]) {
    test(`matches the original digest for ${sample.length} characters`, () => {
      const plan = buildCachePlan(request([text("system", sample), text("user", "u"), text("assistant", "a")]));
      expect(plan.prefixFingerprint).toBe(referenceDigest([sample, "u", "a"]));
    });
  }

  test("matches the original digest across several parts of random text", () => {
    const parts = Array.from({ length: 40 }, (_, index) => Array.from({ length: 200 + index }, (_, offset) => String.fromCharCode((index * 7919 + offset * 104729) % 0xffff)).join("").replace(/[\ud800-\udfff]/g, "z"));
    const messages = parts.map((part, index) => text(index % 2 === 0 ? "user" : "assistant", `s${part}`));
    expect(buildCachePlan(request(messages)).prefixFingerprint).toBe(referenceDigest(parts.map((part) => `s${part}`)));
  });
});

describe("conversation affinity", () => {
  const first = [text("system", "sys"), text("user", "question")];

  test("stays the same as the conversation grows", () => {
    const later = [...first, text("assistant", "answer"), text("user", "follow up")];
    expect(conversationAffinityKey(request(later), "k")).toBe(conversationAffinityKey(request(first), "k"));
  });

  test("differs by customer, conversation, and model", () => {
    const base = conversationAffinityKey(request(first), "k");
    expect(conversationAffinityKey(request(first), "other")).not.toBe(base);
    expect(conversationAffinityKey(request([text("system", "sys"), text("user", "another")]), "k")).not.toBe(base);
    expect(conversationAffinityKey(request(first, "m2"), "k")).not.toBe(base);
  });

  test("is null without user text", () => {
    expect(conversationAffinityKey(request([text("system", "sys")]), "k")).toBeNull();
  });

  test("a conversation keeps its key, and conversations spread across keys", () => {
    const accounts = ["a", "b", "c", "d"].map((accountId) => ({ accountId }));
    const firstKey = (key: string) => orderAccountsForConversation(key, accounts)[0]?.accountId;
    expect(firstKey("conversation")).toBe(firstKey("conversation"));
    const used = new Set(Array.from({ length: 200 }, (_, index) => firstKey(`conversation-${index}`)));
    expect(used.size).toBe(4);
  });

  test("removing another key does not move a conversation", () => {
    const accounts = ["a", "b", "c", "d"].map((accountId) => ({ accountId }));
    const chosen = orderAccountsForConversation("conversation", accounts)[0]?.accountId;
    const remaining = accounts.filter((account) => account.accountId !== (chosen === "a" ? "b" : "a"));
    expect(orderAccountsForConversation("conversation", remaining)[0]?.accountId).toBe(chosen);
  });
});
