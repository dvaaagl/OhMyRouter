import { generateApiKeySecret } from "../console/services/api-keys.js";
import type { InlineButton } from "./client.js";
import { send, show, toast, type BotDeps, type Target } from "./context.js";
import { dateTime, DIV, E, esc } from "./format.js";
import { t } from "./i18n.js";
import { keyDeliveryButtons, keyDeliveryText } from "./orders.js";
import { timeLeft } from "./reports.js";
import type { BotUser, OwnedKey } from "./store.js";
import { buyerSuspendBlock } from "./abuse.js";

/** Fixed terms a reseller can give a sub-key, in days; each is offered only while the plan lasts that long. */
export const SUB_KEY_TERMS = [1, 7, 14, 30] as const;

const home = (): InlineButton => ({ text: t("🏠 Menu utama", "🏠 Main menu"), callback_data: "m:home" });
const panelButton = (parentId: string): InlineButton => ({ text: t("🤝 Panel reseller", "🤝 Reseller panel"), callback_data: `rs:panel:${parentId}` });

/** True while a key has time left and was not expired by the worker. */
export const keyRunning = (key: OwnedKey): boolean => key.expiredAt === null && Date.parse(key.expiresAt) > Date.now();

function subStatus(key: OwnedKey): string {
  if (!keyRunning(key)) return "⌛";
  if (key.suspended) return "⛔";
  return key.active ? "🟢" : "⏸";
}

/** How a sub-key ends: with the plan, or on its own date. */
export function subTermLine(key: OwnedKey): string {
  return key.followsParent
    ? `${E.infinity} ${t("Ikut paket: berakhir bersama paket reseller", "Follows the plan: ends with the reseller plan")}`
    : `${E.hourglass} ${t("Durasi tetap: sampai", "Fixed term: until")} <b>${dateTime(key.expiresAt)}</b>`;
}

async function ownedParent(deps: BotDeps, telegramId: number, parentId: string): Promise<OwnedKey | null> {
  const parent = await deps.store.getKey(parentId);
  return parent === null || parent.telegramId !== telegramId || parent.resellerSlots === null || parent.parentApiKeyId !== null ? null : parent;
}

/**
 * Lists the reseller plans; the same screen renews a reseller key when one is given.
 *
 * @param deps Bot dependencies.
 * @param target Where to respond.
 * @param user Current user.
 * @returns Resolves once shown.
 */
export async function showResellerHome(deps: BotDeps, target: Target, user: BotUser): Promise<void> {
  const mine = (await deps.store.keysOf(user.telegramId)).filter((key) => key.resellerSlots !== null);
  const only = mine.length === 1 ? mine[0] : undefined;
  if (only !== undefined && keyRunning(only)) return showResellerPanel(deps, target, user, only.apiKeyId);
  const intro = t(
    "🤝 <b>Program reseller</b>\n\nBeli paket reseller, lalu buat <b>sub-key</b> sendiri untuk tiap pelangganmu langsung dari bot ini.\n\n" +
      `${E.ok} Satu sub-key per pelanggan, masing-masing maks <b>5 IP aktif</b>\n${E.ok} <b>Tanpa notice anti-reseller</b> di respons AI\n${E.ok} Kamu atur masa aktifnya: ikut paket, atau durasi tetap\n${E.ok} Pause, ganti, atau hapus sub-key kapan saja`,
    "🤝 <b>Reseller program</b>\n\nBuy a reseller plan, then mint a <b>sub-key</b> for each of your customers right from this bot.\n\n" +
      `${E.ok} One sub-key per customer, each with up to <b>5 active IPs</b>\n${E.ok} <b>No anti-reseller notice</b> in AI responses\n${E.ok} You set each term: follow the plan, or a fixed term\n${E.ok} Pause, rotate or delete sub-keys anytime`,
  );
  await show(deps, target, intro, [
    ...mine.map((key): InlineButton[] => [{ text: `${subStatus(key)} ${key.label ?? key.packageName} · ${key.resellerSlots} sub-key`, callback_data: keyRunning(key) ? `rs:panel:${key.apiKeyId}` : `k:show:${key.apiKeyId}` }]),
    [{ text: t("🛒 Lihat paket reseller", "🛒 See reseller plans"), callback_data: "rs:plans", style: "success" }],
    [home()],
  ]);
}

