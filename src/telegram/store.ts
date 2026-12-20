import type { PostgresPool } from "../persistence/pool.js";
import { applyDiscount } from "./format.js";

/** A package for sale. */
export interface StorePackage {
  readonly id: string;
  readonly name: string;
  readonly priceIdr: number;
  readonly activeDays: number;
  readonly maxConcurrent: number;
  readonly rateLimitRpm: number | null;
  readonly maxIps: number | null;
  /** Daily fair-use budget in weighted tokens; null = none. Unlimited packages only. */
  readonly fairUseDailyTokens: number | null;
  /** "unlimited": use freely until expiry. "token": a prepaid token balance. */
  readonly kind: PackageKind;
  /** Tokens included in a token package; null for unlimited. */
  readonly tokenQuota: number | null;
  /** Largest estimated input per request; null = no cap. */
  readonly maxInputTokens: number | null;
  /** Model names the key may use; null = every model for sale. */
  readonly models: readonly string[] | null;
  readonly active: boolean;
  readonly recommended: boolean;
  /** Set on reseller plans: how many sub-keys the bought key may hold. */
  readonly resellerSlots: number | null;
}

/** Package settings an admin can change one at a time. */
export type PackageField = "name" | "price" | "days" | "parallel" | "rpm" | "ips" | "fairuse" | "tokens" | "kind" | "maxin" | "models" | "slots";

/** How a package is billed. */
export type PackageKind = "unlimited" | "token";

/** A discount code. */
export interface StorePromo {
  readonly code: string;
  readonly percent: number;
  readonly maxUses: number | null;
  readonly used: number;
  readonly expiresAt: string | null;
  readonly active: boolean;
  readonly isPublic: boolean;
  /** Plans the code works on; null means every plan. */
  readonly packageIds: readonly string[] | null;
}

/** Order lifecycle states. */
export type OrderStatus = "awaiting_payment" | "awaiting_review" | "fulfilling" | "paid" | "rejected" | "cancelled" | "expired";

/** A purchase, with the package terms snapshotted at order time. */
export interface StoreOrder {
  readonly id: string;
  readonly telegramId: number;
  readonly packageId: string;
  readonly packageName: string;
  readonly activeDays: number;
  readonly maxConcurrent: number;
  readonly rateLimitRpm: number | null;
  readonly maxIps: number | null;
  readonly fairUseDailyTokens: number | null;
  readonly kind: PackageKind;
  readonly tokenQuota: number | null;
  readonly maxInputTokens: number | null;
  readonly models: readonly string[] | null;
  readonly amountIdr: number;
  readonly discountIdr: number;
  readonly promoCode: string | null;
  readonly renewApiKeyId: string | null;
  /** Copied from a reseller plan at order time. */
  readonly resellerSlots: number | null;
  readonly gatewayTxId: string | null;
  readonly apiKeyId: string | null;
  readonly proofFileId: string | null;
  readonly status: OrderStatus;
  readonly createdAt: string;
}

/** A Telegram user known to the bot. */
export interface BotUser {
  readonly telegramId: number;
  readonly username: string | null;
  readonly firstName: string;
  readonly isBanned: boolean;
  readonly isBlocked: boolean;
  readonly state: string | null;
  readonly stateData: Record<string, unknown>;
  readonly createdAt: string;
  /** True only on the update that created this user. */
  readonly isNew: boolean;
  /** The bot language the user picked; null until they choose one. */
  readonly language: "id" | "en" | null;
}

/** A sold key with its live quota. */
export interface OwnedKey {
  readonly apiKeyId: string;
  readonly telegramId: number;
  readonly packageName: string;
  readonly label: string | null;
  readonly keyPrefix: string;
  readonly active: boolean;
  readonly maxConcurrent: number | null;
  /** How many IPs may use the key at once, or null for no limit. */
  readonly maxIps: number | null;
  readonly expiresAt: string;
  readonly expiredAt: string | null;
  readonly lastUsedAt: string | null;
  readonly suspended: boolean;
  readonly suspendReason: string | null;
  readonly suspendDetail: string | null;
  readonly selfUnbanCount: number;
  readonly fairUseDailyTokens: number | null;
  /** Prepaid token balance; null for unlimited keys. */
  readonly tokenQuota: number | null;
  /** Weighted tokens spent (durable, may lag live use by a few seconds). */
  readonly tokenUsed: number;
  /** A free trial key; buying a package turns it into a normal one. */
  readonly isTrial: boolean;
  /** On a reseller's key: how many sub-keys it may hold; null on ordinary keys. */
  readonly resellerSlots: number | null;
  /** On a sub-key: the reseller key it belongs to. */
  readonly parentApiKeyId: string | null;
  /** On a sub-key: true when it ends with the parent, false for its own fixed term. */
  readonly followsParent: boolean;
}

/** Why a promo code cannot be used. */
export type PromoRejection = "not_found" | "inactive" | "expired" | "used_up" | "already_used" | "wrong_plan";

/** Headline numbers for the admin dashboard. */
export interface StoreStats {
  readonly users: number;
  readonly newUsers7d: number;
  readonly activeKeys: number;
  readonly pendingReview: number;
  readonly revenueToday: number;
  readonly revenue7d: number;
  readonly revenue30d: number;
  readonly ordersPaid30d: number;
}

type Row = Record<string, any>; // Rows come straight from Bun.SQL; each is narrowed by its mapper below.

const iso = (value: unknown): string => (value instanceof Date ? value.toISOString() : String(value));
const isoOrNull = (value: unknown): string | null => (value === null || value === undefined ? null : iso(value));
const numOrNull = (value: unknown): number | null => (value === null || value === undefined ? null : Number(value));

/** Reads a stored model list; anything empty or malformed means every model. */
export function modelsOrNull(value: unknown): readonly string[] | null {
  let list: unknown = value;
  if (typeof value === "string") {
    try { list = JSON.parse(value); } catch { return null; }
  }
  if (!Array.isArray(list)) return null;
  const names = list.filter((item): item is string => typeof item === "string" && item.trim() !== "").map((item) => item.trim());
  return names.length === 0 ? null : names;
}

/** Serializes a model list for a jsonb column; an empty list is stored as NULL (every model). */
const modelsJson = (models: readonly string[] | null | undefined): string | null => (models === null || models === undefined || models.length === 0 ? null : JSON.stringify([...models]));

