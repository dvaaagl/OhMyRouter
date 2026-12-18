// Durable state for fair-use quotas and key suspension. Every write that a race could
// corrupt (usage increments, suspend, unban, the self-unban counter) is one atomic statement.
import { ADMIN_ONLY_REASONS } from "../../runtime/abuse/policy.js";
import type { PostgresPool } from "../pool.js";

type Row = Record<string, unknown>;
type Query = (strings: TemplateStringsArray, ...values: unknown[]) => Promise<Row[]>;

/** Fair-use state of one key for one Jakarta day. */
export interface KeyAbuseState {
  readonly budget: number | null;
  readonly suspended: boolean;
  readonly graceDay: string | null;
  readonly usedToday: number;
  /** Prepaid token balance; null when the key is not token-metered. */
  readonly tokenQuota: number | null;
  /** Weighted tokens spent so far, durable. */
  readonly tokenUsed: number;
  /** Owned by someone on the `abuse_exempt_users` list, or listed in `abuse_exempt_keys`: never suspended automatically. */
  readonly exempt?: boolean;
  /** Last unban, epoch ms: traffic before it does not count toward sharing again. */
  readonly unbannedAt?: number | null;
  /** Free trial key, and the Telegram account that claimed it. */
  readonly isTrial?: boolean;
  readonly ownerTelegramId?: number | null;
}

/** A token-metered key with its balance. */
export interface TokenKeyRow {
  readonly apiKeyId: string;
  readonly keyPrefix: string;
  readonly telegramId: number | null;
  readonly username: string | null;
  readonly packageName: string | null;
  readonly tokenQuota: number;
  readonly tokenUsed: number;
  readonly expiresAt: string | null;
}

/** One change to a key's token balance. */
export interface TokenEvent {
  readonly id: number;
  readonly apiKeyId: string;
  readonly keyPrefix: string | null;
  readonly delta: number;
  readonly quotaAfter: number | null;
  readonly reason: string;
  readonly actor: string;
  readonly createdAt: string;
}

/** Usage increments for one key and day, flushed in batches. */
export interface UsageDelta {
  readonly apiKeyId: string;
  readonly day: string;
  readonly weighted: number;
  readonly input: number;
  readonly output: number;
  readonly cached: number;
  readonly requests: number;
  readonly rejected: number;
}

/** Outcome of an unban attempt. */
export type UnbanResult =
  | { readonly ok: true; readonly selfUnbansUsed: number }
  | { readonly ok: false; readonly reason: "not_suspended" | "not_owner" | "limit_reached" | "not_found" | "admin_only" };

/** A suspended key, for admin lists. */
export interface SuspendedKey {
  readonly apiKeyId: string;
  readonly keyPrefix: string;
  readonly name: string;
  readonly telegramId: number | null;
  readonly username: string | null;
  readonly firstName: string | null;
  readonly reason: string | null;
  readonly detail: string | null;
  readonly suspendedAt: string;
  readonly selfUnbanCount: number;
}

/** One suspension or unban event. */
export interface SuspensionEvent {
  readonly id: number;
  readonly apiKeyId: string;
  readonly keyPrefix: string | null;
  readonly action: "SUSPEND" | "UNBAN";
  readonly actor: string;
  readonly reason: string | null;
  readonly detail: string | null;
  readonly createdAt: string;
}

/** A key ranked by today's usage against its budget. */
export interface UsageRow {
  readonly apiKeyId: string;
  readonly keyPrefix: string;
  readonly name: string;
  readonly telegramId: number | null;
  readonly username: string | null;
  readonly budget: number | null;
  readonly weightedTokens: number;
  readonly inputTokens: number;
  readonly outputTokens: number;
  readonly cachedTokens: number;
  readonly requests: number;
  readonly rejected: number;
  readonly suspended: boolean;
}

const iso = (value: unknown): string => (value instanceof Date ? value.toISOString() : String(value ?? ""));
const day = (value: unknown): string | null => {
  if (value === null || value === undefined) return null;
  if (value instanceof Date) return value.toISOString().slice(0, 10);
  return String(value).slice(0, 10);
};
const int = (value: unknown): number => {
  const n = typeof value === "bigint" ? Number(value) : Number(value ?? 0);
  return Number.isFinite(n) ? n : 0;
};
const intOrNull = (value: unknown): number | null => (value === null || value === undefined ? null : int(value));
const textOrNull = (value: unknown): string | null => (value === null || value === undefined ? null : String(value));

