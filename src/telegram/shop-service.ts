import type { ConsoleServiceResult } from "../api/guard.js";
import type { BotDeps } from "./context.js";
import { approveOrder, closeTicket, compensate, compensationError, funnel, MAX_TICKET_TEXT, parseProviderCosts, profitReport, referralError, rejectOrder, replyTicket, trialError, trialSettings } from "./growth.js";
import { referralSettings } from "./referral.js";
import { MAX_MAINTENANCE_MESSAGE, maintenanceKeys, readMaintenance, setMaintenance } from "./maintenance.js";

/** Reviews made in the web console; Telegram ids are always positive. */
const WEB_ADMIN = 0;
const ORDER_STATUSES = new Set(["awaiting_payment", "awaiting_review", "fulfilling", "paid", "rejected", "cancelled", "expired"]);

const ok = (data: unknown = {}): ConsoleServiceResult => ({ ok: true, status: 200, data });
const fail = (status: number, message: string): ConsoleServiceResult => ({ ok: false, status, message });
const record = (value: unknown): Record<string, unknown> => (value !== null && typeof value === "object" && !Array.isArray(value) ? value as Record<string, unknown> : {});

/** The store operations the web console offers. */
export type ShopService = ReturnType<typeof createShopService>;

/**
 * Creates the console's view of the store. It runs the same functions as the bot's admin menu, so
 * an order approved here sends its key exactly like one approved in Telegram.
 *
 * @param deps Bot dependencies.
 * @param enabled Whether a bot token is configured; without one nothing can reach a buyer.
 * @returns Console operations.
 */
