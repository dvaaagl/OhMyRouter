const ACTIVE_WINDOW_MS = 60 * 60 * 1000;
const MAX_TRACKED_KEYS = 50_000;
const MAX_IPS_PER_KEY = 512;
const SELF_UNBIND_WINDOW_MS = 24 * 60 * 60 * 1000;

/** How many times a buyer may free IP slots on one key per 24 hours. */
export const SELF_UNBIND_DAILY = 5;

/** The outcome of a buyer freeing IP slots. */
export type SelfUnbindResult =
  | { readonly ok: true; readonly removed: number; readonly left: number }
  | { readonly ok: false; readonly reason: "limit_reached" | "not_active"; readonly left: number };

/**
 * Tracks which client IPs used each API key recently, to enforce per-key IP limits.
 * Process-local and bounded: a restart clears it, and an IP stops counting after one idle hour.
 */
export class KeyIpTracker {
  private readonly seen = new Map<string, Map<string, number>>();
  /** Times buyers freed slots, per key, kept for one window. Bounded like `seen`. */
  private readonly unbinds = new Map<string, number[]>();

  /**
   * Records a request from an IP unless that would exceed the key's limit.
   *
   * @param keyId API key id.
   * @param ip Client IP; unknown IPs are always admitted.
   * @param limit Maximum active IPs, or null for no limit.
   * @param now Current time in milliseconds.
   * @returns Whether the request may proceed.
   */
  admit(keyId: string, ip: string | null, limit: number | null, now = Date.now()): boolean {
    if (ip === null || ip === "") return true;
    let ips = this.seen.get(keyId);
    if (ips === undefined) {
      if (this.seen.size >= MAX_TRACKED_KEYS) {
        const oldest = this.seen.keys().next().value;
        if (oldest !== undefined) this.seen.delete(oldest);
      }
      ips = new Map();
      this.seen.set(keyId, ips);
    }
    for (const [known, lastSeen] of ips) if (lastSeen <= now - ACTIVE_WINDOW_MS) ips.delete(known);
    if (limit !== null && !ips.has(ip) && ips.size >= limit) return false;
    if (!ips.has(ip) && ips.size >= MAX_IPS_PER_KEY) {
      const oldest = ips.keys().next().value;
      if (oldest !== undefined) ips.delete(oldest);
    }
    ips.set(ip, now);
    return true;
  }

  /**
   * Lists a key's active IPs.
   *
   * @param keyId API key id.
   * @param now Current time in milliseconds.
   * @returns IPs seen within the active window.
   */
  active(keyId: string, now = Date.now()): string[] {
    return [...(this.seen.get(keyId) ?? [])].filter(([, lastSeen]) => lastSeen > now - ACTIVE_WINDOW_MS).map(([ip]) => ip);
  }

  /**
   * Forgets one IP, freeing its slot. It is counted again if it sends another request.
   *
   * @param keyId API key id.
   * @param ip Client IP.
   * @returns Whether the IP was active.
   */
  remove(keyId: string, ip: string): boolean {
    return this.seen.get(keyId)?.delete(ip) ?? false;
  }

  /**
   * Lists a key's active IPs with when each was last seen, newest first.
   *
   * @param keyId API key id.
   * @param now Current time in milliseconds.
   * @returns Active IPs and their last-seen times in milliseconds.
   */
  entries(keyId: string, now = Date.now()): Array<{ readonly ip: string; readonly lastSeen: number }> {
    return [...(this.seen.get(keyId) ?? [])]
      .filter(([, lastSeen]) => lastSeen > now - ACTIVE_WINDOW_MS)
      .map(([ip, lastSeen]) => ({ ip, lastSeen }))
      .sort((left, right) => right.lastSeen - left.lastSeen);
  }

  /**
   * How many self-unbinds a key has left in the current 24-hour window.
   *
   * @param keyId API key id.
   * @param now Current time in milliseconds.
   * @returns Remaining self-unbinds.
   */
  selfUnbindsLeft(keyId: string, now = Date.now()): number {
    const recent = (this.unbinds.get(keyId) ?? []).filter((at) => at > now - SELF_UNBIND_WINDOW_MS);
    return Math.max(0, SELF_UNBIND_DAILY - recent.length);
  }

  /**
   * Frees one IP slot, or all of them, on a buyer's request. Each call counts once against
   * {@link SELF_UNBIND_DAILY}, so the IP limit cannot be dodged by unbinding over and over.
   *
   * @param keyId API key id.
   * @param ip The IP to free, or null for every IP.
   * @param now Current time in milliseconds.
   * @returns How many IPs were freed and how many self-unbinds are left.
   */
  selfUnbind(keyId: string, ip: string | null, now = Date.now()): SelfUnbindResult {
    const recent = (this.unbinds.get(keyId) ?? []).filter((at) => at > now - SELF_UNBIND_WINDOW_MS);
    const left = Math.max(0, SELF_UNBIND_DAILY - recent.length);
    if (left === 0) return { ok: false, reason: "limit_reached", left: 0 };
    const active = this.entries(keyId, now).map((entry) => entry.ip);
    const targets = ip === null ? active : active.filter((known) => known === ip);
    if (targets.length === 0) return { ok: false, reason: "not_active", left };
    for (const known of targets) this.seen.get(keyId)?.delete(known);
    if (!this.unbinds.has(keyId) && this.unbinds.size >= MAX_TRACKED_KEYS) {
      const oldest = this.unbinds.keys().next().value;
      if (oldest !== undefined) this.unbinds.delete(oldest);
    }
    this.unbinds.set(keyId, [...recent, now]);
    return { ok: true, removed: targets.length, left: left - 1 };
  }

  /**
   * Forgets a key's IPs, freeing its slots.
   *
   * @param keyId API key id.
   */
  reset(keyId: string): void {
    this.seen.delete(keyId);
  }
}

/** The process-wide tracker shared by admission and the console. */
export const keyIpTracker = new KeyIpTracker();
