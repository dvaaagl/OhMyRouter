// Closes and reopens the shop: no new purchases or renewals while closed, existing keys keep working.
import type { Keyboard } from "./client.js";
import { show, type BotDeps, type Target } from "./context.js";
import { dateTime, E } from "./format.js";
import { t } from "./i18n.js";

const SETTING = "shop_closed";

/**
 * Reads when the shop was closed.
 *
 * @param deps Bot dependencies.
 * @returns ISO time of closing, or null while the shop is open.
 */
export async function shopClosedSince(deps: Pick<BotDeps, "store">): Promise<string | null> {
  return deps.store.getSetting(SETTING);
}

/**
 * Opens or closes the shop. Repeating the current state changes nothing.
 *
 * @param deps Bot dependencies.
 * @param open Whether buyers can buy.
 * @returns Whether the state changed.
 */
export async function setShopOpen(deps: Pick<BotDeps, "store">, open: boolean): Promise<boolean> {
  if (((await shopClosedSince(deps)) === null) === open) return false;
  await deps.store.setSetting(SETTING, open ? null : new Date().toISOString());
  return true;
}

/**
 * Shows the closed notice in place of a purchase screen.
 *
 * @param deps Bot dependencies.
 * @param target Where to respond.
 * @returns True when the shop is closed and the caller must stop.
 */
export async function refuseWhenClosed(deps: BotDeps, target: Target): Promise<boolean> {
  if ((await shopClosedSince(deps)) === null) return false;
  await show(deps, target, `🔴 <b>${t("Toko sedang tutup", "The shop is closed")}</b>\n\n${t("Pembelian dan perpanjangan belum bisa dilakukan sekarang. Key yang masih aktif tetap jalan seperti biasa.\n\nCoba lagi nanti, ya.", "New purchases and renewals are paused for now. Active keys keep working as usual.\n\nPlease try again later.")}`, [
    [{ text: t("🔑 Key saya", "🔑 My keys"), callback_data: "k:list" }, { text: t("🆘 Bantuan", "🆘 Help"), callback_data: "h:help" }],
    [{ text: t("🏠 Menu utama", "🏠 Main menu"), callback_data: "m:home" }],
  ]);
  return true;
}

/**
 * Admin screen with the shop state and its switch.
 *
 * @param deps Bot dependencies.
 * @param target Where to respond.
 * @returns Resolves once shown.
 */
export async function showShopSwitch(deps: BotDeps, target: Target): Promise<void> {
  const since = await shopClosedSince(deps);
  const back: Keyboard[number] = [{ text: "⬅️ Panel penjual", callback_data: "a:home" }];
  if (since !== null) {
    return show(deps, target, `🔴 <b>Toko TUTUP</b>\nSejak ${dateTime(since)}.\n\nPembeli tidak bisa membeli atau memperpanjang. Key yang aktif tetap jalan.`, [[{ text: "🟢 Buka toko", callback_data: "a:shopY", style: "success" }], back]);
  }
  await show(deps, target, `${E.ok} <b>Toko BUKA</b>\nPembeli bisa membeli dan memperpanjang.\n\n<b>Kalau ditutup:</b>\n• Semua pembelian dan perpanjangan ditolak.\n• Key yang aktif tetap jalan.\n• Pesanan yang sudah dibuat masih bisa dibayar dan diproses.\n• Kamu tetap bisa memberi paket lewat /grant.`, [[{ text: "🔴 Tutup toko sekarang", callback_data: "a:shopN", style: "danger" }], back]);
}
