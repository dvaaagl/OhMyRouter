import { send, type BotDeps } from "./context.js";
import { dateTime, E, esc, tokens } from "./format.js";
import type { StoreOrder } from "./store.js";

/** What a referrer earns when an invited friend pays for the first time. */
export interface ReferralSettings {
  readonly enabled: boolean;
  readonly days: number;
  /** Added only when the rewarded key is a per-token key. */
  readonly tokens: number;
}

export const DEFAULT_REFERRAL: ReferralSettings = { enabled: true, days: 3, tokens: 1_000_000 };

/**
 * Reads a JSON setting, keeping the default for anything missing or of the wrong type.
 *
 * @param raw Stored value.
 * @param defaults Complete defaults.
 * @returns The settings.
 */
export function readSettings<T extends object>(raw: string | null, defaults: T): T {
  if (raw === null) return defaults;
  try {
    const parsed = JSON.parse(raw) as Partial<T>;
    return Object.fromEntries(Object.entries(defaults).map(([key, value]) => {
      const stored = parsed[key as keyof T];
      return [key, typeof stored === typeof value ? stored : value];
    })) as T;
  } catch {
    return defaults;
  }
}

/** @param deps Bot dependencies. @returns Current referral terms. */
export async function referralSettings(deps: BotDeps): Promise<ReferralSettings> {
  return readSettings(await deps.store.getSetting("referral"), DEFAULT_REFERRAL);
}

/** Pays a referrer's waiting bonuses, if they have a running key to put them on. */
async function payOut(deps: BotDeps, referrerId: number, settings: ReferralSettings): Promise<boolean> {
  const reward = await deps.shop.payReferrals(referrerId, settings.days, settings.tokens);
  if (reward === null) return false;
  deps.abuse?.invalidate(reward.apiKeyId);
  const extra = reward.isToken && settings.tokens > 0 ? ` dan <b>+${tokens(settings.tokens * reward.friends)} token</b>` : "";
  await send(deps, referrerId, `${E.party} <b>Bonus undangan masuk!</b>\n\n${reward.friends} teman yang kamu undang sudah membeli paket.\n${E.promo} <b>+${settings.days * reward.friends} hari</b>${extra} untuk key <code>${esc(reward.keyPrefix)}…</code>, aktif sampai ${dateTime(reward.expiresAt)}.`, [[{ text: "🔑 Key saya", callback_data: "k:list" }, { text: "👥 Undang lagi", callback_data: "r:home" }]]).catch(() => undefined);
  return true;
}

/**
 * Settles referrals after an order was fulfilled: the buyer's first payment earns their referrer
 * a bonus, and the buyer's own waiting bonuses land on the key they just bought. Never throws,
 * because the buyer already has their key.
 *
 * @param deps Bot dependencies.
 * @param order The fulfilled order. Free orders earn nothing.
 * @returns Resolves once settled.
 */
export async function settleReferrals(deps: BotDeps, order: StoreOrder): Promise<void> {
  try {
    const settings = await referralSettings(deps);
    if (!settings.enabled) return;
    if (order.amountIdr > 0) {
      const referrerId = await deps.shop.qualifyReferral(order.telegramId, order.id);
      if (referrerId !== null && !(await payOut(deps, referrerId, settings))) {
        await send(deps, referrerId, `${E.promo} <b>Temanmu baru saja membeli paket!</b>\n\nBonus <b>+${settings.days} hari</b> kamu sudah disimpan dan otomatis masuk begitu kamu membeli paket.`, [[{ text: "🛒 Beli paket", callback_data: "m:buy", style: "success" }]]).catch(() => undefined);
      }
    }
    await payOut(deps, order.telegramId, settings);
  } catch (error) {
    console.warn(`[telegram] referral settlement failed for ${order.id}: ${String(error)}`);
  }
}
