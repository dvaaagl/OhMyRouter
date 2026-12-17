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
