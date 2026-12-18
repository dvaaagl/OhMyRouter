// Key admission — process-local API-key admission guard
// Extracted from admission.ts verbatim
import type { ApiKeyPublic } from "../persistence/types.js";
import { keyIpTracker } from "./key-ips.js";
import { runtimeMemoryLimits } from "./limits.js";
import type { AbuseVerdict } from "./abuse/monitor.js";
import type { MeteredUsage, RejectKind } from "./abuse/policy.js";

// ── Admission — process-local API-key admission guard ──

export interface ApiKeyRepository {
  consumeOneTimeTokens(id: string, tokens: number): void | Promise<void>;
}

export interface AdmissionUsage {
  readonly inputTokens: number;
  readonly outputTokens: number;
  /** Cache-read tokens inside `inputTokens`, when the provider reported them. */
  readonly cachedTokens?: number;
  /**
   * False when the numbers are only the pre-request estimate. Fair-use metering skips
   * unmeasured usage unless `chargeEstimate` says the client caused the loss.
   */
  readonly measured?: boolean;
  /** Charge the estimate to fair use even though it is unmeasured (client aborted). */
  readonly chargeEstimate?: boolean;
}

/** Fair-use and abuse hooks, implemented by `AbuseMonitor`. */
export interface AdmissionAbuseHooks {
  check(apiKeyId: string): AbuseVerdict;
  recordReject(apiKeyId: string, kind: RejectKind): void;
  recordUsage(apiKeyId: string, usage: MeteredUsage | null): void;
  /** Records the client address and program; true when the key is now suspended for shared use. */
  observe?(apiKeyId: string, ip: string | null, userAgent?: string | null): boolean;
}

export interface AdmissionLease {
  commit(usage: AdmissionUsage | null): void;
  release(): void;
}

export interface ApiKeyAdmissionErrorShape {
  readonly statusCode: 429 | 403;
  readonly kind: "quota_exceeded" | "concurrency_exceeded" | "key_suspended";
  readonly retryable: false;
  readonly routeScope: null;
  readonly safeMessage: string;
  readonly retryAt: null;
}

const DAY_MS = 24 * 60 * 60 * 1_000;

/**
 * Longest wait for a free slot. The response must still start before Cloudflare's
 * 100 second limit, so the upstream keeps the rest of that time.
 */
export const ADMISSION_QUEUE_WAIT_MS = 60_000;
/** Waiting requests per key; past this the key is flooding and gets an error at once. */
const MAX_WAITERS_PER_KEY = 64;

const MONTH_MS = 31 * DAY_MS;

function resolveMaxTrackedKeys(): number {
  if (runtimeMemoryLimits.maxTrackedKeys > 0) return runtimeMemoryLimits.maxTrackedKeys;
  const rssBytes = process.memoryUsage?.().rss ?? 256 * 1024 * 1024;
  return Math.min(Math.max(Math.floor(rssBytes / 1_024), 5_000), 500_000);
}

interface UsageWindow {
  readonly day: string;
  readonly month: string;
  dayUsed: number;
  monthUsed: number;
}

function nowDay(now: number): string {
  return new Date(now).toISOString().slice(0, 10);
}

function nowMonth(now: number): string {
  return new Date(now).toISOString().slice(0, 7);
}

function boundedLimit(value: number | null): number | null {
  return typeof value === "number" && Number.isFinite(value) && value >= 0 ? Math.floor(value) : null;
}

function admissionError(kind: ApiKeyAdmissionErrorShape["kind"], message: string): ApiKeyAdmissionErrorShape {
  return { statusCode: kind === "key_suspended" ? 403 : 429, kind, retryable: false, routeScope: null, safeMessage: message, retryAt: null };
}

/** Message for a suspended key; the buyer can lift it from the Telegram bot. */
export const KEY_SUSPENDED_MESSAGE = "API key suspended for exceeding fair use. Open the Telegram bot (Key saya) to unban, or contact the admin.";

/** Message for a token key whose prepaid balance is used up. */
export const TOKENS_EXHAUSTED_MESSAGE = "API key token balance is used up. Top up from the Telegram bot (Key saya → Isi ulang token).";