/**
 * Creates the abuse-control repository.
 *
 * @param pool PostgreSQL pool.
 * @returns Repository functions.
 */
export function createAbuseRepository(pool: PostgresPool) {
  const q = pool as unknown as Query;

  return {
    /**
     * Loads a key's budget, suspension and today's durable usage.
     *
     * @param apiKeyId Key id.
     * @param today Jakarta day `YYYY-MM-DD`.
     * @returns The state, or null when the key does not exist.
     */
    async loadKeyState(apiKeyId: string, today: string): Promise<KeyAbuseState | null> {
      const row = (await q`SELECT a.fair_use_daily_tokens, a.suspended_at, a.suspend_grace_day, a.token_quota, a.token_used, COALESCE(u.weighted_tokens, 0) AS used,
        EXISTS (SELECT 1 FROM store_keys ek JOIN store_settings es ON es.key = 'abuse_exempt_users'
          LEFT JOIN telegram_users eu ON eu.telegram_id = ek.telegram_id
          WHERE ek.api_key_id = a.id AND ek.deleted_at IS NULL
            AND (lower(eu.username) = ANY(regexp_split_to_array(lower(replace(es.value, '@', '')), '[\\s,]+'))
              OR ek.telegram_id::text = ANY(regexp_split_to_array(replace(es.value, '@', ''), '[\\s,]+'))))
        -- Keys without a Telegram owner (made in the console) are exempted by id or prefix.
            OR EXISTS (SELECT 1 FROM store_settings ks WHERE ks.key = 'abuse_exempt_keys'
              AND (a.id = ANY(regexp_split_to_array(ks.value, '[\\s,]+')) OR a.key_prefix = ANY(regexp_split_to_array(ks.value, '[\\s,]+')))) AS exempt,
        (SELECT max(created_at) FROM key_suspension_events ev WHERE ev.api_key_id = a.id AND ev.action = 'UNBAN') AS unbanned_at,
        (SELECT tk.is_trial FROM store_keys tk WHERE tk.api_key_id = a.id AND tk.deleted_at IS NULL LIMIT 1) AS is_trial,
        (SELECT tk.telegram_id FROM store_keys tk WHERE tk.api_key_id = a.id AND tk.deleted_at IS NULL LIMIT 1) AS owner_telegram_id
        FROM api_keys a LEFT JOIN key_usage_daily u ON u.api_key_id = a.id AND u.day = ${today}::date
        WHERE a.id = ${apiKeyId}`)[0];
      if (row === undefined) return null;
      return { budget: intOrNull(row.fair_use_daily_tokens), suspended: row.suspended_at !== null, graceDay: day(row.suspend_grace_day), usedToday: int(row.used), tokenQuota: intOrNull(row.token_quota), tokenUsed: int(row.token_used), exempt: row.exempt === true, unbannedAt: row.unbanned_at === null || row.unbanned_at === undefined ? null : new Date(row.unbanned_at as string).getTime(), isTrial: row.is_trial === true, ownerTelegramId: row.owner_telegram_id === null || row.owner_telegram_id === undefined ? null : Number(row.owner_telegram_id) };
    },

    /**
     * Adds usage increments. Each row is one upsert, so concurrent flushes never lose counts.
     *
     * @param deltas Increments to add.
     */
    async addUsage(deltas: readonly UsageDelta[]): Promise<void> {
      for (const d of deltas) {
        await q`INSERT INTO key_usage_daily (api_key_id, day, weighted_tokens, input_tokens, output_tokens, cached_tokens, requests, rejected)
          SELECT ${d.apiKeyId}, ${d.day}::date, ${d.weighted}, ${d.input}, ${d.output}, ${d.cached}, ${d.requests}, ${d.rejected}
          WHERE EXISTS (SELECT 1 FROM api_keys WHERE id = ${d.apiKeyId})
          ON CONFLICT (api_key_id, day) DO UPDATE SET
            weighted_tokens = key_usage_daily.weighted_tokens + EXCLUDED.weighted_tokens,
            input_tokens = key_usage_daily.input_tokens + EXCLUDED.input_tokens,
            output_tokens = key_usage_daily.output_tokens + EXCLUDED.output_tokens,
            cached_tokens = key_usage_daily.cached_tokens + EXCLUDED.cached_tokens,
            requests = key_usage_daily.requests + EXCLUDED.requests,
            rejected = key_usage_daily.rejected + EXCLUDED.rejected`;
        if (d.weighted > 0) await q`UPDATE api_keys SET token_used = token_used + ${d.weighted} WHERE id = ${d.apiKeyId}`;
      }
    },

    /**
     * Claims the once-per-day warning for a key.
     *
     * @param apiKeyId Key id.
     * @param today Jakarta day.
     * @returns True only for the first caller of the day.
     */
    async claimWarning(apiKeyId: string, today: string): Promise<boolean> {
      const rows = await q`INSERT INTO key_usage_daily (api_key_id, day, warned)
        SELECT ${apiKeyId}, ${today}::date, true WHERE EXISTS (SELECT 1 FROM api_keys WHERE id = ${apiKeyId})
        ON CONFLICT (api_key_id, day) DO UPDATE SET warned = true WHERE key_usage_daily.warned = false
        RETURNING api_key_id`;
      return rows.length > 0;
    },

    /**
     * Claims a token balance notice (1 running low, 2 used up); each level is sent once per top-up.
     *
     * @param apiKeyId Key id.
     * @param level Notice level.
     * @returns True only for the first caller.
     */
    async claimTokenNotice(apiKeyId: string, level: 1 | 2): Promise<boolean> {
      const rows = await q`UPDATE api_keys SET token_notice = ${level} WHERE id = ${apiKeyId} AND token_quota IS NOT NULL AND token_notice < ${level} RETURNING id`;
      return rows.length > 0;
    },

    /**
     * Adds (or with a negative delta removes) prepaid tokens. A key that was not token-metered
     * becomes token-metered starting from zero use. The balance never goes below zero.
     *
     * @param apiKeyId Key id.
     * @param delta Tokens to add.
     * @param input Reason, actor and optional order.
     * @returns The new quota, or null when the key does not exist.
     */
    async addTokens(apiKeyId: string, delta: number, input: { readonly reason: string; readonly actor: string; readonly orderId?: string | null }): Promise<{ readonly quota: number; readonly used: number } | null> {
      return (await pool.begin(async (tx) => {
        const t = tx as unknown as Query;
        const row = (await t`UPDATE api_keys SET
            token_used = CASE WHEN token_quota IS NULL THEN 0 ELSE token_used END,
            token_quota = GREATEST(0, COALESCE(token_quota, 0) + ${delta}),
            token_notice = 0,
            fair_use_daily_tokens = NULL
          WHERE id = ${apiKeyId} RETURNING token_quota, token_used`)[0];
        if (row === undefined) return null;
        await t`INSERT INTO key_token_events (api_key_id, delta, quota_after, reason, actor, order_id) VALUES (${apiKeyId}, ${delta}, ${int(row.token_quota)}, ${input.reason}, ${input.actor}, ${input.orderId ?? null})`;
        return { quota: int(row.token_quota), used: int(row.token_used) };
      })) as { quota: number; used: number } | null;
    },

    /**
     * Turns a token-metered key into an unlimited one.
     *
     * @param apiKeyId Key id.
     * @param actor Who did it.
     */
    async makeUnlimited(apiKeyId: string, actor: string): Promise<void> {
      await pool.begin(async (tx) => {
        const t = tx as unknown as Query;
        const rows = await t`UPDATE api_keys SET token_quota = NULL, token_notice = 0 WHERE id = ${apiKeyId} AND token_quota IS NOT NULL RETURNING id`;
        if (rows.length > 0) await t`INSERT INTO key_token_events (api_key_id, delta, quota_after, reason, actor) VALUES (${apiKeyId}, 0, NULL, 'unlimited', ${actor})`;
      });
    },

    /**
     * Lists token-metered keys, the lowest remaining balance first.
     *
     * @param limit Max rows.
     * @returns Keys with balances.
     */
    async listTokenKeys(limit = 100): Promise<TokenKeyRow[]> {
      const rows = await q`SELECT a.id, a.key_prefix, a.token_quota, a.token_used, k.telegram_id, k.package_name, k.expires_at, u.username
        FROM api_keys a LEFT JOIN store_keys k ON k.api_key_id = a.id AND k.deleted_at IS NULL LEFT JOIN telegram_users u ON u.telegram_id = k.telegram_id
        WHERE a.token_quota IS NOT NULL AND a.revoked_at IS NULL ORDER BY (a.token_quota - a.token_used) ASC LIMIT ${limit}`;
      return rows.map((r) => ({
        apiKeyId: String(r.id), keyPrefix: String(r.key_prefix), telegramId: intOrNull(r.telegram_id), username: textOrNull(r.username), packageName: textOrNull(r.package_name),
        tokenQuota: int(r.token_quota), tokenUsed: int(r.token_used), expiresAt: r.expires_at === null || r.expires_at === undefined ? null : iso(r.expires_at),
      }));
    },

    /**
     * Lists recent token balance changes.
     *
     * @param limit Max rows.
     * @returns Events, newest first.
     */
    async listTokenEvents(limit = 50): Promise<TokenEvent[]> {
      const rows = await q`SELECT e.*, a.key_prefix FROM key_token_events e LEFT JOIN api_keys a ON a.id = e.api_key_id ORDER BY e.id DESC LIMIT ${limit}`;
      return rows.map((r) => ({
        id: int(r.id), apiKeyId: String(r.api_key_id), keyPrefix: textOrNull(r.key_prefix), delta: int(r.delta), quotaAfter: intOrNull(r.quota_after),
        reason: String(r.reason), actor: String(r.actor), createdAt: iso(r.created_at),
      }));
    },

    /**
     * Suspends a key unless it already is.
     *
     * @param apiKeyId Key id.
     * @param input Reason, detail and actor.
     * @returns True when this call suspended it.
     */
    async suspend(apiKeyId: string, input: { readonly reason: string; readonly detail: string; readonly actor: string }): Promise<boolean> {
      return (await pool.begin(async (tx) => {
        const t = tx as unknown as Query;
        // Automatic suspensions never touch keys of exempt owners (admins using their own keys).
        const rows = input.actor === "auto"
          ? await t`UPDATE api_keys a SET suspended_at = now(), suspend_reason = ${input.reason}, suspend_detail = ${input.detail}
              WHERE a.id = ${apiKeyId} AND a.suspended_at IS NULL AND NOT EXISTS (SELECT 1 FROM store_keys ek JOIN store_settings es ON es.key = 'abuse_exempt_users'
          LEFT JOIN telegram_users eu ON eu.telegram_id = ek.telegram_id
          WHERE ek.api_key_id = a.id AND ek.deleted_at IS NULL
            AND (lower(eu.username) = ANY(regexp_split_to_array(lower(replace(es.value, '@', '')), '[\\s,]+'))
              OR ek.telegram_id::text = ANY(regexp_split_to_array(replace(es.value, '@', ''), '[\\s,]+'))))
              AND NOT EXISTS (SELECT 1 FROM store_settings ks WHERE ks.key = 'abuse_exempt_keys'
                AND (a.id = ANY(regexp_split_to_array(ks.value, '[\\s,]+')) OR a.key_prefix = ANY(regexp_split_to_array(ks.value, '[\\s,]+')))) RETURNING a.id`
          : await t`UPDATE api_keys SET suspended_at = now(), suspend_reason = ${input.reason}, suspend_detail = ${input.detail}
              WHERE id = ${apiKeyId} AND suspended_at IS NULL RETURNING id`;
        if (rows.length === 0) return false;
        await t`INSERT INTO key_suspension_events (api_key_id, action, actor, reason, detail) VALUES (${apiKeyId}, 'SUSPEND', ${input.actor}, ${input.reason}, ${input.detail})`;
        return true;
      })) as boolean;
    },

    /**
     * Lifts a suspension. A buyer unban is limited by `selfMax` and needs ownership; the
     * counter check and increment are one statement, so double taps cannot exceed the limit.
     * Either way the key gets a grace day so the same reason does not suspend it again today.
     *
     * @param apiKeyId Key id.
     * @param input Who unbans, and today's Jakarta day.
     * @returns The outcome.
     */
    async unban(apiKeyId: string, input: { readonly actor: "admin"; readonly adminId: string; readonly today: string } | { readonly actor: "self"; readonly telegramId: number; readonly selfMax: number; readonly today: string }): Promise<UnbanResult> {
      return (await pool.begin(async (tx) => {
        const t = tx as unknown as Query;
        const current = (await t`SELECT a.suspended_at, a.suspend_reason, a.self_unban_count, k.telegram_id FROM api_keys a LEFT JOIN store_keys k ON k.api_key_id = a.id AND k.deleted_at IS NULL WHERE a.id = ${apiKeyId} FOR UPDATE OF a`)[0];
        if (current === undefined) return { ok: false, reason: "not_found" } as const;
        if (current.suspended_at === null) return { ok: false, reason: "not_suspended" } as const;
        if (input.actor === "self") {
          if (ADMIN_ONLY_REASONS.has(String(current.suspend_reason ?? ""))) return { ok: false, reason: "admin_only" } as const;
          if (current.telegram_id === null || int(current.telegram_id) !== input.telegramId) return { ok: false, reason: "not_owner" } as const;
          const rows = await t`UPDATE api_keys SET suspended_at = NULL, suspend_reason = NULL, suspend_detail = NULL, suspend_grace_day = ${input.today}::date, self_unban_count = self_unban_count + 1
            WHERE id = ${apiKeyId} AND suspended_at IS NOT NULL AND self_unban_count < ${input.selfMax} RETURNING self_unban_count`;
          if (rows.length === 0) return { ok: false, reason: "limit_reached" } as const;
          await t`INSERT INTO key_suspension_events (api_key_id, action, actor, reason) VALUES (${apiKeyId}, 'UNBAN', ${`self:${input.telegramId}`}, 'self_unban')`;
          return { ok: true, selfUnbansUsed: int(rows[0]?.self_unban_count) } as const;
        }
        await t`UPDATE api_keys SET suspended_at = NULL, suspend_reason = NULL, suspend_detail = NULL, suspend_grace_day = ${input.today}::date WHERE id = ${apiKeyId}`;
        await t`INSERT INTO key_suspension_events (api_key_id, action, actor, reason) VALUES (${apiKeyId}, 'UNBAN', ${`admin:${input.adminId}`}, 'admin_unban')`;
        return { ok: true, selfUnbansUsed: int(current.self_unban_count) } as const;
      })) as UnbanResult;
    },

    /**
     * Resets the self-unban counter, used when a key is renewed.
     *
     * @param apiKeyId Key id.
     */
    async resetSelfUnbans(apiKeyId: string): Promise<void> {
      await q`UPDATE api_keys SET self_unban_count = 0 WHERE id = ${apiKeyId}`;
    },

    /**
     * Sets a key's fair-use budget directly (admin override).
     *
     * @param apiKeyId Key id.
     * @param tokens Daily weighted tokens, or null for none.
     */
    async setKeyBudget(apiKeyId: string, tokens: number | null): Promise<void> {
      await q`UPDATE api_keys SET fair_use_daily_tokens = ${tokens} WHERE id = ${apiKeyId}`;
    },

    /**
     * Finds the Telegram owner of a key.
     *
     * @param apiKeyId Key id.
     * @returns The Telegram id, or null for keys not sold through the bot.
     */
    async ownerOf(apiKeyId: string): Promise<number | null> {
      const row = (await q`SELECT telegram_id FROM store_keys WHERE api_key_id = ${apiKeyId} AND deleted_at IS NULL`)[0];
      return row === undefined ? null : int(row.telegram_id);
    },

    /**
     * Reads the key's prefix and self-unban count for messages.
     *
     * @param apiKeyId Key id.
     * @returns Prefix and count, or null.
     */
    async keyLabel(apiKeyId: string): Promise<{ readonly keyPrefix: string; readonly selfUnbanCount: number; readonly reason: string | null; readonly suspended: boolean } | null> {
      const row = (await q`SELECT key_prefix, self_unban_count, suspend_reason, suspended_at FROM api_keys WHERE id = ${apiKeyId}`)[0];
      return row === undefined ? null : { keyPrefix: String(row.key_prefix), selfUnbanCount: int(row.self_unban_count), reason: textOrNull(row.suspend_reason), suspended: row.suspended_at !== null };
    },

    /**
     * Lists suspended keys, newest first.
     *
     * @param limit Max rows.
     * @returns Suspended keys with their owners.
     */
    async listSuspended(limit = 50): Promise<SuspendedKey[]> {
      const rows = await q`SELECT a.id, a.key_prefix, a.name, a.suspend_reason, a.suspend_detail, a.suspended_at, a.self_unban_count, k.telegram_id, u.username, u.first_name
        FROM api_keys a LEFT JOIN store_keys k ON k.api_key_id = a.id AND k.deleted_at IS NULL LEFT JOIN telegram_users u ON u.telegram_id = k.telegram_id
        WHERE a.suspended_at IS NOT NULL ORDER BY a.suspended_at DESC LIMIT ${limit}`;
      return rows.map((r) => ({
        apiKeyId: String(r.id), keyPrefix: String(r.key_prefix), name: String(r.name), telegramId: intOrNull(r.telegram_id), username: textOrNull(r.username), firstName: textOrNull(r.first_name),
        reason: textOrNull(r.suspend_reason), detail: textOrNull(r.suspend_detail), suspendedAt: iso(r.suspended_at), selfUnbanCount: int(r.self_unban_count),
      }));
    },

    /**
     * Lists recent suspension and unban events.
     *
     * @param limit Max rows.
     * @returns Events, newest first.
     */
    async listEvents(limit = 50): Promise<SuspensionEvent[]> {
      const rows = await q`SELECT e.*, a.key_prefix FROM key_suspension_events e LEFT JOIN api_keys a ON a.id = e.api_key_id ORDER BY e.id DESC LIMIT ${limit}`;
      return rows.map((r) => ({
        id: int(r.id), apiKeyId: String(r.api_key_id), keyPrefix: textOrNull(r.key_prefix), action: String(r.action) === "UNBAN" ? "UNBAN" : "SUSPEND",
        actor: String(r.actor), reason: textOrNull(r.reason), detail: textOrNull(r.detail), createdAt: iso(r.created_at),
      }));
    },

    /**
     * Ranks keys by today's weighted usage. `minRatio` > 0 keeps only keys at or above that
     * share of their budget (the "abnormal usage" view).
     *
     * @param today Jakarta day.
     * @param options Limit and ratio filter.
     * @returns Usage rows, heaviest first.
     */
    async usageToday(today: string, options: { readonly limit?: number; readonly minRatio?: number } = {}): Promise<UsageRow[]> {
      const limit = options.limit ?? 50;
      const minRatio = options.minRatio ?? 0;
      const rows = await q`SELECT u.*, a.key_prefix, a.name, a.fair_use_daily_tokens, a.suspended_at, k.telegram_id, tu.username
        FROM key_usage_daily u JOIN api_keys a ON a.id = u.api_key_id
        LEFT JOIN store_keys k ON k.api_key_id = a.id AND k.deleted_at IS NULL LEFT JOIN telegram_users tu ON tu.telegram_id = k.telegram_id
        WHERE u.day = ${today}::date AND (${minRatio} <= 0 OR (a.fair_use_daily_tokens IS NOT NULL AND u.weighted_tokens >= a.fair_use_daily_tokens * ${minRatio}) OR u.rejected >= 50)
        ORDER BY u.weighted_tokens DESC LIMIT ${limit}`;
      return rows.map((r) => ({
        apiKeyId: String(r.api_key_id), keyPrefix: String(r.key_prefix), name: String(r.name), telegramId: intOrNull(r.telegram_id), username: textOrNull(r.username),
        budget: intOrNull(r.fair_use_daily_tokens), weightedTokens: int(r.weighted_tokens), inputTokens: int(r.input_tokens), outputTokens: int(r.output_tokens),
        cachedTokens: int(r.cached_tokens), requests: int(r.requests), rejected: int(r.rejected), suspended: r.suspended_at !== null,
      }));
    },

    /**
     * Reads every `store_settings` value whose key starts with a prefix.
     *
     * @param prefix Key prefix, such as `abuse_`.
     * @returns Map of key to value.
     */
    async settings(prefix: string): Promise<Record<string, string>> {
      const rows = await q`SELECT key, value FROM store_settings WHERE starts_with(key, ${prefix})`;
      const out: Record<string, string> = {};
      for (const r of rows) out[String(r.key)] = String(r.value);
      return out;
    },
  };
}

/** The abuse repository's shape. */
export type AbuseRepository = ReturnType<typeof createAbuseRepository>;
