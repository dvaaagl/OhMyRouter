// Telegram screens and notices for fair use and key suspension. Every action goes through the
// shared AbuseService, so the web console sees exactly the same state.
import type { InlineButton, Keyboard } from "./client.js";
import { notifyAdmins, send, show, toast, type BotDeps, type Target } from "./context.js";
import { DIV, E, bar, dateTime, esc, tokens } from "./format.js";
import type { AbuseEvent } from "../runtime/abuse/monitor.js";
import type { AbuseNotice } from "../console/services/abuse.js";
import type { UsageRow } from "../persistence/repositories/abuse.js";

const ABUSE_HOME: InlineButton = { text: "🚨 Abuse", callback_data: "a:ab" };
const ADMIN_HOME: InlineButton = { text: "🛠 Panel penjual", callback_data: "a:home" };

/** Human label for a suspension reason. */
export function reasonLabel(reason: string | null): string {
  switch (reason) {
    case "fair_use": return "Melebihi batas wajar pemakaian harian paket";
    case "hammering": return "Request berlebihan, melebihi batas paralel/RPM paket";
    case "key_sharing": return "Key dipakai di terlalu banyak IP (dibagikan)";
    case "admin": return "Ditangguhkan admin";
    default: return reason ?? "-";
  }
}

const who = (row: { readonly username: string | null; readonly telegramId: number | null; readonly firstName?: string | null }): string =>
  row.username !== null ? `@${row.username}` : row.firstName ? row.firstName : row.telegramId !== null ? String(row.telegramId) : "tanpa pemilik";

const pct = (used: number, budget: number | null): string => (budget === null || budget <= 0 ? "" : ` · <b>${Math.round((used / budget) * 100)}%</b>`);

function usageLine(row: UsageRow): string {
  const ratio = row.budget === null || row.budget <= 0 ? null : row.weightedTokens / row.budget;
  return `${row.suspended ? "🚫" : ratio !== null && ratio >= 1 ? "🔴" : ratio !== null && ratio >= 0.8 ? "🟠" : "🟢"} <code>${esc(row.keyPrefix)}…</code> · ${esc(who(row))}\n` +
    `   ${tokens(row.weightedTokens)}${row.budget === null ? " · tanpa batas" : ` / ${tokens(row.budget)}`}${pct(row.weightedTokens, row.budget)} · ${row.requests} req${row.rejected > 0 ? ` · ${row.rejected} ditolak` : ""}` +
    (ratio === null ? "" : `\n   ${bar(Math.min(1, ratio))}`);
}

/**
 * The abuse home screen for admins.
 *
 * @param deps Bot dependencies.
 * @param target Where to render.
 */
export async function showAbuseHome(deps: BotDeps, target: Target): Promise<void> {
  if (deps.abuse === null) return show(deps, target, "Fitur abuse belum aktif.", [[ADMIN_HOME]]);
  const overview = await deps.abuse.overview();
  const p = overview.policy;
  const text = [
    `🚨 <b>Abuse & Fair Use</b>  ·  ${esc(overview.today)} WIB`,
    "",
    `🚫 Key ditangguhkan: <b>${overview.suspended.length}</b>`,
    `📉 Pemakaian abnormal hari ini: <b>${overview.abnormal.length}</b>`,
    DIV,
    `<b>Aturan</b>`,
    `Auto-ban: <b>${p.autoSuspend ? "ON" : "OFF"}</b>`,
    `Peringatan di <b>${Math.round(p.warnAt * 100)}%</b> batas harian`,
    `Hammering: ≥ <b>${p.hammerRejects}</b> tolakan RPM/paralel / ${Math.round(p.windowMs / 60_000)} mnt`,
    `Key sharing: ≥ <b>${p.sharingRejects}</b> tolakan IP / ${Math.round(p.windowMs / 60_000)} mnt`,
    `Token cache dihitung <b>${Math.round(p.cachedWeight * 100)}%</b>`,
    `Unban mandiri pembeli: maks <b>${p.selfUnbanMax}x</b>`,
  ].join("\n");
  await show(deps, target, text, [
    [{ text: `🚫 Ditangguhkan (${overview.suspended.length})`, callback_data: "a:sus", ...(overview.suspended.length > 0 ? { style: "danger" as const } : {}) }, { text: `📉 Abnormal (${overview.abnormal.length})`, callback_data: "a:abn" }],
    [{ text: "📊 Pemakaian hari ini", callback_data: "a:use" }, { text: "🧾 Riwayat", callback_data: "a:abe" }],
    [{ text: "⚙️ Aturan auto-ban", callback_data: "a:abp" }, { text: "🔄 Segarkan", callback_data: "a:ab" }],
    [ADMIN_HOME],
  ]);
}

