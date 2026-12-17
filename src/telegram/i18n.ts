import { AsyncLocalStorage } from "node:async_hooks";

import type { BotUser } from "./store.js";

/** Bot languages a buyer can pick on their first /start. */
export type Lang = "id" | "en";

/**
 * The language to talk to a user in. Indonesian until they pick, since most buyers are Indonesian.
 *
 * @param user The bot user, or null.
 * @returns The user's language.
 */
export function langOf(user: Pick<BotUser, "language"> | null): Lang {
  return user?.language ?? "id";
}

/**
 * Picks the Indonesian or English text.
 *
 * @param lang Language.
 * @param id Indonesian text.
 * @param en English text.
 * @returns The text for `lang`.
 */
export function L(lang: Lang, id: string, en: string): string {
  return lang === "en" ? en : id;
}

const current = new AsyncLocalStorage<Lang>();

/**
 * Runs `fn` with `lang` as the language of every {@link t} call inside it, across awaits.
 * Each update is handled inside its user's language; notices to another user run in theirs.
 *
 * @param lang Language.
 * @param fn Work to run.
 * @returns What `fn` returns.
 */
export function withLang<T>(lang: Lang, fn: () => T): T {
  return current.run(lang, fn);
}

/** The language of the update or notice being handled; Indonesian outside one. */
export function currentLang(): Lang {
  return current.getStore() ?? "id";
}

/**
 * Picks the Indonesian or English text for the user being served.
 *
 * @param id Indonesian text.
 * @param en English text.
 * @returns The text in the current language.
 */
export function t(id: string, en: string): string {
  return currentLang() === "en" ? en : id;
}

/** Commands for the "/" menu, per language; the Indonesian list is the default for everyone else. */
export const BUYER_COMMANDS: Readonly<Record<Lang, ReadonlyArray<{ command: string; description: string }>>> = {
  id: [
    { command: "start", description: "🏠 Menu utama" },
    { command: "beli", description: "🛒 Lihat & beli paket" },
    { command: "key", description: "🔑 API key kamu" },
    { command: "live", description: "📊 Pemakaian realtime" },
    { command: "statusmodel", description: "📈 Status semua model" },
    { command: "model", description: "🧠 Daftar & ID model" },
    { command: "trial", description: "🆓 Coba gratis" },
    { command: "promo", description: "🎁 Promo berjalan" },
    { command: "undang", description: "👥 Undang teman, dapat bonus" },
    { command: "tiket", description: "💬 Chat dengan admin" },
    { command: "bahasa", description: "🌐 Ganti bahasa / Language" },
    { command: "bantuan", description: "🆘 Bantuan" },
    { command: "batal", description: "↩️ Batalkan input" },
  ],
  en: [
    { command: "start", description: "🏠 Main menu" },
    { command: "beli", description: "🛒 See & buy plans" },
    { command: "key", description: "🔑 Your API keys" },
    { command: "live", description: "📊 Live usage" },
    { command: "statusmodel", description: "📈 Status of every model" },
    { command: "model", description: "🧠 Models & IDs" },
    { command: "trial", description: "🆓 Free trial" },
    { command: "promo", description: "🎁 Running promos" },
    { command: "undang", description: "👥 Invite friends, earn bonus" },
    { command: "tiket", description: "💬 Chat with the admin" },
    { command: "bahasa", description: "🌐 Language / Bahasa" },
    { command: "bantuan", description: "🆘 Help" },
    { command: "batal", description: "↩️ Cancel input" },
  ],
};

/** Bot profile texts per language (description up to 512 characters, short up to 120). */
export const PROFILE: Readonly<Record<Lang, { readonly description: string; readonly short: string }>> = {
  id: {
    short: "Satu API key untuk puluhan model AI. Unlimited mulai Rp5.000, kompatibel OpenAI & Anthropic, bayar QRIS.",
    description: "Oh My Router - AI Gateway\n\nSatu API key, puluhan model AI. Satu endpoint yang langsung jalan di SDK OpenAI & Anthropic.\n\n♾️ Unlimited - pakai sepuasnya sampai masa aktif habis\n⚡️ Cukup ganti base URL + key, kodemu langsung jalan\n🧠 Semua model di satu tempat, tanpa ganti-ganti akun\n💳 Bayar QRIS, key dikirim ke chat ini\n🔑 Cek pemakaian, kelola & perpanjang key dari sini\n\nMulai Rp5.000/hari. Tekan Mulai untuk lihat paket.",
  },
  en: {
    short: "One API key for dozens of AI models. Unlimited from Rp5,000, OpenAI & Anthropic compatible, pay with QRIS.",
    description: "Oh My Router - AI Gateway\n\nOne API key, dozens of AI models. One endpoint that works with the OpenAI & Anthropic SDKs.\n\n♾️ Unlimited - use it freely until your plan ends\n⚡️ Swap the base URL + key and your code just runs\n🧠 Every model in one place, no account juggling\n💳 Pay with QRIS, your key arrives in this chat\n🔑 Check usage, manage & renew keys right here\n\nFrom Rp5,000/day. Tap Start to see the plans.",
  },
};
