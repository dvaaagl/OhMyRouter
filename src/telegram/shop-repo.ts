import type { PostgresPool } from "../persistence/pool.js";
import type { StoreOrder } from "./store.js";

type Row = Record<string, any>; // Rows come straight from Bun.SQL; each is narrowed below.
type Query = (strings: TemplateStringsArray, ...values: unknown[]) => Promise<Row[]>;

const iso = (value: unknown): string => (value instanceof Date ? value.toISOString() : String(value));

/** Where a support conversation stands: waiting for an admin, for the buyer, or finished. */
export type TicketStatus = "OPEN" | "ANSWERED" | "CLOSED";

/** A support conversation. */
export interface Ticket {
  readonly id: string;
  readonly telegramId: number;
  readonly name: string;
  readonly username: string | null;
  readonly subject: string;
  readonly status: TicketStatus;
  readonly createdAt: string;
  readonly updatedAt: string;
}

/** One message in a ticket. */
export interface TicketMessage {
  readonly fromAdmin: boolean;
  readonly body: string;
  readonly createdAt: string;
}

/** An order as the console lists it. */
export interface OrderListItem {
  readonly id: string;
  readonly telegramId: number;
  readonly name: string;
  readonly username: string | null;
  readonly packageName: string;
  readonly amountIdr: number;
  readonly discountIdr: number;
  readonly promoCode: string | null;
  readonly renewal: boolean;
  readonly automatic: boolean;
  readonly hasProof: boolean;
  readonly status: StoreOrder["status"];
  readonly createdAt: string;
  readonly paidAt: string | null;
}

/** How far new users got. Each number counts people, not events. */
export interface FunnelCounts {
  readonly users: number;
  readonly joined: number;
  readonly viewed: number;
  readonly trial: number;
  readonly ordered: number;
  readonly paid: number;
  readonly trialPaid: number;
}

/** One referral reward that was just added to a key. */
export interface ReferralReward {
  readonly apiKeyId: string;
  readonly keyPrefix: string;
  readonly friends: number;
  readonly expiresAt: string;
  readonly isToken: boolean;
}

function toTicket(row: Row): Ticket {
  return {
    id: String(row.id),
    telegramId: Number(row.telegram_id),
    name: String(row.first_name ?? ""),
    username: row.username ?? null,
    subject: String(row.subject),
    status: row.status as TicketStatus,
    createdAt: iso(row.created_at),
    updatedAt: iso(row.updated_at),
  };
}

function randomId(prefix: string): string {
  const alphabet = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789";
  return prefix + [...crypto.getRandomValues(new Uint8Array(7))].map((byte) => alphabet[byte % alphabet.length]).join("");
}

/** Trial, ticket, referral, compensation and reporting queries. */
export type ShopRepository = ReturnType<typeof createShopRepository>;

/**
 * Creates the repository behind the shop's growth and support features.
 *
 * @param pool PostgreSQL pool.
 * @returns Repository operations.
 */