/**
 * Lists suspended keys with one-tap unban.
 *
 * @param deps Bot dependencies.
 * @param target Where to render.
 */
export async function showSuspended(deps: BotDeps, target: Target): Promise<void> {
  if (deps.abuse === null) return;
  const rows = await deps.abuse.suspended(15);
  const max = deps.abuse.policy().selfUnbanMax;
  const text = rows.length === 0
    ? "🚫 <b>Key ditangguhkan</b>\n\nTidak ada key yang ditangguhkan."
    : `🚫 <b>Key ditangguhkan</b>\n\n${rows.map((row) => `<code>${esc(row.keyPrefix)}…</code> · ${esc(who(row))}\n   ${esc(reasonLabel(row.reason))}\n   ${esc(row.detail ?? "")}\n   ${E.clock} ${dateTime(row.suspendedAt)} · unban mandiri ${row.selfUnbanCount}/${max}`).join(`\n${DIV}\n`)}`;
  await show(deps, target, text, [
    ...rows.map((row): InlineButton[] => [
      { text: `🔓 Unban ${row.keyPrefix}…`, callback_data: `a:unb:${row.apiKeyId}`, style: "success" },
      ...(row.telegramId === null ? [] : [{ text: "👤 Pembeli", callback_data: `a:u:${row.telegramId}` }]),
    ]),
    [{ text: "🔄 Segarkan", callback_data: "a:sus" }, ABUSE_HOME],
  ]);
}

async function showUsage(deps: BotDeps, target: Target, abnormal: boolean): Promise<void> {
  if (deps.abuse === null) return;
  const rows = abnormal ? await deps.abuse.abnormal(15) : await deps.abuse.topUsage(15);
  const title = abnormal ? "📉 <b>Pemakaian abnormal</b>\n<i>Key di atas batas peringatan, atau banyak ditolak hari ini.</i>" : "📊 <b>Pemakaian hari ini</b>\n<i>Token berbobot (cache dihitung sebagian), urut terbesar.</i>";
  await show(deps, target, `${title}\n\n${rows.length === 0 ? "Belum ada data." : rows.map(usageLine).join(`\n${DIV}\n`)}`, [
    ...rows.filter((row) => !row.suspended).slice(0, 6).map((row): InlineButton[] => [
      { text: `⛔ Suspend ${row.keyPrefix}…`, callback_data: `a:ksus:${row.apiKeyId}`, style: "danger" },
      ...(row.telegramId === null ? [] : [{ text: "👤", callback_data: `a:u:${row.telegramId}` }]),
    ]),
    [{ text: "🔄 Segarkan", callback_data: abnormal ? "a:abn" : "a:use" }, ABUSE_HOME],
  ]);
}