function toPackage(row: Row): StorePackage {
  return {
    id: String(row.id),
    name: String(row.name),
    priceIdr: Number(row.price_idr),
    activeDays: Number(row.active_days),
    maxConcurrent: Number(row.max_concurrent),
    rateLimitRpm: numOrNull(row.rate_limit_rpm),
    maxIps: numOrNull(row.max_ips),
    fairUseDailyTokens: numOrNull(row.fair_use_daily_tokens),
    kind: row.kind === "token" ? "token" : "unlimited",
    tokenQuota: numOrNull(row.token_quota),
    maxInputTokens: numOrNull(row.max_input_tokens),
    models: modelsOrNull(row.model_allowlist),
    active: row.active === true,
    recommended: row.recommended === true,
    resellerSlots: numOrNull(row.reseller_slots),
  };
}

function toPromo(row: Row): StorePromo {
  return {
    code: String(row.code),
    percent: Number(row.percent),
    maxUses: numOrNull(row.max_uses),
    used: Number(row.used),
    expiresAt: isoOrNull(row.expires_at),
    active: row.active === true,
    isPublic: row.is_public === true,
    packageIds: Array.isArray(row.package_ids) && row.package_ids.length > 0 ? row.package_ids.map(String) : null,
  };
}

function toOrder(row: Row): StoreOrder {
  return {
    id: String(row.id),
    telegramId: Number(row.telegram_id),
    packageId: String(row.package_id),
    packageName: String(row.package_name),
    activeDays: Number(row.active_days),
    maxConcurrent: Number(row.max_concurrent),
    rateLimitRpm: numOrNull(row.rate_limit_rpm),
    maxIps: numOrNull(row.max_ips),
    fairUseDailyTokens: numOrNull(row.fair_use_daily_tokens),
    kind: row.kind === "token" ? "token" : "unlimited",
    tokenQuota: numOrNull(row.token_quota),
    maxInputTokens: numOrNull(row.max_input_tokens),
    models: modelsOrNull(row.model_allowlist),
    amountIdr: Number(row.amount_idr),
    discountIdr: Number(row.discount_idr),
    promoCode: row.promo_code ?? null,
    renewApiKeyId: row.renew_api_key_id ?? null,
    resellerSlots: numOrNull(row.reseller_slots),
    gatewayTxId: row.gateway_tx_id ?? null,
    apiKeyId: row.api_key_id ?? null,
    proofFileId: row.proof_file_id ?? null,
    status: row.status as OrderStatus,
    createdAt: iso(row.created_at),
  };
}

function toUser(row: Row): BotUser {
  let stateData: Record<string, unknown> = {};
  try {
    if (typeof row.state_data === "string") stateData = JSON.parse(row.state_data) as Record<string, unknown>;
  } catch {
    stateData = {};
  }
  return {
    telegramId: Number(row.telegram_id),
    username: row.username ?? null,
    firstName: String(row.first_name ?? ""),
    isBanned: row.is_banned === true,
    isBlocked: row.is_blocked === true,
    state: row.state ?? null,
    stateData,
    createdAt: iso(row.created_at),
    isNew: row.is_new === true,
    language: row.language === "en" || row.language === "id" ? row.language : null,
  };
}

function toKey(row: Row): OwnedKey {
  return {
    apiKeyId: String(row.api_key_id),
    telegramId: Number(row.telegram_id),
    packageName: String(row.package_name),
    label: row.label ?? null,
    keyPrefix: String(row.key_prefix),
    active: row.active === true,
    maxConcurrent: numOrNull(row.max_concurrent_requests),
    maxIps: numOrNull(row.max_ips),
    expiresAt: iso(row.expires_at),
    expiredAt: isoOrNull(row.expired_at),
    lastUsedAt: isoOrNull(row.last_used_at),
    suspended: row.suspended_at !== null && row.suspended_at !== undefined,
    suspendReason: row.suspend_reason ?? null,
    suspendDetail: row.suspend_detail ?? null,
    selfUnbanCount: Number(row.self_unban_count ?? 0),
    fairUseDailyTokens: numOrNull(row.fair_use_daily_tokens),
    tokenQuota: numOrNull(row.token_quota),
    tokenUsed: Number(row.token_used ?? 0),
    isTrial: row.is_trial === true,
    resellerSlots: numOrNull(row.reseller_slots),
    parentApiKeyId: row.parent_api_key_id ?? null,
    followsParent: row.follows_parent === true,
  };
}

const newOrderId = (): string => {
  const alphabet = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789";
  const bytes = crypto.getRandomValues(new Uint8Array(8));
  return `OM${[...bytes].map((byte) => alphabet[byte % alphabet.length]).join("")}`;
};

/** The store's durable state; PostgreSQL is its only authority. */
export type StoreRepository = ReturnType<typeof createStoreRepository>;

/**
 * Creates the store repository.
 *
 * @param pool PostgreSQL pool.
 * @returns Repository operations.
 */
