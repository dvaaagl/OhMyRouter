import type { ModelTests } from "./model-tests.js";
import type { PublicCatalogPort } from "../api/v1.js";
import type { TelemetryPipeline } from "../persistence/telemetry/pipeline.js";
import { TelegramApiError, type Keyboard, type TelegramClient } from "./client.js";
import type { PaymentGateway } from "./payments.js";
import type { ShopRepository } from "./shop-repo.js";
import type { StoreRepository } from "./store.js";
import type { AbuseService } from "../console/services/abuse.js";
import type { SaweriaConfig } from "./saweria.js";
import { langOf, withLang } from "./i18n.js";
import { richLabel } from "./button-icons.js";
import { classicToRich, keyboardHtml } from "./rich.js";

/** The API key operations the bot needs; implemented by the console API key service. */
export interface BotKeyPort {
  create(body: unknown): Promise<{ readonly ok: boolean; readonly data?: unknown; readonly message?: string }>;
  revoke(id: string): Promise<unknown>;
  rotate(id: string): Promise<{ readonly ok: boolean; readonly data?: unknown; readonly message?: string }>;
  setActive(id: string, active: boolean): Promise<unknown>;
  update(id: string, body: unknown): Promise<unknown>;
  share?(id: string, options?: { readonly kind?: "monitor" | "setup"; readonly expiresAt?: string | null }): Promise<{ readonly ok: boolean; readonly data?: unknown }>;
  credential(id: string): Promise<{ readonly key: string | null; readonly prefix: string } | null>;
}

/** Static bot configuration from the environment. */
export interface BotConfig {
  readonly adminIds: readonly number[];
  readonly botUsername: string | null;
  readonly publicOrigin: string;
}

/** Everything a bot handler can reach. */
export interface BotDeps {
  readonly client: TelegramClient;
  readonly store: StoreRepository;
  /** Trials, referrals, tickets, compensation and reports. */
  readonly shop: ShopRepository;
  readonly apiKeys: BotKeyPort;
  readonly catalog: PublicCatalogPort;
  readonly telemetry: Pick<TelemetryPipeline, "getUsageSummary" | "getBreakdown" | "getApiKeyTotals" | "getRequestSamples">;
  readonly gateway: PaymentGateway | null;
  /** Payment on the owner's Saweria page, confirmed by Saweria's webhook; absent when not configured. */
  readonly saweria?: SaweriaConfig | null;
  readonly config: BotConfig;
  /** Fair use and key suspension, shared with the web console; null when not wired (tests). */
  readonly abuse: AbuseService | null;
  /** Live tests of the rebranded models for the status board; absent in tests and without a router. */
  readonly modelTests?: ModelTests;
}

/** The chat a handler replies in, and the message to edit when one exists. */
export interface Target {
  readonly chatId: number;
  readonly messageId: number | null;
  /** Present for button presses; holds the pending toast until the press is answered. */
  readonly press?: { readonly id: string; answered: boolean };
}

/**
 * Answers a button press with a short notification.
 *
 * @param deps Bot dependencies.
 * @param target The pressed target; other targets are ignored.
 * @param text Notification text, up to 200 characters.
 * @param alert Show a dismissable alert instead of a banner.
 * @returns Resolves once answered.
 */
export async function toast(deps: BotDeps, target: Target, text: string, alert = false): Promise<void> {
  if (target.press === undefined || target.press.answered) return;
  target.press.answered = true;
  await deps.client.call("answerCallbackQuery", { callback_query_id: target.press.id, text: text.slice(0, 200), show_alert: alert }).catch(() => undefined);
}

const MAX_MESSAGE = 4000;

/**
 * Sends an HTML message.
 *
 * @param deps Bot dependencies.
 * @param chatId Target chat.
 * @param text HTML text; escape untrusted parts with `esc`.
 * @param keyboard Optional inline keyboard.
 * @returns Resolves once sent.
 */
export async function send(deps: BotDeps, chatId: number, text: string, keyboard?: Keyboard): Promise<void> {
  await sendTracked(deps, chatId, text, keyboard);
}