async function showEvents(deps: BotDeps, target: Target): Promise<void> {
  if (deps.abuse === null) return;
  const events = await deps.abuse.events(20);
  const actor = (value: string): string => (value === "auto" ? "🤖 otomatis" : value.startsWith("self:") ? "🙋 pembeli" : value.startsWith("admin:") ? `👮 ${value.slice(6)}` : value);
  await show(deps, target, `🧾 <b>Riwayat suspend & unban</b>\n\n${events.length === 0 ? "Belum ada." : events.map((event) => `${event.action === "SUSPEND" ? "🚫" : "🔓"} <code>${esc(event.keyPrefix ?? event.apiKeyId)}…</code> · ${actor(event.actor)}\n   ${event.action === "SUSPEND" ? esc(reasonLabel(event.reason)) : "dibuka"} · ${dateTime(event.createdAt)}`).join("\n")}`, [
    [{ text: "🔄 Segarkan", callback_data: "a:abe" }, ABUSE_HOME],
  ]);
}

async function showPolicy(deps: BotDeps, target: Target): Promise<void> {
  if (deps.abuse === null) return;
  const p = deps.abuse.policy();
  const choice = (label: string, data: string, selected: boolean): InlineButton => ({ text: `${selected ? "✅ " : ""}${label}`, callback_data: data });
  await show(deps, target, [
    "⚙️ <b>Aturan auto-ban</b>",
    "<i>Berlaku langsung untuk bot dan console web.</i>",
    "",
    `Auto-ban: <b>${p.autoSuspend ? "ON" : "OFF"}</b> (OFF = kuota tetap dibatasi 429, tanpa ban)`,
    `Peringatan: <b>${Math.round(p.warnAt * 100)}%</b>`,
    `Unban mandiri: <b>${p.selfUnbanMax}x</b> per masa aktif (reset saat perpanjang)`,
    `Token cache: <b>${Math.round(p.cachedWeight * 100)}%</b>`,
    `Hammering: <b>${p.hammerRejects}</b> · Sharing: <b>${p.sharingRejects}</b> tolakan / ${Math.round(p.windowMs / 60_000)} mnt`,
  ].join("\n"), [
    [p.autoSuspend ? { text: "🔴 Matikan auto-ban", callback_data: "a:abt:auto:0", style: "danger" } : { text: "🟢 Nyalakan auto-ban", callback_data: "a:abt:auto:1", style: "success" }],
    [choice("Peringatan 70%", "a:abt:warn:0.7", p.warnAt === 0.7), choice("80%", "a:abt:warn:0.8", p.warnAt === 0.8), choice("90%", "a:abt:warn:0.9", p.warnAt === 0.9)],
    [choice("Unban 1x", "a:abt:sum:1", p.selfUnbanMax === 1), choice("3x", "a:abt:sum:3", p.selfUnbanMax === 3), choice("5x", "a:abt:sum:5", p.selfUnbanMax === 5)],
    [choice("Cache 0%", "a:abt:cw:0", p.cachedWeight === 0), choice("10%", "a:abt:cw:0.1", p.cachedWeight === 0.1), choice("25%", "a:abt:cw:0.25", p.cachedWeight === 0.25), choice("100%", "a:abt:cw:1", p.cachedWeight === 1)],
    [choice("Hammer 150", "a:abt:ham:150", p.hammerRejects === 150), choice("300", "a:abt:ham:300", p.hammerRejects === 300), choice("600", "a:abt:ham:600", p.hammerRejects === 600)],
    [choice("Sharing 15", "a:abt:shr:15", p.sharingRejects === 15), choice("30", "a:abt:shr:30", p.sharingRejects === 30), choice("60", "a:abt:shr:60", p.sharingRejects === 60)],
    [ABUSE_HOME],
  ]);
}

const POLICY_FIELDS: Readonly<Record<string, "autoSuspend" | "warnAt" | "selfUnbanMax" | "cachedWeight" | "hammerRejects" | "sharingRejects">> = {
  auto: "autoSuspend", warn: "warnAt", sum: "selfUnbanMax", cw: "cachedWeight", ham: "hammerRejects", shr: "sharingRejects",
};

const BUDGET_PRESETS = [1_000_000, 3_000_000, 5_000_000, 10_000_000, 20_000_000, 50_000_000];

