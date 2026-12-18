import type { ConsoleServiceResult } from "../../api/guard.js";
import type { PostgresPool } from "../../persistence/pool.js";
import { parseNoticeConfig, resellerNoticeFor } from "../../proxy/notice.js";
import { keyIpTracker } from "../../runtime/key-ips.js";
import { createStoreRepository } from "../../telegram/store.js";

/** The API key operations customer management needs. */
export interface CustomerKeyPort {
  update(id: string, body: unknown): Promise<unknown>;
  setActive(id: string, active: boolean): Promise<unknown>;
  rotate(id: string): Promise<{ readonly ok: boolean; readonly data?: unknown; readonly message?: string }>;
  revoke(id: string): Promise<unknown>;
}

type Row = Record<string, any>; // Rows come straight from Bun.SQL; each is narrowed in the mapper.

const limitOrNull = (value: unknown): number | null | undefined => {
  if (value === undefined) return undefined;
  if (value === null || value === "" || value === 0) return null;
  const parsed = Number(value);
  return Number.isInteger(parsed) && parsed > 0 && parsed <= 1_000_000 ? parsed : undefined;
};

/**
 * Creates the console service for customers who bought keys through the store.
 *
 * @param pool PostgreSQL pool.
 * @param apiKeys API key service.
 * @param usage Lifetime usage lookup per key.
 * @returns Service operations.
 */
