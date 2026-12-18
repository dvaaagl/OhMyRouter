// Fair-use and abuse policy — pure decisions, no I/O.

const JAKARTA_OFFSET_MS = 7 * 60 * 60 * 1_000;

/** Why a key was suspended. */
export type SuspendReason = "fair_use" | "hammering" | "key_sharing" | "reseller" | "trial_abuse" | "admin";

/** Reasons only an admin may lift. Empty by the owner's choice: every buyer may self-unban up to `selfUnbanMax` times. */
export const ADMIN_ONLY_REASONS: ReadonlySet<string> = new Set<string>();

/** Admission rejection kinds the monitor counts. */
export type RejectKind = "rpm" | "concurrency" | "ip_limit";

/** Tunable thresholds, stored in `store_settings` and shared by bot and console. */
export interface AbusePolicy {
  /** Master switch for automatic suspension. Quotas are still enforced as 429 when off. */
  readonly autoSuspend: boolean;
  /** Weight of cache-read tokens in the fair-use count, 0–1. */
  readonly cachedWeight: number;
  /** Fraction of the daily budget that triggers a one-time warning. */
  readonly warnAt: number;
  /** RPM + concurrency rejections inside the window that count as hammering. */
  readonly hammerRejects: number;
  /** IP-limit rejections inside the window that count as key sharing. */
  readonly sharingRejects: number;
  /** Sliding window for rejection counting. */
  readonly windowMs: number;
  /** How many times a buyer may lift a suspension themselves. */
  readonly selfUnbanMax: number;
  /** Distinct networks (/24 IPv4, /48 IPv6) inside `sharingWindowMs` that mean the key is used by several people. */
  readonly sharingNetworks: number;
  /** Window for `sharingNetworks`. */
  readonly sharingWindowMs: number;
  /** Distinct networks in 24 hours that mean the key is passed around. */
  readonly dailyNetworks: number;
  /** Hours with traffic in the last 24 that, together with half the daily network limit (at least four), mean round-the-clock shared use. */
  readonly nonstopHours: number;
  /** Distinct client programs within an hour that, from two or more networks, mean several people use the key. */
  readonly clientFamilies: number;
}

/** Defaults used until an admin changes them. */
export const DEFAULT_ABUSE_POLICY: AbusePolicy = {
  autoSuspend: true,
  cachedWeight: 0.1,
  warnAt: 0.8,
  hammerRejects: 120,
  sharingRejects: 10,
  windowMs: 10 * 60_000,
  selfUnbanMax: 3,
  sharingNetworks: 3,
  sharingWindowMs: 15 * 60_000,
  dailyNetworks: 8,
  nonstopHours: 22,
  clientFamilies: 4,
};

/**
 * Returns the calendar day in Asia/Jakarta (UTC+7, no DST) as `YYYY-MM-DD`.
 *
 * @param now Epoch milliseconds.
 * @returns The Jakarta day.
 */
export function jakartaDay(now: number): string {
  return new Date(now + JAKARTA_OFFSET_MS).toISOString().slice(0, 10);
}

/**
 * Milliseconds until the next Jakarta midnight.
 *
 * @param now Epoch milliseconds.
 * @returns Time until the daily budget resets.
 */
export function msUntilJakartaMidnight(now: number): number {
  const shifted = now + JAKARTA_OFFSET_MS;
  const dayMs = 24 * 60 * 60 * 1_000;
  return dayMs - (shifted % dayMs);
}

/** Token counts of one finished request. */
export interface MeteredUsage {
  readonly inputTokens: number;
  readonly outputTokens: number;
  readonly cachedTokens: number;
}

/**
 * Weighted fair-use tokens. Cache reads are cheap upstream, so they count at `cachedWeight`;
 * reasoning tokens are already inside `outputTokens` and count fully.
 * `inputTokens` here already includes cache reads (see `admissionInputTokens`).
 *
 * @param usage Measured usage.
 * @param cachedWeight Weight of cache-read tokens, 0–1.
 * @returns Whole weighted tokens, never negative.
 */
