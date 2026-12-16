// Abuse monitor — runs inside API-key admission. Decisions are synchronous and in-memory;
// durable state is loaded lazily and written back in batches so the hot path never waits on SQL.
import type { AbuseRepository, UsageDelta } from "../../persistence/repositories/abuse.js";
import {
  DEFAULT_ABUSE_POLICY,
  RejectWindow,
  crossedWarning,
  decideQuota,
  decideRejectAbuse,
  jakartaDay,
  parseAbusePolicy,
  weightedTokens,
  type AbusePolicy,
  type MeteredUsage,
  type RejectKind,
  type SuspendReason,
} from "./policy.js";

/** Something the bot and console should hear about. */
export type AbuseEvent =
  | { readonly type: "suspended"; readonly apiKeyId: string; readonly reason: SuspendReason; readonly detail: string }
  | { readonly type: "warned"; readonly apiKeyId: string; readonly used: number; readonly budget: number };

/** Admission verdict from the monitor. */
export type AbuseVerdict =
  | { readonly action: "allow" }
  | { readonly action: "suspended" }
  | { readonly action: "throttle"; readonly retryAfterMs: number };

interface KeyState {
  day: string;
  base: number;
  budget: number | null;
  suspended: boolean;
  graceDay: string | null;
  loaded: boolean;
  loading: boolean;
  loadedAt: number;
  readonly rejects: RejectWindow;
  lastSeen: number;
}

interface PendingDelta {
  weighted: number;
  input: number;
  output: number;
  cached: number;
  requests: number;
  rejected: number;
}

const FLUSH_INTERVAL_MS = 5_000;
const POLICY_TTL_MS = 30_000;
const STATE_IDLE_MS = 6 * 60 * 60_000;
const MAX_STATES = 50_000;

/** Monitor options. */
export interface AbuseMonitorOptions {
  readonly repo: AbuseRepository;
  readonly now?: () => number;
  readonly onEvent?: (event: AbuseEvent) => void;
  /** Drops the key from the 30 s auth cache so a suspension or unban applies at once. */
  readonly onKeyChanged?: (apiKeyId: string) => void;
}

/** Tracks fair-use and abuse per key; one instance per process. */
export class AbuseMonitor {
  private readonly states = new Map<string, KeyState>();
  /** Unflushed counts, keyed by `day|apiKeyId` so a midnight crossing never moves usage to the next day. */
  private readonly pending = new Map<string, PendingDelta>();
  /** Counts being written right now, still part of today's total until the write lands. */
  private readonly inflight = new Map<string, number>();
  private policy: AbusePolicy = DEFAULT_ABUSE_POLICY;
  private policyLoadedAt = 0;
  private policyLoading = false;
  private flushing: Promise<void> | null = null;
  private timer: ReturnType<typeof setInterval> | null = null;
  private readonly now: () => number;
  /** Event-loop sequence: orders load completions against flush starts without clock ties. */
  private seq = 0;

  public constructor(private readonly options: AbuseMonitorOptions) {
    this.now = options.now ?? Date.now;
  }

  /** Starts the periodic flush. */
  public start(): void {
    if (this.timer !== null) return;
    this.timer = setInterval(() => void this.flush(), FLUSH_INTERVAL_MS);
    this.timer.unref?.();
    void this.refreshPolicy();
  }

  /** Stops the timer and writes what is left. */
  public async stop(): Promise<void> {
    if (this.timer !== null) clearInterval(this.timer);
    this.timer = null;
    await this.flush();
  }

  /** @returns The policy currently in force. */
  public currentPolicy(): AbusePolicy {
    return this.policy;
  }

  /**
   * Admission check before a request runs.
   *
   * @param apiKeyId Key id.
   * @returns Whether the request may run.
   */
  public check(apiKeyId: string): AbuseVerdict {
    const now = this.now();
    this.maybeRefreshPolicy(now);
    const state = this.stateFor(apiKeyId, now);
    if (state.suspended) return { action: "suspended" };
    if (!state.loaded) return { action: "allow" };
    const today = jakartaDay(now);
    const decision = decideQuota({ budget: state.budget, used: this.used(apiKeyId, state), today, graceDay: state.graceDay, autoSuspend: this.policy.autoSuspend, now });
    if (decision.action === "allow") return decision;
    if (decision.action === "throttle") return decision;
    this.suspend(apiKeyId, state, "fair_use", `${this.used(apiKeyId, state)} / ${state.budget ?? 0} token (bobot) hari ini`);
    return { action: "suspended" };
  }

