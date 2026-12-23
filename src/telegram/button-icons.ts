import { TelegramApiError, type TelegramClient } from "./client.js";
import { E } from "./format.js";

const bare = (emoji: string): string => emoji.replaceAll("️", "");

/** Custom emoji id by the plain emoji it replaces, read from the store's emoji set. */
const ICONS: ReadonlyMap<string, string> = (() => {
  const icons = new Map<string, string>();
  const idOf = (html: string): string => /emoji-id="(\d+)"/.exec(html)?.[1] ?? "";
  for (const html of Object.values(E)) {
    const base = />([^<]+)</.exec(html)?.[1];
    if (base !== undefined && !icons.has(bare(base))) icons.set(bare(base), idOf(html));
  }
  // Menu emoji without an exact match use the closest animated one.
  const aliases: Readonly<Record<string, string>> = { "🛒": E.buy, "🔑": E.key, "🧾": E.order, "📥": E.order, "📖": E.guide, "🆘": E.help, "✉": E.help, "🛰": E.rocket, "👥": E.users, "👤": E.users, "📦": E.gem,  "🛠": E.gear, "👁": E.eyes, "♻": E.refresh, "🔁": E.refresh, "🗑": E.trash, "📤": E.link, "⏹": E.pause, "⭐": E.star, "➡": E.play, "🤝": E.heart, "🔓": E.lock, "🧪": E.spark, "📋": E.order, "📝": E.order, "📢": E.broadcast, "💸": E.cash, "🧹": E.trash, "🆔": E.info, "☎": E.help, "✍": E.edit, "🟠": E.yellow, "🔐": E.key };
  for (const [emoji, html] of Object.entries(aliases)) if (!icons.has(emoji)) icons.set(emoji, idOf(html));
  return icons;
})();

const EMOJI = /\p{Extended_Pictographic}\uFE0F?(?:\u200D\p{Extended_Pictographic}\uFE0F?)*/gu;

/**
 * Turns the plain emoji of a Telegram HTML message into animated ones. Code blocks stay as they
 * are, because entities cannot nest inside them, and existing custom emoji are left alone.
 *
 * @param html Message HTML.
 * @returns The same HTML with known emoji animated.
 */
export function animateHtml(html: string): string {
  let skip = 0;
  return html.split(/(<[^>]+>)/).map((part) => {
    if (/^<(?:code|pre|tg-emoji)\b/.test(part)) skip += 1;
    else if (/^<\/(?:code|pre|tg-emoji)>/.test(part)) skip = Math.max(0, skip - 1);
    else if (skip === 0 && !part.startsWith("<")) {
      return part.replace(EMOJI, (emoji) => {
        const icon = ICONS.get(bare(emoji));
        return icon === undefined || icon === "" ? emoji : `<tg-emoji emoji-id="${icon}">${emoji}</tg-emoji>`;
      });
    }
    return part;
  }).join("");
}

/** Animates every HTML body a call carries: text, caption and rich message. */
function withAnimatedText(params: Readonly<Record<string, unknown>>): Readonly<Record<string, unknown>> {
  const next: Record<string, unknown> = { ...params };
  if (params.parse_mode === "HTML") for (const field of ["text", "caption"]) if (typeof next[field] === "string") next[field] = animateHtml(next[field]);
  const rich = params.rich_message as { html?: unknown } | undefined;
  if (typeof rich?.html === "string") next.rich_message = { ...rich, html: animateHtml(rich.html) };
  return next;
}

const LEADING = /^(\p{Extended_Pictographic}(?:️|‍\p{Extended_Pictographic})*)\s+(.+)$/su;

/**
 * Strips a button label's leading emoji, so a bottom-menu press matches its route whether or
 * not the emoji was drawn as an icon.
 *
 * @param text Button label.
 * @returns The label without its emoji.
 */
export function plainLabel(text: string): string {
  return LEADING.exec(text)?.[2] ?? text;
}

/**
 * A button label as rich-message HTML: a known leading emoji becomes its animated custom emoji.
 *
 * @param text Plain label.
 * @returns Escaped HTML label.
 */
