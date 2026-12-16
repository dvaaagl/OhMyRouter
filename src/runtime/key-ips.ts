const ACTIVE_WINDOW_MS = 60 * 60 * 1000;
const MAX_TRACKED_KEYS = 50_000;
const MAX_IPS_PER_KEY = 512;

/**
 * Tracks which client IPs used each API key recently, to enforce per-key IP limits.
 * Process-local and bounded: a restart clears it, and an IP stops counting after one idle hour.
 */
export class KeyIpTracker {
  private readonly seen = new Map<string, Map<string, number>>();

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