  /**
   * Records an admission rejection (RPM, concurrency or IP limit).
   *
   * @param apiKeyId Key id.
   * @param kind Rejection kind.
   */
  public recordReject(apiKeyId: string, kind: RejectKind): void {
    const now = this.now();
    const state = this.stateFor(apiKeyId, now);
    state.rejects.add(kind, now, this.policy.windowMs);
    this.addPending(state.day, apiKeyId, { weighted: 0, input: 0, output: 0, cached: 0, requests: 0, rejected: 1 });
    if (state.suspended || !state.loaded) return;
    const today = jakartaDay(now);
    if (state.graceDay === today) return;
    const reason = decideRejectAbuse(state.rejects, this.policy, now);
    if (reason === null) return;
    const kinds: readonly RejectKind[] = reason === "key_sharing" ? ["ip_limit"] : ["rpm", "concurrency"];
    const count = state.rejects.count(kinds, now, this.policy.windowMs);
    const minutes = Math.round(this.policy.windowMs / 60_000);
    const detail = reason === "key_sharing"
      ? `${count}x ditolak karena batas IP dalam ${minutes} menit (key dipakai di banyak IP)`
      : `${count}x ditolak karena batas RPM/paralel dalam ${minutes} menit`;
    this.suspend(apiKeyId, state, reason, detail);
  }

  /**
   * Records a finished request. Only measured usage counts: a request that failed
   * upstream or never got a usage report is not charged.
   *
   * @param apiKeyId Key id.
   * @param usage Measured usage, or null when the request was not measured.
   */
  public recordUsage(apiKeyId: string, usage: MeteredUsage | null): void {
    if (usage === null) return;
    const now = this.now();
    const state = this.stateFor(apiKeyId, now);
    const weighted = weightedTokens(usage, this.policy.cachedWeight);
    const before = this.used(apiKeyId, state);
    this.addPending(state.day, apiKeyId, {
      weighted,
      input: Math.max(0, Math.floor(usage.inputTokens)),
      output: Math.max(0, Math.floor(usage.outputTokens)),
      cached: Math.max(0, Math.floor(usage.cachedTokens)),
      requests: 1,
      rejected: 0,
    });
    if (!state.loaded || state.budget === null) return;
    const after = before + weighted;
    if (crossedWarning(before, after, state.budget, this.policy.warnAt)) {
      const budget = state.budget;
      const today = jakartaDay(now);
      void this.options.repo.claimWarning(apiKeyId, today)
        .then((first) => { if (first) this.options.onEvent?.({ type: "warned", apiKeyId, used: after, budget }); })
        .catch(() => undefined);
    }
  }

  /**
   * Forgets cached state for a key so the next request reloads it (after ban, unban or
   * budget changes from the bot or console).
   *
   * @param apiKeyId Key id.
   */
  public invalidate(apiKeyId: string): void {
    this.states.delete(apiKeyId);
    this.options.onKeyChanged?.(apiKeyId);
  }

  /** Reloads the policy now, so the next screen shows the saved values. */
  public async reloadPolicy(): Promise<void> {
    await this.refreshPolicy();
  }

  /**
   * Today's weighted usage for a key, including what has not been flushed yet.
   *
   * @param apiKeyId Key id.
   * @returns Weighted tokens, or null when the key has not been loaded.
   */
  public usedToday(apiKeyId: string): number | null {
    const state = this.states.get(apiKeyId);
    if (state === undefined || !state.loaded) return null;
    return this.used(apiKeyId, state);
  }

  /** Writes pending usage to Postgres. Safe to call concurrently. */
  public async flush(): Promise<void> {
    if (this.flushing !== null) return this.flushing;
    if (this.pending.size === 0) return;
    const startedAt = ++this.seq;
    const batch: UsageDelta[] = [];
    for (const [slot, delta] of this.pending) {
      const cut = slot.indexOf("|");
      const day = slot.slice(0, cut);
      const apiKeyId = slot.slice(cut + 1);
      batch.push({ apiKeyId, day, ...delta });
      this.inflight.set(slot, (this.inflight.get(slot) ?? 0) + delta.weighted);
    }
    this.pending.clear();
    const settleInflight = (): void => {
      for (const delta of batch) {
        const slot = `${delta.day}|${delta.apiKeyId}`;
        const left = (this.inflight.get(slot) ?? 0) - delta.weighted;
        if (left <= 0) this.inflight.delete(slot);
        else this.inflight.set(slot, left);
      }
    };
    this.flushing = (async () => {
      try {
        await this.options.repo.addUsage(batch);
        settleInflight();
        for (const delta of batch) {
          const state = this.states.get(delta.apiKeyId);
          if (state === undefined || !state.loaded || state.day !== delta.day) continue;
          // A base read before this write lacks these counts; one read during it may already
          // hold them, so that state reloads instead of guessing.
          if (state.loadedAt < startedAt) state.base += delta.weighted;
          else {
            state.loaded = false;
            if (!state.loading) this.load(delta.apiKeyId, state, state.day);
          }
        }
      } catch (error) {
        settleInflight();
        // Put the counts back; they are retried on the next tick.
        for (const delta of batch) this.addPending(delta.day, delta.apiKeyId, delta);
        console.warn(`[abuse] usage flush failed: ${String(error)}`);
      } finally {
        this.flushing = null;
      }
    })();
    return this.flushing;
  }