async function sendTracked(deps: BotDeps, chatId: number, text: string, keyboard?: Keyboard): Promise<number | null> {
  // Buttons float inside a rich message; the classic layout is the fallback.
  try {
    const sent = await deps.client.call<{ message_id?: number } | null>("sendRichMessage", { chat_id: chatId, rich_message: richOf(text, keyboard ?? []) });
    return sent?.message_id ?? null;
  } catch (error) {
    if (!richRefused(error)) throw error;
  }
  const sent = await deps.client.call<{ message_id?: number } | null>("sendMessage", {
    chat_id: chatId,
    text: text.length > MAX_MESSAGE ? `${text.slice(0, MAX_MESSAGE)}…` : text,
    parse_mode: "HTML",
    link_preview_options: { is_disabled: true },
    ...(keyboard === undefined ? {} : { reply_markup: { inline_keyboard: keyboard } }),
  });
  return sent?.message_id ?? null;
}

const RICH_LIMIT = 32_000;

/** A classic HTML screen as a rich message with its buttons inside. */
export function richOf(text: string, keyboard: Keyboard, extra = ""): { html: string } {
  const body = classicToRich(text);
  return { html: `${extra}${body.length > RICH_LIMIT ? body.slice(0, RICH_LIMIT) : body}${keyboardHtml(keyboard, richLabel)}` };
}

/** True when Telegram refused the rich form itself, so the classic form is worth a try. */
function richRefused(error: unknown): boolean {
  if (!(error instanceof TelegramApiError)) return false;
  if (error.retryAfterSeconds !== null) return false;
  return !/blocked by the user|chat not found|user is deactivated|bot was kicked/i.test(error.message);
}

/**
 * Edits a screen in place with its buttons inside the message, falling back to a classic edit.
 *
 * @param deps Bot dependencies.
 * @param chatId Chat.
 * @param messageId Message to edit.
 * @param text Classic HTML text.
 * @param keyboard Buttons.
 * @returns Resolves once edited; throws like editMessageText.
 */
export async function editScreen(deps: BotDeps, chatId: number, messageId: number, text: string, keyboard: Keyboard): Promise<void> {
  try {
    await deps.client.call("editMessageText", { chat_id: chatId, message_id: messageId, rich_message: richOf(text, keyboard) });
    return;
  } catch (error) {
    if (error instanceof TelegramApiError && error.message.includes("not modified")) throw error;
    if (!richRefused(error)) throw error;
  }
  await deps.client.call("editMessageText", {
    chat_id: chatId,
    message_id: messageId,
    text: text.length > MAX_MESSAGE ? `${text.slice(0, MAX_MESSAGE)}…` : text,
    parse_mode: "HTML",
    link_preview_options: { is_disabled: true },
    reply_markup: { inline_keyboard: keyboard },
  });
}

/**
 * Sends a notice to another user in that user's language: `compose` runs with their language
 * active, so every `t()` inside it picks their side.
 *
 * @param deps Bot dependencies.
 * @param telegramId Recipient.
 * @param compose Builds the HTML text and optional keyboard.
 * @returns Resolves once sent; errors propagate like {@link send}.
 */
export async function sendInLang(deps: BotDeps, telegramId: number, compose: () => readonly [string, Keyboard?]): Promise<void> {
  const lang = langOf(await deps.store.getUser(telegramId).catch(() => null));
  await withLang(lang, async () => {
    const [text, keyboard] = compose();
    await send(deps, telegramId, text, keyboard);
  });
}

/**
 * Shows a screen, editing the pressed message when possible.
 *
 * @param deps Bot dependencies.
 * @param target Where to show it.
 * @param text HTML text.
 * @param keyboard Inline keyboard.
 * @returns Resolves once shown.
 */
export async function show(deps: BotDeps, target: Target, text: string, keyboard: Keyboard): Promise<void> {
  await showTracked(deps, target, text, keyboard);
}

