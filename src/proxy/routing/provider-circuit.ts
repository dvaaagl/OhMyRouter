import type { ApplicationErrorKind } from "../types/error-types.js";

/** Tuning for {@link ProviderCircuit}. */
export interface ProviderCircuitOptions {
  /** Sliding window the failure rate is measured over. */
  readonly windowMs?: number;
  /** Fewest attempts in the window before the circuit may open. */
  readonly minAttempts?: number;
  /** Failure share, 0–1, that opens the circuit. */
  readonly failureRate?: number;
  /** How long an open circuit keeps the provider at the back of the plan. */
  readonly openMs?: number;
  readonly nowMs?: () => number;
  /** Called when a provider's circuit opens or closes. */
  readonly onChange?: (providerId: string, open: boolean, detail: { readonly attempts: number; readonly failures: number }) => void;
}

/** One provider's circuit, for health views. */
export interface ProviderCircuitState {
  readonly providerId: string;
  readonly open: boolean;
  readonly openUntil: string | null;
  readonly attempts: number;
  readonly failures: number;
}

interface Outcome {
  readonly at: number;
  readonly failed: boolean;
}

const MAX_OUTCOMES_PER_PROVIDER = 200;
const MAX_TRACKED_PROVIDERS = 500;

/**
 * Failures that say the provider itself is unwell. Quota, auth and request errors are about one key
 * or one request, and cooldowns or the client already handle those.
 */
const PROVIDER_FAILURE_KINDS: Record<string, true> = {
  network_unavailable: true,
  provider_unavailable: true,
  stream_timeout: true,
  upstream_timeout: true,
  provider_protocol_error: true,
  internal_error: true,
};

/**
 * Whether a route failure should count against its provider's circuit.
 *
 * @param error The route failure.
 * @returns True for provider-wide trouble.
 */
export function countsAgainstProvider(error: { readonly kind: ApplicationErrorKind | string; readonly routeScope: string | null; readonly statusCode?: number | null }): boolean {
  if (error.routeScope === "account") return false;
  if (PROVIDER_FAILURE_KINDS[error.kind] === true) return true;
  return typeof error.statusCode === "number" && error.statusCode >= 500;
}

/**
 * Per-provider circuit breaker. When most recent attempts to a provider fail, the provider is moved
 * behind the others in each route plan for a short while, so requests reach a working fallback first
 * instead of each one waiting through the same timeouts. It never removes a provider: with no
 * alternative, the provider is still tried.
 */
export class ProviderCircuit {
  private readonly outcomes = new Map<string, Outcome[]>();
  private readonly openUntil = new Map<string, number>();
  private readonly windowMs: number;
  private readonly minAttempts: number;
  private readonly failureRate: number;
  private readonly openMs: number;
  private readonly now: () => number;

  constructor(private readonly options: ProviderCircuitOptions = {}) {
    this.windowMs = options.windowMs ?? 60_000;
    this.minAttempts = options.minAttempts ?? 8;
    this.failureRate = options.failureRate ?? 0.6;
    this.openMs = options.openMs ?? 60_000;
    this.now = options.nowMs ?? Date.now;
  }

  /**
   * Records one attempt's outcome.
   *
   * @param providerId Provider that was called.
   * @param failed Whether the attempt failed for provider-wide reasons.
   */
  record(providerId: string, failed: boolean): void {
    const now = this.now();
    const list = this.prune(providerId, now);
    list.push({ at: now, failed });
    if (list.length > MAX_OUTCOMES_PER_PROVIDER) list.splice(0, list.length - MAX_OUTCOMES_PER_PROVIDER);
    if (!this.outcomes.has(providerId)) {
      if (this.outcomes.size >= MAX_TRACKED_PROVIDERS) {
        const oldest = this.outcomes.keys().next().value;
        if (oldest !== undefined) this.outcomes.delete(oldest);
      }
      this.outcomes.set(providerId, list);
    }
    const failures = list.reduce((sum, item) => sum + (item.failed ? 1 : 0), 0);
    const wasOpen = this.isOpen(providerId, now);
    if (!failed) {
      // A success while open is the probe that proves the provider is back.
      if (wasOpen) {
        this.openUntil.delete(providerId);
        this.options.onChange?.(providerId, false, { attempts: list.length, failures });
      }
      return;
    }
    if (list.length >= this.minAttempts && failures / list.length >= this.failureRate) {
      this.openUntil.set(providerId, now + this.openMs);
      if (!wasOpen) this.options.onChange?.(providerId, true, { attempts: list.length, failures });
    }
  }

  /**
   * Whether the provider is currently held back.
   *
   * @param providerId Provider to check.
   * @param nowMs Current time.
   * @returns True while the circuit is open.
   */
  isOpen(providerId: string, nowMs = this.now()): boolean {
    const until = this.openUntil.get(providerId);
    if (until === undefined) return false;
    if (until > nowMs) return true;
    this.openUntil.delete(providerId);
    return false;
  }

  /**
   * Current state of every tracked provider.
   *
   * @returns One entry per provider seen in the window.
   */
  snapshot(): readonly ProviderCircuitState[] {
    const now = this.now();
    return [...this.outcomes.keys()].map((providerId) => {
      const list = this.prune(providerId, now);
      const until = this.openUntil.get(providerId);
      const open = this.isOpen(providerId, now);
      return {
        providerId,
        open,
        openUntil: open && until !== undefined ? new Date(until).toISOString() : null,
        attempts: list.length,
        failures: list.reduce((sum, item) => sum + (item.failed ? 1 : 0), 0),
      };
    });
  }

  private prune(providerId: string, now: number): Outcome[] {
    const list = this.outcomes.get(providerId) ?? [];
    const cutoff = now - this.windowMs;
    let drop = 0;
    while (drop < list.length && (list[drop]?.at ?? 0) < cutoff) drop += 1;
    if (drop > 0) list.splice(0, drop);
    return list;
  }
}

/**
 * Moves routes whose provider circuit is open behind the others, keeping order within each group.
 *
 * @param candidates Planned routes in order.
 * @param circuit Provider circuits.
 * @param nowMs Current time.
 * @returns Routes to try in order.
 */
export function deprioritizeOpenProviders<T extends { readonly providerId: string }>(
  candidates: readonly T[],
  circuit: ProviderCircuit,
  nowMs?: number,
): readonly T[] {
  const open = (candidate: T): boolean => circuit.isOpen(candidate.providerId, nowMs);
  if (!candidates.some(open)) return candidates;
  return [...candidates.filter((candidate) => !open(candidate)), ...candidates.filter(open)];
}
