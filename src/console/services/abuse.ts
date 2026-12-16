// Abuse control service — the one entry point the Telegram bot and the web console both use,
// so every ban, unban, budget and policy change is the same operation on the same rows.
import type { AbuseRepository, SuspendedKey, SuspensionEvent, TokenEvent, TokenKeyRow, UnbanResult, UsageRow } from "../../persistence/repositories/abuse.js";
import type { AbuseMonitor } from "../../runtime/abuse/monitor.js";
import { jakartaDay, type AbusePolicy } from "../../runtime/abuse/policy.js";

/** Who performed a manual action. */
export type AbuseActor = { readonly kind: "admin"; readonly id: string } | { readonly kind: "self"; readonly telegramId: number };

/** Notification for bot/console listeners after a manual change. */
export type AbuseNotice =
  | { readonly type: "unbanned"; readonly apiKeyId: string; readonly actor: AbuseActor; readonly selfUnbansUsed: number }
  | { readonly type: "suspended_manual"; readonly apiKeyId: string; readonly adminId: string; readonly detail: string }
  | { readonly type: "tokens_added"; readonly apiKeyId: string; readonly adminId: string; readonly delta: number; readonly quota: number; readonly used: number };

/** Largest single token adjustment, a guard against typos (100 billion). */
const MAX_TOKEN_DELTA = 100_000_000_000;

/** Everything the abuse pages show. */
export interface AbuseOverview {
  readonly policy: AbusePolicy;
  readonly today: string;
  readonly suspended: readonly SuspendedKey[];
  readonly events: readonly SuspensionEvent[];
  readonly abnormal: readonly UsageRow[];
  readonly topUsage: readonly UsageRow[];
}

/** Editable policy fields and their `store_settings` keys. */
export const POLICY_SETTING_KEYS = {
  autoSuspend: "abuse_auto_suspend",
  cachedWeight: "abuse_cached_weight",
  warnAt: "abuse_warn_at",
  hammerRejects: "abuse_hammer_rejects",
  sharingRejects: "abuse_sharing_rejects",
  windowMinutes: "abuse_window_minutes",
  selfUnbanMax: "abuse_self_unban_max",
} as const;

/** Policy patch accepted from the bot or console. */
export type AbusePolicyPatch = Partial<Record<keyof typeof POLICY_SETTING_KEYS, number | boolean>>;

const LIMITS: Readonly<Record<keyof typeof POLICY_SETTING_KEYS, readonly [number, number]>> = {
  autoSuspend: [0, 1],
  cachedWeight: [0, 1],
  warnAt: [0.1, 1],
  hammerRejects: [10, 100_000],
  sharingRejects: [3, 100_000],
  windowMinutes: [1, 1_440],
  selfUnbanMax: [0, 100],
};

/**
 * Creates the abuse control service.
 *
 * @param input Repository, monitor, settings writer and notice listener.
 * @returns Service functions.
 */