/**
 * Converts admission usage into fair-use metering input.
 *
 * @param actual Usage reported at commit, or null on release.
 * @returns Metered usage, or null when nothing should be charged.
 */
export function meteredFromAdmission(actual: AdmissionUsage | null): MeteredUsage | null {
  if (actual === null) return null;
  if (actual.measured === false && actual.chargeEstimate !== true) return null;
  return { inputTokens: actual.inputTokens, outputTokens: actual.outputTokens, cachedTokens: actual.cachedTokens ?? 0 };
}

export class ApiKeyAdmission {
  private readonly rpmBuckets = new Map<string, { readonly startedAt: number; count: number }>();
  private readonly inFlight = new Map<string, number>();
  private readonly reservedTokens = new Map<string, number>();
  private readonly usage = new Map<string, UsageWindow>();
  /** Requests of each key waiting for a parallel slot or the next RPM window, oldest first. */
  private readonly waiters = new Map<string, Array<() => void>>();

  public constructor(private readonly apiKeys: ApiKeyRepository, private readonly abuse: AdmissionAbuseHooks | null = null) {}

  /**
   * Admits a request, waiting its turn when the key is at its parallel or RPM limit instead
   * of refusing it. Every other limit still answers at once. Waiting requests do not count
   * as abuse; only a request still blocked after `maxWaitMs` is refused.
   *
   * @param key API key.
   * @param estimatedTokens Pre-request token estimate.
   * @param clientIp Caller IP for the IP limit.
   * @param signal Aborted when the client disconnects.
   * @param maxWaitMs Longest wait.
   * @returns The lease.
   * @throws {ApiKeyAdmissionErrorShape} When a limit still applies.
   */
  public async acquireQueued(key: ApiKeyPublic, estimatedTokens: number, clientIp: string | null = null, signal?: AbortSignal, maxWaitMs = ADMISSION_QUEUE_WAIT_MS, userAgent: string | null = null): Promise<AdmissionLease> {
    const deadline = Date.now() + maxWaitMs;
    for (let attempt = 0; ; attempt += 1) {
      const now = Date.now();
      const delay = this.delayFor(key, now);
      if (delay === 0 || now >= deadline || (this.waiters.get(key.id)?.length ?? 0) >= MAX_WAITERS_PER_KEY) return this.acquire(key, estimatedTokens, now, clientIp, userAgent);
      // The client left: nothing to send, and its wait is not abuse.
      if (signal?.aborted === true) throw admissionError("concurrency_exceeded", "Client closed the request while it waited for a free slot");
      // A woken request that lost its slot keeps its place at the front.
      await this.waitTurn(key.id, Math.min(delay ?? Number.POSITIVE_INFINITY, deadline - now), signal, attempt > 0);
    }
  }

  /** Milliseconds until the key's RPM window reopens, 0 when it may go now, null while every parallel slot is taken. */
  private delayFor(key: ApiKeyPublic, now: number): number | null {
    const rpm = boundedLimit(key.rateLimitRpm);
    const bucket = this.rpmBuckets.get(key.id);
    if (rpm !== null && bucket !== undefined && bucket.startedAt > now - 60_000 && bucket.count >= rpm) return Math.max(1, bucket.startedAt + 60_000 - now);
    const max = boundedLimit(key.maxConcurrentRequests);
    return max !== null && (this.inFlight.get(key.id) ?? 0) >= max ? null : 0;
  }

  /** Resolves when a slot of the key frees up, after `ms`, or when the client leaves. */
  private waitTurn(keyId: string, ms: number, signal: AbortSignal | undefined, front: boolean): Promise<void> {
    return new Promise((resolve) => {
      const list = this.waiters.get(keyId) ?? [];
      this.waiters.set(keyId, list);
      const done = (): void => {
        clearTimeout(timer);
        signal?.removeEventListener("abort", done);
        const index = list.indexOf(done);
        if (index >= 0) list.splice(index, 1);
        if (list.length === 0 && this.waiters.get(keyId) === list) this.waiters.delete(keyId);
        resolve();
      };
      const timer = setTimeout(done, Number.isFinite(ms) ? Math.max(1, ms) : ADMISSION_QUEUE_WAIT_MS);
      signal?.addEventListener("abort", done, { once: true });
      if (front) list.unshift(done);
      else list.push(done);
    });
  }

