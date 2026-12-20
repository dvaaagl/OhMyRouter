import { apiKeyHash } from "../../persistence/crypto.js";
import type { PostgresPool } from "../../persistence/pool.js";
import type { TelemetryPipeline } from "../../persistence/telemetry/pipeline.js";
import type { TelemetryRow } from "../../persistence/telemetry/store/interface.js";
import { ADMIN_ONLY_REASONS, jakartaDay } from "../../runtime/abuse/policy.js";
import type { OwnedKey, StoreRepository } from "../../telegram/store.js";
import type { BotKeyPort } from "../../telegram/context.js";
import type { AbuseService } from "../../console/services/abuse.js";
import { keyFingerprint, type AccountSessionClaims } from "./session.js";
import { keyIpTracker, SELF_UNBIND_DAILY } from "../../runtime/key-ips.js";

type Row = Record<string, unknown>;
type Query = (strings: TemplateStringsArray, ...values: unknown[]) => Promise<Row[]>;

/** The parts of an `api_keys` row the portal reads. */
export interface AccountKeyRow {
  readonly id: string;
  readonly name: string;
  readonly keyHash: string;
  readonly keyPrefix: string;
  readonly active: boolean;
  readonly revokedAt: string | null;
  readonly rateLimitRpm: number | null;
  readonly maxConcurrent: number | null;
  readonly maxIps: number | null;
  readonly maxInputTokens: number | null;
  readonly tokenQuota: number | null;
  readonly tokenUsed: number;
  readonly fairUseDailyTokens: number | null;
  readonly suspended: boolean;
  readonly suspendReason: string | null;
  readonly suspendDetail: string | null;
  readonly selfUnbanCount: number;
  readonly lastUsedAt: string | null;
  readonly createdAt: string;
  readonly providerAllowlist: unknown;
  readonly modelAllowlist: unknown;
  readonly modelDenylist: unknown;
}

/** Everything the portal service reaches. */
export interface AccountServiceDeps {
  readonly pool: PostgresPool;
  /** Same key operations the bot uses, so the web and the bot never disagree. */
  readonly keys: Pick<BotKeyPort, "rotate" | "setActive" | "credential">;
  /** Telegram store: ownership, plan, expiry and labels. Null when the store is not wired. */
  readonly store: Pick<StoreRepository, "getKey" | "setKeyLabel"> | null;
  readonly telemetry: Pick<TelemetryPipeline, "query" | "getBreakdown">;
  readonly abuse: Pick<AbuseService, "unban" | "policy"> | null;
  /** Model ids this key may call, as customers see them. */
  readonly modelsForKey: (row: AccountKeyRow) => Promise<{ readonly brand: string | null; readonly models: readonly string[] }>;
  /** Public origin of the router, used as the base URL and for the key test. */
  readonly publicOrigin: string;
  /** Bot link for renewals; null when the bot has no username. */
  readonly botUrl: string | null;
  readonly fetchImpl?: typeof fetch;
  readonly now?: () => number;
}

/** Result of an action the customer can take. */
export type AccountActionResult<T extends object = object> =
  | ({ readonly ok: true } & T)
  | { readonly ok: false; readonly code: string; readonly message: string };

const SECRET_SHAPE = /^[\x21-\x7e]{16,256}$/;
const DAY = 86_400_000;

const num = (value: unknown): number => (value === null || value === undefined ? 0 : Number(value));
const numOrNull = (value: unknown): number | null => (value === null || value === undefined ? null : Number(value));
const iso = (value: unknown): string | null => (value === null || value === undefined ? null : new Date(value as string).toISOString());