export function createShopRepository(pool: PostgresPool) {
  const q = pool as unknown as Query;
  const transaction = <T>(run: (t: Query) => Promise<T>): Promise<T> => pool.begin(async (tx) => run(tx as unknown as Query)) as Promise<T>;

  const repo = {
    /** Keys not sold through the shop, oldest first: the ones maintenance may keep running. */
    async staffKeys(): Promise<Array<{ readonly id: string; readonly name: string; readonly keyPrefix: string }>> {
      const rows = await q`SELECT id, name, key_prefix FROM api_keys a WHERE a.revoked_at IS NULL AND NOT EXISTS (SELECT 1 FROM store_keys s WHERE s.api_key_id = a.id) ORDER BY a.created_at, a.id`;
      return rows.map((row) => ({ id: String(row.id), name: String(row.name), keyPrefix: String(row.key_prefix) }));
    },

    // ── Free trial ──────────────────────────────────────────────────────────
    /**
     * Claims the one trial a Telegram account can ever have.
     *
     * @param telegramId Account.
     * @param apiKeyId Key the trial will create.
     * @param resetAt Claims started before this admin reset may be claimed again.
     * @returns "new", "resume" when an earlier claim never got its key or predates the reset, or "used".
     */
    async claimTrial(telegramId: number, apiKeyId: string, resetAt: string | null = null): Promise<"new" | "resume" | "used"> {
      const inserted = await q`INSERT INTO trial_claims (telegram_id, api_key_id) VALUES (${telegramId}, ${apiKeyId}) ON CONFLICT (telegram_id) DO NOTHING RETURNING telegram_id`;
      if (inserted.length > 0) return "new";
      // Re-arm a claim from before the reset; activateTrial's guard still lets only one press win.
      if (resetAt !== null) await q`UPDATE trial_claims SET activated_at = NULL WHERE telegram_id = ${telegramId} AND activated_at IS NOT NULL AND activated_at <= ${resetAt}::timestamptz`;
      const row = (await q`SELECT activated_at FROM trial_claims WHERE telegram_id = ${telegramId}`)[0];
      return row?.activated_at === null ? "resume" : "used";
    },
    /** Starts the trial clock; tokens are unlimited until it runs out. Returns false when this claim was already started. */
    async activateTrial(telegramId: number, apiKeyId: string, hours: number, name: string): Promise<boolean> {
      return transaction(async (t) => {
        const claimed = await t`UPDATE trial_claims SET activated_at = now() WHERE telegram_id = ${telegramId} AND activated_at IS NULL RETURNING telegram_id`;
        if (claimed.length === 0) return false;
        // A repeat trial after an admin reset revives the same key: same secret, a fresh clock.
        const kept = await t`INSERT INTO store_keys (api_key_id, telegram_id, package_name, expires_at, is_trial) VALUES (${apiKeyId}, ${telegramId}, ${name}, now() + make_interval(hours => ${hours}), true)
          ON CONFLICT (api_key_id) DO UPDATE SET package_name = EXCLUDED.package_name, expires_at = EXCLUDED.expires_at, warned_at = NULL, expired_at = NULL, deleted_at = NULL WHERE store_keys.is_trial RETURNING api_key_id`;
        if (kept.length === 0) throw new Error(`trial key ${apiKeyId} already belongs to a paid plan`);
        await t`UPDATE api_keys SET token_quota = NULL, fair_use_daily_tokens = NULL, revoked_at = NULL, active = true WHERE id = ${apiKeyId}`;
        return true;
      });
    },
    /** Whether the account already used its trial since the last reset, and whether it ever had a package. */
    async trialState(telegramId: number, resetAt: string | null = null): Promise<{ readonly used: boolean; readonly customer: boolean }> {
      const row = (await q`SELECT
        EXISTS (SELECT 1 FROM trial_claims WHERE telegram_id = ${telegramId} AND activated_at IS NOT NULL AND (${resetAt}::timestamptz IS NULL OR activated_at > ${resetAt}::timestamptz)) AS used,
        (EXISTS (SELECT 1 FROM store_orders WHERE telegram_id = ${telegramId} AND status = 'paid')
          OR EXISTS (SELECT 1 FROM store_keys WHERE telegram_id = ${telegramId} AND NOT is_trial)) AS customer`)[0] as Row;
      return { used: row.used === true, customer: row.customer === true };
    },
    async trialStats(resetAt: string | null = null): Promise<{ readonly claimed: number; readonly running: number; readonly reopened: number }> {
      const row = (await q`SELECT (SELECT count(*) FROM trial_claims WHERE activated_at IS NOT NULL) AS claimed,
        (SELECT count(*) FROM store_keys WHERE is_trial AND expired_at IS NULL AND deleted_at IS NULL AND expires_at > now()) AS running,
        (SELECT count(*) FROM trial_claims WHERE ${resetAt}::timestamptz IS NOT NULL AND activated_at IS NOT NULL AND activated_at <= ${resetAt}::timestamptz) AS reopened`)[0] as Row;
      return { claimed: Number(row.claimed), running: Number(row.running), reopened: Number(row.reopened) };
    },

    // ── Referrals ───────────────────────────────────────────────────────────
    /** Remembers who invited a new user. The first referrer stays. */
    async addReferral(refereeId: number, referrerId: number): Promise<boolean> {
      const rows = await q`INSERT INTO referrals (referee_id, referrer_id) SELECT ${refereeId}, telegram_id FROM telegram_users
        WHERE telegram_id = ${referrerId} AND telegram_id <> ${refereeId} AND NOT is_banned ON CONFLICT (referee_id) DO NOTHING RETURNING referee_id`;
      return rows.length > 0;
    },
    /** Marks an invitee's first payment. Returns the referrer once, null on every later order. */
    async qualifyReferral(refereeId: number, orderId: string): Promise<number | null> {
      const row = (await q`UPDATE referrals SET qualified_at = now(), order_id = ${orderId} WHERE referee_id = ${refereeId} AND qualified_at IS NULL RETURNING referrer_id`)[0];
      return row === undefined ? null : Number(row.referrer_id);
    },
    /**
     * Adds every earned but unpaid referral bonus to the referrer's longest-running key.
     * Without a running paid key the bonus waits for the next purchase.
     */
    async payReferrals(referrerId: number, days: number, tokens: number): Promise<ReferralReward | null> {
      return transaction(async (t) => {
        const key = (await t`SELECT k.api_key_id, a.key_prefix, a.token_quota FROM store_keys k JOIN api_keys a ON a.id = k.api_key_id
          WHERE k.telegram_id = ${referrerId} AND k.expired_at IS NULL AND k.deleted_at IS NULL AND NOT k.is_trial AND k.expires_at > now()
          ORDER BY k.expires_at DESC LIMIT 1 FOR UPDATE OF k`)[0];
        if (key === undefined) return null;
        const paid = await t`UPDATE referrals SET rewarded_at = now() WHERE referrer_id = ${referrerId} AND qualified_at IS NOT NULL AND rewarded_at IS NULL RETURNING referee_id`;
        if (paid.length === 0) return null;
        const id = String(key.api_key_id);
        const row = (await t`UPDATE store_keys SET expires_at = expires_at + make_interval(days => ${days * paid.length}), warned_at = NULL WHERE api_key_id = ${id} RETURNING expires_at`)[0] as Row;
        const isToken = key.token_quota !== null;
        if (isToken && tokens > 0) {
          const delta = tokens * paid.length;
          const after = (await t`UPDATE api_keys SET token_quota = token_quota + ${delta}, token_notice = 0 WHERE id = ${id} RETURNING token_quota`)[0] as Row;
          await t`INSERT INTO key_token_events (api_key_id, delta, quota_after, reason, actor) VALUES (${id}, ${delta}, ${after.token_quota}, 'referral', 'system')`;
        }
        return { apiKeyId: id, keyPrefix: String(key.key_prefix), friends: paid.length, expiresAt: iso(row.expires_at), isToken };
      });
    },
    async referralCounts(referrerId: number): Promise<{ readonly invited: number; readonly paid: number; readonly waiting: number }> {
      const row = (await q`SELECT count(*) AS invited, count(qualified_at) AS paid, count(*) FILTER (WHERE qualified_at IS NOT NULL AND rewarded_at IS NULL) AS waiting FROM referrals WHERE referrer_id = ${referrerId}`)[0] as Row;
      return { invited: Number(row.invited), paid: Number(row.paid), waiting: Number(row.waiting) };
    },
    async topReferrers(limit = 10): Promise<Array<{ telegramId: number; name: string; username: string | null; invited: number; paid: number }>> {
      return (await q`SELECT r.referrer_id, u.first_name, u.username, count(*) AS invited, count(r.qualified_at) AS paid FROM referrals r JOIN telegram_users u ON u.telegram_id = r.referrer_id
        GROUP BY r.referrer_id, u.first_name, u.username ORDER BY paid DESC, invited DESC LIMIT ${limit}`)
        .map((row) => ({ telegramId: Number(row.referrer_id), name: String(row.first_name ?? ""), username: row.username ?? null, invited: Number(row.invited), paid: Number(row.paid) }));
    },

    // ── Tickets ─────────────────────────────────────────────────────────────
    /** Adds a buyer's message to their open ticket, or opens a new one. */
    async buyerMessage(telegramId: number, body: string): Promise<{ readonly id: string; readonly created: boolean }> {
      return transaction(async (t) => {
        // Serialises one buyer's messages, so two at once cannot open two tickets.
        await t`SELECT 1 FROM telegram_users WHERE telegram_id = ${telegramId} FOR UPDATE`;
        const open = (await t`UPDATE support_tickets SET status = 'OPEN', updated_at = now() WHERE id = (SELECT id FROM support_tickets WHERE telegram_id = ${telegramId} AND status <> 'CLOSED' ORDER BY updated_at DESC LIMIT 1) RETURNING id`)[0];
        const id = open === undefined ? randomId("T") : String(open.id);
        if (open === undefined) await t`INSERT INTO support_tickets (id, telegram_id, subject) VALUES (${id}, ${telegramId}, ${body.replace(/\s+/g, " ").slice(0, 60)})`;
        await t`INSERT INTO support_ticket_messages (ticket_id, from_admin, author_id, body) VALUES (${id}, false, ${telegramId}, ${body})`;
        return { id, created: open === undefined };
      });
    },
    /** Adds an admin's answer. Returns the buyer, or null when the ticket is missing or closed. */
    async adminMessage(ticketId: string, adminId: number, body: string): Promise<number | null> {
      return transaction(async (t) => {
        const row = (await t`UPDATE support_tickets SET status = 'ANSWERED', updated_at = now() WHERE id = ${ticketId} AND status <> 'CLOSED' RETURNING telegram_id`)[0];
        if (row === undefined) return null;
        await t`INSERT INTO support_ticket_messages (ticket_id, from_admin, author_id, body) VALUES (${ticketId}, true, ${adminId}, ${body})`;
        return Number(row.telegram_id);
      });
    },
    async closeTicket(ticketId: string, telegramId: number | null = null): Promise<number | null> {
      const row = (await q`UPDATE support_tickets SET status = 'CLOSED', updated_at = now() WHERE id = ${ticketId} AND status <> 'CLOSED' AND (${telegramId}::bigint IS NULL OR telegram_id = ${telegramId}::bigint) RETURNING telegram_id`)[0];
      return row === undefined ? null : Number(row.telegram_id);
    },
    async getTicket(ticketId: string): Promise<{ readonly ticket: Ticket; readonly messages: readonly TicketMessage[] } | null> {
      const row = (await q`SELECT s.*, u.first_name, u.username FROM support_tickets s JOIN telegram_users u ON u.telegram_id = s.telegram_id WHERE s.id = ${ticketId}`)[0];
      if (row === undefined) return null;
      const messages = await q`SELECT * FROM (SELECT * FROM support_ticket_messages WHERE ticket_id = ${ticketId} ORDER BY id DESC LIMIT 200) m ORDER BY id`;
      return { ticket: toTicket(row), messages: messages.map((message) => ({ fromAdmin: message.from_admin === true, body: String(message.body), createdAt: iso(message.created_at) })) };
    },
    /** Tickets that need an admin first, then the rest, newest activity first. */
    async listTickets(filter: { readonly telegramId?: number; readonly closed?: boolean; readonly limit?: number } = {}): Promise<Ticket[]> {
      const telegramId = filter.telegramId ?? null;
      return (await q`SELECT s.*, u.first_name, u.username FROM support_tickets s JOIN telegram_users u ON u.telegram_id = s.telegram_id
        WHERE (${telegramId}::bigint IS NULL OR s.telegram_id = ${telegramId}::bigint) AND (${filter.closed === true} OR s.status <> 'CLOSED')
        ORDER BY CASE s.status WHEN 'OPEN' THEN 0 WHEN 'ANSWERED' THEN 1 ELSE 2 END, s.updated_at DESC LIMIT ${filter.limit ?? 100}`).map(toTicket);
    },
    async waitingTickets(): Promise<number> {
      return Number((await q`SELECT count(*) AS n FROM support_tickets WHERE status = 'OPEN'`)[0]?.n ?? 0);
    },

    // ── Compensation ────────────────────────────────────────────────────────
    /** How many running paid keys, and how many buyers, a compensation would reach. */
    async compensationAudience(): Promise<{ readonly keys: number; readonly buyers: number; readonly tokenKeys: number }> {
      const row = (await q`SELECT count(*) AS keys, count(DISTINCT k.telegram_id) AS buyers, count(*) FILTER (WHERE a.token_quota IS NOT NULL) AS token_keys FROM store_keys k JOIN api_keys a ON a.id = k.api_key_id
        WHERE k.expired_at IS NULL AND k.deleted_at IS NULL AND NOT k.is_trial AND k.expires_at > now()`)[0] as Row;
      return { keys: Number(row.keys), buyers: Number(row.buyers), tokenKeys: Number(row.token_keys) };
    },
    /** Extends every running paid key once per compensation id. Returns null for a repeat. */
    async compensate(input: { readonly id: string; readonly days: number; readonly tokens: number; readonly message: string; readonly actor: string }): Promise<ReadonlyArray<{ readonly apiKeyId: string; readonly telegramId: number; readonly isToken: boolean }> | null> {
      return transaction(async (t) => {
        const claimed = await t`INSERT INTO compensations (id, days, tokens, message, actor) VALUES (${input.id}, ${input.days}, ${input.tokens}, ${input.message}, ${input.actor}) ON CONFLICT (id) DO NOTHING RETURNING id`;
        if (claimed.length === 0) return null;
        // Without days only per-token keys gain anything, so only they count and are told.
        const rows = await t`UPDATE store_keys k SET expires_at = k.expires_at + make_interval(days => ${input.days}::int), warned_at = CASE WHEN ${input.days}::int > 0 THEN NULL ELSE k.warned_at END
          FROM api_keys a WHERE a.id = k.api_key_id AND k.expired_at IS NULL AND k.deleted_at IS NULL AND NOT k.is_trial AND k.expires_at > now() AND (${input.days}::int > 0 OR a.token_quota IS NOT NULL)
          RETURNING k.api_key_id, k.telegram_id, (a.token_quota IS NOT NULL) AS is_token`;
        if (input.tokens > 0) {
          await t`WITH topped AS (
              UPDATE api_keys a SET token_quota = a.token_quota + ${input.tokens}, token_notice = 0 FROM store_keys k
              WHERE k.api_key_id = a.id AND a.token_quota IS NOT NULL AND k.expired_at IS NULL AND k.deleted_at IS NULL AND NOT k.is_trial AND k.expires_at > now()
              RETURNING a.id, a.token_quota)
            INSERT INTO key_token_events (api_key_id, delta, quota_after, reason, actor) SELECT id, ${input.tokens}, token_quota, 'compensation', ${input.actor} FROM topped`;
        }
        await t`UPDATE compensations SET keys = ${rows.length} WHERE id = ${input.id}`;
        return rows.map((row) => ({ apiKeyId: String(row.api_key_id), telegramId: Number(row.telegram_id), isToken: row.is_token === true }));
      });
    },
    async recentCompensations(): Promise<Array<{ id: string; days: number; tokens: number; message: string; actor: string; keys: number; createdAt: string }>> {
      return (await q`SELECT * FROM compensations ORDER BY created_at DESC LIMIT 10`).map((row) => ({ id: String(row.id), days: Number(row.days), tokens: Number(row.tokens), message: String(row.message), actor: String(row.actor), keys: Number(row.keys), createdAt: iso(row.created_at) }));
    },

    // ── Reporting ───────────────────────────────────────────────────────────
    /**
     * Counts how far users who first opened the bot in the window got. Orders, payments and
     * trials come from their own tables; a later step implies the earlier ones.
     */
    async funnel(days: number | null, excludeIds: readonly number[]): Promise<FunnelCounts> {
      const row = (await q`SELECT count(*) AS users, count(*) FILTER (WHERE j OR v OR t OR o) AS joined, count(*) FILTER (WHERE v OR o) AS viewed,
          count(*) FILTER (WHERE t) AS trial, count(*) FILTER (WHERE o) AS ordered, count(*) FILTER (WHERE p) AS paid, count(*) FILTER (WHERE t AND p) AS trial_paid
        FROM (SELECT
            EXISTS (SELECT 1 FROM funnel_events f WHERE f.telegram_id = u.telegram_id AND f.step = 'JOINED') AS j,
            EXISTS (SELECT 1 FROM funnel_events f WHERE f.telegram_id = u.telegram_id AND f.step = 'VIEW_PACKAGES') AS v,
            EXISTS (SELECT 1 FROM trial_claims c WHERE c.telegram_id = u.telegram_id AND c.activated_at IS NOT NULL) AS t,
            EXISTS (SELECT 1 FROM store_orders s WHERE s.telegram_id = u.telegram_id AND s.amount_idr > 0) AS o,
            EXISTS (SELECT 1 FROM store_orders s WHERE s.telegram_id = u.telegram_id AND s.amount_idr > 0 AND s.status = 'paid') AS p
          FROM telegram_users u
          WHERE (${days}::int IS NULL OR u.created_at > now() - make_interval(days => ${days}::int)) AND NOT (u.telegram_id = ANY(string_to_array(${excludeIds.join(",")}, ',')::bigint[]))) steps`)[0] as Row;
      return { users: Number(row.users), joined: Number(row.joined), viewed: Number(row.viewed), trial: Number(row.trial), ordered: Number(row.ordered), paid: Number(row.paid), trialPaid: Number(row.trial_paid) };
    },
    async revenueByPackage(days: number): Promise<Array<{ name: string; orders: number; revenue: number }>> {
      return (await q`SELECT package_name, count(*) AS orders, COALESCE(sum(amount_idr), 0) AS revenue FROM store_orders WHERE status = 'paid' AND paid_at > now() - make_interval(days => ${days}) GROUP BY package_name`)
        .map((row) => ({ name: String(row.package_name), orders: Number(row.orders), revenue: Number(row.revenue) }));
    },
    /** Package of every sold key, deleted and expired ones included; trials are named as such. */
    async packageOfKeys(): Promise<Map<string, { readonly name: string; readonly trial: boolean }>> {
      return new Map((await q`SELECT api_key_id, package_name, is_trial FROM store_keys`).map((row) => [String(row.api_key_id), { name: String(row.package_name), trial: row.is_trial === true }]));
    },
    async listOrders(filter: { readonly status: string | null; readonly search: string; readonly limit: number }): Promise<{ readonly items: readonly OrderListItem[]; readonly counts: Readonly<Record<string, number>> }> {
      const term = filter.search.trim().replace(/^@/, "").toLowerCase();
      const [rows, counts] = await Promise.all([
        q`SELECT o.*, u.first_name, u.username FROM store_orders o JOIN telegram_users u ON u.telegram_id = o.telegram_id
          WHERE (${filter.status}::text IS NULL OR o.status = ${filter.status}::text)
            AND (${term} = '' OR lower(o.id) = ${term} OR o.telegram_id::text = ${term} OR position(${term} in lower(COALESCE(u.username, ''))) > 0 OR position(${term} in lower(u.first_name)) > 0)
          ORDER BY CASE WHEN o.status IN ('awaiting_review', 'fulfilling') THEN 0 ELSE 1 END, o.created_at DESC LIMIT ${filter.limit}`,
        q`SELECT status, count(*) AS n FROM store_orders GROUP BY status`,
      ]);
      return {
        items: rows.map((row) => ({
          id: String(row.id),
          telegramId: Number(row.telegram_id),
          name: String(row.first_name ?? ""),
          username: row.username ?? null,
          packageName: String(row.package_name),
          amountIdr: Number(row.amount_idr),
          discountIdr: Number(row.discount_idr),
          promoCode: row.promo_code ?? null,
          renewal: row.renew_api_key_id !== null,
          automatic: row.gateway_tx_id !== null,
          hasProof: row.proof_file_id !== null && row.proof_file_id !== "free-promo",
          status: row.status as StoreOrder["status"],
          createdAt: iso(row.created_at),
          paidAt: row.paid_at === null ? null : iso(row.paid_at),
        })),
        counts: Object.fromEntries(counts.map((row) => [String(row.status), Number(row.n)])),
      };
    },
  };
  return repo;
}
