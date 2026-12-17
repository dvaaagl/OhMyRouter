import type { InlineButton, Keyboard } from "./client.js";
import { esc } from "./format.js";

/** A button inside a rich message, with its plain twin for the classic fallback keyboard. */
export interface RichButton {
  /** Plain label with a regular emoji, used in the fallback keyboard. */
  readonly text: string;
  /** Optional Premium custom emoji (from `E`) shown before the label in the rich message. */
  readonly icon?: string;
  readonly data?: string;
  readonly url?: string;
  readonly style?: "primary" | "success" | "danger";
}

/** One titled block of a rich menu: heading, short text, optional bullets and a button row. */
export interface RichSection {
  /** Heading HTML (may hold custom emoji). */
  readonly title: string;
  readonly text?: string;
  readonly bullets?: readonly string[];
  readonly buttons?: readonly RichButton[];
}

/** Drops the leading emoji of a plain label, for buttons that show a custom emoji instead. */
function labelOf(button: RichButton): string {
  return button.icon === undefined ? esc(button.text) : `${button.icon} ${esc(button.text.replace(/^\P{L}+/u, ""))}`;
}

function richButton(button: RichButton): string {
  const style = button.style === undefined ? "" : ` style="${button.style}"`;
  return button.url !== undefined
    ? `<tg-button type="url" data="${esc(button.url)}"${style}>${labelOf(button)}</tg-button>`
    : `<tg-button type="callback_data" data="${esc(button.data ?? "")}"${style}>${labelOf(button)}</tg-button>`;
}

/**
 * Renders sections as rich-message HTML (Bot API 10.1+): a heading per section, its text and
 * bullets, then its buttons as a centred row inside the message.
 *
 * @param sections Menu sections.
 * @returns Rich HTML.
 */
export function richSections(sections: readonly RichSection[]): string {
  return sections
    .map((section) => {
      const bullets = section.bullets === undefined || section.bullets.length === 0 ? "" : `<ul>${section.bullets.map((item) => `<li>${item}</li>`).join("")}</ul>`;
      const buttons = section.buttons === undefined || section.buttons.length === 0 ? "" : `<tg-button-row align="center">${section.buttons.slice(0, 8).map(richButton).join("")}</tg-button-row>`;
      return `<h3>${section.title}</h3>${section.text === undefined ? "" : `<p>${section.text}</p>`}${bullets}${buttons}`;
    })
    .join("");
}

/**
 * The section buttons as ordinary keyboard rows, for when a rich message is refused.
 *
 * @param sections Menu sections.
 * @returns One keyboard row per section that has buttons.
 */
export function fallbackRows(sections: readonly RichSection[]): Keyboard {
  return sections.flatMap((section) =>
    section.buttons === undefined || section.buttons.length === 0
      ? []
      : [section.buttons.map((button): InlineButton => ({ text: button.text, ...(button.url !== undefined ? { url: button.url } : { callback_data: button.data ?? "m:home" }), ...(button.style === undefined ? {} : { style: button.style }) }))],
  );
}

const attr = (value: string): string => esc(value).replaceAll('"', "&quot;");

/**
 * Renders a classic inline keyboard as centred button rows inside a rich message, so the
 * buttons sit in the message instead of hanging under it.
 *
 * @param keyboard Inline keyboard rows.
 * @param iconOf Turns a label's leading emoji into custom-emoji HTML, when one is known.
 * @returns Rich HTML, empty when there are no buttons.
 */
export function keyboardHtml(keyboard: Keyboard, iconOf: (label: string) => string = esc): string {
  return keyboard
    .filter((row) => row.length > 0)
    .map((row) => `<tg-button-row align="center">${row.slice(0, 8).map((button) => {
      const style = button.style === undefined ? "" : ` style="${button.style}"`;
      const label = iconOf(button.text);
      if (button.url !== undefined) return `<tg-button type="url" url="${attr(button.url)}"${style}>${label}</tg-button>`;
      if (button.copy_text !== undefined) return `<tg-button type="copy_text" text="${attr(button.copy_text.text)}"${style}>${label}</tg-button>`;
      return `<tg-button type="callback_data" data="${attr(button.callback_data ?? "m:home")}"${style}>${label}</tg-button>`;
    }).join("")}</tg-button-row>`)
    .join("");
}

const DIVIDER = /^[━─—-]{6,}$/u;
const BULLET = /^(?:•|·|-|▫️|▪️)\s+/u;
const LEAD = String.raw`(?:<tg-emoji[^>]*>[^<]*</tg-emoji>|\p{Extended_Pictographic}️?)\s*`;
const TITLE = new RegExp(String.raw`^(?:${LEAD})?<b>[^<]+(?:<tg-emoji[^>]*>[^<]*</tg-emoji>[^<]*)*</b>(?:\s*${LEAD})?$`, "u");

function paragraphs(text: string, top: boolean): string {
  const out: string[] = [];
  let first = top;
  for (const block of text.split(/\n{2,}/)) {
    const lines = block.split("\n").map((line) => line.trimEnd()).filter((line) => line.trim() !== "");
    if (lines.length === 0) continue;
    let buffer: string[] = [];
    let bullets: string[] = [];
    const flush = (): void => {
      if (buffer.length > 0) out.push(`<p>${buffer.join("<br/>")}</p>`);
      if (bullets.length > 0) out.push(`<ul>${bullets.map((item) => `<li>${item}</li>`).join("")}</ul>`);
      buffer = [];
      bullets = [];
    };
    for (const line of lines) {
      if (DIVIDER.test(line.trim())) {
        flush();
        out.push("<hr/>");
      } else if (first && TITLE.test(line.trim())) {
        // The opening bold line becomes the screen's heading.
        flush();
        out.push(`<h3>${line.trim().replace(/<\/?b>/g, "")}</h3>`);
      } else if (BULLET.test(line.trim())) {
        if (buffer.length > 0) {
          out.push(`<p>${buffer.join("<br/>")}</p>`);
          buffer = [];
        }
        bullets.push(line.trim().replace(BULLET, ""));
      } else {
        if (bullets.length > 0) flush();
        buffer.push(line);
      }
      first = false;
    }
    flush();
  }
  return out.join("");
}

/**
 * Turns a classic Telegram HTML message (lines split by newlines) into rich-message HTML:
 * paragraphs, bullet lists, dividers, quotes and an opening heading.
 *
 * @param text Classic HTML text.
 * @returns Rich HTML.
 */
export function classicToRich(text: string): string {
  const parts: string[] = [];
  const block = /<(blockquote|pre)(\s[^>]*)?>([\s\S]*?)<\/\1>/g;
  let last = 0;
  let top = true;
  for (let match = block.exec(text); match !== null; match = block.exec(text)) {
    parts.push(paragraphs(text.slice(last, match.index), top));
    top = false;
    const [, tag, attrs = "", inner = ""] = match;
    parts.push(tag === "pre" ? match[0] : `<blockquote${attrs}>${paragraphs(inner, false) || "<p></p>"}</blockquote>`);
    last = match.index + match[0].length;
  }
  parts.push(paragraphs(text.slice(last), top));
  return parts.join("");
}