export function weightedTokens(usage: MeteredUsage, cachedWeight: number): number {
  const input = Math.max(0, Math.floor(usage.inputTokens));
  const output = Math.max(0, Math.floor(usage.outputTokens));
  const cached = Math.min(input, Math.max(0, Math.floor(usage.cachedTokens)));
  const weight = Math.min(1, Math.max(0, cachedWeight));
  return input - cached + Math.ceil(cached * weight) + output;
}

/** What admission should do with a key that is over its fair-use budget. */
export type QuotaDecision =
  | { readonly action: "allow" }
  | { readonly action: "suspend" }
  | { readonly action: "throttle"; readonly retryAfterMs: number };

/**
 * Decides admission against the daily fair-use budget. A key inside its grace day
 * (unbanned today) is throttled with 429 instead of being suspended again, so one
 * unban never burns the buyer's remaining self-unbans in seconds.
 *
 * @param input Budget state.
 * @returns The decision.
 */
export function decideQuota(input: {
  readonly budget: number | null;
  readonly used: number;
  readonly today: string;
  readonly graceDay: string | null;
  readonly autoSuspend: boolean;
  readonly now: number;
}): QuotaDecision {
  if (input.budget === null || input.used < input.budget) return { action: "allow" };
  if (input.autoSuspend && input.graceDay !== input.today) return { action: "suspend" };
  return { action: "throttle", retryAfterMs: msUntilJakartaMidnight(input.now) };
}

/**
 * Whether a usage level crossed the warning line on this request.
 *
 * @param before Weighted tokens before the request.
 * @param after Weighted tokens after the request.
 * @param budget Daily budget, or null.
 * @param warnAt Warning fraction.
 * @returns True exactly when the line was crossed.
 */
export function crossedWarning(before: number, after: number, budget: number | null, warnAt: number): boolean {
  if (budget === null) return false;
  const line = budget * Math.min(1, Math.max(0, warnAt));
  return before < line && after >= line;
}

/** Sliding-window counter of rejection timestamps per kind. */
export class RejectWindow {
  private readonly hits: Record<RejectKind, number[]> = { rpm: [], concurrency: [], ip_limit: [] };

  /**
   * Records one rejection and drops entries older than the window.
   *
   * @param kind Rejection kind.
   * @param now Epoch milliseconds.
   * @param windowMs Window length.
   */
  public add(kind: RejectKind, now: number, windowMs: number): void {
    const list = this.hits[kind];
    list.push(now);
    const cutoff = now - windowMs;
    let drop = 0;
    while (drop < list.length && (list[drop] ?? 0) <= cutoff) drop += 1;
    if (drop > 0) list.splice(0, drop);
    // Bound memory: past this many hits the decision is already made.
    if (list.length > 10_000) list.splice(0, list.length - 10_000);
  }

  /**
   * Counts rejections inside the window.
   *
   * @param kinds Kinds to sum.
   * @param now Epoch milliseconds.
   * @param windowMs Window length.
   * @returns The count.
   */
  public count(kinds: readonly RejectKind[], now: number, windowMs: number): number {
    const cutoff = now - windowMs;
    let total = 0;
    for (const kind of kinds) for (const at of this.hits[kind]) if (at > cutoff) total += 1;
    return total;
  }

  /** Forgets every recorded rejection, used after an unban. */
  public clear(): void {
    this.hits.rpm.length = 0;
    this.hits.concurrency.length = 0;
    this.hits.ip_limit.length = 0;
  }

  /**
   * True when no rejection is newer than the window.
   *
   * @param now Epoch milliseconds.
   * @param windowMs Window length.
   * @returns Whether the window is empty.
   */
  public idle(now: number, windowMs: number): boolean {
    return this.count(["rpm", "concurrency", "ip_limit"], now, windowMs) === 0;
  }
}

/**
 * Decides whether recent rejections amount to abuse.
 *
 * @param window The key's rejection window.
 * @param policy Current policy.
 * @param now Epoch milliseconds.
 * @returns The suspension reason, or null.
 */
export function decideRejectAbuse(window: RejectWindow, policy: AbusePolicy, now: number): SuspendReason | null {
  if (!policy.autoSuspend) return null;
  if (window.count(["ip_limit"], now, policy.windowMs) >= policy.sharingRejects) return "key_sharing";
  if (window.count(["rpm", "concurrency"], now, policy.windowMs) >= policy.hammerRejects) return "hammering";
  return null;
}