/**
 * The reseller's control room: plan status, slots and every sub-key.
 *
 * @param deps Bot dependencies.
 * @param target Where to respond.
 * @param user Current user.
 * @param parentId The reseller key.
 * @returns Resolves once shown.
 */
export async function showResellerPanel(deps: BotDeps, target: Target, user: BotUser, parentId: string): Promise<void> {
  const parent = await ownedParent(deps, user.telegramId, parentId);
  if (parent === null) return show(deps, target, t("Key reseller tidak ditemukan.", "Reseller key not found."), [[home()]]);
  const subs = await deps.store.subKeysOf(parentId);
  const used = subs.filter((key) => key.expiredAt === null).length;
  const slots = parent.resellerSlots ?? 0;
  const live = keyRunning(parent);
  const lines = [
    `🤝 <b>${t("Panel reseller", "Reseller panel")}</b>`,
    "",
    `${E.gem} ${esc(parent.packageName)} · <code>${esc(parent.keyPrefix)}…</code>`,
    live
      ? `${E.calendar} ${t("Aktif sampai", "Active until")} <b>${dateTime(parent.expiresAt)}</b> (${timeLeft(parent.expiresAt)}${t(" lagi", " left")})`
      : `${E.warn} ${t("Paket reseller sudah berakhir. Perpanjang untuk menghidupkan lagi sub-key yang ikut paket.", "The reseller plan has ended. Renew it to bring back sub-keys that follow the plan.")}`,
    `${E.key} ${t("Sub-key terpakai", "Sub-keys in use")}: <b>${used}/${slots}</b>`,
    `${E.globe} ${t("Tiap sub-key maks 5 IP aktif · tanpa notice anti-reseller", "Each sub-key: up to 5 active IPs · no anti-reseller notice")}`,
    DIV,
    subs.length === 0
      ? `<i>${t("Belum ada sub-key. Buat satu untuk pelanggan pertamamu.", "No sub-keys yet. Make one for your first customer.")}</i>`
      : `<i>${t("♾ ikut paket · ⏳ durasi tetap · ⌛ habis", "♾ follows plan · ⏳ fixed term · ⌛ ended")}</i>`,
  ];
  await show(deps, target, lines.join("\n"), [
    ...subs.slice(0, 60).map((key): InlineButton[] => [{ text: `${subStatus(key)} ${key.followsParent ? "♾" : "⏳"} ${key.label ?? key.keyPrefix} · ${keyRunning(key) ? timeLeft(key.expiresAt) : t("habis", "ended")}`, callback_data: `k:show:${key.apiKeyId}` }]),
    ...(live && used < slots ? [[{ text: t("➕ Buat sub-key", "➕ New sub-key"), callback_data: `rs:new:${parentId}`, style: "success" as const }]] : []),
    [{ text: t("🔁 Perpanjang paket", "🔁 Renew plan"), callback_data: `k:renew:${parentId}` }, { text: t("🔑 Key reseller", "🔑 Reseller key"), callback_data: `k:show:${parentId}` }],
    [home()],
  ]);
}

/**
 * A sub-key's own screen. Shared key actions (reveal, test, rotate, pause, delete) reuse the `k:` routes.
 *
 * @param deps Bot dependencies.
 * @param target Where to respond.
 * @param key The sub-key.
 * @returns Resolves once shown.
 */
