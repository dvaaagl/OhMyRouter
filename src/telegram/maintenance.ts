// Maintenance mode: pauses every customer key, keeps admin keys working, and tells buyers.
import { setMaintenanceGate } from "../runtime/maintenance.js";
import { TelegramApiError } from "./client.js";
import { adminIds, notifyAdmins, send, type BotDeps } from "./context.js";
import { E, esc } from "./format.js";

/** Stored maintenance settings. */
export interface MaintenanceSettings {
  readonly enabled: boolean;
  /** Extra text for buyers, shown in the start announcement. */
  readonly message: string;
  readonly since: string | null;
  /** Keys that keep working during maintenance. */
  readonly allowKeyIds: readonly string[];
}

export const MAX_MAINTENANCE_MESSAGE = 1000;

/** A key the admin may keep running during maintenance. */
export interface MaintenanceKey {
  readonly id: string;
  readonly name: string;
  readonly keyPrefix: string;
  readonly allowed: boolean;
}

/** Keys created outside the shop whose name says they are for the admin. Used until the admin picks keys. */
async function defaultAllowList(deps: BotDeps): Promise<string[]> {
  return (await deps.shop.staffKeys()).filter((key) => key.id === "admin-unlimited" || /^admin/i.test(key.name)).map((key) => key.id);
}

/**
 * Reads the settings.
 *
 * @param deps Bot dependencies.
 * @returns Stored settings, or the defaults.
 */
export async function readMaintenance(deps: BotDeps): Promise<MaintenanceSettings> {
  const raw = await deps.store.getSetting("maintenance");
  let parsed: Partial<MaintenanceSettings> = {};
  try {
    parsed = raw === null ? {} : (JSON.parse(raw) as Partial<MaintenanceSettings>);
  } catch {
    parsed = {};
  }
  return {
    enabled: parsed.enabled === true,
    message: typeof parsed.message === "string" ? parsed.message : "",
    since: typeof parsed.since === "string" ? parsed.since : null,
    allowKeyIds: Array.isArray(parsed.allowKeyIds) ? parsed.allowKeyIds.filter((id): id is string => typeof id === "string") : await defaultAllowList(deps),
  };
}

/**
 * Loads the stored state into the API gate. Call once at startup.
 *
 * @param deps Bot dependencies.
 * @returns The settings.
 */
export async function loadMaintenance(deps: BotDeps): Promise<MaintenanceSettings> {
  const settings = await readMaintenance(deps);
  setMaintenanceGate(settings);
  return settings;
}

/**
 * Lists the keys that can be kept running: every key not sold through the shop.
 *
 * @param deps Bot dependencies.
 * @param settings Current settings.
 * @returns Keys, allowed ones first.
 */
export async function maintenanceKeys(deps: BotDeps, settings: MaintenanceSettings): Promise<MaintenanceKey[]> {
  const allowed = new Set(settings.allowKeyIds);
  return (await deps.shop.staffKeys())
    .map((key) => ({ ...key, allowed: allowed.has(key.id) }))
    .sort((left, right) => Number(right.allowed) - Number(left.allowed));
}

/** The announcement buyers receive. */
export function maintenanceText(on: boolean, message: string): string {
  return on
    ? `🛠 <b>Maintenance</b>\n\nRouter sedang dalam perawatan, jadi semua API key <b>berhenti sementara</b>.${message.trim() === "" ? "" : `\n\n<blockquote>${esc(message.trim())}</blockquote>`}\n\nKami kabari lagi di sini begitu selesai. Terima kasih sudah menunggu ${E.heart}`
    : `${E.ok} <b>Maintenance selesai</b>\n\nRouter sudah normal kembali. API key kamu langsung bisa dipakai lagi, tanpa perlu diubah apa pun.`;
}

/** Sends one text to every reachable user except admins, about 25 per second. */
async function announce(deps: BotDeps, text: string): Promise<{ readonly delivered: number; readonly failed: number }> {
  const admins = new Set(await adminIds(deps));
  const recipients = (await deps.store.broadcastAudience("all")).filter((id) => !admins.has(id));
  let delivered = 0;
  let failed = 0;
  for (const chatId of recipients) {
    for (let attempt = 0; attempt < 3; attempt += 1) {
      try {
        await send(deps, chatId, text, [[{ text: "📈 Status", callback_data: "s:status" }, { text: "🏠 Menu", callback_data: "m:home" }]]);
        delivered += 1;
        break;
      } catch (error) {
        if (error instanceof TelegramApiError && error.retryAfterSeconds !== null && attempt < 2) {
          await Bun.sleep(error.retryAfterSeconds * 1000);
          continue;
        }
        if (error instanceof TelegramApiError && error.code === 403) await deps.store.setBlocked(chatId);
        failed += 1;
        break;
      }
    }
    await Bun.sleep(40);
  }
  return { delivered, failed };
}

/**
 * Turns maintenance on or off and announces it to buyers in the background. Repeating the
 * current state changes nothing and sends nothing.
 *
 * @param deps Bot dependencies.
 * @param enabled New state.
 * @param changes Optional new message and allow list.
 * @param announceOnTelegram Whether the bot can reach buyers.
 * @returns The new settings and how many buyers will be told.
 */
export async function setMaintenance(deps: BotDeps, enabled: boolean, changes: { readonly message?: string; readonly allowKeyIds?: readonly string[] } = {}, announceOnTelegram = true): Promise<{ readonly settings: MaintenanceSettings; readonly recipients: number; readonly changed: boolean }> {
  const current = await readMaintenance(deps);
  const changed = current.enabled !== enabled;
  const settings: MaintenanceSettings = {
    enabled,
    message: (changes.message ?? current.message).slice(0, MAX_MAINTENANCE_MESSAGE),
    since: enabled ? (changed ? new Date().toISOString() : current.since) : null,
    allowKeyIds: [...(changes.allowKeyIds ?? current.allowKeyIds)],
  };
  await deps.store.setSetting("maintenance", JSON.stringify(settings));
  setMaintenanceGate(settings);
  if (!changed || !announceOnTelegram) return { settings, recipients: 0, changed };
  const admins = new Set(await adminIds(deps));
  const recipients = (await deps.store.broadcastAudience("all")).filter((id) => !admins.has(id)).length;
  void announce(deps, maintenanceText(enabled, settings.message))
    .then(({ delivered, failed }) => notifyAdmins(deps, `${enabled ? "🛠" : E.ok} <b>Pengumuman maintenance ${enabled ? "dimulai" : "selesai"} terkirim</b>\n\n${E.ok} Terkirim: <b>${delivered}</b>\n${E.reject} Gagal: <b>${failed}</b>`))
    .catch((error: unknown) => console.warn(`[telegram] maintenance announcement failed: ${String(error)}`));
  return { settings, recipients, changed };
}
