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
    async list() {
      const [rows, packages] = await Promise.all([
        q`SELECT k.api_key_id, k.telegram_id, k.package_name, k.label, k.expires_at, k.expired_at, k.created_at,
                 u.username, u.first_name, u.is_banned,
                 a.key_prefix, a.active, a.rate_limit_rpm, a.max_concurrent_requests, a.max_ips, a.notice_exempt, a.last_used_at
          FROM store_keys k JOIN telegram_users u ON u.telegram_id = k.telegram_id JOIN api_keys a ON a.id = k.api_key_id
          WHERE k.deleted_at IS NULL ORDER BY k.expired_at NULLS FIRST, k.created_at DESC LIMIT 500`,
        store.listPackages(true),
      ]);
      const totals = rows.length > 0 && usage?.getApiKeyTotalsBatch !== undefined ? await usage.getApiKeyTotalsBatch(rows.map((row) => String(row.api_key_id))).catch(() => ({})) : {};
      const shown = new Map(notice.status().map((entry) => [entry.keyId, entry]));
      return {
        plans: packages.map((pkg) => ({ id: pkg.id, name: pkg.name, activeDays: pkg.activeDays, maxConcurrent: pkg.maxConcurrent, rateLimitRpm: pkg.rateLimitRpm, maxIps: pkg.maxIps })),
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
