import type { PublicCatalogPort } from "../api/v1.js";
import type { TelemetryPipeline } from "../persistence/telemetry/pipeline.js";
import { TelegramApiError, type Keyboard, type TelegramClient } from "./client.js";
import type { PaymentGateway } from "./payments.js";
import type { ShopRepository } from "./shop-repo.js";
import type { StoreRepository } from "./store.js";
import type { AbuseService } from "../console/services/abuse.js";
import type { SaweriaConfig } from "./saweria.js";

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
  const sent = await deps.client.call<{ message_id?: number } | null>("sendMessage", {
    chat_id: chatId,
    text: text.length > MAX_MESSAGE ? `${text.slice(0, MAX_MESSAGE)}…` : text,
    parse_mode: "HTML",
    link_preview_options: { is_disabled: true },
    ...(keyboard === undefined ? {} : { reply_markup: { inline_keyboard: keyboard } }),
  });
  return sent?.message_id ?? null;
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
      await deps.client.call("editMessageText", {
        chat_id: target.chatId,
        message_id: target.messageId,
        text: text.length > MAX_MESSAGE ? `${text.slice(0, MAX_MESSAGE)}…` : text,
        parse_mode: "HTML",
        link_preview_options: { is_disabled: true },
        reply_markup: { inline_keyboard: keyboard },
      });
      return target.messageId;
    } catch (error) {
      if (error instanceof TelegramApiError && error.message.includes("message is not modified")) return target.messageId;
      // Photo messages cannot become text; fall through and send a new message.
    }
  }
  return sendTracked(deps, target.chatId, text, keyboard);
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