/**
 * Routes `a:` callbacks that belong to abuse control. Returns false when the action is not one.
 *
 * @param deps Bot dependencies.
 * @param target Where to render.
 * @param adminId Admin Telegram id.
 * @param action First segment after `a:`.
 * @param args Remaining segments.
 * @param showUserById Renders the admin's buyer card, after per-key changes made from it.
 * @returns Whether the action was handled.
 */
export async function handleAbuseAdminCallback(deps: BotDeps, target: Target, adminId: number, action: string, args: readonly string[], showUserById: (telegramId: number) => Promise<void>): Promise<boolean> {
  const abuse = deps.abuse;
  const [a, b] = args;
  const rerender = async (apiKeyId: string): Promise<void> => {
    const owner = (await abuse?.describe(apiKeyId))?.ownerTelegramId ?? null;
    if (owner === null) await showAbuseHome(deps, target);
    else await showUserById(owner);
  };
  switch (action) {
    case "ab": await showAbuseHome(deps, target); return true;
    case "sus": await showSuspended(deps, target); return true;
    case "abn": await showUsage(deps, target, true); return true;
    case "use": await showUsage(deps, target, false); return true;
    case "abe": await showEvents(deps, target); return true;
    case "abp": await showPolicy(deps, target); return true;
    case "abt": {
      const field = POLICY_FIELDS[a ?? ""];
      if (abuse === null || field === undefined || b === undefined) return true;
      await abuse.updatePolicy({ [field]: field === "autoSuspend" ? b === "1" : Number(b) });
      await toast(deps, target, "Aturan disimpan");
      await showPolicy(deps, target);
      return true;
    }
    case "unb": {
      if (abuse === null || a === undefined) return true;
      const result = await abuse.unban(a, { kind: "admin", id: String(adminId) });
      await toast(deps, target, result.ok ? "Key dibuka" : result.reason === "not_suspended" ? "Key tidak sedang ditangguhkan" : "Key tidak ditemukan", !result.ok);
      await showSuspended(deps, target);
      return true;
    }
    case "ksus": {
      if (a === undefined) return true;
      await show(deps, target, "⛔ <b>Suspend key ini?</b>\nKey langsung ditolak (403) dan pembeli diberi tahu. Pembeli tetap bisa unban mandiri sesuai jatah, atau admin bisa membukanya.", [
        [{ text: "⚠️ Ya, suspend", callback_data: `a:ksusY:${a}`, style: "danger" }],
        [{ text: "⬅️ Batal", callback_data: "a:abn" }],
      ]);
      return true;
    }
    case "ksusY": {
      if (abuse === null || a === undefined) return true;
      const applied = await abuse.suspend(a, String(adminId), "Ditangguhkan admin karena pemakaian tidak wajar");
      await toast(deps, target, applied ? "Key disuspend" : "Key sudah ditangguhkan");
      await showSuspended(deps, target);
      return true;
    }
    case "kfu": {
      if (abuse === null || a === undefined) return true;
      const info = await abuse.describe(a);
      await show(deps, target, `📏 <b>Batas wajar harian key</b> <code>${esc(info?.keyPrefix ?? a)}…</code>\nToken berbobot per hari (00:00 WIB). Menimpa batas dari paket untuk key ini saja.`, [
        ...[BUDGET_PRESETS.slice(0, 3), BUDGET_PRESETS.slice(3)].map((row) => row.map((value): InlineButton => ({ text: tokens(value), callback_data: `a:kfuS:${a}:${value}` }))),
        [{ text: "♾ Tanpa batas", callback_data: `a:kfuS:${a}:0` }],
        [{ text: "⬅️ Kembali", callback_data: info?.ownerTelegramId == null ? "a:ab" : `a:u:${info.ownerTelegramId}` }],
      ]);
      return true;
    }
    case "kfuS": {
      if (abuse === null || a === undefined || b === undefined) return true;
      const value = Number(b);
      await abuse.setKeyBudget(a, Number.isFinite(value) && value > 0 ? value : null);
      await toast(deps, target, "Batas disimpan");
      await rerender(a);
      return true;
    }
    case "kur": {
      if (abuse === null || a === undefined) return true;
      await abuse.resetSelfUnbans(a);
      await toast(deps, target, "Jatah unban mandiri direset");
      await rerender(a);
      return true;
    }
    default:
      return false;
  }
}