export async function showSubKey(deps: BotDeps, target: Target, key: OwnedKey): Promise<void> {
  const totals = await deps.telemetry.getApiKeyTotals(key.apiKeyId).catch(() => null);
  const live = keyRunning(key);
  const id = key.apiKeyId;
  const parentId = key.parentApiKeyId ?? "";
  const lines = [
    `${E.key} <b>${esc(key.label ?? key.keyPrefix)}</b>   ${subStatus(key)}`,
    "",
    `<code>${esc(key.keyPrefix)}…</code>`,
    `🤝 ${t("Sub-key pelanggan", "Customer sub-key")}`,
    subTermLine(key),
    live ? `${E.calendar} ${timeLeft(key.expiresAt)}${t(" lagi", " left")}` : `${E.warn} ${t("Sudah berakhir. Perpanjang untuk menghidupkan lagi.", "Ended. Extend it to bring it back.")}`,
    `${E.globe} ${t("Maks 5 IP aktif · tanpa notice anti-reseller", "Up to 5 active IPs · no anti-reseller notice")}`,
    "",
    `${E.stats} ${t("Pemakaian", "Usage")}: ${totals === null ? "-" : `<b>${totals.totalRequests}</b> request`}`,
    `${E.clock} ${t("Terakhir dipakai", "Last used")} ${dateTime(key.lastUsedAt)}`,
  ];
  const blocked = buyerSuspendBlock(key, deps.abuse?.policy().selfUnbanMax ?? 0);
  if (blocked !== null) lines.splice(1, 0, "", blocked.text);
  await show(deps, target, lines.join("\n"), [
    ...(blocked === null ? [] : [blocked.row]),
    ...(live
      ? [
          [{ text: t("👁 Tampilkan key", "👁 Show key"), callback_data: `k:reveal:${id}`, style: "primary" as const }, { text: t("🧪 Tes key", "🧪 Test key"), callback_data: `k:test:${id}` }],
          [{ text: t("♻️ Ganti key", "♻️ Rotate key"), callback_data: `k:rot:${id}` }, key.active ? { text: t("⏸ Jeda", "⏸ Pause"), callback_data: `k:pause:${id}` } : { text: t("▶️ Aktifkan", "▶️ Resume"), callback_data: `k:resume:${id}`, style: "success" as const }],
          [{ text: t("✏️ Ubah nama", "✏️ Rename"), callback_data: `k:name:${id}` }],
        ]
      : []),
    [{ text: t("⏳ Atur masa aktif", "⏳ Set term"), callback_data: `rs:ext:${id}`, ...(live ? {} : { style: "success" as const }) }, { text: t("🗑 Hapus", "🗑 Delete"), callback_data: `k:del:${id}`, style: "danger" }],
    [panelButton(parentId), home()],
  ]);
}

/** Term buttons for a sub-key, limited to what the plan still covers. */
function termButtons(parent: OwnedKey, data: (term: string) => string): InlineButton[][] {
  const left = Date.parse(parent.expiresAt) - Date.now();
  const fixed = SUB_KEY_TERMS.filter((days) => days * 86_400_000 < left).map((days): InlineButton => ({ text: `⏳ ${days} ${t("hari", days === 1 ? "day" : "days")}`, callback_data: data(String(days)) }));
  return [
    [{ text: `♾ ${t("Ikut paket", "Follow the plan")} (${t("sampai", "until")} ${dateTime(parent.expiresAt)})`, callback_data: data("p"), style: "success" }],
    ...(fixed.length === 0 ? [] : [fixed]),
  ];
}

function termExplainer(): string {
  return t(
    `<blockquote>${E.infinity} <b>Ikut paket</b>: sub-key aktif selama paket resellermu aktif, dan ikut hidup lagi otomatis saat paket diperpanjang.\n${E.hourglass} <b>Durasi tetap</b>: sub-key berhenti di tanggalnya sendiri (tidak bisa melewati paketmu). Cocok untuk pelanggan harian/mingguan. Bisa diperpanjang kapan saja.</blockquote>`,
    `<blockquote>${E.infinity} <b>Follow the plan</b>: the sub-key runs as long as your reseller plan does, and comes back by itself when you renew.\n${E.hourglass} <b>Fixed term</b>: the sub-key stops on its own date (never past your plan). Good for daily or weekly customers. Extend it anytime.</blockquote>`,
  );
}

/**
 * Routes `rs:` callbacks: reseller plans, panel, new sub-keys and their terms.
 *
 * @param deps Bot dependencies.
 * @param target Where to respond.
 * @param user Current user.
 * @param action Route action.
 * @param a First argument.
 * @param b Second argument.
 * @param showPlans Shows the reseller plan list (owned by the buyer module).
 * @returns Resolves once handled.
 */
