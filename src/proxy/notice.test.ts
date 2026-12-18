import { describe, expect, test } from "bun:test";

import { injectNoticeIntoBody, parseNoticeConfig, ResellerNotice } from "./notice.js";
import { KeyIpTracker } from "../runtime/key-ips.js";

function noticeWith(value: object, random = () => 0): ResellerNotice {
  const pool = (async () => [{ value: JSON.stringify(value) }]) as never;
  return new ResellerNotice(pool, random);
}

describe("reseller notice", () => {
  test("fires only at the drawn interval, then draws again", async () => {
    const notice = noticeWith({ enabled: true, min: 3, max: 3, texts: ["hello"] });
    await notice.load();
    expect([notice.next("k"), notice.next("k"), notice.next("k"), notice.next("k")]).toEqual([null, null, "hello", null]);
    expect(notice.status()[0]).toMatchObject({ keyId: "k", count: 1, shown: 1 });
  });

  test("counts each key separately", async () => {
    const notice = noticeWith({ enabled: true, min: 2, max: 2, texts: ["x"] });
    await notice.load();
    expect(notice.next("a")).toBeNull();
    expect(notice.next("b")).toBeNull();
    expect(notice.next("a")).toBe("x");
  });

  test("stays silent while disabled", async () => {
    const notice = noticeWith({ enabled: false, min: 1, max: 1, texts: ["x"] });
    await notice.load();
    expect(notice.next("k")).toBeNull();
  });

  test("validates settings", () => {
    expect(typeof parseNoticeConfig({ enabled: true, min: 5, max: 2, texts: ["x"] })).toBe("string");
    expect(typeof parseNoticeConfig({ enabled: true, min: 1, max: 2, texts: [" "] })).toBe("string");
    expect(parseNoticeConfig({ enabled: false, min: 1, max: 2, texts: [] })).toEqual({ enabled: false, min: 1, max: 2, texts: [] });
  });

  test("appends to each response shape", () => {
    const chat = injectNoticeIntoBody({ choices: [{ message: { content: "hi" } }] }, "N") as any;
    expect(chat.choices[0].message.content).toBe("hi\n\nN");
    const anthropic = injectNoticeIntoBody({ content: [{ type: "text", text: "hi" }] }, "N") as any;
    expect(anthropic.content[0].text).toBe("hi\n\nN");
    const responses = injectNoticeIntoBody({ output: [{ type: "message", content: [{ type: "output_text", text: "hi" }] }] }, "N") as any;
    expect(responses.output[0].content[0].text).toBe("hi\n\nN");
  });

  test("tool-call turns carry the notice as text beside the calls, which stay untouched", () => {
    const call = { id: "c1", type: "function", function: { name: "read", arguments: "{}" } };
    const chat = injectNoticeIntoBody({ choices: [{ message: { content: null, tool_calls: [call] } }] }, "N") as any;
    expect(chat.choices[0].message).toEqual({ content: "N", tool_calls: [call] });
    const anthropic = injectNoticeIntoBody({ content: [{ type: "thinking", thinking: "t" }, { type: "tool_use", id: "t1" }], stop_reason: "tool_use" }, "N") as any;
    expect(anthropic.content.map((part: any) => part.type)).toEqual(["thinking", "text", "tool_use"]);
    expect(anthropic.content[1].text).toBe("N");
    expect(anthropic.stop_reason).toBe("tool_use");
    const responses = injectNoticeIntoBody({ output: [{ type: "reasoning" }, { type: "function_call", call_id: "f1" }] }, "N") as any;
    expect(responses.output.map((item: any) => item.type)).toEqual(["reasoning", "message", "function_call"]);
    expect(responses.output[1].content[0].text).toBe("N");
    expect(injectNoticeIntoBody({ choices: [{ message: { content: "" } }] }, "N")).toBeNull();
    expect(injectNoticeIntoBody({ output: [{ type: "reasoning" }] }, "N")).toBeNull();
  });
});

describe("key IP tracker", () => {
  test("blocks new IPs past the limit, keeps known ones, and frees idle slots", () => {
    const tracker = new KeyIpTracker();
    expect(tracker.admit("k", "1.1.1.1", 2, 0)).toBe(true);
    expect(tracker.admit("k", "2.2.2.2", 2, 0)).toBe(true);
    expect(tracker.admit("k", "3.3.3.3", 2, 0)).toBe(false);
    expect(tracker.admit("k", "1.1.1.1", 2, 0)).toBe(true);
    expect(tracker.active("k", 0)).toHaveLength(2);
    expect(tracker.admit("k", "3.3.3.3", 2, 3_600_001)).toBe(true);
  });

  test("never blocks unknown IPs or unlimited keys", () => {
    const tracker = new KeyIpTracker();
    expect(tracker.admit("k", null, 1)).toBe(true);
    for (let i = 0; i < 20; i += 1) expect(tracker.admit("k", `1.1.1.${i}`, null)).toBe(true);
  });
});