/**
 * Buttons for one key on the admin's buyer card.
 *
 * @param key Key state.
 * @returns One row of buttons.
 */
export function adminKeyAbuseButtons(key: { readonly apiKeyId: string; readonly keyPrefix: string; readonly suspended: boolean }): InlineButton[] {
  return [
    key.suspended ? { text: `🔓 Unban ${key.keyPrefix}…`, callback_data: `a:unb:${key.apiKeyId}`, style: "success" } : { text: `⛔ Suspend ${key.keyPrefix}…`, callback_data: `a:ksus:${key.apiKeyId}`, style: "danger" },
    { text: "📏 Batas", callback_data: `a:kfu:${key.apiKeyId}` },
    { text: "♻️ Reset unban", callback_data: `a:kur:${key.apiKeyId}` },
  ];
}

/**
 * The buyer's self-unban. Ownership, the limit and the counter are enforced in one statement.
 *
 * @param deps Bot dependencies.
 * @param target Where to render.
 * @param telegramId Buyer.
 * @param apiKeyId Key id.
 * @returns Resolves after replying.
 */
export async function buyerUnban(deps: BotDeps, target: Target, telegramId: number, apiKeyId: string): Promise<void> {
  if (deps.abuse === null) return;
  const result = await deps.abuse.unban(apiKeyId, { kind: "self", telegramId });
  const max = deps.abuse.policy().selfUnbanMax;
  const back: InlineButton = { text: "🔑 Buka key", callback_data: `k:show:${apiKeyId}` };
  if (result.ok) {
    await toast(deps, target, "Key aktif lagi");
    const left = Math.max(0, max - result.selfUnbansUsed);
    await show(deps, target, `${E.ok} <b>Key aktif lagi</b>\n\nUnban mandiri terpakai <b>${result.selfUnbansUsed}/${max}</b>${left === 0 ? ". Jatahmu habis: kalau ditangguhkan lagi, hubungi admin." : `, sisa ${left}x.`}\n\n<blockquote>Kalau kuota harian sudah habis, key tetap menolak dengan pesan kuota sampai reset jam 00:00 WIB, tapi tidak akan ditangguhkan lagi hari ini karena alasan yang sama.</blockquote>`, [[back]]);
    return;
  }
  if (result.reason === "limit_reached") {
    await show(deps, target, `${E.warn} <b>Jatah unban mandiri habis</b> (${max}/${max})\n\nHubungi admin untuk membuka key ini.`, [[{ text: "🆘 Hubungi admin", callback_data: `t:new:${apiKeyId}`, style: "primary" }], [back]]);
    return;
  }
  await toast(deps, target, result.reason === "not_suspended" ? "Key tidak sedang ditangguhkan" : "Key tidak ditemukan", true);
}

/**
 * Lines and buttons for a suspended key on the buyer's key card.
 *
 * @param key Key state.
 * @param selfUnbanMax Policy limit.
 * @returns Text block and a button row, or null when the key is not suspended.
 */
export function buyerSuspendBlock(key: { readonly apiKeyId: string; readonly suspended: boolean; readonly suspendReason: string | null; readonly suspendDetail: string | null; readonly selfUnbanCount: number }, selfUnbanMax: number): { readonly text: string; readonly row: InlineButton[] } | null {
  if (!key.suspended) return null;
  const left = Math.max(0, selfUnbanMax - key.selfUnbanCount);
  return {
    text: `🚫 <b>Key ditangguhkan</b>\n${esc(reasonLabel(key.suspendReason))}${key.suspendDetail === null ? "" : `\n<i>${esc(key.suspendDetail)}</i>`}\nUnban mandiri: sisa <b>${left}/${selfUnbanMax}</b>`,
    row: left > 0
      ? [{ text: `🔓 Buka blokir (sisa ${left}x)`, callback_data: `k:unban:${key.apiKeyId}`, style: "success" }]
      : [{ text: "🆘 Hubungi admin", callback_data: `t:new:${key.apiKeyId}`, style: "primary" }],
  };
}

