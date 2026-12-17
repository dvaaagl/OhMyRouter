// Join gate: new users must join the store's channel and discussion group before using the bot.
// The bot must be an admin in each chat so getChatMember can see members.
import type { InlineButton } from "./client.js";
import { send, show, toast, type BotDeps, type Target } from "./context.js";
import { esc } from "./format.js";
import { t } from "./i18n.js";

/** Default required chats; admins can change them in `store_settings.required_chats`. */
export const DEFAULT_REQUIRED_CHATS = "@omop_channel,@OmopDiscussions";

const JOINED_TTL_MS = 10 * 60_000;
const MEMBER_STATUSES = new Set(["creator", "administrator", "member"]);

/** Members confirmed recently, so every tap does not cost one API call per chat. */
const joinedCache = new Map<number, number>();
/** Chats the bot could not check; reported to admins once per process. */
const reportedBroken = new Set<string>();

/**
 * Parses the stored list into `@username` handles.
 *
 * @param raw Comma-separated handles or t.me links.
 * @returns Clean handles.
 */
export function parseRequiredChats(raw: string | null): string[] {
  const value = raw === null ? DEFAULT_REQUIRED_CHATS : raw;
  return value
    .split(/[,\s]+/)
    .map((item) => item.trim().replace(/^https?:\/\/t\.me\//i, "").replace(/^t\.me\//i, "").replace(/^@/, ""))
    .filter((item) => /^[A-Za-z0-9_]{4,64}$/.test(item))
    .map((item) => `@${item}`);
}

async function requiredChats(deps: BotDeps): Promise<string[]> {
  if ((await deps.store.getSetting("join_gate")) === "off") return [];
  return parseRequiredChats(await deps.store.getSetting("required_chats"));
}

/**
 * Chats the user has not joined yet. A chat the bot cannot read (not admin, wrong handle)
 * does not lock users out; admins are told once instead.
 *
 * @param deps Bot dependencies.
 * @param telegramId User.
 * @returns Handles still to join, empty when the user may continue.
 */
export async function missingChats(deps: BotDeps, telegramId: number): Promise<string[]> {
  const chats = await requiredChats(deps);
  if (chats.length === 0) return [];
  const until = joinedCache.get(telegramId);
  if (until !== undefined && until > Date.now()) return [];
  const missing: string[] = [];
  for (const chat of chats) {
    try {
      const member = await deps.client.call<{ status: string; is_member?: boolean }>("getChatMember", { chat_id: chat, user_id: telegramId });
      const inside = MEMBER_STATUSES.has(member.status) || (member.status === "restricted" && member.is_member === true);
      if (!inside) missing.push(chat);
    } catch (error) {
      if (!reportedBroken.has(chat)) {
        reportedBroken.add(chat);
        console.warn(`[telegram] join gate cannot check ${chat}: ${String(error)}`);
      }
    }
  }
  if (missing.length === 0) {
    if (joinedCache.size > 50_000) joinedCache.clear();
    joinedCache.set(telegramId, Date.now() + JOINED_TTL_MS);
  }
  return missing;
}

/** Forgets a user's cached membership (after leaving, or a settings change). */
export function forgetMembership(telegramId?: number): void {
  if (telegramId === undefined) joinedCache.clear();
  else joinedCache.delete(telegramId);
}

/**
 * Shows the join screen.
 *
 * @param deps Bot dependencies.
 * @param target Where to render.
 * @param missing Chats still to join.
 * @param fresh Send a new message instead of editing.
 */
export async function showJoinGate(deps: BotDeps, target: Target, missing: readonly string[], fresh = false): Promise<void> {
  const rows: InlineButton[][] = missing.map((chat, index) => [{ text: `${index === 0 ? "📢" : "💬"} Join ${chat}`, url: `https://t.me/${chat.slice(1)}` }]);
  rows.push([{ text: t("✅ Sudah join semua, cek lagi", "✅ Joined them all, check again"), callback_data: "j:check", style: "success" }]);
  const list = missing.map((chat) => `• ${esc(chat)}`).join("\n");
  const text = t(
    `👋 <b>Selamat datang!</b>\n\nSebelum mulai, join dulu channel dan grup diskusi kami supaya dapat info update, promo, dan bantuan:\n\n${list}\n\nSetelah join semuanya, tekan <b>Sudah join semua</b>.`,
    `👋 <b>Welcome!</b>\n\nBefore you start, join our channel and discussion group for updates, promos and help:\n\n${list}\n\nOnce you have joined them all, tap <b>Joined them all</b>.`,
  );
  // A fresh gate is a new screen; it replaces the previous one like any other menu.
  await show(deps, fresh ? { chatId: target.chatId, messageId: null } : target, text, rows);
}

/**
 * Handles the "check again" button.
 *
 * @param deps Bot dependencies.
 * @param target Where to render.
 * @param telegramId User.
 * @returns True when the user may continue.
 */
export async function recheckJoin(deps: BotDeps, target: Target, telegramId: number): Promise<boolean> {
  forgetMembership(telegramId);
  const missing = await missingChats(deps, telegramId);
  if (missing.length === 0) {
    await toast(deps, target, t("Terima kasih sudah join!", "Thanks for joining!"));
    return true;
  }
  await toast(deps, target, `${t("Belum join", "Not joined yet")}: ${missing.join(", ")}`, true);
  await showJoinGate(deps, target, missing);
  return false;
}
