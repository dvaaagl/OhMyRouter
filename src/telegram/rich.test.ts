import { expect, test } from "bun:test";

import { classicToRich, keyboardHtml } from "./rich.js";

test("classic text becomes a heading, paragraphs, bullets and quotes", () => {
  const html = classicToRich("🔑 <b>Key saya</b>\n\nBaris satu\nBaris dua\n• a\n• b\n━━━━━━━━\n<blockquote>q1\nq2</blockquote>");
  expect(html).toBe("<h3>🔑 Key saya</h3><p>Baris satu<br/>Baris dua</p><ul><li>a</li><li>b</li></ul><hr/><blockquote><p>q1<br/>q2</p></blockquote>");
});

test("keyboards float inside the message with url, copy and callback buttons", () => {
  const html = keyboardHtml([[{ text: "A", callback_data: "x:\"1\"", style: "success" }, { text: "Web", url: "https://a.b/?c=1&d=2" }], [{ text: "Copy", copy_text: { text: "sk-1" } }], []]);
  expect(html).toBe('<tg-button-row align="center"><tg-button type="callback_data" data="x:&quot;1&quot;" style="success">A</tg-button><tg-button type="url" url="https://a.b/?c=1&amp;d=2">Web</tg-button></tg-button-row><tg-button-row align="center"><tg-button type="copy_text" text="sk-1">Copy</tg-button></tg-button-row>');
});
