import { expect, test } from "bun:test";
import { animateHtml, plainLabel, withButtonIcons } from "./button-icons.js";
import { TelegramApiError, type TelegramClient } from "./client.js";

type Call = { method: string; params: Record<string, any> };
const inline = { chat_id: 1, text: "hi", reply_markup: { inline_keyboard: [[{ text: "🛒 Beli paket", callback_data: "m:buy" }, { text: "1/2", callback_data: "x" }]] } };
const bottom = { chat_id: 1, text: "hi", reply_markup: { keyboard: [[{ text: "🎁 Promo" }]] } };

function fake(reply: (call: Call) => unknown): { client: TelegramClient; calls: Call[] } {
  const calls: Call[] = [];
  return { calls, client: { async call<T>(method: string, params: Readonly<Record<string, unknown>> = {}) { const call = { method, params: params as Record<string, any> }; calls.push(call); return reply(call) as T; } } };
}

test("icons are drawn when Telegram keeps them, then used on the bottom menu too", async () => {
  const { client, calls } = fake((call) => ({ message_id: 1, reply_markup: call.params.reply_markup }));
  const wrapped = withButtonIcons(client);
  await wrapped.call("sendMessage", bottom);
  expect(calls[0]?.params).toEqual(bottom);
  await wrapped.call("sendMessage", inline);
  const [buy, page] = calls[1]?.params.reply_markup.inline_keyboard[0];
  expect(buy.text).toBe("Beli paket");
  expect(buy.icon_custom_emoji_id).toMatch(/^\d+$/);
  expect(buy.callback_data).toBe("m:buy");
  expect(page).toEqual({ text: "1/2", callback_data: "x" });
  await wrapped.call("sendMessage", bottom);
  expect(calls[2]?.params.reply_markup.keyboard[0][0].text).toBe("Promo");
});

test("dropped icons restore the plain emoji and stay off until the retry time", async () => {
  let clock = 1;
  const { client, calls } = fake((call) => ({ message_id: 9, chat: { id: 1 }, reply_markup: { inline_keyboard: [[{ text: call.params.reply_markup.inline_keyboard[0][0].text }]] } }));
  const wrapped = withButtonIcons(client, () => clock);
  await wrapped.call("sendMessage", inline);
  expect(calls[1]).toEqual({ method: "editMessageReplyMarkup", params: { chat_id: 1, message_id: 9, reply_markup: inline.reply_markup } });
  await wrapped.call("sendMessage", inline);
  expect(calls[2]?.params).toEqual(inline);
  clock += 7 * 3_600_000;
  await wrapped.call("sendMessage", inline);
  expect(calls[3]?.params.reply_markup.inline_keyboard[0][0].icon_custom_emoji_id).toBeDefined();
});

test("a refused icon falls back to the plain message, and unrelated errors pass through", async () => {
  const refused = fake((call) => {
    if (JSON.stringify(call.params).includes("icon_custom_emoji_id")) throw new TelegramApiError("sendMessage", 400, "Bad Request: DOCUMENT_INVALID", null);
    return { message_id: 2 };
  });
  expect(await withButtonIcons(refused.client).call("sendMessage", inline)).toEqual({ message_id: 2 });
  const unchanged = fake(() => { throw new TelegramApiError("editMessageText", 400, "Bad Request: message is not modified", null); });
  await expect(withButtonIcons(unchanged.client).call("editMessageText", inline)).rejects.toThrow("not modified");
  expect(unchanged.calls.length).toBe(1);
});

test("plain labels", () => {
  expect(plainLabel("⚙️ Pengaturan")).toBe("Pengaturan");
  expect(plainLabel("Pengaturan")).toBe("Pengaturan");
});

test("plain emoji in message HTML are animated, except in code and existing custom emoji", async () => {
  expect(animateHtml("🟢 <b>Aktif</b>")).toMatch(/^<tg-emoji emoji-id="\d+">🟢<\/tg-emoji> <b>Aktif<\/b>$/);
  const kept = '<code>🟢 x</code> <pre>✅</pre> <tg-emoji emoji-id="1">✅</tg-emoji> 7 #';
  expect(animateHtml(kept)).toBe(kept);
  const { client, calls } = fake(() => ({ message_id: 1 }));
  const wrapped = withButtonIcons(client);
  await wrapped.call("sendRichMessage", { chat_id: 1, rich_message: { html: "<p>🎟 Token</p>" } });
  expect(calls[0]?.params.rich_message.html).toContain("<tg-emoji");
  await wrapped.call("sendMessage", { chat_id: 1, text: "🎟 polos" });
  expect(calls[1]?.params.text).toBe("🎟 polos");
});
