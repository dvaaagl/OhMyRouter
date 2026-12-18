// Telegram screens and notices for fair use and key suspension. Every action goes through the
// shared AbuseService, so the web console sees exactly the same state.
import { ADMIN_ONLY_REASONS } from "../runtime/abuse/policy.js";
import type { InlineButton, Keyboard } from "./client.js";
import { notifyAdmins, send, sendInLang, show, toast, type BotDeps, type Target } from "./context.js";
import { t } from "./i18n.js";
import { DIV, E, bar, dateTime, esc, tokens } from "./format.js";
import type { AbuseEvent } from "../runtime/abuse/monitor.js";
import type { AbuseNotice } from "../console/services/abuse.js";
import type { UsageRow } from "../persistence/repositories/abuse.js";

const ABUSE_HOME: InlineButton = { text: "🚨 Abuse", callback_data: "a:ab" };
const ADMIN_HOME: InlineButton = { text: "🛠 Panel penjual", callback_data: "a:home" };

/** Human label for a suspension reason. */
export function reasonLabel(reason: string | null): string {
  switch (reason) {
    case "fair_use": return t("Melebihi batas wajar pemakaian harian paket", "Over the plan's daily fair-use limit");
    case "hammering": return t("Request berlebihan, melebihi batas paralel/RPM paket", "Too many requests, over the plan's parallel/RPM limit");
    case "key_sharing": return t("Key dipakai di terlalu banyak IP (dibagikan)", "Key used from too many IPs (shared)");
    case "reseller": return t("Key dibagikan atau dijual ulang (dipakai banyak orang)", "Key shared or resold (used by several people)");
    case "trial_abuse": return t("Trial ganda: satu orang hanya boleh satu trial", "Repeated trial: one trial per person");
    case "admin": return t("Ditangguhkan admin", "Suspended by the admin");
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
    [{ text: "🎟 Key per token", callback_data: "a:tkk" }],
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
const TOKEN_PRESETS = [1_000_000, 5_000_000, 10_000_000, 50_000_000, 100_000_000, 500_000_000];

/**
 * Admin screen listing token keys, lowest balance first.
 *
 * @param deps Bot dependencies.
 * @param target Where to render.
 */
export async function showTokenKeys(deps: BotDeps, target: Target): Promise<void> {
  if (deps.abuse === null) return;
  const { keys, events } = await deps.abuse.tokens();
  const lines = keys.slice(0, 20).map((row) => {
    const left = Math.max(0, row.tokenQuota - row.tokenUsed);
    return `${left <= 0 ? "🔴" : left < row.tokenQuota * 0.1 ? "🟡" : "🟢"} <code>${esc(row.keyPrefix)}…</code> ${row.username === null ? (row.telegramId ?? "") : `@${esc(row.username)}`}\n   sisa <b>${tokens(left)}</b> / ${tokens(row.tokenQuota)}`;
  });
  const recent = events.slice(0, 5).map((event) => `${event.delta >= 0 ? "➕" : "➖"} <code>${esc(event.keyPrefix ?? event.apiKeyId)}…</code> ${event.reason === "unlimited" ? "→ unlimited" : `${event.delta >= 0 ? "+" : ""}${tokens(event.delta)}`} · ${esc(event.reason)} · ${dateTime(event.createdAt)}`);
  await show(deps, target, `🎟 <b>Key per token</b>\nSaldo terendah di atas.\n${DIV}\n${lines.length === 0 ? "Belum ada key per token." : lines.join("\n")}${recent.length === 0 ? "" : `\n${DIV}\n<b>Perubahan saldo terakhir</b>\n${recent.join("\n")}`}`, [
    ...keys.slice(0, 8).map((row): InlineButton[] => [{ text: `🎟 ${row.keyPrefix}… · sisa ${tokens(Math.max(0, row.tokenQuota - row.tokenUsed))}`, callback_data: `a:ktk:${row.apiKeyId}` }]),
    [{ text: "🔄 Segarkan", callback_data: "a:tkk" }, { text: "⬅️ Abuse", callback_data: "a:ab" }],
  ]);
}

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
    case "tkk": await showTokenKeys(deps, target); return true;
    case "ktk": {
      if (abuse === null || a === undefined) return true;
      const info = await abuse.describe(a);
      const balance = abuse.tokenBalance(a);
      await show(deps, target, `🎟 <b>Saldo token key</b> <code>${esc(info?.keyPrefix ?? a)}…</code>\n${balance === null ? "Key ini unlimited (atau belum dipakai sejak restart). Menambah token menjadikannya key per token, mulai dari pemakaian nol." : `Sisa <b>${tokens(Math.max(0, balance.quota - balance.used))}</b> dari ${tokens(balance.quota)}.`}\n\nPilih jumlah yang ditambahkan:`, [
        ...[TOKEN_PRESETS.slice(0, 3), TOKEN_PRESETS.slice(3)].map((row) => row.map((value): InlineButton => ({ text: `+${tokens(value)}`, callback_data: `a:ktkS:${a}:${value}` }))),
        [{ text: "−1M", callback_data: `a:ktkS:${a}:-1000000` }, { text: "−10M", callback_data: `a:ktkS:${a}:-10000000` }],
        [{ text: "♾ Jadikan unlimited", callback_data: `a:kunl:${a}` }],
        [{ text: "⬅️ Kembali", callback_data: info?.ownerTelegramId == null ? "a:tkk" : `a:u:${info.ownerTelegramId}` }],
      ]);
      return true;
    }
    case "ktkS": {
      if (abuse === null || a === undefined || b === undefined) return true;
      const result = await abuse.addTokens(a, Number(b), String(adminId)).catch(() => null);
      await toast(deps, target, result === null ? "Gagal mengubah saldo" : `Saldo: ${tokens(Math.max(0, result.quota - result.used))} / ${tokens(result.quota)}`, result === null);
      await rerender(a);
      return true;
    }
    case "kunl": {
      if (abuse === null || a === undefined) return true;
      await abuse.makeUnlimited(a, String(adminId));
      await toast(deps, target, "Key sekarang unlimited");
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
    { text: "🎟 Token", callback_data: `a:ktk:${key.apiKeyId}` },
    { text: "♻️ Unban", callback_data: `a:kur:${key.apiKeyId}` },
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
  const back: InlineButton = { text: t("🔑 Buka key", "🔑 Open key"), callback_data: `k:show:${apiKeyId}` };
  if (result.ok) {
    await toast(deps, target, t("Key aktif lagi", "Key is active again"));
    const left = Math.max(0, max - result.selfUnbansUsed);
    await show(deps, target, t(
      `${E.ok} <b>Key aktif lagi</b>\n\nUnban mandiri terpakai <b>${result.selfUnbansUsed}/${max}</b>${left === 0 ? ". Jatahmu habis: kalau ditangguhkan lagi, hubungi admin." : `, sisa ${left}x.`}\n\n<blockquote>Kalau kuota harian sudah habis, key tetap menolak dengan pesan kuota sampai reset jam 00:00 WIB, tapi tidak akan ditangguhkan lagi hari ini karena alasan yang sama.</blockquote>`,
      `${E.ok} <b>Key is active again</b>\n\nSelf-unbans used <b>${result.selfUnbansUsed}/${max}</b>${left === 0 ? ". None left: if it is suspended again, contact the admin." : `, ${left} left.`}\n\n<blockquote>If the daily quota is used up, the key keeps refusing with a quota message until the 00:00 WIB reset, but it will not be suspended again today for the same reason.</blockquote>`,
    ), [[back]]);
    return;
  }
  if (result.reason === "admin_only") {
    await show(deps, target, t(`${E.warn} <b>Hanya admin yang bisa membuka key ini</b>\n\nKey ditangguhkan karena dipakai bersama atau dijual ulang.`, `${E.warn} <b>Only the admin can unlock this key</b>\n\nThe key was suspended for being shared or resold.`), [[{ text: t("🆘 Hubungi admin", "🆘 Contact admin"), callback_data: `t:new:${apiKeyId}`, style: "primary" }], [back]]);
    return;
  }
  if (result.reason === "limit_reached") {
    await show(deps, target, t(`${E.warn} <b>Jatah unban mandiri habis</b> (${max}/${max})\n\nHubungi admin untuk membuka key ini.`, `${E.warn} <b>No self-unbans left</b> (${max}/${max})\n\nContact the admin to unlock this key.`), [[{ text: t("🆘 Hubungi admin", "🆘 Contact admin"), callback_data: `t:new:${apiKeyId}`, style: "primary" }], [back]]);
    return;
  }
  await toast(deps, target, result.reason === "not_suspended" ? t("Key tidak sedang ditangguhkan", "The key is not suspended") : t("Key tidak ditemukan", "Key not found"), true);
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
  const left = ADMIN_ONLY_REASONS.has(key.suspendReason ?? "") ? 0 : Math.max(0, selfUnbanMax - key.selfUnbanCount);
  return {
    text: `🚫 <b>${t("Key ditangguhkan", "Key suspended")}</b>\n${esc(reasonLabel(key.suspendReason))}${key.suspendDetail === null ? "" : `\n<i>${esc(key.suspendDetail)}</i>`}\n${t("Unban mandiri: sisa", "Self-unbans left:")} <b>${left}/${selfUnbanMax}</b>`,
    row: left > 0
      ? [{ text: t(`🔓 Buka blokir (sisa ${left}x)`, `🔓 Unlock (${left} left)`), callback_data: `k:unban:${key.apiKeyId}`, style: "success" }]
      : [{ text: t("🆘 Hubungi admin", "🆘 Contact admin"), callback_data: `t:new:${key.apiKeyId}`, style: "primary" }],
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
  const buyerButtons = (): Keyboard => left > 0
    ? [[{ text: t(`🔓 Buka blokir (sisa ${left}x)`, `🔓 Unlock (${left} left)`), callback_data: `k:unban:${event.apiKeyId}`, style: "success" }], [{ text: t("🔑 Key saya", "🔑 My keys"), callback_data: "k:list" }]]
    : [[{ text: t("🆘 Hubungi admin", "🆘 Contact admin"), callback_data: `t:new:${event.apiKeyId}`, style: "primary" }]];
  const myKeys = (): Keyboard => [[{ text: t("🔑 Key saya", "🔑 My keys"), callback_data: "k:list" }]];
  const topUp = (): InlineButton => ({ text: t("🎟 Isi ulang token", "🎟 Top up tokens"), callback_data: `k:renew:${event.apiKeyId}`, style: "success" });
  const adminButtons: Keyboard = [[{ text: "🔓 Unban", callback_data: `a:unb:${event.apiKeyId}`, style: "success" }, ...(owner === null ? [] : [{ text: "👤 Pembeli", callback_data: `a:u:${owner}` }])], [{ text: "🚨 Abuse", callback_data: "a:ab" }]];

  switch (event.type) {
    case "suspended":
    case "suspended_manual": {
      const reason = event.type === "suspended" ? event.reason : "admin";
      const detail = event.detail;
      if (owner !== null && ADMIN_ONLY_REASONS.has(reason)) {
        await sendInLang(deps, owner, () => [`🚫 <b>${t("Key ditangguhkan", "Key suspended")}</b>\n<code>${prefix}…</code>\n\n${esc(reasonLabel(reason))}\n<i>${esc(detail)}</i>\n\n${t("Key resmi hanya untuk dipakai sendiri. Penangguhan ini hanya bisa dibuka admin.", "Official keys are for your own use only. Only the admin can lift this suspension.")}`, [[{ text: t("🆘 Hubungi admin", "🆘 Contact admin"), callback_data: `t:new:${event.apiKeyId}`, style: "primary" }]]] as const).catch(() => undefined);
      } else if (owner !== null) {
        await sendInLang(deps, owner, () => [`🚫 <b>${t("Key ditangguhkan", "Key suspended")}</b>\n<code>${prefix}…</code>\n\n${esc(reasonLabel(reason))}\n<i>${esc(detail)}</i>\n\n${left > 0 ? t(`Kamu bisa membuka blokir sendiri, sisa <b>${left}x</b>. Pakai sesuai batas paketmu supaya tidak ditangguhkan lagi.`, `You can unlock it yourself, <b>${left}</b> left. Stay within your plan's limits so it is not suspended again.`) : t("Jatah unban mandiri habis. Hubungi admin untuk membuka key ini.", "No self-unbans left. Contact the admin to unlock this key.")}`, buyerButtons()] as const).catch(() => undefined);
      }
      await notifyAdmins(deps, `🚨 <b>${event.type === "suspended" ? "Auto-ban" : "Suspend manual"}</b>\n<code>${prefix}…</code>${owner === null ? "" : ` · pembeli <code>${owner}</code>`}\n${esc(reasonLabel(reason))}\n<i>${esc(detail)}</i>\nUnban mandiri ${info.selfUnbanCount}/${info.selfUnbanMax}`, adminButtons);
      return;
    }
    case "tokens_low": {
      if (owner === null) return;
      await sendInLang(deps, owner, () => [t(`${E.warn} <b>Saldo token hampir habis</b>\n<code>${prefix}…</code> sisa <b>${tokens(Math.max(0, event.quota - event.used))}</b> dari ${tokens(event.quota)} token.\n\nIsi ulang supaya tidak terputus.`, `${E.warn} <b>Token balance running low</b>\n<code>${prefix}…</code> has <b>${tokens(Math.max(0, event.quota - event.used))}</b> of ${tokens(event.quota)} tokens left.\n\nTop up to avoid an interruption.`), [[topUp()]]] as const).catch(() => undefined);
      return;
    }
    case "tokens_exhausted": {
      if (owner !== null) {
        await sendInLang(deps, owner, () => [t(`🎟 <b>Saldo token habis</b>\n<code>${prefix}…</code> sudah memakai ${tokens(event.quota)} token. Key menolak request sampai diisi ulang; sisa masa aktif tetap.`, `🎟 <b>Token balance is empty</b>\n<code>${prefix}…</code> has used ${tokens(event.quota)} tokens. The key refuses requests until you top up; the active period stays.`), [[topUp()], ...myKeys()]] as const).catch(() => undefined);
      }
      await notifyAdmins(deps, `🎟 <b>Saldo token habis</b>\n<code>${prefix}…</code>${owner === null ? "" : ` · pembeli <code>${owner}</code>`} · ${tokens(event.quota)} token terpakai`, [[{ text: "🎟 Atur saldo", callback_data: `a:ktk:${event.apiKeyId}` }, ...(owner === null ? [] : [{ text: "👤 Pembeli", callback_data: `a:u:${owner}` }])]]);
      return;
    }
    case "tokens_added": {
      if (owner === null || event.delta <= 0) return;
      await sendInLang(deps, owner, () => [t(`${E.ok} <b>Saldo token ditambah admin</b>\n<code>${prefix}…</code> +${tokens(event.delta)} token. Sisa sekarang <b>${tokens(Math.max(0, event.quota - event.used))}</b>.`, `${E.ok} <b>The admin added tokens</b>\n<code>${prefix}…</code> +${tokens(event.delta)} tokens. Balance now <b>${tokens(Math.max(0, event.quota - event.used))}</b>.`), myKeys()] as const).catch(() => undefined);
      return;
    }
    case "warned": {
      if (owner === null) return;
      await sendInLang(deps, owner, () => [t(`${E.warn} <b>Pemakaian hampir batas wajar</b>\n<code>${prefix}…</code> sudah memakai <b>${tokens(event.used)}</b> dari <b>${tokens(event.budget)}</b> token hari ini.\n\nKalau melewati batas, key otomatis ditangguhkan. Kuota reset jam 00:00 WIB.`, `${E.warn} <b>Close to the fair-use limit</b>\n<code>${prefix}…</code> has used <b>${tokens(event.used)}</b> of <b>${tokens(event.budget)}</b> tokens today.\n\nPast the limit, the key is suspended automatically. The quota resets at 00:00 WIB.`)] as const).catch(() => undefined);
      return;
    }
    case "unbanned": {
      if (event.actor.kind === "self") {
        await notifyAdmins(deps, `🔓 <b>Unban mandiri</b>\n<code>${prefix}…</code>${owner === null ? "" : ` · pembeli <code>${owner}</code>`}\nTerpakai ${event.selfUnbansUsed}/${info.selfUnbanMax}`);
      } else if (owner !== null) {
        await sendInLang(deps, owner, () => [t(`${E.ok} <b>Key dibuka admin</b>\n<code>${prefix}…</code> bisa dipakai lagi. Pakai sesuai batas paketmu ya.`, `${E.ok} <b>The admin unlocked your key</b>\n<code>${prefix}…</code> works again. Please stay within your plan's limits.`), myKeys()] as const).catch(() => undefined);
      }
      return;
    }
  }
}
