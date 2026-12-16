import type { PostgresPool } from "../../persistence/pool.js";
import { jakartaDay } from "../../runtime/abuse/policy.js";

type Row = Record<string, unknown>;

/** Requests and tokens over one period. */
export interface KeyUsagePeriod {
  readonly requests: number;
  readonly tokens: number;
}

/** Usage of one API key. */
export interface KeyUsageRow {
  readonly id: string;
  readonly name: string;
  readonly keyPrefix: string;
  readonly active: boolean;
  readonly plan: string | null;
  readonly customer: string | null;
  readonly lastUsedAt: string | null;
  readonly today: KeyUsagePeriod;
  readonly week: KeyUsagePeriod;
  readonly month: KeyUsagePeriod;
  readonly inputTokens: number;
  readonly outputTokens: number;
  readonly cachedTokens: number;
  readonly rejected: number;
}

/**
 * Reports usage per API key for today, 7 and 30 days, counted in Jakarta days.
 * Reads the billing counters in PostgreSQL, so numbers survive restarts.
 *
 * @param pool PostgreSQL pool.
 * @param now Current time in milliseconds.
 * @returns Every key that is not revoked or was used in the last 30 days, highest usage first.
 */
export async function listKeyUsage(pool: PostgresPool, now = Date.now()): Promise<{ readonly today: string; readonly items: readonly KeyUsageRow[] }> {
  const q = pool as unknown as (strings: TemplateStringsArray, ...values: unknown[]) => Promise<Row[]>;
  const today = jakartaDay(now);
  const weekStart = jakartaDay(now - 6 * 86_400_000);
  const monthStart = jakartaDay(now - 29 * 86_400_000);
  const rows = await q`
    SELECT a.id, a.name, a.key_prefix, a.active, a.last_used_at, s.package_name, s.username, s.first_name,
           COALESCE(u.day_requests, 0) AS day_requests, COALESCE(u.day_tokens, 0) AS day_tokens,
           COALESCE(u.week_requests, 0) AS week_requests, COALESCE(u.week_tokens, 0) AS week_tokens,
           COALESCE(u.month_requests, 0) AS month_requests, COALESCE(u.input_tokens, 0) AS input_tokens,
           COALESCE(u.output_tokens, 0) AS output_tokens, COALESCE(u.cached_tokens, 0) AS cached_tokens, COALESCE(u.rejected, 0) AS rejected
    FROM api_keys a
    LEFT JOIN (
      SELECT api_key_id,
             SUM(requests) FILTER (WHERE day = ${today}::date) AS day_requests,
             SUM(input_tokens + output_tokens) FILTER (WHERE day = ${today}::date) AS day_tokens,
             SUM(requests) FILTER (WHERE day >= ${weekStart}::date) AS week_requests,
             SUM(input_tokens + output_tokens) FILTER (WHERE day >= ${weekStart}::date) AS week_tokens,
             SUM(requests) AS month_requests, SUM(input_tokens) AS input_tokens, SUM(output_tokens) AS output_tokens,
             SUM(cached_tokens) AS cached_tokens, SUM(rejected) AS rejected
      FROM key_usage_daily WHERE day >= ${monthStart}::date GROUP BY api_key_id
    ) u ON u.api_key_id = a.id
    LEFT JOIN LATERAL (
      SELECT k.package_name, t.username, t.first_name FROM store_keys k JOIN telegram_users t ON t.telegram_id = k.telegram_id
      WHERE k.api_key_id = a.id ORDER BY k.created_at DESC LIMIT 1
    ) s ON true
    WHERE a.revoked_at IS NULL OR u.api_key_id IS NOT NULL
    ORDER BY COALESCE(u.input_tokens + u.output_tokens, 0) DESC, a.name
    LIMIT 2000`;
  return {
    today,
    items: rows.map((row) => ({
      id: String(row.id),
      name: String(row.name ?? ""),
      keyPrefix: String(row.key_prefix ?? ""),
      active: row.active === true,
      plan: row.package_name === null ? null : String(row.package_name),
      customer: row.username ? `@${String(row.username)}` : row.first_name ? String(row.first_name) : null,
      lastUsedAt: row.last_used_at === null ? null : new Date(row.last_used_at as string).toISOString(),
      today: { requests: Number(row.day_requests), tokens: Number(row.day_tokens) },
      week: { requests: Number(row.week_requests), tokens: Number(row.week_tokens) },
      month: { requests: Number(row.month_requests), tokens: Number(row.input_tokens) + Number(row.output_tokens) },
      inputTokens: Number(row.input_tokens),
      outputTokens: Number(row.output_tokens),
      cachedTokens: Number(row.cached_tokens),
      rejected: Number(row.rejected),
    })),
  };
}