/**
 * Parses the stored policy, falling back to defaults for missing or invalid values.
 *
 * @param settings Raw `store_settings` values.
 * @returns A complete policy.
 */
export function parseAbusePolicy(settings: Readonly<Record<string, string | undefined>>): AbusePolicy {
  const num = (key: string, fallback: number, min: number, max: number): number => {
    const raw = settings[key];
    if (raw === undefined || raw.trim() === "") return fallback;
    const value = Number(raw);
    return Number.isFinite(value) ? Math.min(max, Math.max(min, value)) : fallback;
  };
  return {
    autoSuspend: (settings.abuse_auto_suspend ?? "on") !== "off",
    cachedWeight: num("abuse_cached_weight", DEFAULT_ABUSE_POLICY.cachedWeight, 0, 1),
    warnAt: num("abuse_warn_at", DEFAULT_ABUSE_POLICY.warnAt, 0.1, 1),
    hammerRejects: Math.floor(num("abuse_hammer_rejects", DEFAULT_ABUSE_POLICY.hammerRejects, 10, 100_000)),
    sharingRejects: Math.floor(num("abuse_sharing_rejects", DEFAULT_ABUSE_POLICY.sharingRejects, 3, 100_000)),
    windowMs: Math.floor(num("abuse_window_minutes", DEFAULT_ABUSE_POLICY.windowMs / 60_000, 1, 1_440)) * 60_000,
    selfUnbanMax: Math.floor(num("abuse_self_unban_max", DEFAULT_ABUSE_POLICY.selfUnbanMax, 0, 100)),
    sharingNetworks: Math.floor(num("abuse_sharing_networks", DEFAULT_ABUSE_POLICY.sharingNetworks, 2, 1_000)),
    sharingWindowMs: Math.floor(num("abuse_sharing_window_minutes", DEFAULT_ABUSE_POLICY.sharingWindowMs / 60_000, 1, 1_440)) * 60_000,
    dailyNetworks: Math.floor(num("abuse_daily_networks", DEFAULT_ABUSE_POLICY.dailyNetworks, 2, 10_000)),
    nonstopHours: Math.floor(num("abuse_nonstop_hours", DEFAULT_ABUSE_POLICY.nonstopHours, 12, 25)),
    clientFamilies: Math.floor(num("abuse_client_families", DEFAULT_ABUSE_POLICY.clientFamilies, 2, 100)),
  };
}

/**
 * The network an address belongs to: /24 for IPv4, /48 for IPv6. One person's phone or laptop
 * moves within a network far more often than across several at once.
 *
 * @param ip Client address.
 * @returns A network label, or null for an unknown address.
 */
export function networkOf(ip: string | null): string | null {
  if (ip === null) return null;
  const clean = ip.trim().toLowerCase().replace(/^::ffff:/, "");
  const v4 = /^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.\d{1,3}$/.exec(clean);
  if (v4 !== null) return `${v4[1]}.${v4[2]}.${v4[3]}`;
  if (!clean.includes(":")) return null;
  const [head = ""] = clean.split("::");
  const groups = head.split(":").filter((group) => group.length > 0);
  while (groups.length < 3) groups.push("0");
  return groups.slice(0, 3).join(":");
}

const HOUR_MS = 3_600_000;
const DAY_MS = 24 * HOUR_MS;

/** Networks and active hours of one key over the last 24 hours. */
export class NetworkWindow {
  /** Last time each network was seen. */
  private readonly networks = new Map<string, number>();
  /** Hour buckets (epoch hours) with traffic. */
  private readonly hours = new Set<number>();
  /** Last time each client program was seen. */
  private readonly clients = new Map<string, number>();

  /**
   * Records which client program sent a request.
   *
   * @param family Client family from `clientFamily`.
   * @param at Epoch milliseconds.
   */
  public addClient(family: string, at: number): void {
    this.clients.delete(family);
    this.clients.set(family, at);
    if (this.clients.size > 64) {
      const oldest = this.clients.keys().next().value;
      if (oldest !== undefined) this.clients.delete(oldest);
    }
  }