export async function handleResellerCallback(deps: BotDeps, target: Target, user: BotUser, action: string | undefined, a: string | undefined, b: string | undefined, showPlans: () => Promise<void>): Promise<void> {
  if (action === "home") return showResellerHome(deps, target, user);
  if (action === "plans") return showPlans();
  if (action === "panel" && a !== undefined) return showResellerPanel(deps, target, user, a);
  if (action === "new" && a !== undefined) {
    const parent = await ownedParent(deps, user.telegramId, a);
    if (parent === null || !keyRunning(parent)) return showResellerPanel(deps, target, user, a);
    await deps.store.setState(user.telegramId, "sub_name", { parentId: a });
    return show(deps, target, t(`${E.edit} <b>Sub-key baru</b>\n\nKirim nama pelanggan untuk sub-key ini (1-32 karakter), supaya mudah dikenali.\nContoh: <code>Budi - mingguan</code>`, `${E.edit} <b>New sub-key</b>\n\nSend a customer name for this sub-key (1-32 characters) so you can tell them apart.\nExample: <code>Budi - weekly</code>`), [[panelButton(a)]]);
  }
  if (action === "mk" && a !== undefined && b !== undefined) return mintSubKey(deps, target, user, a, b);
  if (action === "ext" && a !== undefined) {
    const key = await deps.store.getKey(a);
    if (key === null || key.telegramId !== user.telegramId || key.parentApiKeyId === null) return showResellerHome(deps, target, user);
    const parent = await deps.store.getKey(key.parentApiKeyId);
    if (parent === null || !keyRunning(parent)) return show(deps, target, t("Paket reseller sudah berakhir. Perpanjang paketnya dulu.", "The reseller plan has ended. Renew it first."), [[{ text: t("🔁 Perpanjang paket", "🔁 Renew plan"), callback_data: `k:renew:${key.parentApiKeyId}`, style: "success" }], [panelButton(key.parentApiKeyId)]]);
    return show(deps, target, `${E.hourglass} <b>${t("Masa aktif sub-key", "Sub-key term")}</b> · ${esc(key.label ?? key.keyPrefix)}\n\n${t("Sekarang", "Now")}: ${subTermLine(key)}\n\n${t("Durasi tetap ditambahkan dari sisa waktunya sekarang.", "A fixed term is added to the time it has left.")}\n${termExplainer()}`, [
      ...termButtons(parent, (term) => `rs:ex:${a}:${term}`),
      [{ text: t("⬅️ Kembali", "⬅️ Back"), callback_data: `k:show:${a}` }],
    ]);
  }
  if (action === "ex" && a !== undefined && b !== undefined) {
    const key = await deps.store.getKey(a);
    if (key === null || key.telegramId !== user.telegramId || key.parentApiKeyId === null) return showResellerHome(deps, target, user);
    const days = b === "p" ? null : Number(b);
    if (days !== null && !(SUB_KEY_TERMS as readonly number[]).includes(days)) return;
    if (!(await deps.store.extendSubKey(a, days))) return toast(deps, target, t("Paket reseller sudah berakhir.", "The reseller plan has ended."), true);
    deps.abuse?.invalidate(a);
    await toast(deps, target, t("Masa aktif diperbarui", "Term updated"));
    const fresh = await deps.store.getKey(a);
    return fresh === null ? showResellerHome(deps, target, user) : showSubKey(deps, target, fresh);
  }
  return showResellerHome(deps, target, user);
}