export function createCustomersService(pool: PostgresPool, apiKeys: CustomerKeyPort, usage?: { getApiKeyTotalsBatch?: (ids: readonly string[]) => Promise<Record<string, { readonly totalTokens: number; readonly totalRequests: number }>> }) {
  const q = pool as unknown as (strings: TemplateStringsArray, ...values: unknown[]) => Promise<Row[]>;
  const store = createStoreRepository(pool);
  const notice = resellerNoticeFor(pool);

  return {
    /**
     * Every reseller key with the sub-keys it minted: who resells, for which customer, until when.
     * Sub-keys live here, not in the customer list, because the reseller (not us) manages them.
     *
     * @returns Resellers, newest first, each with its sub-keys.
     */
    async resellers() {
      const rows = await q`SELECT k.api_key_id, k.telegram_id, k.package_name, k.label, k.expires_at, k.expired_at, k.created_at,
               k.reseller_slots, k.parent_api_key_id, k.follows_parent, u.username, u.first_name,
               a.key_prefix, a.active, a.max_ips, a.last_used_at, a.suspended_at, a.suspend_reason
        FROM store_keys k JOIN telegram_users u ON u.telegram_id = k.telegram_id JOIN api_keys a ON a.id = k.api_key_id
        WHERE k.deleted_at IS NULL AND (k.reseller_slots IS NOT NULL OR k.parent_api_key_id IS NOT NULL)
        ORDER BY k.created_at DESC LIMIT 3000`;
      const totals = (rows.length > 0 && usage?.getApiKeyTotalsBatch !== undefined ? await usage.getApiKeyTotalsBatch(rows.map((row) => String(row.api_key_id))).catch(() => ({})) : {}) as Record<string, { totalTokens: number; totalRequests: number } | undefined>;
      const now = Date.now();
      const iso = (value: unknown): string | null => (value === null || value === undefined ? null : new Date(value as string).toISOString());
      const keyOf = (row: Row) => {
        const id = String(row.api_key_id);
        const expiresAt = iso(row.expires_at) ?? new Date(0).toISOString();
        return {
          id,
          keyPrefix: String(row.key_prefix),
          label: row.label ?? null,
          expiresAt,
          running: row.expired_at === null && Date.parse(expiresAt) > now,
          active: row.active === true,
          suspended: row.suspended_at !== null,
          suspendReason: row.suspend_reason ?? null,
          maxIps: row.max_ips === null ? null : Number(row.max_ips),
          lastUsedAt: iso(row.last_used_at),
          createdAt: iso(row.created_at),
          requests: totals[id]?.totalRequests ?? 0,
          tokens: totals[id]?.totalTokens ?? 0,
        };
      };
      const subs = new Map<string, Array<ReturnType<typeof keyOf> & { readonly followsParent: boolean }>>();
      for (const row of rows) {
        if (row.parent_api_key_id === null || row.parent_api_key_id === undefined) continue;
        const parent = String(row.parent_api_key_id);
        subs.set(parent, [...(subs.get(parent) ?? []), { ...keyOf(row), followsParent: row.follows_parent === true }]);
      }
      const items = rows.filter((row) => row.reseller_slots !== null && row.reseller_slots !== undefined).map((row) => {
        const subKeys = subs.get(String(row.api_key_id)) ?? [];
        return {
          ...keyOf(row),
          telegramId: Number(row.telegram_id),
          username: row.username ?? null,
          firstName: String(row.first_name ?? ""),
          packageName: String(row.package_name),
          slots: Number(row.reseller_slots),
          used: subKeys.filter((key) => key.running).length,
          subKeys,
        };
      });
      return {
        summary: {
          resellers: items.length,
          activeResellers: items.filter((item) => item.running).length,
          subKeys: items.reduce((sum, item) => sum + item.subKeys.length, 0),
          activeSubKeys: items.reduce((sum, item) => sum + item.used, 0),
          slots: items.filter((item) => item.running).reduce((sum, item) => sum + item.slots, 0),
        },
        items,
      };
    },
    async list() {
      const [rows, packages] = await Promise.all([
        q`SELECT k.api_key_id, k.telegram_id, k.package_name, k.label, k.expires_at, k.expired_at, k.created_at,
                 u.username, u.first_name, u.is_banned,
                 a.key_prefix, a.active, a.rate_limit_rpm, a.max_concurrent_requests, a.max_ips, a.notice_exempt, a.last_used_at,
                 a.token_quota, a.token_used, a.fair_use_daily_tokens, a.suspended_at
          FROM store_keys k JOIN telegram_users u ON u.telegram_id = k.telegram_id JOIN api_keys a ON a.id = k.api_key_id
          WHERE k.deleted_at IS NULL AND k.parent_api_key_id IS NULL ORDER BY k.expired_at NULLS FIRST, k.created_at DESC LIMIT 500`,
        store.listPackages(true),
      ]);
      const totals = rows.length > 0 && usage?.getApiKeyTotalsBatch !== undefined ? await usage.getApiKeyTotalsBatch(rows.map((row) => String(row.api_key_id))).catch(() => ({})) : {};
      const shown = new Map(notice.status().map((entry) => [entry.keyId, entry]));
      return {
        plans: packages.map((pkg) => ({ id: pkg.id, name: pkg.name, activeDays: pkg.activeDays, maxConcurrent: pkg.maxConcurrent, rateLimitRpm: pkg.rateLimitRpm, maxIps: pkg.maxIps, kind: pkg.kind, tokenQuota: pkg.tokenQuota })),
        items: rows.map((row) => {
          const id = String(row.api_key_id);
          const total = (totals as Record<string, { totalTokens: number; totalRequests: number } | undefined>)[id];
          return {
            id,
            telegramId: Number(row.telegram_id),
            username: row.username ?? null,
            firstName: String(row.first_name ?? ""),
            banned: row.is_banned === true,
            plan: String(row.package_name),
            label: row.label ?? null,
            keyPrefix: String(row.key_prefix),
            active: row.active === true,
            expired: row.expired_at !== null,
            expiresAt: new Date(row.expires_at as string).toISOString(),
            createdAt: new Date(row.created_at as string).toISOString(),
            lastUsedAt: row.last_used_at === null ? null : new Date(row.last_used_at as string).toISOString(),
            rateLimitRpm: row.rate_limit_rpm ?? null,
            maxConcurrent: row.max_concurrent_requests ?? null,
            maxIps: row.max_ips ?? null,
            activeIps: keyIpTracker.active(id),
            noticeExempt: row.notice_exempt === true,
            noticeCount: shown.get(id)?.count ?? 0,
            noticeNextAt: shown.get(id)?.nextAt ?? null,
            noticeShown: shown.get(id)?.shown ?? 0,
            totalTokens: total?.totalTokens ?? 0,
            totalRequests: total?.totalRequests ?? 0,
            tokenQuota: row.token_quota === null ? null : Number(row.token_quota),
            tokenUsed: Number(row.token_used ?? 0),
            fairUseDailyTokens: row.fair_use_daily_tokens === null ? null : Number(row.fair_use_daily_tokens),
            suspended: row.suspended_at !== null,
          };
        }),
      };
    },

    /** Edits a customer's limits, plan, expiry, or status. Only the fields sent change. */
    async update(id: string, body: unknown): Promise<ConsoleServiceResult> {
      const key = await store.getKey(id);
      if (key === null) return { ok: false, status: 404, message: "customer key not found" };
      const v = (body ?? {}) as Record<string, unknown>;
      const fields: Record<string, number | null | undefined> = { rateLimitRpm: limitOrNull(v.rateLimitRpm), maxConcurrentRequests: limitOrNull(v.maxConcurrent), maxIps: limitOrNull(v.maxIps) };
      for (const [name, source] of [["rateLimitRpm", v.rateLimitRpm], ["maxConcurrentRequests", v.maxConcurrent], ["maxIps", v.maxIps]] as const) {
        if (source !== undefined && fields[name] === undefined) return { ok: false, status: 400, message: `${name} must be a whole number above zero, or empty for no limit` };
      }
      let expiresAt: string | undefined;
      if (v.expiresAt !== undefined) {
        const time = Date.parse(String(v.expiresAt));
        if (Number.isNaN(time)) return { ok: false, status: 400, message: "expiresAt is not a valid date" };
        expiresAt = new Date(time).toISOString();
      }
      if (typeof v.planId === "string") {
        const plan = await store.getPackage(v.planId);
        if (plan === null) return { ok: false, status: 400, message: "plan not found" };
        await store.setKeyPlan(id, plan.name);
        // Plan limits apply unless the same request sets its own values.
        fields.rateLimitRpm = fields.rateLimitRpm === undefined ? plan.rateLimitRpm : fields.rateLimitRpm;
        fields.maxConcurrentRequests = fields.maxConcurrentRequests === undefined ? plan.maxConcurrent : fields.maxConcurrentRequests;
        fields.maxIps = fields.maxIps === undefined ? plan.maxIps : fields.maxIps;
      }
      const patch: Record<string, unknown> = Object.fromEntries(Object.entries(fields).filter(([, value]) => value !== undefined));
      if (typeof v.noticeExempt === "boolean") patch.noticeExempt = v.noticeExempt;
      if (Object.keys(patch).length > 0) await apiKeys.update(id, patch);
      if (patch.maxIps !== undefined) keyIpTracker.reset(id);
      if (typeof v.label === "string") await store.setKeyLabel(id, v.label.trim().slice(0, 32));
      if (expiresAt !== undefined) await store.setKeyExpiry(id, expiresAt);
      if (typeof v.active === "boolean") await apiKeys.setActive(id, v.active);
      return { ok: true, status: 200, data: {} };
    },

    /**
     * Applies the same change to many customer keys.
     *
     * @param body `ids`, plus any of `extendDays`, `rateLimitRpm`, `maxConcurrent`, `maxIps`, `active`.
     * @returns How many keys changed, and why others did not.
     */
    async bulk(body: unknown): Promise<ConsoleServiceResult> {
      const v = (body ?? {}) as Record<string, unknown>;
      const ids = [...new Set((Array.isArray(v.ids) ? v.ids : []).filter((id): id is string => typeof id === "string" && id !== ""))];
      if (ids.length === 0 || ids.length > 500) return { ok: false, status: 400, message: "choose 1 to 500 customers" };
      const days = v.extendDays === undefined ? null : Number(v.extendDays);
      if (days !== null && (!Number.isInteger(days) || days < 1 || days > 3_650)) return { ok: false, status: 400, message: "extendDays must be 1 to 3650" };
      const patch = Object.fromEntries(["rateLimitRpm", "maxConcurrent", "maxIps", "active"].filter((field) => v[field] !== undefined).map((field) => [field, v[field]]));
      if (days === null && Object.keys(patch).length === 0) return { ok: false, status: 400, message: "nothing to change" };
      for (const field of ["rateLimitRpm", "maxConcurrent", "maxIps"]) {
        if (patch[field] !== undefined && limitOrNull(patch[field]) === undefined) return { ok: false, status: 400, message: `${field} must be a whole number above zero, or empty for no limit` };
      }
      if (patch.active !== undefined && typeof patch.active !== "boolean") return { ok: false, status: 400, message: "active must be true or false" };
      const failed: Array<{ id: string; message: string }> = [];
      for (const id of ids) {
        try {
          const key = await store.getKey(id);
          if (key === null) throw new Error("customer key not found");
          if (days !== null) {
            // Goes through setKeyExpiry rather than extendKey, which would also resume a paused key.
            const from = Math.max(Date.now(), Date.parse(String(key.expiresAt)));
            await store.setKeyExpiry(id, new Date(from + days * 86_400_000).toISOString());
          }
          if (Object.keys(patch).length > 0) {
            const result = await this.update(id, patch);
            if (!result.ok) throw new Error(result.message ?? "update failed");
          }
        } catch (error) {
          failed.push({ id, message: error instanceof Error ? error.message : "update failed" });
        }
      }
      return { ok: true, status: 200, data: { updated: ids.length - failed.length, failed } };
    },

    /**
     * Frees one device slot on a key.
     *
     * @param id API key id.
     * @param ip Client IP to forget.
     * @returns The result.
     */
    async removeIp(id: string, ip: unknown): Promise<ConsoleServiceResult> {
      if (typeof ip !== "string" || !keyIpTracker.remove(id, ip)) return { ok: false, status: 404, message: "that IP is not active on this key" };
      return { ok: true, status: 200, data: {} };
    },

    /** @returns Every package, hidden ones included — the same list the bot's admin menu edits. */
    async packages() {
      return { items: await store.listPackages(true) };
    },

    /**
     * Creates a package. `kind: "token"` needs `tokenQuota`.
     *
     * @param body Name, price, days, parallel, kind and token quota.
     * @returns The result.
     */
    async createPackage(body: unknown): Promise<ConsoleServiceResult> {
      const v = (body ?? {}) as Record<string, unknown>;
      const name = typeof v.name === "string" ? v.name.trim() : "";
      const price = Number(v.priceIdr);
      const days = Number(v.activeDays);
      const parallel = Number(v.maxConcurrent);
      const kind = v.kind === "token" ? "token" : "unlimited";
      const quota = v.tokenQuota === null || v.tokenQuota === undefined || v.tokenQuota === "" ? null : Number(v.tokenQuota);
      if (name.length < 1 || name.length > 40) return { ok: false, status: 400, message: "name must be 1 to 40 characters" };
      if (!Number.isInteger(price) || price < 0 || price > 100_000_000) return { ok: false, status: 400, message: "priceIdr must be a whole rupiah amount" };
      if (!Number.isInteger(days) || days < 1 || days > 100_000) return { ok: false, status: 400, message: "activeDays must be at least 1" };
      if (!Number.isInteger(parallel) || parallel < 1 || parallel > 100_000) return { ok: false, status: 400, message: "maxConcurrent must be at least 1" };
      if (kind === "token" && (quota === null || !Number.isSafeInteger(quota) || quota <= 0 || quota > 100_000_000_000)) return { ok: false, status: 400, message: "a token package needs tokenQuota above zero" };
      const id = `${name.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "").slice(0, 10) || "paket"}-${crypto.randomUUID().slice(0, 4)}`;
      const optional = (value: unknown, max: number): number | null | undefined => {
        if (value === undefined || value === null || value === "" || value === 0) return null;
        const n = Number(value);
        return Number.isSafeInteger(n) && n >= 1 && n <= max ? n : undefined;
      };
      const rpm = optional(v.rateLimitRpm, 100_000);
      const ips = optional(v.maxIps, 100_000);
      const fairUse = kind === "token" ? null : optional(v.fairUseDailyTokens, 100_000_000_000);
      const slots = optional(v.resellerSlots, 1_000);
      if (slots === undefined) return { ok: false, status: 400, message: "resellerSlots must be a whole number from 1 to 1000, or empty" };
      if (slots !== null && kind === "token") return { ok: false, status: 400, message: "a reseller package is always unlimited" };
      if (rpm === undefined) return { ok: false, status: 400, message: "rateLimitRpm must be a whole number above zero, or empty" };
      if (ips === undefined) return { ok: false, status: 400, message: "maxIps must be a whole number above zero, or empty" };
      if (fairUse === undefined) return { ok: false, status: 400, message: "fairUseDailyTokens must be a whole number above zero, or empty" };
      const created = await store.createPackage({ id, name, priceIdr: price, activeDays: days, maxConcurrent: parallel, kind, tokenQuota: quota });
      if (!created) return { ok: false, status: 409, message: "package could not be created" };
      if (rpm !== null) await store.updatePackage(id, "rpm", rpm);
      if (ips !== null) await store.updatePackage(id, "ips", ips);
      if (fairUse !== null) await store.updatePackage(id, "fairuse", fairUse);
      if (slots !== null) await store.updatePackage(id, "slots", slots);
      return { ok: true, status: 200, data: await store.getPackage(id) };
    },

    /**
     * Edits a package. Only the fields sent change; changes apply to the next order.
     *
     * @param id Package id.
     * @param body Fields to change.
     * @returns The result.
     */
    async updatePackage(id: string, body: unknown): Promise<ConsoleServiceResult> {
      if ((await store.getPackage(id)) === null) return { ok: false, status: 404, message: "package not found" };
      const v = (body ?? {}) as Record<string, unknown>;
      if (v.kind === "token" && v.resellerSlots !== undefined && v.resellerSlots !== null && v.resellerSlots !== "" && v.resellerSlots !== 0) return { ok: false, status: 400, message: "a reseller package is always unlimited" };
      const whole = (value: unknown, min: number, max: number): number | null | undefined => {
        if (value === undefined) return undefined;
        if (value === null || value === "") return null;
        const n = Number(value);
        return Number.isSafeInteger(n) && n >= min && n <= max ? n : undefined;
      };
      const plan: Array<[Parameters<typeof store.updatePackage>[1], unknown, number, number, boolean]> = [
        ["price", v.priceIdr, 0, 100_000_000, false],
        ["days", v.activeDays, 1, 100_000, false],
        ["parallel", v.maxConcurrent, 1, 100_000, false],
        ["rpm", v.rateLimitRpm, 1, 100_000, true],
        ["ips", v.maxIps, 1, 100_000, true],
        ["fairuse", v.fairUseDailyTokens, 1, 100_000_000_000, true],
        ["maxin", v.maxInputTokens, 1_000, 10_000_000, true],
        ["slots", v.resellerSlots, 1, 1_000, true],
      ];
      for (const [field, raw, min, max, nullable] of plan) {
        if (raw === undefined) continue;
        const value = whole(raw === 0 && nullable ? null : raw, min, max);
        if (value === undefined || (value === null && !nullable)) return { ok: false, status: 400, message: `${field} is out of range` };
        await store.updatePackage(id, field, value);
      }
      if (typeof v.name === "string") {
        const name = v.name.trim();
        if (name.length < 1 || name.length > 40) return { ok: false, status: 400, message: "name must be 1 to 40 characters" };
        await store.updatePackage(id, "name", name);
      }
      if (v.models !== undefined) {
        const models = v.models === null ? null : Array.isArray(v.models) ? [...new Set(v.models.filter((item): item is string => typeof item === "string").map((item) => item.trim()).filter((item) => item !== ""))] : undefined;
        if (models === undefined || (models !== null && models.length > 100)) return { ok: false, status: 400, message: "models must be a list of model names, or null for every model" };
        await store.updatePackage(id, "models", models !== null && models.length > 0 ? models : null);
      }
      if (v.kind === "unlimited") await store.updatePackage(id, "kind", "unlimited");
      if (v.kind === "token" || v.tokenQuota !== undefined) {
        const quota = whole(v.tokenQuota, 1, 100_000_000_000);
        if (v.kind === "token" && (quota === undefined || quota === null)) return { ok: false, status: 400, message: "a token package needs tokenQuota above zero" };
        if (quota === undefined) return { ok: false, status: 400, message: "tokenQuota is out of range" };
        await store.updatePackage(id, "tokens", quota);
      }
      if (typeof v.active === "boolean" && v.active !== (await store.getPackage(id))?.active) await store.togglePackage(id, "active");
      if (typeof v.recommended === "boolean" && v.recommended !== (await store.getPackage(id))?.recommended) await store.togglePackage(id, "recommended");
      return { ok: true, status: 200, data: await store.getPackage(id) };
    },

    async rotate(id: string): Promise<ConsoleServiceResult> {
      if ((await store.getKey(id)) === null) return { ok: false, status: 404, message: "customer key not found" };
      const rotated = await apiKeys.rotate(id);
      return rotated.ok ? { ok: true, status: 200, data: rotated.data } : { ok: false, status: 400, message: rotated.message ?? "rotation failed" };
    },

    async revoke(id: string): Promise<ConsoleServiceResult> {
      if ((await store.getKey(id)) === null) return { ok: false, status: 404, message: "customer key not found" };
      await apiKeys.revoke(id);
      await store.markKeyExpired(id);
      keyIpTracker.reset(id);
      return { ok: true, status: 200, data: {} };
    },

    async resetIps(id: string): Promise<ConsoleServiceResult> {
      keyIpTracker.reset(id);
      return { ok: true, status: 200, data: {} };
    },

    async getNotice() {
      return notice.load();
    },

    async saveNotice(body: unknown): Promise<ConsoleServiceResult> {
      const parsed = parseNoticeConfig(body);
      if (typeof parsed === "string") return { ok: false, status: 400, message: parsed };
      await notice.save(parsed);
      return { ok: true, status: 200, data: parsed };
    },
  };
}