  public acquire(key: ApiKeyPublic, estimatedTokens: number, now = Date.now(), clientIp: string | null = null, userAgent: string | null = null): AdmissionLease {
    this.evict(now);
    const verdict = this.abuse?.check(key.id) ?? { action: "allow" as const };
    if (verdict.action === "suspended") throw admissionError("key_suspended", KEY_SUSPENDED_MESSAGE);
    if (this.abuse?.observe?.(key.id, clientIp, userAgent) === true) throw admissionError("key_suspended", KEY_SUSPENDED_MESSAGE);
    if (verdict.action === "exhausted") throw admissionError("quota_exceeded", TOKENS_EXHAUSTED_MESSAGE);
    if (verdict.action === "throttle") {
      const hours = Math.max(1, Math.ceil(verdict.retryAfterMs / 3_600_000));
      throw admissionError("quota_exceeded", `API key daily fair-use quota reached. It resets at 00:00 WIB (in about ${hours}h).`);
    }
    if (!keyIpTracker.admit(key.id, clientIp, boundedLimit(key.maxIps ?? null), now)) {
      this.abuse?.recordReject(key.id, "ip_limit");
      throw admissionError("quota_exceeded", "API key active IP limit exceeded");
    }
    const estimate = Math.max(1, Math.min(10_000_000, Math.floor(estimatedTokens)));
    const rpm = boundedLimit(key.rateLimitRpm);
    const bucket = this.rpmBuckets.get(key.id);
    if (rpm !== null && bucket !== undefined && bucket.startedAt > now - 60_000 && bucket.count >= rpm) {
      this.abuse?.recordReject(key.id, "rpm");
      throw admissionError("quota_exceeded", "API key requests-per-minute limit exceeded");
    }
    const currentConcurrency = this.inFlight.get(key.id) ?? 0;
    const maxConcurrency = boundedLimit(key.maxConcurrentRequests);
    if (maxConcurrency !== null && currentConcurrency >= maxConcurrency) {
      this.abuse?.recordReject(key.id, "concurrency");
      throw admissionError("concurrency_exceeded", "API key concurrent request limit exceeded");
    }

    const window = this.windowFor(key.id, now);
    const reserved = this.reservedTokens.get(key.id) ?? 0;
    const oneTimeLimit = boundedLimit(key.oneTimeTokenLimit);
    if (oneTimeLimit !== null && key.oneTimeTokensUsed + reserved + estimate > oneTimeLimit) {
      throw admissionError("quota_exceeded", "API key one-time token limit exceeded");
    }
    const dailyLimit = boundedLimit(key.dailyTokenLimit);
    if (dailyLimit !== null && window.dayUsed + estimate > dailyLimit) {
      throw admissionError("quota_exceeded", "API key daily token limit exceeded");
    }
    const monthlyLimit = boundedLimit(key.monthlyTokenLimit);
    if (monthlyLimit !== null && window.monthUsed + estimate > monthlyLimit) {
      throw admissionError("quota_exceeded", "API key monthly token limit exceeded");
    }

    if (bucket === undefined || bucket.startedAt <= now - 60_000) this.rpmBuckets.set(key.id, { startedAt: now, count: 1 });
    else bucket.count += 1;
    this.inFlight.set(key.id, currentConcurrency + 1);
    this.reservedTokens.set(key.id, reserved + estimate);
    window.dayUsed += estimate;
    window.monthUsed += estimate;

    let settled = false;
    const finish = (actual: AdmissionUsage | null): void => {
      if (settled) return;
      settled = true;
      try {
        this.abuse?.recordUsage(key.id, meteredFromAdmission(actual));
      } catch {
        // Metering must never break lease finalization.
      }
      const active = this.inFlight.get(key.id) ?? 1;
      if (active <= 1) this.inFlight.delete(key.id);
      else this.inFlight.set(key.id, active - 1);
      // Hand the freed slot to the oldest waiting request.
      this.waiters.get(key.id)?.[0]?.();
      const currentReserved = this.reservedTokens.get(key.id) ?? estimate;
      if (currentReserved <= estimate) this.reservedTokens.delete(key.id);
      else this.reservedTokens.set(key.id, currentReserved - estimate);
      const actualTokens = actual === null ? null : Math.max(0, Math.floor(actual.inputTokens) + Math.floor(actual.outputTokens));
      if (actualTokens === null) {
        window.dayUsed = Math.max(0, window.dayUsed - estimate);
        window.monthUsed = Math.max(0, window.monthUsed - estimate);
        return;
      }
      const delta = actualTokens - estimate;
      window.dayUsed = Math.max(0, window.dayUsed + delta);
      window.monthUsed = Math.max(0, window.monthUsed + delta);
      if (actualTokens > 0 && boundedLimit(key.oneTimeTokenLimit) !== null) {
        try {
          const maybe = this.apiKeys.consumeOneTimeTokens(key.id, actualTokens);
          if (maybe instanceof Promise) maybe.catch(() => {});
        } catch {
          // Synchronous throw from consume should not break lease finalization
        }
      }
    };
    return {
      commit: (actual) => {
        try {
          finish(actual);
        } catch {
          // Ensure commit never throws synchronously; admission already finalized
        }
      },
      release: () => {
        try {
          finish(null);
        } catch {}
      },
    };
  }