export function richLabel(text: string): string {
  const escape = (value: string): string => value.replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll(">", "&gt;");
  const match = LEADING.exec(text);
  const icon = match?.[1] === undefined ? undefined : ICONS.get(bare(match[1]));
  if (match === null || icon === undefined || icon === "") return escape(text);
  return `<tg-emoji emoji-id="${icon}">${match[1]}</tg-emoji> ${escape(match[2] ?? "")}`;
}

type Markup = Readonly<Record<string, unknown>>;

/** Moves each known leading emoji into an animated icon. Returns null when nothing changed. */
function withIcons(markup: Markup): Markup | null {
  let changed = false;
  const decorate = (rows: unknown): unknown => !Array.isArray(rows) ? rows : rows.map((row: unknown) => !Array.isArray(row) ? row : row.map((button: unknown) => {
    const text = (button as { text?: unknown } | null)?.text;
    const match = typeof text === "string" ? LEADING.exec(text) : null;
    const icon = match?.[1] === undefined ? undefined : ICONS.get(bare(match[1]));
    if (match === null || icon === undefined) return button;
    changed = true;
    return { ...(button as object), text: match[2], icon_custom_emoji_id: icon };
  }));
  const next = { ...markup, ...("inline_keyboard" in markup ? { inline_keyboard: decorate(markup.inline_keyboard) } : {}), ...("keyboard" in markup ? { keyboard: decorate(markup.keyboard) } : {}) };
  return changed ? next : null;
}

const RETRY_MS = 6 * 3_600_000;

/**
 * Wraps a client so menu buttons show animated icons when Telegram allows it.
 *
 * Telegram only draws them when the bot's owner has Premium (or the bot has a Fragment
 * username). The first inline keyboard is the probe: if the reply comes back without icons, or
 * is refused, the plain emoji is put back and icons stay off for six hours before the next try.
 *
 * @param client Client to wrap.
 * @param now Clock, injectable for tests.
 * @returns A client with the same behavior plus icons.
 */
export function withButtonIcons(client: TelegramClient, now: () => number = Date.now): TelegramClient {
  let allowed = false;
  let retryAt = 0;
  const turnOff = (reason: string): void => {
    allowed = false;
    retryAt = now() + RETRY_MS;
    console.warn(`[telegram] animated button icons are off: ${reason}`);
  };
  return {
    ...(client.download === undefined ? {} : { download: client.download }),
    async call<T>(method: string, input: Readonly<Record<string, unknown>> = {}, signal?: AbortSignal): Promise<T> {
      const params = withAnimatedText(input);
      const markup = params.reply_markup as Markup | undefined;
      if (markup === undefined || markup === null || typeof markup !== "object" || (!allowed && now() < retryAt)) return client.call<T>(method, params, signal);
      const inline = "inline_keyboard" in markup;
      // Replies never echo a bottom keyboard, so it cannot be used to find out whether icons work.
      if (!inline && !allowed) return client.call<T>(method, params, signal);
      const decorated = withIcons(markup);
      if (decorated === null) return client.call<T>(method, params, signal);
      let result: T;
      try {
        result = await client.call<T>(method, { ...params, reply_markup: decorated }, signal);
      } catch (error) {
        if (!(error instanceof TelegramApiError) || error.code !== 400 || /not modified|chat not found|message to edit|can't be edited|no text in the message/i.test(error.message)) throw error;
        const plain = await client.call<T>(method, params, signal);
        // The same message works without icons, so the icons were the problem.
        turnOff(error.message);
        return plain;
      }
      const reply = result as { message_id?: number; chat?: { id?: number }; reply_markup?: unknown } | null;
      if (!inline || allowed || reply === null || typeof reply !== "object" || reply.reply_markup === undefined) return result;
      if (JSON.stringify(reply.reply_markup).includes("icon_custom_emoji_id")) {
        allowed = true;
        return result;
      }
      turnOff("Telegram dropped them; the bot owner's account needs Telegram Premium");
      await client.call("editMessageReplyMarkup", { chat_id: reply.chat?.id ?? params.chat_id, message_id: reply.message_id, reply_markup: markup }).catch(() => undefined);
      return result;
    },
  };
}