/**
 * Like {@link show}, but reports which message now holds the screen so it can keep updating.
 *
 * @param deps Bot dependencies.
 * @param target Where to show it.
 * @param text HTML text.
 * @param keyboard Inline keyboard.
 * @returns The message id, or null when Telegram did not return one.
 */
export async function showTracked(deps: BotDeps, target: Target, text: string, keyboard: Keyboard): Promise<number | null> {
  if (target.messageId !== null) {
    try {
      await editScreen(deps, target.chatId, target.messageId, text, keyboard);
      return keepScreen(deps, target.chatId, target.messageId);
    } catch (error) {
      if (error instanceof TelegramApiError && error.message.includes("message is not modified")) return keepScreen(deps, target.chatId, target.messageId);
      // Photo messages cannot become text; fall through and send a new message.
    }
  }
  return replaceScreen(deps, target, await sendTracked(deps, target.chatId, text, keyboard));
}

/**
 * The one menu message each chat keeps on screen. Opening a menu edits it in place; when a
 * new message has to be sent instead (a command, or a photo that cannot become text), the
 * old one is deleted, so the chat never piles up stale menus. Notices sent with
 * {@link send}, such as delivered keys or payment updates, are never tracked or removed.
 */
const screens = new Map<number, number>();
const SCREEN_LIMIT = 50_000;

function keepScreen(deps: BotDeps, chatId: number, messageId: number): number {
  const previous = screens.get(chatId);
  if (previous !== undefined && previous !== messageId) void dropMessage(deps, chatId, previous);
  screens.delete(chatId);
  screens.set(chatId, messageId);
  if (screens.size > SCREEN_LIMIT) screens.delete(screens.keys().next().value as number);
  return messageId;
}

/**
 * Makes a message the chat's menu screen, deleting the one it replaces.
 *
 * @param deps Bot dependencies.
 * @param target Where it was shown; its message is deleted when it is not the new one.
 * @param sent The new screen's message id.
 * @returns The message id, or null.
 */
export async function trackScreen(deps: BotDeps, target: Target, sent: number | null): Promise<number | null> {
  return replaceScreen(deps, target, sent);
}

async function replaceScreen(deps: BotDeps, target: Target, sent: number | null): Promise<number | null> {
  if (sent === null) return null;
  if (target.messageId !== null && target.messageId !== sent) {
    // Deleted here, so keepScreen must not delete it a second time.
    if (screens.get(target.chatId) === target.messageId) screens.delete(target.chatId);
    void dropMessage(deps, target.chatId, target.messageId);
  }
  return keepScreen(deps, target.chatId, sent);
}

/**
 * Deletes a message, ignoring messages that are already gone or too old to delete.
 *
 * @param deps Bot dependencies.
 * @param chatId Chat.
 * @param messageId Message to delete.
 * @returns Resolves once tried.
 */
export async function dropMessage(deps: BotDeps, chatId: number, messageId: number): Promise<void> {
  await deps.client.call("deleteMessage", { chat_id: chatId, message_id: messageId }).catch(() => undefined);
}

/** A rich-message screen: HTML with headings, lists and button rows, and an optional photo banner. */
export interface RichScreen {
  /** Rich HTML for Bot API 10.1+ (`<h2>`, `<p>`, `<ul>`, `<tg-button-row>`). */
  readonly html: string;
  /** Classic HTML for clients or chats where rich messages fail. */
  readonly fallback: string;
  /** Extra button rows for the fallback, standing in for the in-text buttons. */
  readonly fallbackKeyboard?: Keyboard;
  /** Telegram file id of a photo shown above the text. */
  readonly bannerPhoto?: string | null;
}

/**
 * Shows a rich-message screen, editing the pressed message when possible. Falls back to a
 * classic HTML screen when Telegram rejects the rich message.
 *
 * @param deps Bot dependencies.
 * @param target Where to show it.
 * @param screen Rich and fallback content.
 * @param keyboard Inline keyboard under the message.
 * @returns The message id, or null when Telegram did not return one.
 */