export function createShopService(deps: BotDeps, enabled: boolean) {
  const offline = (): ConsoleServiceResult => fail(503, "The Telegram bot is not configured, so buyers cannot be reached");
  return {
    async orders(query: { readonly status?: string; readonly search?: string }): Promise<ConsoleServiceResult> {
      const status = query.status === undefined || query.status === "" || query.status === "all" ? null : query.status;
      if (status !== null && !ORDER_STATUSES.has(status)) return fail(400, "unknown order status");
      return ok(await deps.shop.listOrders({ status, search: (query.search ?? "").slice(0, 100), limit: 200 }));
    },

    async approve(orderId: string): Promise<ConsoleServiceResult> {
      if (!enabled) return offline();
      const result = await approveOrder(deps, orderId, WEB_ADMIN);
      if (result === "taken") return fail(409, "This order was already handled or is not waiting for review");
      if (result === "failed") return fail(502, "The key could not be created. Approve again; the key is never sent twice");
      return ok({ delivered: result === "approved" });
    },

    async reject(orderId: string, body: unknown): Promise<ConsoleServiceResult> {
      if (!enabled) return offline();
      const reason = String(record(body).reason ?? "").trim();
      if (reason === "" || reason.length > 300) return fail(400, "reason must be 1 to 300 characters");
      return (await rejectOrder(deps, orderId, reason, WEB_ADMIN)) ? ok() : fail(409, "This order was already handled");
    },

    /** The buyer's payment proof, fetched through the bot. Null when the order has none. */
    async proof(orderId: string): Promise<Uint8Array | null> {
      const order = await deps.store.getOrder(orderId);
      if (!enabled || order === null || order.proofFileId === null || order.proofFileId === "free-promo" || deps.client.download === undefined) return null;
      return deps.client.download(order.proofFileId).catch(() => null);
    },

    async maintenance(): Promise<ConsoleServiceResult> {
      const settings = await readMaintenance(deps);
      return ok({ ...settings, keys: await maintenanceKeys(deps, settings), botReady: enabled });
    },

    /** Turns maintenance on or off, or only changes its message and key list. */
    async setMaintenance(body: unknown): Promise<ConsoleServiceResult> {
      const v = record(body);
      if (typeof v.enabled !== "boolean") return fail(400, "enabled must be true or false");
      if (v.message !== undefined && (typeof v.message !== "string" || v.message.length > MAX_MAINTENANCE_MESSAGE)) return fail(400, `message must be at most ${MAX_MAINTENANCE_MESSAGE} characters`);
      let allowKeyIds: string[] | undefined;
      if (v.allowKeyIds !== undefined) {
        const known = new Set((await deps.shop.staffKeys()).map((key) => key.id));
        if (!Array.isArray(v.allowKeyIds) || !v.allowKeyIds.every((id) => typeof id === "string" && known.has(id))) return fail(400, "allowKeyIds must list admin keys");
        allowKeyIds = v.allowKeyIds as string[];
      }
      const result = await setMaintenance(deps, v.enabled, { ...(typeof v.message === "string" ? { message: v.message } : {}), ...(allowKeyIds === undefined ? {} : { allowKeyIds }) }, enabled);
      return ok({ ...result.settings, keys: await maintenanceKeys(deps, result.settings), botReady: enabled, recipients: result.recipients, changed: result.changed });
    },

    async promos(): Promise<ConsoleServiceResult> {
      const [items, packages] = await Promise.all([deps.store.listPromos(false), deps.store.listPackages(true)]);
      return ok({ items, plans: packages.map((pkg) => ({ id: pkg.id, name: pkg.name, priceIdr: pkg.priceIdr, active: pkg.active })) });
    },

    async createPromo(body: unknown): Promise<ConsoleServiceResult> {
      const v = record(body);
      const code = String(v.code ?? "").trim().toUpperCase();
      const percent = Number(v.percent);
      const optional = (value: unknown, max: number): number | null | undefined => {
        if (value === undefined || value === null || value === "") return null;
        const parsed = Number(value);
        return Number.isInteger(parsed) && parsed >= 1 && parsed <= max ? parsed : undefined;
      };
      const maxUses = optional(v.maxUses, 1_000_000);
      const days = optional(v.days, 3_650);
      if (!/^[A-Z0-9_-]{2,16}$/.test(code)) return fail(400, "code must be 2 to 16 letters, digits, dashes or underscores");
      if (!Number.isInteger(percent) || percent < 1 || percent > 100) return fail(400, "percent must be 1 to 100");
      if (maxUses === undefined) return fail(400, "maxUses must be a whole number above zero, or empty");
      if (days === undefined) return fail(400, "days must be 1 to 3650, or empty");
      // Empty or missing means every plan; otherwise each id must be a real plan.
      const rawPlans = v.packageIds;
      let packageIds: string[] | null = null;
      if (rawPlans !== undefined && rawPlans !== null) {
        if (!Array.isArray(rawPlans) || rawPlans.some((id) => typeof id !== "string")) return fail(400, "packageIds must be a list of plan ids");
        const known = new Set((await deps.store.listPackages(true)).map((pkg) => pkg.id));
        const wanted = [...new Set(rawPlans as string[])];
        if (wanted.some((id) => !known.has(id))) return fail(400, "packageIds has a plan that does not exist");
        packageIds = wanted.length === 0 ? null : wanted;
      }
      return (await deps.store.createPromo({ code, percent, maxUses, days, isPublic: v.isPublic !== false, packageIds })) ? ok() : fail(409, "This code already exists");
    },

    async setPromoActive(code: string, body: unknown): Promise<ConsoleServiceResult> {
      const active = record(body).active;
      if (typeof active !== "boolean") return fail(400, "active must be true or false");
      return (await deps.store.setPromoActive(code, active)) ? ok() : fail(404, "promo not found");
    },

    async tickets(closed: boolean): Promise<ConsoleServiceResult> {
      const [items, waiting] = await Promise.all([deps.shop.listTickets({ closed }), deps.shop.waitingTickets()]);
      return ok({ items, waiting });
    },

    async ticket(id: string): Promise<ConsoleServiceResult> {
      const found = await deps.shop.getTicket(id);
      return found === null ? fail(404, "ticket not found") : ok(found);
    },

    async replyTicket(id: string, body: unknown): Promise<ConsoleServiceResult> {
      if (!enabled) return offline();
      const text = String(record(body).text ?? "").trim();
      if (text === "" || text.length > MAX_TICKET_TEXT) return fail(400, `text must be 1 to ${MAX_TICKET_TEXT} characters`);
      const result = await replyTicket(deps, id, text, WEB_ADMIN);
      return result === "closed" ? fail(409, "This ticket is closed or does not exist") : ok({ delivered: result === "sent" });
    },

    async closeTicket(id: string): Promise<ConsoleServiceResult> {
      return (await closeTicket(deps, id)) ? ok() : fail(409, "This ticket is already closed or does not exist");
    },

    async growth(window: string | undefined): Promise<ConsoleServiceResult> {
      const days = window === "all" ? null : window === "7" ? 7 : 30;
      const [steps, trial, trialStats, referral, topReferrers, audience, compensations] = await Promise.all([
        funnel(deps, days), trialSettings(deps), deps.shop.trialStats(), referralSettings(deps), deps.shop.topReferrers(10), deps.shop.compensationAudience(), deps.shop.recentCompensations(),
      ]);
      return ok({ days, funnel: steps, trial, trialStats, referral, topReferrers, audience, compensations });
    },

    async saveSettings(body: unknown): Promise<ConsoleServiceResult> {
      const v = record(body);
      const trial = v.trial === undefined ? null : { ...(await trialSettings(deps)), ...record(v.trial) };
      const referral = v.referral === undefined ? null : { ...(await referralSettings(deps)), ...record(v.referral) };
      const error = (trial === null ? null : trialError(trial)) ?? (referral === null ? null : referralError(referral));
      if (error !== null) return fail(400, error);
      if (trial !== null) await deps.store.setSetting("trial", JSON.stringify({ enabled: trial.enabled, hours: trial.hours, parallel: trial.parallel, rpm: trial.rpm, maxIps: trial.maxIps }));
      if (referral !== null) await deps.store.setSetting("referral", JSON.stringify({ enabled: referral.enabled, days: referral.days, tokens: referral.tokens }));
      return ok({ trial: await trialSettings(deps), referral: await referralSettings(deps) });
    },

    async compensate(body: unknown): Promise<ConsoleServiceResult> {
      if (!enabled) return offline();
      const v = record(body);
      const input = { id: String(v.id ?? ""), days: Number(v.days), tokens: Number(v.tokens ?? 0), message: String(v.message ?? "").trim(), actor: "console" };
      const error = compensationError(input);
      if (error !== null) return fail(400, error);
      const applied = await compensate(deps, input);
      return applied === null ? fail(409, "This compensation was already applied") : ok(applied);
    },

    async profit(days: string | undefined): Promise<ConsoleServiceResult> {
      return ok(await profitReport(deps, days === "7" ? 7 : 30));
    },

    async saveCosts(body: unknown): Promise<ConsoleServiceResult> {
      const costs = parseProviderCosts(record(body).costs);
      if (typeof costs === "string") return fail(400, costs);
      await deps.store.setSetting("provider_costs", JSON.stringify(Object.fromEntries(costs)));
      return ok();
    },
  };
}