  private windowFor(keyId: string, now: number): UsageWindow {
    const day = nowDay(now);
    const month = nowMonth(now);
    const previous = this.usage.get(keyId);
    if (previous !== undefined && previous.day === day && previous.month === month) return previous;
    const next = { day, month, dayUsed: 0, monthUsed: previous?.month === month ? previous.monthUsed : 0 };
    this.usage.set(keyId, next);
    return next;
  }

  private evict(now: number): void {
    const cap = resolveMaxTrackedKeys();
    if (this.rpmBuckets.size <= cap && this.usage.size <= cap) return;
    const staleBefore = now - MONTH_MS;
    for (const [keyId, bucket] of this.rpmBuckets) {
      if (bucket.startedAt < staleBefore && (this.inFlight.get(keyId) ?? 0) === 0 && (this.reservedTokens.get(keyId) ?? 0) === 0) {
        this.rpmBuckets.delete(keyId);
      }
    }
    for (const [keyId, window] of this.usage) {
      const monthTime = Date.parse(`${window.month}-01T00:00:00.000Z`);
      if (Number.isFinite(monthTime) && monthTime < staleBefore && (this.inFlight.get(keyId) ?? 0) === 0 && (this.reservedTokens.get(keyId) ?? 0) === 0) {
        this.usage.delete(keyId);
      }
    }
  }
}

export function estimateRequestTokens(body: Record<string, unknown>): number {
  try {
    return Math.max(1, Math.min(10_000_000, Math.ceil(approximateByteLength(body) / 4)));
  } catch {
    return 1;
  }
}

/** Returns true when estimated prompt plus requested output exceeds model capacity. */
export function exceedsContextWindow(
  estimatedInputTokens: number,
  requestedOutputTokens: number,
  contextWindowTokens: number | null | undefined,
): boolean {
  if (contextWindowTokens === null || contextWindowTokens === undefined || contextWindowTokens <= 0) return false;
  return Math.max(0, estimatedInputTokens) + Math.max(0, requestedOutputTokens) > contextWindowTokens;
}

function approximateByteLength(value: unknown, depth = 0): number {
  if (depth > 32) return 0;
  if (typeof value === "string") return value.length + 2;
  if (typeof value === "number" || typeof value === "boolean") return 8;
  if (value === null || value === undefined) return 4;
  if (Array.isArray(value)) {
    let total = 2;
    for (const item of value) total += approximateByteLength(item, depth + 1) + 1;
    return total;
  }
  if (typeof value === "object") {
    let total = 2;
    for (const [k, v] of Object.entries(value)) total += k.length + 4 + approximateByteLength(v, depth + 1) + 1;
    return total;
  }
  return 0;
}