export function createAbuseService(input: {
  readonly repo: AbuseRepository;
  readonly monitor: AbuseMonitor;
  readonly setSetting: (key: string, value: string | null) => Promise<void>;
  readonly onNotice?: (notice: AbuseNotice) => void;
  readonly now?: () => number;
}) {
  const now = input.now ?? Date.now;
  const today = (): string => jakartaDay(now());

  return {
    /** @returns Policy, suspended keys, recent events, abnormal and top usage. */
    async overview(): Promise<AbuseOverview> {
      const day = today();
      const [suspended, events, abnormal, topUsage] = await Promise.all([
        input.repo.listSuspended(50),
        input.repo.listEvents(50),
        input.repo.usageToday(day, { limit: 30, minRatio: input.monitor.currentPolicy().warnAt }),
        input.repo.usageToday(day, { limit: 30 }),
      ]);
      return { policy: input.monitor.currentPolicy(), today: day, suspended, events, abnormal, topUsage };
    },

    /** @returns Suspended keys, newest first. */
    async suspended(limit = 50): Promise<SuspendedKey[]> {
      return input.repo.listSuspended(limit);
    },

    /** @returns Keys at or above the warning share of their budget, or with many rejections. */
    async abnormal(limit = 30): Promise<UsageRow[]> {
      return input.repo.usageToday(today(), { limit, minRatio: input.monitor.currentPolicy().warnAt });
    },

    /** @returns Keys ranked by today's weighted usage. */
    async topUsage(limit = 30): Promise<UsageRow[]> {
      return input.repo.usageToday(today(), { limit });
    },

    /** @returns Recent suspensions and unbans. */
    async events(limit = 50): Promise<SuspensionEvent[]> {
      return input.repo.listEvents(limit);
    },

    /**
     * Suspends a key by hand.
     *
     * @param apiKeyId Key id.
     * @param adminId Admin identifier (Telegram id or `console`).
     * @param detail Reason shown to the buyer.
     * @returns True when the key was suspended by this call.
     */
    async suspend(apiKeyId: string, adminId: string, detail: string): Promise<boolean> {
      const text = detail.trim().slice(0, 300) || "Ditangguhkan oleh admin";
      const applied = await input.repo.suspend(apiKeyId, { reason: "admin", detail: text, actor: `admin:${adminId}` });
      input.monitor.invalidate(apiKeyId);
      if (applied) input.onNotice?.({ type: "suspended_manual", apiKeyId, adminId, detail: text });
      return applied;
    },

    /**
     * Lifts a suspension. Admins have no limit; a buyer may do it `selfUnbanMax` times.
     *
     * @param apiKeyId Key id.
     * @param actor Who unbans.
     * @returns The outcome.
     */
    async unban(apiKeyId: string, actor: AbuseActor): Promise<UnbanResult> {
      const day = today();
      const result = actor.kind === "admin"
        ? await input.repo.unban(apiKeyId, { actor: "admin", adminId: actor.id, today: day })
        : await input.repo.unban(apiKeyId, { actor: "self", telegramId: actor.telegramId, selfMax: input.monitor.currentPolicy().selfUnbanMax, today: day });
      if (result.ok) {
        input.monitor.invalidate(apiKeyId);
        input.onNotice?.({ type: "unbanned", apiKeyId, actor, selfUnbansUsed: result.selfUnbansUsed });
      }
      return result;
    },

    /**
     * Sets one key's daily fair-use budget.
     *
     * @param apiKeyId Key id.
     * @param tokens Weighted tokens per day, or null for none.
     */
    async setKeyBudget(apiKeyId: string, tokens: number | null): Promise<void> {
      if (tokens !== null && (!Number.isFinite(tokens) || tokens <= 0)) throw new Error("budget must be a positive number or null");
      await input.repo.setKeyBudget(apiKeyId, tokens === null ? null : Math.floor(tokens));
      input.monitor.invalidate(apiKeyId);
    },

    /**
     * Resets a key's self-unban counter (on renewal or by an admin).
     *
     * @param apiKeyId Key id.
     */
    async resetSelfUnbans(apiKeyId: string): Promise<void> {
      await input.repo.resetSelfUnbans(apiKeyId);
    },

    /** @returns The policy in force. */
    policy(): AbusePolicy {
      return input.monitor.currentPolicy();
    },

    /**
     * Updates policy values. Out-of-range numbers are clamped, as the parser would.
     *
     * @param patch Fields to change.
     */
    async updatePolicy(patch: AbusePolicyPatch): Promise<void> {
      for (const [field, raw] of Object.entries(patch) as Array<[keyof typeof POLICY_SETTING_KEYS, number | boolean | undefined]>) {
        if (raw === undefined || !(field in POLICY_SETTING_KEYS)) continue;
        const key = POLICY_SETTING_KEYS[field];
        if (field === "autoSuspend") {
          await input.setSetting(key, raw === true || raw === 1 ? "on" : "off");
          continue;
        }
        const value = Number(raw);
        if (!Number.isFinite(value)) throw new Error(`${field} must be a number`);
        const [min, max] = LIMITS[field];
        await input.setSetting(key, String(Math.min(max, Math.max(min, value))));
      }
      await input.monitor.reloadPolicy();
    },

    /**
     * The key's owner and label, for messages.
     *
     * @param apiKeyId Key id.
     * @returns Owner Telegram id and key label, or null.
     */
    async describe(apiKeyId: string): Promise<{ readonly ownerTelegramId: number | null; readonly keyPrefix: string; readonly selfUnbanCount: number; readonly selfUnbanMax: number; readonly reason: string | null; readonly suspended: boolean } | null> {
      const [owner, label] = await Promise.all([input.repo.ownerOf(apiKeyId), input.repo.keyLabel(apiKeyId)]);
      if (label === null) return null;
      return { ownerTelegramId: owner, ...label, selfUnbanMax: input.monitor.currentPolicy().selfUnbanMax };
    },

    /**
     * Drops cached state so the next request reads the key again (after a purchase or renewal).
     *
     * @param apiKeyId Key id.
     */
    invalidate(apiKeyId: string): void {
      input.monitor.invalidate(apiKeyId);
    },

    /** @returns Token-metered keys (lowest balance first) and recent balance changes. */
    async tokens(): Promise<{ readonly keys: readonly TokenKeyRow[]; readonly events: readonly TokenEvent[] }> {
      const [keys, events] = await Promise.all([input.repo.listTokenKeys(200), input.repo.listTokenEvents(50)]);
      // Live use includes counts not yet flushed.
      return { keys: keys.map((row) => ({ ...row, tokenUsed: input.monitor.tokenBalance(row.apiKeyId)?.used ?? row.tokenUsed })), events };
    },

    /**
     * Adds tokens to a key (negative removes). A key that was unlimited becomes token-metered.
     *
     * @param apiKeyId Key id.
     * @param delta Tokens to add.
     * @param adminId Admin identifier (Telegram id or `console`).
     * @returns New quota and use, or null when the key does not exist.
     */
    async addTokens(apiKeyId: string, delta: number, adminId: string): Promise<{ readonly quota: number; readonly used: number } | null> {
      if (!Number.isSafeInteger(delta) || delta === 0 || Math.abs(delta) > MAX_TOKEN_DELTA) throw new Error("tokens must be a whole number, not zero, at most 100 billion");
      const result = await input.repo.addTokens(apiKeyId, delta, { reason: "admin", actor: `admin:${adminId}` });
      input.monitor.invalidate(apiKeyId);
      if (result !== null) input.onNotice?.({ type: "tokens_added", apiKeyId, adminId, delta, ...result });
      return result;
    },

    /**
     * Turns a token key into an unlimited one.
     *
     * @param apiKeyId Key id.
     * @param adminId Admin identifier.
     */
    async makeUnlimited(apiKeyId: string, adminId: string): Promise<void> {
      await input.repo.makeUnlimited(apiKeyId, `admin:${adminId}`);
      input.monitor.invalidate(apiKeyId);
    },

    /**
     * Live token balance for a key.
     *
     * @param apiKeyId Key id.
     * @returns Quota and use, or null when not token-metered or not loaded yet.
     */
    tokenBalance(apiKeyId: string): { readonly quota: number; readonly used: number } | null {
      return input.monitor.tokenBalance(apiKeyId);
    },

    /**
     * Today's weighted usage for a key (live, including unflushed counts when loaded).
     *
     * @param apiKeyId Key id.
     * @returns Weighted tokens or null.
     */
    liveUsage(apiKeyId: string): number | null {
      return input.monitor.usedToday(apiKeyId);
    },
  };
}

/** The abuse service's shape. */
export type AbuseService = ReturnType<typeof createAbuseService>;