async function mintSubKey(deps: BotDeps, target: Target, user: BotUser, parentId: string, term: string): Promise<void> {
  const label = user.state === "sub_term" && user.stateData.parentId === parentId ? String(user.stateData.label ?? "").slice(0, 32) : "";
  const days = term === "p" ? null : Number(term);
  if (label === "" || (days !== null && !(SUB_KEY_TERMS as readonly number[]).includes(days))) return showResellerPanel(deps, target, user, parentId);
  const parent = await ownedParent(deps, user.telegramId, parentId);
  if (parent === null || !keyRunning(parent)) return showResellerPanel(deps, target, user, parentId);
  const used = (await deps.store.subKeysOf(parentId)).filter((key) => key.expiredAt === null).length;
  if (used >= (parent.resellerSlots ?? 0)) {
    await deps.store.setState(user.telegramId, null);
    return show(deps, target, t(`${E.warn} Jatah sub-key sudah penuh (${used}/${parent.resellerSlots}). Hapus sub-key yang tidak dipakai, atau naik ke paket reseller yang lebih besar.`, `${E.warn} All sub-key slots are taken (${used}/${parent.resellerSlots}). Delete one you no longer use, or move to a bigger reseller plan.`), [[panelButton(parentId)]]);
  }
  await deps.store.setState(user.telegramId, null);
  const id = `rs-${crypto.randomUUID().replace(/-/g, "").slice(0, 12)}`;
  const secret = generateApiKeySecret();
  const created = await deps.apiKeys.create({ id, name: `Reseller ${user.telegramId} ${label} ${id}`, key: secret, maxConcurrentRequests: parent.maxConcurrent ?? 5 });
  if (!created.ok) return show(deps, target, t("Sub-key gagal dibuat. Coba lagi sebentar.", "The sub-key could not be created. Try again shortly."), [[panelButton(parentId)]]);
  const outcome = await deps.store.createSubKey({ parentApiKeyId: parentId, apiKeyId: id, telegramId: user.telegramId, label, days });
  if (outcome !== "ok") {
    await deps.apiKeys.revoke(id);
    return show(deps, target, outcome === "full" ? t("Jatah sub-key sudah penuh.", "All sub-key slots are taken.") : t("Paket reseller sudah berakhir.", "The reseller plan has ended."), [[panelButton(parentId)]]);
  }
  const key = await deps.store.getKey(id);
  await toast(deps, target, t("Sub-key dibuat", "Sub-key created"));
  await send(deps, target.chatId, `${E.ok} <b>${t("Sub-key siap", "Sub-key ready")}</b> · ${esc(label)}\n${key === null ? "" : `${subTermLine(key)}\n`}\n${keyDeliveryText(deps, secret)}\n\n${t("🔒 Kirim key ini hanya ke pelangganmu. Maks 5 IP aktif per sub-key.", "🔒 Send this key only to your customer. Up to 5 active IPs per sub-key.")}`, [
    ...keyDeliveryButtons(deps, secret),
    [{ text: t("⚙️ Kelola sub-key", "⚙️ Manage sub-key"), callback_data: `k:show:${id}` }, panelButton(parentId)],
  ]);
}

/**
 * Handles the sub-key name prompt, then asks for the term.
 *
 * @param deps Bot dependencies.
 * @param user Current user, in the `sub_name` state.
 * @param chatId Chat to answer in.
 * @param text The name sent.
 * @returns Resolves once answered.
 */
export async function handleSubKeyName(deps: BotDeps, user: BotUser, chatId: number, text: string): Promise<void> {
  const parentId = String(user.stateData.parentId ?? "");
  const parent = await ownedParent(deps, user.telegramId, parentId);
  if (parent === null || !keyRunning(parent)) {
    await deps.store.setState(user.telegramId, null);
    return send(deps, chatId, t("Paket reseller tidak aktif.", "The reseller plan is not active."), [[home()]]);
  }
  if (text === "" || text.length > 32) return send(deps, chatId, t("Nama harus 1 sampai 32 karakter. Kirim lagi.", "The name must be 1 to 32 characters. Send it again."), [[panelButton(parentId)]]);
  await deps.store.setState(user.telegramId, "sub_term", { parentId, label: text });
  await send(deps, chatId, `${E.hourglass} <b>${t("Pilih masa aktif", "Choose the term")}</b> · ${esc(text)}\n${termExplainer()}`, [...termButtons(parent, (term) => `rs:mk:${parentId}:${term}`), [panelButton(parentId)]]);
}
