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

  test("appends to each response shape and leaves tool calls alone", () => {
    const chat = injectNoticeIntoBody({ choices: [{ message: { content: "hi" } }] }, "N") as any;
    expect(chat.choices[0].message.content).toBe("hi\n\nN");
    const anthropic = injectNoticeIntoBody({ content: [{ type: "text", text: "hi" }] }, "N") as any;
    expect(anthropic.content[0].text).toBe("hi\n\nN");
    const responses = injectNoticeIntoBody({ output: [{ type: "message", content: [{ type: "output_text", text: "hi" }] }] }, "N") as any;
    expect(responses.output[0].content[0].text).toBe("hi\n\nN");
    expect(injectNoticeIntoBody({ choices: [{ message: { content: "", tool_calls: [{}] } }] }, "N")).toBeNull();
    expect(injectNoticeIntoBody({ content: [{ type: "tool_use" }] }, "N")).toBeNull();
    expect(injectNoticeIntoBody({ output: [{ type: "function_call" }] }, "N")).toBeNull();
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