/**
 * Sends Telegram notices for automatic and manual abuse events.
 *
 * @param deps Bot dependencies.
 * @param event The event.
 */
export async function notifyAbuseEvent(deps: BotDeps, event: AbuseEvent | AbuseNotice): Promise<void> {
  if (deps.abuse === null) return;
  const info = await deps.abuse.describe(event.apiKeyId);
  if (info === null) return;
  const owner = info.ownerTelegramId;
  const prefix = esc(info.keyPrefix);
  const left = Math.max(0, info.selfUnbanMax - info.selfUnbanCount);
  const buyerButtons: Keyboard = left > 0
    ? [[{ text: `🔓 Buka blokir (sisa ${left}x)`, callback_data: `k:unban:${event.apiKeyId}`, style: "success" }], [{ text: "🔑 Key saya", callback_data: "k:list" }]]
    : [[{ text: "🆘 Hubungi admin", callback_data: `t:new:${event.apiKeyId}`, style: "primary" }]];
  const adminButtons: Keyboard = [[{ text: "🔓 Unban", callback_data: `a:unb:${event.apiKeyId}`, style: "success" }, ...(owner === null ? [] : [{ text: "👤 Pembeli", callback_data: `a:u:${owner}` }])], [{ text: "🚨 Abuse", callback_data: "a:ab" }]];

  switch (event.type) {
    case "suspended":
    case "suspended_manual": {
      const reason = event.type === "suspended" ? event.reason : "admin";
      const detail = event.detail;
      if (owner !== null) {
        await send(deps, owner, `🚫 <b>Key ditangguhkan</b>\n<code>${prefix}…</code>\n\n${esc(reasonLabel(reason))}\n<i>${esc(detail)}</i>\n\n${left > 0 ? `Kamu bisa membuka blokir sendiri, sisa <b>${left}x</b>. Pakai sesuai batas paketmu supaya tidak ditangguhkan lagi.` : "Jatah unban mandiri habis. Hubungi admin untuk membuka key ini."}`, buyerButtons).catch(() => undefined);
      }
      await notifyAdmins(deps, `🚨 <b>${event.type === "suspended" ? "Auto-ban" : "Suspend manual"}</b>\n<code>${prefix}…</code>${owner === null ? "" : ` · pembeli <code>${owner}</code>`}\n${esc(reasonLabel(reason))}\n<i>${esc(detail)}</i>\nUnban mandiri ${info.selfUnbanCount}/${info.selfUnbanMax}`, adminButtons);
      return;
    }
    case "warned": {
      if (owner === null) return;
      await send(deps, owner, `${E.warn} <b>Pemakaian hampir batas wajar</b>\n<code>${prefix}…</code> sudah memakai <b>${tokens(event.used)}</b> dari <b>${tokens(event.budget)}</b> token hari ini.\n\nKalau melewati batas, key otomatis ditangguhkan. Kuota reset jam 00:00 WIB.`).catch(() => undefined);
      return;
    }
    case "unbanned": {
      if (event.actor.kind === "self") {
        await notifyAdmins(deps, `🔓 <b>Unban mandiri</b>\n<code>${prefix}…</code>${owner === null ? "" : ` · pembeli <code>${owner}</code>`}\nTerpakai ${event.selfUnbansUsed}/${info.selfUnbanMax}`);
      } else if (owner !== null) {
        await send(deps, owner, `${E.ok} <b>Key dibuka admin</b>\n<code>${prefix}…</code> bisa dipakai lagi. Pakai sesuai batas paketmu ya.`, [[{ text: "🔑 Key saya", callback_data: "k:list" }]]).catch(() => undefined);
      }
      return;
    }
  }
}