function toKeyRow(row: Row): AccountKeyRow {
  return {
    id: String(row.id),
    name: String(row.name ?? ""),
    keyHash: String(row.key_hash),
    keyPrefix: String(row.key_prefix ?? ""),
    active: row.active === true,
    revokedAt: iso(row.revoked_at),
    rateLimitRpm: numOrNull(row.rate_limit_rpm),
    maxConcurrent: numOrNull(row.max_concurrent_requests),
    maxIps: numOrNull(row.max_ips),
    maxInputTokens: numOrNull(row.max_input_tokens),
    tokenQuota: numOrNull(row.token_quota),
    tokenUsed: num(row.token_used),
    fairUseDailyTokens: numOrNull(row.fair_use_daily_tokens),
    suspended: row.suspended_at !== null && row.suspended_at !== undefined,
    suspendReason: row.suspend_reason === null || row.suspend_reason === undefined ? null : String(row.suspend_reason),
    suspendDetail: row.suspend_detail === null || row.suspend_detail === undefined ? null : String(row.suspend_detail),
    selfUnbanCount: num(row.self_unban_count),
    lastUsedAt: iso(row.last_used_at),
    createdAt: iso(row.created_at) ?? new Date(0).toISOString(),
    providerAllowlist: row.provider_allowlist ?? null,
    modelAllowlist: row.model_allowlist ?? null,
    modelDenylist: row.model_denylist ?? null,
  };
}

/** One request as the customer sees it: no upstream account, proxy or provider ids. */
export interface AccountRequestRow {
  readonly id: number;
  readonly at: string;
  readonly endpoint: string;
  readonly model: string;
  readonly status: number;
  readonly error: string | null;
  readonly inputTokens: number;
  readonly outputTokens: number;
  readonly cachedTokens: number;
  readonly reasoningTokens: number;
  readonly durationMs: number | null;
  readonly ttftMs: number | null;
  readonly ip: string | null;
  readonly client: string | null;
}

function clientOf(metaJson: string): string | null {
  try {
    const meta = JSON.parse(metaJson) as { client?: unknown };
    return typeof meta.client === "string" && meta.client !== "unknown" ? meta.client.slice(0, 60) : null;
  } catch {
    return null;
  }
}

/**
 * Projects a telemetry row for the customer. Provider, upstream account and proxy ids stay
 * private: they describe the router's supply, not the customer's request.
 *
 * @param row Telemetry row.
 * @returns The customer view.
 */
export function toAccountRequest(row: TelemetryRow): AccountRequestRow {
  const started = row.startedAt ? Date.parse(row.startedAt) : Number.NaN;
  const finished = row.finishedAt ? Date.parse(row.finishedAt) : Number.NaN;
  return {
    id: row.id,
    at: row.startedAt ?? row.createdAt,
    endpoint: row.endpoint,
    model: row.model,
    status: row.status,
    error: row.status >= 400 ? row.errorKind ?? `http_${row.status}` : null,
    inputTokens: row.inputTokens ?? 0,
    outputTokens: row.outputTokens ?? 0,
    cachedTokens: row.cachedTokens ?? 0,
    reasoningTokens: row.reasoningTokens ?? 0,
    durationMs: Number.isFinite(started) && Number.isFinite(finished) ? Math.max(0, finished - started) : null,
    ttftMs: row.tfftMs ?? row.tffbMs ?? null,
    ip: row.clientIp,
    client: clientOf(row.metaJson),
  };
}