  private used(apiKeyId: string, state: KeyState): number {
    const slot = `${state.day}|${apiKeyId}`;
    return state.base + (this.pending.get(slot)?.weighted ?? 0) + (this.inflight.get(slot) ?? 0);
  }

  private addPending(day: string, apiKeyId: string, delta: PendingDelta): void {
    const slot = `${day}|${apiKeyId}`;
    const current = this.pending.get(slot);
    if (current === undefined) {
      this.pending.set(slot, { weighted: delta.weighted, input: delta.input, output: delta.output, cached: delta.cached, requests: delta.requests, rejected: delta.rejected });
      return;
    }
    current.weighted += delta.weighted;
    current.input += delta.input;
    current.output += delta.output;
    current.cached += delta.cached;
    current.requests += delta.requests;
    current.rejected += delta.rejected;
  }

  private stateFor(apiKeyId: string, now: number): KeyState {
    const today = jakartaDay(now);
    let state = this.states.get(apiKeyId);
    if (state !== undefined && state.day !== today) {
      // New Jakarta day. Pending counts keep their own day, so this only resets the base.
      state.day = today;
      state.base = 0;
      state.loaded = false;
    }
    if (state === undefined) {
      if (this.states.size >= MAX_STATES) this.evict(now);
      state = { day: today, base: 0, budget: null, suspended: false, graceDay: null, loaded: false, loading: false, loadedAt: 0, rejects: new RejectWindow(), lastSeen: now };
      this.states.set(apiKeyId, state);
    }
    state.lastSeen = now;
    if (!state.loaded && !state.loading) this.load(apiKeyId, state, today);
    return state;
  }

  private load(apiKeyId: string, state: KeyState, today: string): void {
    state.loading = true;
    void this.options.repo.loadKeyState(apiKeyId, today)
      .then((loaded) => {
        if (this.states.get(apiKeyId) !== state || state.day !== today) return;
        if (loaded !== null) {
          state.base = loaded.usedToday;
          state.budget = loaded.budget;
          state.suspended = state.suspended || loaded.suspended;
          state.graceDay = loaded.graceDay;
        }
        state.loaded = true;
        // A read that completed before a flush began cannot contain that flush.
        state.loadedAt = ++this.seq;
      })
      .catch((error: unknown) => console.warn(`[abuse] state load failed for ${apiKeyId}: ${String(error)}`))
      .finally(() => { state.loading = false; });
  }

  private suspend(apiKeyId: string, state: KeyState, reason: SuspendReason, detail: string): void {
    if (state.suspended) return;
    // Refuse at once in this process; the database write follows.
    state.suspended = true;
    void this.options.repo.suspend(apiKeyId, { reason, detail, actor: "auto" })
      .then((applied) => {
        this.options.onKeyChanged?.(apiKeyId);
        if (applied) {
          console.warn(`[abuse] key ${apiKeyId} suspended: ${reason} (${detail})`);
          this.options.onEvent?.({ type: "suspended", apiKeyId, reason, detail });
        }
      })
      .catch((error: unknown) => {
        // Without a durable record the key must not stay blocked by memory alone.
        state.suspended = false;
        console.warn(`[abuse] suspend failed for ${apiKeyId}: ${String(error)}`);
      });
  }

  private maybeRefreshPolicy(now: number): void {
    if (now - this.policyLoadedAt < POLICY_TTL_MS || this.policyLoading) return;
    void this.refreshPolicy();
  }

  private async refreshPolicy(): Promise<void> {
    this.policyLoading = true;
    try {
      this.policy = parseAbusePolicy(await this.options.repo.settings("abuse_"));
      this.policyLoadedAt = this.now();
    } catch (error) {
      console.warn(`[abuse] policy load failed: ${String(error)}`);
      this.policyLoadedAt = this.now();
    } finally {
      this.policyLoading = false;
    }
  }

  private evict(now: number): void {
    for (const [apiKeyId, state] of this.states) {
      if (now - state.lastSeen > STATE_IDLE_MS && !this.pending.has(`${state.day}|${apiKeyId}`)) this.states.delete(apiKeyId);
    }
  }
}