  /**
   * Client programs seen within a window.
   *
   * @param now Epoch milliseconds.
   * @param windowMs Window length.
   * @returns Distinct families.
   */
  public distinctClients(now: number, windowMs: number): number {
    let count = 0;
    for (const at of this.clients.values()) if (at > now - windowMs) count += 1;
    return count;
  }

  /**
   * Records traffic from a network.
   *
   * @param network Network label from `networkOf`.
   * @param at Epoch milliseconds.
   */
  public add(network: string, at: number): void {
    const last = this.networks.get(network) ?? 0;
    if (at > last) {
      this.networks.delete(network);
      this.networks.set(network, at);
    }
    this.hours.add(Math.floor(at / HOUR_MS));
    // Bound memory: past this many networks the decision is already made.
    if (this.networks.size > 256) {
      const oldest = this.networks.keys().next().value;
      if (oldest !== undefined) this.networks.delete(oldest);
    }
  }

  /** Drops what is older than 24 hours. */
  public prune(now: number): void {
    for (const [network, at] of this.networks) if (at <= now - DAY_MS) this.networks.delete(network);
    const firstHour = Math.floor((now - DAY_MS) / HOUR_MS);
    for (const hour of this.hours) if (hour <= firstHour) this.hours.delete(hour);
  }

  /**
   * Networks seen within a window.
   *
   * @param now Epoch milliseconds.
   * @param windowMs Window length.
   * @returns Distinct networks.
   */
  public distinct(now: number, windowMs: number): number {
    let count = 0;
    for (const at of this.networks.values()) if (at > now - windowMs) count += 1;
    return count;
  }

  /** @returns Hours with traffic in the last 24. */
  public activeHours(now: number): number {
    const firstHour = Math.floor((now - DAY_MS) / HOUR_MS);
    let count = 0;
    for (const hour of this.hours) if (hour > firstHour) count += 1;
    return count;
  }

  /** Forgets everything, used after an unban. */
  public clear(): void {
    this.networks.clear();
    this.hours.clear();
    this.clients.clear();
  }
}

/**
 * Decides whether a key's networks show it is shared or resold.
 *
 * @param window The key's network window.
 * @param policy Current policy.
 * @param now Epoch milliseconds.
 * @returns Detail for the suspension, or null.
 */
export function decideNetworkAbuse(window: NetworkWindow, policy: AbusePolicy, now: number): string | null {
  if (!policy.autoSuspend) return null;
  const recent = window.distinct(now, policy.sharingWindowMs);
  if (recent >= policy.sharingNetworks) {
    return `dipakai dari ${recent} jaringan berbeda dalam ${Math.round(policy.sharingWindowMs / 60_000)} menit`;
  }
  const daily = window.distinct(now, DAY_MS);
  if (daily >= policy.dailyNetworks) return `dipakai dari ${daily} jaringan berbeda dalam 24 jam`;
  const hourly = window.distinct(now, HOUR_MS);
  const clients = window.distinctClients(now, HOUR_MS);
  if (clients >= policy.clientFamilies && hourly >= 2) return `${clients} aplikasi klien berbeda dari ${hourly} jaringan dalam 1 jam`;
  const hours = window.activeHours(now);
  if (hours >= policy.nonstopHours && daily >= Math.max(4, Math.ceil(policy.dailyNetworks / 2))) return `aktif ${hours} dari 24 jam terakhir dari ${daily} jaringan berbeda`;
  return null;
}

/**
 * The program behind a request, from its User-Agent: the first product name, lower-cased and
 * without its version ("claude-cli/1.0.3 (external)" → "claude-cli"). Browsers collapse to one family.
 *
 * @param userAgent User-Agent header.
 * @returns The family, or null when there is none.
 */
export function clientFamily(userAgent: string | null | undefined): string | null {
  const ua = (userAgent ?? "").trim().toLowerCase();
  if (ua.length === 0) return null;
  if (ua.startsWith("mozilla/")) return "browser";
  const first = /^[a-z0-9._@-]+/.exec(ua)?.[0] ?? "";
  return first.length === 0 ? null : first.slice(0, 40);
}