export async function showRich(deps: BotDeps, target: Target, screen: RichScreen, keyboard: Keyboard): Promise<number | null> {
  const banner = screen.bannerPhoto ?? null;
  // Every button floats inside the message; nothing hangs under it.
  const html = `${screen.html}${keyboardHtml(keyboard, richLabel)}`;
  const rich = banner === null
    ? { html }
    : { html: `<img src="tg://photo?id=banner"/>${html}`, media: [{ id: "banner", media: { type: "photo", media: banner } }] };
  if (target.messageId !== null) {
    try {
      await deps.client.call("editMessageText", { chat_id: target.chatId, message_id: target.messageId, rich_message: rich });
      return keepScreen(deps, target.chatId, target.messageId);
    } catch (error) {
      if (error instanceof TelegramApiError && error.message.includes("message is not modified")) return keepScreen(deps, target.chatId, target.messageId);
    }
  }
  try {
    const sent = await deps.client.call<{ message_id?: number } | null>("sendRichMessage", { chat_id: target.chatId, rich_message: rich });
    return replaceScreen(deps, target, sent?.message_id ?? null);
  } catch (error) {
    console.warn(`[telegram] rich message refused, using classic layout: ${String(error).slice(0, 160)}`);
    return showTracked(deps, target, screen.fallback, [...(screen.fallbackKeyboard ?? []), ...keyboard]);
  }
}

/**
 * Lists every admin: the environment owners plus admins added from the bot.
 *
 * @param deps Bot dependencies.
 * @returns Admin Telegram ids.
 */
export async function adminIds(deps: BotDeps): Promise<number[]> {
  const extra = (await deps.store.getSetting("admin_ids"))?.split(",").map(Number).filter((id) => Number.isSafeInteger(id) && id > 0) ?? [];
  return [...new Set([...deps.config.adminIds, ...extra])];
}

/**
 * Checks admin rights. Every admin action re-checks this; callback data is never trusted.
 *
 * @param deps Bot dependencies.
 * @param telegramId User to check.
 * @returns Whether the user is an admin.
 */
export async function isAdmin(deps: BotDeps, telegramId: number): Promise<boolean> {
  return (await adminIds(deps)).includes(telegramId);
}

/**
 * Notifies every admin; one unreachable admin never blocks the others.
 *
 * @param deps Bot dependencies.
 * @param text HTML text.
 * @param keyboard Optional keyboard.
 * @returns Resolves once all attempts finish.
 */
/**
 * Sends a photo with its caption and buttons as one rich message (photo on top, buttons
 * inside), falling back to a classic photo message.
 *
 * @param deps Bot dependencies.
 * @param chatId Chat.
 * @param photo Telegram file id.
 * @param caption Classic HTML caption.
 * @param keyboard Buttons.
 * @returns The message id, or null.
 */
export async function sendPhotoScreen(deps: BotDeps, chatId: number, photo: string, caption: string, keyboard: Keyboard): Promise<number | null> {
  try {
    const sent = await deps.client.call<{ message_id?: number } | null>("sendRichMessage", { chat_id: chatId, rich_message: { ...richOf(caption, keyboard, `<img src="tg://photo?id=pic"/>`), media: [{ id: "pic", media: { type: "photo", media: photo } }] } });
    return sent?.message_id ?? null;
  } catch (error) {
    if (!richRefused(error)) throw error;
  }
  const sent = await deps.client.call<{ message_id?: number } | null>("sendPhoto", { chat_id: chatId, photo, caption, parse_mode: "HTML", reply_markup: { inline_keyboard: keyboard } });
  return sent?.message_id ?? null;
}

export async function notifyAdmins(deps: BotDeps, text: string, keyboard?: Keyboard): Promise<void> {
  for (const id of await adminIds(deps)) {
    await send(deps, id, text, keyboard).catch((error: unknown) => console.warn(`[telegram] admin notify failed: ${String(error)}`));
  }
}

/** Telegram refuses URL buttons that point at localhost or plain hosts. */
export function isPublicUrl(origin: string): boolean {
  try {
    const url = new URL(origin);
    return url.protocol === "https:" && url.hostname.includes(".");
  } catch {
    return false;
  }
}