export function createStoreRepository(pool: PostgresPool) {
  const q = pool as unknown as (strings: TemplateStringsArray, ...values: unknown[]) => Promise<Row[]>;

  /**
   * Checks a code for one buyer, and for one plan when given.
   * Each Telegram ID may use a code once; orders that were rejected, cancelled or expired do not count.
   */
  const promoRejection = async (code: string, telegramId: number, packageId?: string): Promise<PromoRejection | StorePromo> => {
    const row = (await q`SELECT * FROM store_promos WHERE code = ${code}`)[0];
    if (row === undefined) return "not_found";
    const promo = toPromo(row);
    if (!promo.active) return "inactive";
    if (packageId !== undefined && promo.packageIds !== null && !promo.packageIds.includes(packageId)) return "wrong_plan";
    if (promo.expiresAt !== null && Date.parse(promo.expiresAt) <= Date.now()) return "expired";
    if (promo.maxUses !== null && promo.used >= promo.maxUses) return "used_up";
    const prior = await q`SELECT 1 FROM store_orders WHERE telegram_id = ${telegramId} AND promo_code = ${code} AND status NOT IN ('rejected','cancelled','expired') LIMIT 1`;
    return prior.length > 0 ? "already_used" : promo;
  };

  const releasePromo = async (code: string | null): Promise<void> => {
    if (code !== null) await q`UPDATE store_promos SET used = GREATEST(used - 1, 0) WHERE code = ${code}`;
  };

  const repo = {
    // ── Users ───────────────────────────────────────────────────────────────
    async touchUser(telegramId: number, username: string | null, firstName: string): Promise<BotUser> {
      const rows = await q`INSERT INTO telegram_users (telegram_id, username, first_name) VALUES (${telegramId}, ${username}, ${firstName})
        ON CONFLICT (telegram_id) DO UPDATE SET username = EXCLUDED.username, first_name = EXCLUDED.first_name, is_blocked = false, last_seen_at = now()
        RETURNING *, (xmax = 0) AS is_new`;
      return toUser(rows[0] as Row);
    },
    async setLanguage(telegramId: number, language: "id" | "en"): Promise<void> {
      await q`UPDATE telegram_users SET language = ${language} WHERE telegram_id = ${telegramId}`;
    },
    async getUser(telegramId: number): Promise<BotUser | null> {
      const row = (await q`SELECT * FROM telegram_users WHERE telegram_id = ${telegramId}`)[0];
      return row === undefined ? null : toUser(row);
    },
    async findUser(query: string): Promise<BotUser | null> {
      const trimmed = query.trim().replace(/^@/, "");
      const rows = /^\d+$/.test(trimmed)
        ? await q`SELECT * FROM telegram_users WHERE telegram_id = ${Number(trimmed)}`
        : await q`SELECT * FROM telegram_users WHERE lower(username) = ${trimmed.toLowerCase()} LIMIT 1`;
      return rows[0] === undefined ? null : toUser(rows[0]);
    },
    async setState(telegramId: number, state: string | null, data: Readonly<Record<string, unknown>> = {}): Promise<void> {
      await q`UPDATE telegram_users SET state = ${state}, state_data = ${state === null ? null : JSON.stringify(data)} WHERE telegram_id = ${telegramId}`;
    },
    async setBanned(telegramId: number, banned: boolean): Promise<void> {
      await q`UPDATE telegram_users SET is_banned = ${banned} WHERE telegram_id = ${telegramId}`;
    },
    async setBlocked(telegramId: number): Promise<void> {
      await q`UPDATE telegram_users SET is_blocked = true WHERE telegram_id = ${telegramId}`;
    },
    async recentUsers(limit: number): Promise<BotUser[]> {
      return (await q`SELECT * FROM telegram_users ORDER BY last_seen_at DESC LIMIT ${limit}`).map(toUser);
    },
    async broadcastAudience(audience: "all" | "active"): Promise<number[]> {
      const rows = audience === "active"
        ? await q`SELECT DISTINCT u.telegram_id FROM telegram_users u JOIN store_keys k ON k.telegram_id = u.telegram_id WHERE NOT u.is_banned AND NOT u.is_blocked AND k.expired_at IS NULL`
        : await q`SELECT telegram_id FROM telegram_users WHERE NOT is_banned AND NOT is_blocked`;
      return rows.map((row) => Number(row.telegram_id));
    },

    // ── Settings ────────────────────────────────────────────────────────────
    /** Records the first time a user reaches a funnel step; repeats are ignored. */
    async recordFunnel(telegramId: number, step: "START" | "JOINED" | "VIEW_PACKAGES" | "ORDER" | "PAID" | "TRIAL"): Promise<void> {
      await q`INSERT INTO funnel_events (telegram_id, step) VALUES (${telegramId}, ${step}) ON CONFLICT DO NOTHING`;
    },
    async getSetting(key: string): Promise<string | null> {
      const row = (await q`SELECT value FROM store_settings WHERE key = ${key}`)[0];
      return row === undefined ? null : String(row.value);
    },
    async setSetting(key: string, value: string | null): Promise<void> {
      if (value === null) await q`DELETE FROM store_settings WHERE key = ${key}`;
      else await q`INSERT INTO store_settings (key, value) VALUES (${key}, ${value}) ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value, updated_at = now()`;
    },

    // ── Packages ────────────────────────────────────────────────────────────
    async listPackages(includeInactive = false): Promise<StorePackage[]> {
      const rows = includeInactive
        ? await q`SELECT * FROM store_packages ORDER BY sort_order, price_idr`
        : await q`SELECT * FROM store_packages WHERE active ORDER BY sort_order, price_idr`;
      return rows.map(toPackage);
    },
    async getPackage(id: string): Promise<StorePackage | null> {
      const row = (await q`SELECT * FROM store_packages WHERE id = ${id}`)[0];
      return row === undefined ? null : toPackage(row);
    },
    async createPackage(input: { id: string; name: string; priceIdr: number; activeDays: number; maxConcurrent: number; kind?: PackageKind; tokenQuota?: number | null }): Promise<boolean> {
      const kind: PackageKind = input.kind === "token" ? "token" : "unlimited";
      const quota = kind === "token" ? input.tokenQuota ?? null : null;
      if (kind === "token" && (quota === null || quota <= 0)) return false;
      const rows = await q`INSERT INTO store_packages (id, name, price_idr, active_days, max_concurrent, kind, token_quota, sort_order)
        VALUES (${input.id}, ${input.name}, ${input.priceIdr}, ${input.activeDays}, ${input.maxConcurrent}, ${kind}, ${quota}, 100)
        ON CONFLICT (id) DO NOTHING RETURNING id`;
      return rows.length > 0;
    },
    async updatePackage(id: string, field: PackageField, value: string | number | readonly string[] | null): Promise<void> {
      if (field === "maxin") await q`UPDATE store_packages SET max_input_tokens = ${typeof value === "number" && value > 0 ? value : null}, updated_at = now() WHERE id = ${id}`;
      if (field === "models") await q`UPDATE store_packages SET model_allowlist = ${modelsJson(Array.isArray(value) ? value : null)}::jsonb, updated_at = now() WHERE id = ${id}`;
      if (Array.isArray(value)) return;
      if (field === "fairuse") await q`UPDATE store_packages SET fair_use_daily_tokens = ${value}, updated_at = now() WHERE id = ${id}`;
      // A token package needs a token amount; switching to unlimited clears it.
      if (field === "tokens") await q`UPDATE store_packages SET token_quota = ${value}, kind = CASE WHEN ${value}::bigint IS NULL THEN 'unlimited' ELSE 'token' END, updated_at = now() WHERE id = ${id}`;
      if (field === "kind" && value === "unlimited") await q`UPDATE store_packages SET kind = 'unlimited', token_quota = NULL, updated_at = now() WHERE id = ${id}`;
      if (field === "name") await q`UPDATE store_packages SET name = ${value}, updated_at = now() WHERE id = ${id}`;
      if (field === "price") await q`UPDATE store_packages SET price_idr = ${value}, updated_at = now() WHERE id = ${id}`;
      if (field === "days") await q`UPDATE store_packages SET active_days = ${value}, updated_at = now() WHERE id = ${id}`;
      if (field === "parallel") await q`UPDATE store_packages SET max_concurrent = ${value}, updated_at = now() WHERE id = ${id}`;
      if (field === "rpm") await q`UPDATE store_packages SET rate_limit_rpm = ${value}, updated_at = now() WHERE id = ${id}`;
      if (field === "ips") await q`UPDATE store_packages SET max_ips = ${value}, updated_at = now() WHERE id = ${id}`;
      // A reseller plan is always unlimited; clearing the slots turns it back into an ordinary plan.
      if (field === "slots") await q`UPDATE store_packages SET reseller_slots = ${value}, kind = CASE WHEN ${value}::int IS NULL THEN kind ELSE 'unlimited' END, token_quota = CASE WHEN ${value}::int IS NULL THEN token_quota ELSE NULL END, updated_at = now() WHERE id = ${id}`;
    },
    async togglePackage(id: string, flag: "active" | "recommended"): Promise<void> {
      if (flag === "active") await q`UPDATE store_packages SET active = NOT active, updated_at = now() WHERE id = ${id}`;
      else {
        const current = (await q`SELECT recommended FROM store_packages WHERE id = ${id}`)[0];
        await q`UPDATE store_packages SET recommended = false`;
        if (current?.recommended !== true) await q`UPDATE store_packages SET recommended = true WHERE id = ${id}`;
      }
    },

    // ── Promos ──────────────────────────────────────────────────────────────
    async listPromos(publicOnly: boolean): Promise<StorePromo[]> {
      const rows = publicOnly
        ? await q`SELECT * FROM store_promos WHERE active AND is_public AND (expires_at IS NULL OR expires_at > now()) AND (max_uses IS NULL OR used < max_uses) ORDER BY percent DESC`
        : await q`SELECT * FROM store_promos ORDER BY created_at DESC LIMIT 30`;
      return rows.map(toPromo);
    },
    checkPromo: promoRejection,
    async createPromo(input: { code: string; percent: number; maxUses: number | null; days: number | null; isPublic: boolean; packageIds?: readonly string[] | null }): Promise<boolean> {
      const expires = input.days === null ? null : new Date(Date.now() + input.days * 86_400_000).toISOString();
      const plans = input.packageIds === undefined || input.packageIds === null || input.packageIds.length === 0 ? null : pool.array([...input.packageIds], "TEXT");
      const rows = await q`INSERT INTO store_promos (code, percent, max_uses, expires_at, is_public, package_ids)
        VALUES (${input.code}, ${input.percent}, ${input.maxUses}, ${expires}::timestamptz, ${input.isPublic}, ${plans})
        ON CONFLICT (code) DO NOTHING RETURNING code`;
      return rows.length > 0;
    },
    /** Returns false when the code does not exist. */
    async setPromoActive(code: string, active: boolean): Promise<boolean> {
      return (await q`UPDATE store_promos SET active = ${active} WHERE code = ${code} RETURNING code`).length > 0;
    },
    async togglePromo(code: string): Promise<void> {
      await q`UPDATE store_promos SET active = NOT active WHERE code = ${code}`;
    },

    // ── Orders ──────────────────────────────────────────────────────────────
    async getOrder(id: string): Promise<StoreOrder | null> {
      const row = (await q`SELECT * FROM store_orders WHERE id = ${id}`)[0];
      return row === undefined ? null : toOrder(row);
    },
    async openOrderOf(telegramId: number): Promise<StoreOrder | null> {
      const row = (await q`SELECT * FROM store_orders WHERE telegram_id = ${telegramId} AND status IN ('awaiting_payment','awaiting_review') ORDER BY created_at DESC LIMIT 1`)[0];
      return row === undefined ? null : toOrder(row);
    },
    async ordersOf(telegramId: number, limit = 10): Promise<StoreOrder[]> {
      return (await q`SELECT * FROM store_orders WHERE telegram_id = ${telegramId} ORDER BY created_at DESC LIMIT ${limit}`).map(toOrder);
    },
    async ordersToReview(): Promise<StoreOrder[]> {
      return (await q`SELECT * FROM store_orders WHERE status IN ('awaiting_review','fulfilling') ORDER BY created_at LIMIT 20`).map(toOrder);
    },
    /**
     * Creates an order, atomically consuming a promo use when one is given.
     * Free orders go straight to `fulfilling`, which is how admins grant packages.
     */
    async createOrder(input: { telegramId: number; pkg: StorePackage; promoCode?: string | null; renewApiKeyId?: string | null; free?: boolean }): Promise<StoreOrder | PromoRejection> {
      let percent = 0;
      const code = input.promoCode ?? null;
      if (code !== null) {
        const checked = await promoRejection(code, input.telegramId, input.pkg.id);
        if (typeof checked === "string") return checked;
        const claimed = await q`UPDATE store_promos SET used = used + 1 WHERE code = ${code} AND active AND (max_uses IS NULL OR used < max_uses) AND (expires_at IS NULL OR expires_at > now()) RETURNING percent`;
        if (claimed[0] === undefined) return "used_up";
        percent = Number(claimed[0].percent);
      }
      const free = input.free === true;
      const { discount, amount } = free ? { discount: input.pkg.priceIdr, amount: 0 } : applyDiscount(input.pkg.priceIdr, percent);
      // Nothing left to pay (an admin gift, or a 100% promo) skips payment: the key is delivered at once.
      const status: OrderStatus = free || amount === 0 ? "fulfilling" : "awaiting_payment";
      // A package without its own RPM gets the store's default RPM, if one is set.
      const defaultRpm = Number((await q`SELECT value FROM store_settings WHERE key = 'default_rpm'`)[0]?.value ?? 0);
      // Reseller plans sell unlimited RPM, so the store default never applies to them.
      const rpm = input.pkg.rateLimitRpm ?? (input.pkg.resellerSlots === null && Number.isSafeInteger(defaultRpm) && defaultRpm > 0 ? defaultRpm : null);
      const isToken = input.pkg.kind === "token" && input.pkg.tokenQuota !== null;
      let rows;
      try {
        rows = await q`INSERT INTO store_orders (id, telegram_id, package_id, package_name, active_days, max_concurrent, rate_limit_rpm, max_ips, fair_use_daily_tokens, kind, token_quota, max_input_tokens, model_allowlist, amount_idr, discount_idr, promo_code, renew_api_key_id, reseller_slots, status)
          VALUES (${newOrderId()}, ${input.telegramId}, ${input.pkg.id}, ${input.pkg.name}, ${input.pkg.activeDays}, ${input.pkg.maxConcurrent}, ${rpm}, ${input.pkg.maxIps}, ${isToken ? null : input.pkg.fairUseDailyTokens}, ${isToken ? "token" : "unlimited"}, ${isToken ? input.pkg.tokenQuota : null}, ${input.pkg.maxInputTokens ?? null}, ${modelsJson(input.pkg.models)}::jsonb, ${amount}, ${discount}, ${code}, ${input.renewApiKeyId ?? null}, ${input.pkg.resellerSlots}, ${status})
          RETURNING *`;
      } catch (error) {
        // The once-per-buyer index caught a second order racing the first: give the use back.
        const failure = error as { code?: unknown; errno?: unknown; message?: unknown } | null;
        const raced = failure?.errno === "23505" || failure?.code === "23505" || String(failure?.message ?? "").includes("uq_store_orders_promo_once");
        if (code !== null && raced) {
          await releasePromo(code);
          return "already_used";
        }
        throw error;
      }
      return toOrder(rows[0] as Row);
    },
    /** Stores the gateway's invoice; the gateway's amount is what the buyer must pay exactly. */
    async attachInvoice(orderId: string, transactionId: string, amount: number): Promise<void> {
      await q`UPDATE store_orders SET gateway_tx_id = ${transactionId}, amount_idr = ${amount}, updated_at = now() WHERE id = ${orderId} AND status = 'awaiting_payment'`;
    },
    /** Claims a gateway-paid order; repeated webhooks find nothing left to claim. */
    async claimPaidByGateway(orderId: string): Promise<StoreOrder | null> {
      const row = (await q`UPDATE store_orders SET status = 'fulfilling', updated_at = now() WHERE id = ${orderId} AND status = 'awaiting_payment' RETURNING *`)[0];
      return row === undefined ? null : toOrder(row);
    },
    /**
     * Claims an order paid through Saweria and records the donation id; an order under review
     * (proof sent, or flagged by an earlier Saweria call) can be claimed too, exactly once.
     */
    async claimPaidBySaweria(orderId: string, donationId: string): Promise<StoreOrder | null> {
      const row = (await q`UPDATE store_orders SET status = 'fulfilling', gateway_tx_id = ${`saweria:${donationId}`}, updated_at = now()
        WHERE id = ${orderId} AND status IN ('awaiting_payment','awaiting_review') RETURNING *`)[0];
      return row === undefined ? null : toOrder(row);
    },
    /** Moves an open order to admin review because its Saweria payment needs a human look. */
    async flagSaweriaForReview(orderId: string, donationId: string): Promise<StoreOrder | null> {
      const row = (await q`UPDATE store_orders SET status = 'awaiting_review', gateway_tx_id = ${`saweria:${donationId}`}, updated_at = now()
        WHERE id = ${orderId} AND status IN ('awaiting_payment','awaiting_review') AND gateway_tx_id IS DISTINCT FROM ${`saweria:${donationId}`} RETURNING *`)[0];
      return row === undefined ? null : toOrder(row);
    },
    /** Open orders created within the window whose total is exactly this amount. */
    async openOrdersWithAmount(amountIdr: number, withinHours: number): Promise<StoreOrder[]> {
      return (await q`SELECT * FROM store_orders WHERE status = 'awaiting_payment' AND amount_idr = ${amountIdr}
        AND created_at > now() - make_interval(hours => ${withinHours}) ORDER BY created_at LIMIT 5`).map(toOrder);
    },
    async submitProof(orderId: string, telegramId: number, fileId: string): Promise<StoreOrder | null> {
      const row = (await q`UPDATE store_orders SET proof_file_id = ${fileId}, status = 'awaiting_review', updated_at = now()
        WHERE id = ${orderId} AND telegram_id = ${telegramId} AND status = 'awaiting_payment' RETURNING *`)[0];
      return row === undefined ? null : toOrder(row);
    },
    /** Claims an order for fulfilment; only one admin can win, and retries of a stuck order are allowed. */
    async claimForFulfilment(orderId: string, adminId: number): Promise<StoreOrder | null> {
      const row = (await q`UPDATE store_orders SET status = 'fulfilling', reviewed_by = ${adminId}, updated_at = now()
        WHERE id = ${orderId} AND status IN ('awaiting_review','fulfilling') RETURNING *`)[0];
      return row === undefined ? null : toOrder(row);
    },
    /** Moves an order to a terminal failure state and returns its promo use. */
    async closeOrder(orderId: string, from: readonly OrderStatus[], to: "rejected" | "cancelled" | "expired", actorId: number | null): Promise<StoreOrder | null> {
      const row = (await q`UPDATE store_orders SET status = ${to}, reviewed_by = ${actorId}, updated_at = now()
        WHERE id = ${orderId} AND status = ANY(${pool.array([...from], "TEXT")}) RETURNING *`)[0];
      if (row === undefined) return null;
      const order = toOrder(row);
      await releasePromo(order.promoCode);
      return order;
    },
    /** Applies a paid new-key order: records ownership and completes the order in one transaction. */
    async completeNewKey(order: StoreOrder, apiKeyId: string): Promise<void> {
      const expires = new Date(Date.now() + order.activeDays * 86_400_000).toISOString();
      await pool.begin(async (tx) => {
        const t = tx as unknown as typeof q;
        await t`INSERT INTO store_keys (api_key_id, telegram_id, package_name, expires_at, reseller_slots) VALUES (${apiKeyId}, ${order.telegramId}, ${order.packageName}, ${expires}::timestamptz, ${order.resellerSlots})
          ON CONFLICT (api_key_id) DO NOTHING`;
        const paid = await t`UPDATE store_orders SET status = 'paid', api_key_id = ${apiKeyId}, paid_at = now(), updated_at = now() WHERE id = ${order.id} AND status = 'fulfilling' RETURNING id`;
        if (paid.length === 0) return;
        // A reseller's own key carries no anti-reseller notice.
        await t`UPDATE api_keys SET max_input_tokens = ${order.maxInputTokens}, model_allowlist = ${modelsJson(order.models)}::jsonb, notice_exempt = (notice_exempt OR ${order.resellerSlots !== null}) WHERE id = ${apiKeyId}`;
        if (order.kind === "token" && order.tokenQuota !== null) {
          await t`UPDATE api_keys SET fair_use_daily_tokens = NULL, token_quota = ${order.tokenQuota}, token_used = 0, token_notice = 0 WHERE id = ${apiKeyId}`;
          await t`INSERT INTO key_token_events (api_key_id, delta, quota_after, reason, actor, order_id) VALUES (${apiKeyId}, ${order.tokenQuota}, ${order.tokenQuota}, 'purchase', 'order', ${order.id})`;
        } else {
          await t`UPDATE api_keys SET fair_use_daily_tokens = ${order.fairUseDailyTokens}, token_quota = NULL WHERE id = ${apiKeyId}`;
        }
      });
    },
    /** Applies a renewal: extends expiry and reactivates the key, at most once per order. */
    async completeRenewal(order: StoreOrder, apiKeyId: string): Promise<boolean> {
      return pool.begin(async (tx) => {
        const t = tx as unknown as typeof q;
        const claimed = await t`UPDATE store_orders SET status = 'paid', api_key_id = ${apiKeyId}, paid_at = now(), updated_at = now() WHERE id = ${order.id} AND status = 'fulfilling' RETURNING id`;
        if (claimed.length === 0) return false;
        // A renewal is a fresh period: new limits, and the buyer's self-unbans start over.
        await t`UPDATE api_keys SET max_concurrent_requests = ${order.maxConcurrent}, rate_limit_rpm = ${order.rateLimitRpm}, max_ips = ${order.maxIps}, max_input_tokens = ${order.maxInputTokens}, model_allowlist = ${modelsJson(order.models)}::jsonb, self_unban_count = 0, active = true, revoked_at = NULL WHERE id = ${apiKeyId}`;
        if (order.kind === "token" && order.tokenQuota !== null) {
          // Top-up: leftover tokens carry over. A key coming from unlimited starts at zero use.
          const row = (await t`UPDATE api_keys SET fair_use_daily_tokens = NULL, token_notice = 0,
              token_used = CASE WHEN token_quota IS NULL THEN 0 ELSE token_used END,
              token_quota = COALESCE(token_quota, 0) + ${order.tokenQuota}
            WHERE id = ${apiKeyId} RETURNING token_quota`)[0];
          await t`INSERT INTO key_token_events (api_key_id, delta, quota_after, reason, actor, order_id) VALUES (${apiKeyId}, ${order.tokenQuota}, ${row?.token_quota ?? null}, 'renewal', 'order', ${order.id})`;
        } else {
          await t`UPDATE api_keys SET fair_use_daily_tokens = ${order.fairUseDailyTokens}, token_quota = NULL, token_notice = 0 WHERE id = ${apiKeyId}`;
        }
        const parent = (await t`UPDATE store_keys SET expires_at = GREATEST(expires_at, now()) + make_interval(days => ${order.activeDays}), package_name = ${order.packageName}, is_trial = false, warned_at = NULL, expired_at = NULL, reseller_slots = ${order.resellerSlots} WHERE api_key_id = ${apiKeyId} RETURNING expires_at`)[0];
        if (order.resellerSlots !== null && parent !== undefined) {
          await t`UPDATE api_keys SET notice_exempt = true WHERE id = ${apiKeyId}`;
          // Sub-keys set to follow the plan move with it, and come back if the plan had lapsed.
          const revived = await t`UPDATE store_keys SET expires_at = ${parent.expires_at}, warned_at = NULL, expired_at = NULL
            WHERE parent_api_key_id = ${apiKeyId} AND follows_parent AND deleted_at IS NULL RETURNING api_key_id`;
          const ids = revived.map((row) => String(row.api_key_id));
          if (ids.length > 0) await t`UPDATE api_keys SET active = true, revoked_at = NULL WHERE id = ANY(${pool.array(ids, "TEXT")}) AND revoked_at IS NOT NULL`;
        }
        return true;
      }) as Promise<boolean>;
    },

    // ── Keys ────────────────────────────────────────────────────────────────
    async keysOf(telegramId: number): Promise<OwnedKey[]> {
      return (await q`SELECT k.*, a.key_prefix, a.active, a.max_concurrent_requests, a.max_ips, a.last_used_at, a.suspended_at, a.suspend_reason, a.suspend_detail, a.self_unban_count, a.fair_use_daily_tokens, a.token_quota, a.token_used
        FROM store_keys k JOIN api_keys a ON a.id = k.api_key_id WHERE k.telegram_id = ${telegramId} AND k.deleted_at IS NULL AND k.parent_api_key_id IS NULL ORDER BY k.expired_at NULLS FIRST, k.expires_at DESC LIMIT 20`).map(toKey);
    },
    /** A reseller key's sub-keys that were not deleted, newest first. */
    async subKeysOf(parentApiKeyId: string): Promise<OwnedKey[]> {
      return (await q`SELECT k.*, a.key_prefix, a.active, a.max_concurrent_requests, a.max_ips, a.last_used_at, a.suspended_at, a.suspend_reason, a.suspend_detail, a.self_unban_count, a.fair_use_daily_tokens, a.token_quota, a.token_used
        FROM store_keys k JOIN api_keys a ON a.id = k.api_key_id WHERE k.parent_api_key_id = ${parentApiKeyId} AND k.deleted_at IS NULL ORDER BY k.created_at DESC LIMIT 200`).map(toKey);
    },
    /**
     * Records a minted sub-key, re-checking the parent's free slots under a row lock so two
     * concurrent creates cannot overfill it. The sub-key copies the parent's limits.
     */
    async createSubKey(input: { parentApiKeyId: string; apiKeyId: string; telegramId: number; label: string; days: number | null }): Promise<"ok" | "full" | "parent_gone"> {
      return pool.begin(async (tx) => {
        const t = tx as unknown as typeof q;
        const parent = (await t`SELECT expires_at, reseller_slots, package_name FROM store_keys
          WHERE api_key_id = ${input.parentApiKeyId} AND telegram_id = ${input.telegramId} AND deleted_at IS NULL AND expired_at IS NULL AND expires_at > now() AND reseller_slots IS NOT NULL FOR UPDATE`)[0];
        if (parent === undefined) return "parent_gone";
        const used = Number((await t`SELECT count(*)::int AS n FROM store_keys WHERE parent_api_key_id = ${input.parentApiKeyId} AND deleted_at IS NULL AND expired_at IS NULL`)[0]?.n ?? 0);
        if (used >= Number(parent.reseller_slots)) return "full";
        const parentEnd = new Date(parent.expires_at as string).getTime();
        const end = input.days === null ? parentEnd : Math.min(parentEnd, Date.now() + input.days * 86_400_000);
        await t`INSERT INTO store_keys (api_key_id, telegram_id, package_name, label, expires_at, parent_api_key_id, follows_parent)
          VALUES (${input.apiKeyId}, ${input.telegramId}, ${`${String(parent.package_name)} · sub`}, ${input.label}, ${new Date(end).toISOString()}::timestamptz, ${input.parentApiKeyId}, ${input.days === null})`;
        await t`UPDATE api_keys c SET notice_exempt = true, max_ips = p.max_ips, max_concurrent_requests = p.max_concurrent_requests, rate_limit_rpm = p.rate_limit_rpm, max_input_tokens = p.max_input_tokens, model_allowlist = p.model_allowlist, fair_use_daily_tokens = NULL, token_quota = NULL
          FROM api_keys p WHERE c.id = ${input.apiKeyId} AND p.id = ${input.parentApiKeyId}`;
        return "ok";
      }) as Promise<"ok" | "full" | "parent_gone">;
    },
    /**
     * Gives a sub-key more time, never past its parent's end, or makes it follow the parent.
     * Revives a sub-key that had lapsed. Returns false when the parent is no longer running.
     */
    async extendSubKey(apiKeyId: string, days: number | null): Promise<boolean> {
      return pool.begin(async (tx) => {
        const t = tx as unknown as typeof q;
        const row = (await t`SELECT k.expires_at, k.expired_at, p.expires_at AS parent_end FROM store_keys k JOIN store_keys p ON p.api_key_id = k.parent_api_key_id
          WHERE k.api_key_id = ${apiKeyId} AND k.deleted_at IS NULL AND p.deleted_at IS NULL AND p.expired_at IS NULL AND p.expires_at > now() FOR UPDATE OF k`)[0];
        if (row === undefined) return false;
        const parentEnd = new Date(row.parent_end as string).getTime();
        const current = Math.max(Date.now(), row.expired_at === null ? new Date(row.expires_at as string).getTime() : 0);
        const end = days === null ? parentEnd : Math.min(parentEnd, current + days * 86_400_000);
        await t`UPDATE store_keys SET expires_at = ${new Date(end).toISOString()}::timestamptz, follows_parent = ${days === null}, warned_at = NULL, expired_at = NULL WHERE api_key_id = ${apiKeyId}`;
        if (row.expired_at !== null) await t`UPDATE api_keys SET active = true, revoked_at = NULL WHERE id = ${apiKeyId}`;
        return true;
      }) as Promise<boolean>;
    },
    /** Hides every sub-key of a deleted reseller key and returns their ids, so the caller can revoke them. */
    async deleteSubKeysOf(parentApiKeyId: string): Promise<string[]> {
      return (await q`UPDATE store_keys SET deleted_at = now(), expired_at = COALESCE(expired_at, now()) WHERE parent_api_key_id = ${parentApiKeyId} AND deleted_at IS NULL RETURNING api_key_id`).map((row) => String(row.api_key_id));
    },
    async getKey(apiKeyId: string): Promise<OwnedKey | null> {
      const row = (await q`SELECT k.*, a.key_prefix, a.active, a.max_concurrent_requests, a.max_ips, a.last_used_at, a.suspended_at, a.suspend_reason, a.suspend_detail, a.self_unban_count, a.fair_use_daily_tokens, a.token_quota, a.token_used
        FROM store_keys k JOIN api_keys a ON a.id = k.api_key_id WHERE k.api_key_id = ${apiKeyId} AND k.deleted_at IS NULL`)[0];
      return row === undefined ? null : toKey(row);
    },
    async extendKey(apiKeyId: string, addDays: number): Promise<void> {
      await pool.begin(async (tx) => {
        const t = tx as unknown as typeof q;
        await t`UPDATE store_keys SET expires_at = GREATEST(expires_at, now()) + make_interval(days => ${addDays}), warned_at = NULL, expired_at = NULL WHERE api_key_id = ${apiKeyId}`;
        await t`UPDATE api_keys SET active = true, revoked_at = NULL WHERE id = ${apiKeyId}`;
      });
    },
    /** Hides a key from its owner. The row stays so usage history keeps its reference. */
    async markKeyDeleted(apiKeyId: string): Promise<void> {
      await q`UPDATE store_keys SET deleted_at = now(), expired_at = COALESCE(expired_at, now()) WHERE api_key_id = ${apiKeyId}`;
    },
    async setKeyPlan(apiKeyId: string, planName: string): Promise<void> {
      await q`UPDATE store_keys SET package_name = ${planName} WHERE api_key_id = ${apiKeyId}`;
    },
    /** Sets an exact expiry. A future date revives a key the worker expired; a past date is picked up by the worker. */
    async setKeyExpiry(apiKeyId: string, expiresAt: string): Promise<void> {
      await pool.begin(async (tx) => {
        const t = tx as unknown as typeof q;
        const rows = await t`UPDATE store_keys SET expires_at = ${expiresAt}::timestamptz, warned_at = NULL, expired_at = CASE WHEN ${expiresAt}::timestamptz > now() THEN NULL ELSE expired_at END WHERE api_key_id = ${apiKeyId} RETURNING expired_at`;
        if (rows[0]?.expired_at === null) await t`UPDATE api_keys SET revoked_at = NULL, active = true WHERE id = ${apiKeyId} AND revoked_at IS NOT NULL`;
      });
    },
    async setKeyLabel(apiKeyId: string, label: string): Promise<void> {
      await q`UPDATE store_keys SET label = ${label} WHERE api_key_id = ${apiKeyId}`;
    },

    // ── Worker ──────────────────────────────────────────────────────────────
    async keysPastExpiry(): Promise<OwnedKey[]> {
      return (await q`SELECT k.*, a.key_prefix, a.active, a.max_concurrent_requests, a.max_ips, a.last_used_at, a.suspended_at, a.suspend_reason, a.suspend_detail, a.self_unban_count, a.fair_use_daily_tokens, a.token_quota, a.token_used
        FROM store_keys k JOIN api_keys a ON a.id = k.api_key_id WHERE k.expired_at IS NULL AND k.deleted_at IS NULL AND k.expires_at <= now() LIMIT 100`).map(toKey);
    },
    /** Returns false when the key was already marked, so only one worker pass tells the buyer. */
    async markKeyExpired(apiKeyId: string): Promise<boolean> {
      return (await q`UPDATE store_keys SET expired_at = now() WHERE api_key_id = ${apiKeyId} AND expired_at IS NULL RETURNING api_key_id`).length > 0;
    },
    async claimExpiryWarnings(withinDays: number): Promise<OwnedKey[]> {
      const claimed = await q`UPDATE store_keys SET warned_at = now() WHERE expired_at IS NULL AND NOT is_trial AND parent_api_key_id IS NULL AND warned_at IS NULL AND expires_at > now() AND expires_at <= now() + make_interval(days => ${withinDays}) RETURNING api_key_id`;
      const keys = await Promise.all(claimed.map((row) => repo.getKey(String(row.api_key_id))));
      return keys.filter((key): key is OwnedKey => key !== null);
    },
    /**
     * Claims keys in their last day that have not been warned since that day began. A key warned
     * at three days left gets this second reminder; one bought with under a day left gets only this.
     */
    async claimLastDayWarnings(): Promise<OwnedKey[]> {
      const claimed = await q`UPDATE store_keys SET warned_at = now() WHERE expired_at IS NULL AND deleted_at IS NULL AND NOT is_trial AND parent_api_key_id IS NULL AND expires_at > now() AND expires_at <= now() + interval '1 day'
        AND (warned_at IS NULL OR warned_at < expires_at - interval '1 day') RETURNING api_key_id`;
      const keys = await Promise.all(claimed.map((row) => repo.getKey(String(row.api_key_id))));
      return keys.filter((key): key is OwnedKey => key !== null);
    },
    /** Running keys that end within the given days, soonest first. */
    async expiringKeys(withinDays: number, limit = 20): Promise<OwnedKey[]> {
      return (await q`SELECT k.*, a.key_prefix, a.active, a.max_concurrent_requests, a.max_ips, a.last_used_at, a.suspended_at, a.suspend_reason, a.suspend_detail, a.self_unban_count, a.fair_use_daily_tokens, a.token_quota, a.token_used
        FROM store_keys k JOIN api_keys a ON a.id = k.api_key_id WHERE k.expired_at IS NULL AND k.deleted_at IS NULL AND NOT k.is_trial AND k.parent_api_key_id IS NULL AND k.expires_at > now()
        AND k.expires_at <= now() + make_interval(days => ${withinDays}) ORDER BY k.expires_at LIMIT ${limit}`).map(toKey);
    },
    async staleUnpaidOrders(hours: number): Promise<StoreOrder[]> {
      return (await q`SELECT * FROM store_orders WHERE status = 'awaiting_payment' AND created_at <= now() - make_interval(hours => ${hours}) LIMIT 100`).map(toOrder);
    },

    // ── Reporting ───────────────────────────────────────────────────────────
    async stats(): Promise<StoreStats> {
      const row = (await q`SELECT
        (SELECT count(*) FROM telegram_users) AS users,
        (SELECT count(*) FROM telegram_users WHERE created_at > now() - interval '7 days') AS new_users,
        (SELECT count(*) FROM store_keys WHERE expired_at IS NULL AND deleted_at IS NULL AND NOT is_trial) AS active_keys,
        (SELECT count(*) FROM store_orders WHERE status = 'awaiting_review') AS pending,
        (SELECT COALESCE(sum(amount_idr), 0) FROM store_orders WHERE status = 'paid' AND paid_at >= date_trunc('day', now() AT TIME ZONE 'Asia/Jakarta') AT TIME ZONE 'Asia/Jakarta') AS today,
        (SELECT COALESCE(sum(amount_idr), 0) FROM store_orders WHERE status = 'paid' AND paid_at > now() - interval '7 days') AS week,
        (SELECT COALESCE(sum(amount_idr), 0) FROM store_orders WHERE status = 'paid' AND paid_at > now() - interval '30 days') AS month,
        (SELECT count(*) FROM store_orders WHERE status = 'paid' AND amount_idr > 0 AND paid_at > now() - interval '30 days') AS paid`)[0] as Row;
      return {
        users: Number(row.users),
        newUsers7d: Number(row.new_users),
        activeKeys: Number(row.active_keys),
        pendingReview: Number(row.pending),
        revenueToday: Number(row.today),
        revenue7d: Number(row.week),
        revenue30d: Number(row.month),
        ordersPaid30d: Number(row.paid),
      };
    },
    async topBuyers(days: number, limit: number): Promise<Array<{ telegramId: number; name: string; username: string | null; orders: number; spent: number }>> {
      const rows = await q`SELECT o.telegram_id, u.first_name, u.username, count(*) AS orders, COALESCE(sum(o.amount_idr), 0) AS spent
        FROM store_orders o LEFT JOIN telegram_users u ON u.telegram_id = o.telegram_id
        WHERE o.status = 'paid' AND o.amount_idr > 0 AND o.paid_at > now() - make_interval(days => ${days})
        GROUP BY o.telegram_id, u.first_name, u.username ORDER BY spent DESC LIMIT ${limit}`;
      return rows.map((row) => ({ telegramId: Number(row.telegram_id), name: String(row.first_name ?? ""), username: row.username ?? null, orders: Number(row.orders), spent: Number(row.spent) }));
    },
    async revenueByDay(days: number): Promise<Array<{ day: string; orders: number; revenue: number }>> {
      const rows = await q`SELECT to_char((paid_at AT TIME ZONE 'Asia/Jakarta')::date, 'YYYY-MM-DD') AS day, count(*) AS orders, COALESCE(sum(amount_idr), 0) AS revenue
        FROM store_orders WHERE status = 'paid' AND amount_idr > 0 AND paid_at > now() - make_interval(days => ${days})
        GROUP BY day ORDER BY day`;
      return rows.map((row) => ({ day: String(row.day), orders: Number(row.orders), revenue: Number(row.revenue) }));
    },
    async salesByPackage(days: number): Promise<Array<{ name: string; orders: number; revenue: number }>> {
      const rows = await q`SELECT package_name, count(*) AS orders, COALESCE(sum(amount_idr), 0) AS revenue FROM store_orders
        WHERE status = 'paid' AND amount_idr > 0 AND paid_at > now() - make_interval(days => ${days}) GROUP BY package_name ORDER BY revenue DESC LIMIT 5`;
      return rows.map((row) => ({ name: String(row.package_name), orders: Number(row.orders), revenue: Number(row.revenue) }));
    },
    async providerHealth(): Promise<Array<{ provider: string; accounts: number; healthy: number }>> {
      const rows = await q`SELECT a.provider, count(*) AS accounts,
          count(*) FILTER (WHERE COALESCE(h.status, 'healthy') = 'healthy' AND (a.cooldown_until IS NULL OR a.cooldown_until <= now())) AS healthy
        FROM provider_accounts a LEFT JOIN provider_account_health h ON h.account_id = a.id WHERE a.active GROUP BY a.provider ORDER BY a.provider`;
      return rows.map((row) => ({ provider: String(row.provider), accounts: Number(row.accounts), healthy: Number(row.healthy) }));
    },
  };
  return repo;
}