const csvCell = (value: unknown): string => {
  const text = value === null || value === undefined ? "" : String(value);
  // Leading =, +, - or @ would run as a formula in a spreadsheet.
  const safe = /^[=+\-@]/.test(text) ? `'${text}` : text;
  return /[",\n]/.test(safe) ? `"${safe.replace(/"/g, '""')}"` : safe;
};

/**
 * The customer portal: what a buyer can see and do with the one API key they logged in with.
 *
 * @param deps Ports.
 * @returns Portal operations.
 */
export function createAccountService(deps: AccountServiceDeps) {
  const q = deps.pool as unknown as Query;
  const now = deps.now ?? Date.now;
  const fetchImpl = deps.fetchImpl ?? fetch;
  const origin = deps.publicOrigin.replace(/\/$/, "");

  async function keyById(id: string): Promise<AccountKeyRow | null> {
    const rows = await q`SELECT * FROM api_keys WHERE id = ${id} LIMIT 1`;
    return rows[0] === undefined ? null : toKeyRow(rows[0]);
  }

  async function owned(row: AccountKeyRow): Promise<OwnedKey | null> {
    if (deps.store === null) return null;
    return deps.store.getKey(row.id).catch(() => null);
  }

  const running = (key: OwnedKey): boolean => key.expiredAt === null && Date.parse(key.expiresAt) > now();

  /** Keys sold by the store can be managed; keys an admin made by hand are view-only. */
  async function manageable(row: AccountKeyRow): Promise<AccountActionResult<{ readonly key: OwnedKey }>> {
    const key = await owned(row);
    if (key === null) return { ok: false, code: "not_managed", message: "This key is managed by the admin. Ask them to change it." };
    if (!running(key)) return { ok: false, code: "expired", message: "This key has ended. Renew it first." };
    return { ok: true, key };
  }

  async function dailyUsage(apiKeyId: string, days: number): Promise<Array<{ day: string; requests: number; inputTokens: number; outputTokens: number; cachedTokens: number; weightedTokens: number; rejected: number }>> {
    const today = jakartaDay(now());
    const start = jakartaDay(now() - (days - 1) * DAY);
    const rows = await q`SELECT to_char(day, 'YYYY-MM-DD') AS day, requests, input_tokens, output_tokens, cached_tokens, weighted_tokens, rejected
      FROM key_usage_daily WHERE api_key_id = ${apiKeyId} AND day >= ${start}::date AND day <= ${today}::date ORDER BY day`;
    const byDay = new Map(rows.map((row) => [String(row.day), row]));
    const out = [];
    for (let i = days - 1; i >= 0; i -= 1) {
      const day = jakartaDay(now() - i * DAY);
      const row = byDay.get(day);
      out.push({
        day,
        requests: num(row?.requests),
        inputTokens: num(row?.input_tokens),
        outputTokens: num(row?.output_tokens),
        cachedTokens: num(row?.cached_tokens),
        weightedTokens: num(row?.weighted_tokens),
        rejected: num(row?.rejected),
      });
    }
    return out;
  }

  return {
    /**
     * Checks a pasted API key. Paused, suspended and expired keys may still log in, so the
     * customer can see why the key refuses and fix it; revoked keys may not.
     *
     * @param secret The API key.
     * @returns Session claims without expiry, or null.
     */
    async login(secret: string): Promise<Omit<AccountSessionClaims, "expiresAt"> | null> {
      const trimmed = secret.trim();
      if (!SECRET_SHAPE.test(trimmed)) return null;
      const rows = await q`SELECT id, key_hash, revoked_at FROM api_keys WHERE key_hash = ${apiKeyHash(trimmed)} LIMIT 1`;
      const row = rows[0];
      if (row === undefined || (row.revoked_at !== null && row.revoked_at !== undefined)) return null;
      return { apiKeyId: String(row.id), fingerprint: keyFingerprint(String(row.key_hash)) };
    },

    /**
     * Resolves a verified session to its key. A revoked or rotated key ends the session.
     *
     * @param claims Verified claims.
     * @returns The key, or null.
     */
    async resolve(claims: AccountSessionClaims): Promise<AccountKeyRow | null> {
      const row = await keyById(claims.apiKeyId);
      if (row === null || row.revokedAt !== null) return null;
      if (keyFingerprint(row.keyHash) !== claims.fingerprint) return null;
      return row;
    },

    /**
     * Status, plan, limits, quota and alerts for the dashboard header.
     *
     * @param row Logged-in key.
     * @returns Overview.
     */
    async overview(row: AccountKeyRow) {
      const [key, today] = await Promise.all([owned(row), dailyUsage(row.id, 1)]);
      const usedToday = today[0]?.weightedTokens ?? 0;
      const expired = key !== null && !running(key);
      const state = row.suspended ? "suspended" : expired ? "expired" : !row.active ? "paused" : "active";
      const selfUnbanMax = deps.abuse?.policy().selfUnbanMax ?? 0;
      const tokenLeft = row.tokenQuota === null ? null : Math.max(0, row.tokenQuota - row.tokenUsed);
      const alerts: Array<{ level: "info" | "warn" | "danger"; code: string }> = [];
      if (state === "suspended") alerts.push({ level: "danger", code: "suspended" });
      if (state === "expired") alerts.push({ level: "danger", code: "expired" });
      if (state === "paused") alerts.push({ level: "warn", code: "paused" });
      if (key !== null && !expired && Date.parse(key.expiresAt) - now() < 3 * DAY) alerts.push({ level: "warn", code: "expiring" });
      if (row.tokenQuota !== null && tokenLeft !== null) {
        if (tokenLeft === 0) alerts.push({ level: "danger", code: "quota_empty" });
        else if (tokenLeft / Math.max(1, row.tokenQuota) < 0.2) alerts.push({ level: "warn", code: "quota_low" });
      }
      if (row.fairUseDailyTokens !== null && usedToday >= row.fairUseDailyTokens * 0.8) alerts.push({ level: usedToday >= row.fairUseDailyTokens ? "danger" : "warn", code: "daily_limit" });
      return {
        key: {
          id: row.id,
          prefix: row.keyPrefix,
          name: key?.label ?? row.name,
          plan: key?.packageName ?? null,
          trial: key?.isTrial ?? false,
          managed: key !== null,
          createdAt: row.createdAt,
          lastUsedAt: row.lastUsedAt,
        },
        status: {
          state,
          suspendReason: row.suspended ? row.suspendReason : null,
          suspendDetail: row.suspended ? row.suspendDetail : null,
          selfUnbanLeft: key === null || ADMIN_ONLY_REASONS.has(row.suspendReason ?? "") ? 0 : Math.max(0, selfUnbanMax - row.selfUnbanCount),
        },
        period: key === null ? null : { expiresAt: new Date(key.expiresAt).toISOString(), expired },
        limits: { rpm: row.rateLimitRpm, concurrent: row.maxConcurrent, maxIps: row.maxIps, maxInputTokens: row.maxInputTokens },
        quota: {
          kind: row.tokenQuota === null ? "unlimited" : "token",
          total: row.tokenQuota,
          used: row.tokenUsed,
          left: tokenLeft,
          dailyBudget: row.fairUseDailyTokens,
          usedToday,
          requestsToday: today[0]?.requests ?? 0,
        },
        alerts,
        links: { baseUrl: origin, botUrl: deps.botUrl },
      };
    },

    /**
     * Daily usage from the durable billing counters, plus a per-model split from telemetry.
     *
     * @param row Logged-in key.
     * @param days 7 or 30.
     * @returns Series and breakdown.
     */
    async usage(row: AccountKeyRow, days: number) {
      const span = days === 30 ? 30 : 7;
      const [series, breakdown] = await Promise.all([
        dailyUsage(row.id, span),
        deps.telemetry.getBreakdown({ from: new Date(now() - span * DAY).toISOString(), apiKeyId: row.id }, "model").catch(() => ({ rows: [] })),
      ]);
      return {
        days: span,
        series,
        models: breakdown.rows
          .map((model) => ({ model: model.name, requests: model.requests, tokens: model.input + model.output, errors: model.errors }))
          .sort((left, right) => right.tokens - left.tokens)
          .slice(0, 20),
      };
    },

    /**
     * Recent requests, newest first.
     *
     * @param row Logged-in key.
     * @param options Cursor and failure filter.
     * @returns One page.
     */
    async requests(row: AccountKeyRow, options: { readonly cursor: number | null; readonly errorsOnly: boolean; readonly limit?: number }) {
      const page = await deps.telemetry.query({
        limit: Math.min(Math.max(options.limit ?? 50, 1), 200),
        cursor: options.cursor,
        apiKeyId: row.id,
        minStatus: options.errorsOnly ? 400 : null,
        from: new Date(now() - 30 * DAY).toISOString(),
      });
      return { rows: page.rows.map(toAccountRequest), nextCursor: page.nextCursor };
    },

    /**
     * Addresses that used the key in the last 7 days, from up to 1000 recent requests.
     *
     * @param row Logged-in key.
     * @returns IPs with request counts and last use, newest first.
     */
    async ips(row: AccountKeyRow) {
      const page = await deps.telemetry.query({ limit: 1000, apiKeyId: row.id, from: new Date(now() - 7 * DAY).toISOString() });
      const byIp = new Map<string, { ip: string; requests: number; lastSeen: string; clients: Set<string> }>();
      for (const request of page.rows.map(toAccountRequest)) {
        if (request.ip === null) continue;
        const entry = byIp.get(request.ip) ?? { ip: request.ip, requests: 0, lastSeen: request.at, clients: new Set<string>() };
        entry.requests += 1;
        if (request.at > entry.lastSeen) entry.lastSeen = request.at;
        if (request.client !== null) entry.clients.add(request.client);
        byIp.set(request.ip, entry);
      }
      return {
        maxIps: row.maxIps,
        // IPs holding a slot right now (seen in the last hour); these count against maxIps.
        active: keyIpTracker.entries(row.id, now()).map((entry) => ({ ip: entry.ip, lastSeen: new Date(entry.lastSeen).toISOString() })),
        unbindsLeft: keyIpTracker.selfUnbindsLeft(row.id, now()),
        unbindDaily: SELF_UNBIND_DAILY,
        sampled: page.rows.length,
        rows: [...byIp.values()].sort((left, right) => right.lastSeen.localeCompare(left.lastSeen)).map((entry) => ({ ip: entry.ip, requests: entry.requests, lastSeen: entry.lastSeen, clients: [...entry.clients].slice(0, 4) })),
      };
    },

    /**
     * Models this key may call, each with how the router has done on it in the last 15 minutes.
     *
     * @param row Logged-in key.
     * @returns Models and health.
     */
    async models(row: AccountKeyRow) {
      const [allowed, recent] = await Promise.all([
        deps.modelsForKey(row),
        deps.telemetry.getBreakdown({ from: new Date(now() - 15 * 60_000).toISOString() }, "model").catch(() => ({ rows: [] })),
      ]);
      const health = new Map(recent.rows.map((model) => [model.name, model]));
      return {
        brand: allowed.brand,
        models: allowed.models.map((id) => {
          const seen = health.get(id) ?? health.get(id.includes("/") ? id.slice(id.indexOf("/") + 1) : id);
          const state = seen === undefined || seen.requests === 0 ? "idle" : seen.errors / seen.requests > 0.5 ? "degraded" : "ok";
          return { id, state, requests: seen?.requests ?? 0 };
        }),
      };
    },

    /**
     * Orders that bought or renewed this key.
     *
     * @param row Logged-in key.
     * @returns Newest first, at most 30.
     */
    async orders(row: AccountKeyRow) {
      const rows = await q`SELECT id, package_name, active_days, amount_idr, discount_idr, status, created_at, paid_at, renew_api_key_id
        FROM store_orders WHERE api_key_id = ${row.id} OR renew_api_key_id = ${row.id} ORDER BY created_at DESC LIMIT 30`;
      return {
        rows: rows.map((order) => ({
          id: String(order.id),
          plan: String(order.package_name),
          days: num(order.active_days),
          amountIdr: num(order.amount_idr),
          discountIdr: num(order.discount_idr),
          status: String(order.status),
          renewal: order.renew_api_key_id !== null && order.renew_api_key_id !== undefined,
          createdAt: iso(order.created_at),
          paidAt: iso(order.paid_at),
        })),
      };
    },

    /**
     * The full key, for copying. Only the owner of a live session reaches this.
     *
     * @param row Logged-in key.
     * @returns The secret, or an error when it is not stored encrypted.
     */
    async reveal(row: AccountKeyRow): Promise<AccountActionResult<{ readonly key: string }>> {
      const credential = await deps.keys.credential(row.id);
      if (!credential?.key) return { ok: false, code: "unavailable", message: "The key cannot be shown. Rotate it to get a new one." };
      return { ok: true, key: credential.key };
    },

    /**
     * Replaces the secret. The old one stops working at once; the period stays the same.
     *
     * @param row Logged-in key.
     * @returns The new secret and the new fingerprint for this browser's session.
     */
    async rotate(row: AccountKeyRow): Promise<AccountActionResult<{ readonly key: string; readonly fingerprint: string }>> {
      const allowed = await manageable(row);
      if (!allowed.ok) return allowed;
      const rotated = await deps.keys.rotate(row.id);
      const secret = (rotated.data as { key?: unknown } | undefined)?.key;
      if (!rotated.ok || typeof secret !== "string") return { ok: false, code: "rotate_failed", message: "The key could not be rotated. Try again." };
      const fresh = await keyById(row.id);
      if (fresh === null) return { ok: false, code: "rotate_failed", message: "The key could not be rotated. Try again." };
      return { ok: true, key: secret, fingerprint: keyFingerprint(fresh.keyHash) };
    },

    /**
     * Pauses or resumes the key. The active period keeps running while paused.
     *
     * @param row Logged-in key.
     * @param active True to resume.
     * @returns Outcome.
     */
    async setActive(row: AccountKeyRow, active: boolean): Promise<AccountActionResult> {
      const allowed = await manageable(row);
      if (!allowed.ok) return allowed;
      await deps.keys.setActive(row.id, active);
      return { ok: true };
    },

    /**
     * Renames the key, as the bot's Rename does.
     *
     * @param row Logged-in key.
     * @param label New name, 1-32 characters.
     * @returns Outcome.
     */
    async rename(row: AccountKeyRow, label: string): Promise<AccountActionResult> {
      const clean = label.replace(/[\u0000-\u001f\u007f<>]/g, "").trim();
      if (clean.length === 0 || clean.length > 32) return { ok: false, code: "invalid_name", message: "Use 1 to 32 characters." };
      const allowed = await manageable(row);
      if (!allowed.ok) return allowed;
      await deps.store?.setKeyLabel(row.id, clean);
      return { ok: true };
    },

    /**
     * Frees one active IP slot, or all of them, so the key can be used from a new address.
     *
     * @param row Logged-in key.
     * @param ip The IP to free, or null for every IP.
     * @returns How many IPs were freed and how many unbinds are left today.
     */
    async unbindIp(row: AccountKeyRow, ip: string | null): Promise<AccountActionResult<{ readonly removed: number; readonly left: number }>> {
      const allowed = await manageable(row);
      if (!allowed.ok) return allowed;
      const result = keyIpTracker.selfUnbind(row.id, ip, now());
      if (result.ok) return { ok: true, removed: result.removed, left: result.left };
      if (result.reason === "limit_reached") return { ok: false, code: "limit_reached", message: `You can unbind IPs ${SELF_UNBIND_DAILY} times a day. Try again later.` };
      return { ok: false, code: "not_active", message: "That IP is not holding a slot right now." };
    },

    /**
     * Lifts a fair-use suspension, counting against the buyer's self-unban allowance.
     *
     * @param row Logged-in key.
     * @returns Outcome and how many self-unbans are left.
     */
    async unban(row: AccountKeyRow): Promise<AccountActionResult<{ readonly left: number }>> {
      const key = await owned(row);
      if (key === null || deps.abuse === null) return { ok: false, code: "not_managed", message: "Ask the admin to unlock this key." };
      const result = await deps.abuse.unban(row.id, { kind: "self", telegramId: key.telegramId });
      const max = deps.abuse.policy().selfUnbanMax;
      if (result.ok) return { ok: true, left: Math.max(0, max - result.selfUnbansUsed) };
      if (result.reason === "limit_reached") return { ok: false, code: "limit_reached", message: "No self-unbans left. Contact the admin." };
      if (result.reason === "admin_only") return { ok: false, code: "admin_only", message: "Only the admin can unlock a key suspended for sharing or resale." };
      return { ok: false, code: result.reason, message: result.reason === "not_suspended" ? "The key is not suspended." : "Key not found." };
    },

    /**
     * Sends one tiny chat request through the router with this key.
     *
     * @param row Logged-in key.
     * @param model Model to try; must be one the key may call. Defaults to the first.
     * @returns Reply text and timing, or the router's error.
     */
    async test(row: AccountKeyRow, model: string | null): Promise<AccountActionResult<{ readonly model: string; readonly reply: string; readonly ms: number }>> {
      const credential = await deps.keys.credential(row.id);
      if (!credential?.key) return { ok: false, code: "unavailable", message: "The key cannot be tested. Rotate it first." };
      const { models } = await deps.modelsForKey(row);
      const chosen = model !== null && models.includes(model) ? model : models[0];
      if (chosen === undefined) return { ok: false, code: "no_model", message: "No model is available for this key yet." };
      const started = now();
      const controller = new AbortController();
      const timer = setTimeout(() => controller.abort(), 25_000);
      try {
        const response = await fetchImpl(`${origin}/v1/chat/completions`, {
          method: "POST",
          headers: { "content-type": "application/json", authorization: `Bearer ${credential.key}` },
          body: JSON.stringify({ model: chosen, messages: [{ role: "user", content: "Reply briefly: hello" }], max_tokens: 32 }),
          signal: controller.signal,
        });
        // The router answers in OpenAI shape here; only these fields are read.
        const parsed = (await response.json().catch(() => null)) as { error?: { message?: string }; choices?: Array<{ message?: { content?: string } }> } | null;
        if (!response.ok) return { ok: false, code: `http_${response.status}`, message: String(parsed?.error?.message ?? `HTTP ${response.status}`).slice(0, 300) };
        return { ok: true, model: chosen, reply: String(parsed?.choices?.[0]?.message?.content ?? "").slice(0, 500), ms: now() - started };
      } catch {
        return { ok: false, code: "timeout", message: "The test did not finish (timeout or network). Try again." };
      } finally {
        clearTimeout(timer);
      }
    },

    /**
     * Recent requests as CSV, for the customer's own records.
     *
     * @param row Logged-in key.
     * @returns CSV text, up to 1000 rows from the last 30 days.
     */
    async exportCsv(row: AccountKeyRow): Promise<string> {
      const page = await deps.telemetry.query({ limit: 1000, apiKeyId: row.id, from: new Date(now() - 30 * DAY).toISOString() });
      const header = ["time", "endpoint", "model", "status", "error", "input_tokens", "output_tokens", "cached_tokens", "reasoning_tokens", "duration_ms", "ttft_ms", "ip", "client"];
      const lines = page.rows.map(toAccountRequest).map((r) => [r.at, r.endpoint, r.model, r.status, r.error, r.inputTokens, r.outputTokens, r.cachedTokens, r.reasoningTokens, r.durationMs, r.ttftMs, r.ip, r.client].map(csvCell).join(","));
      return [header.join(","), ...lines].join("\n") + "\n";
    },
  };
}

/** The portal service. */
export type AccountService = ReturnType<typeof createAccountService>;
