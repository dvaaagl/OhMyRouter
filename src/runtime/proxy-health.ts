/** One proxy as the health monitor sees it. */
export interface ProxyHealthRow {
  readonly id: string;
  readonly name: string;
  readonly active: boolean;
  /** True when the monitor or a failed test turned it off, so it may turn it back on. */
  readonly autoDisabled: boolean;
}

/** Result of one proxy check. */
export interface ProxyCheckResult {
  readonly ok: boolean;
  readonly latencyMs: number;
  readonly error?: string;
}

/** Storage and side effects the monitor needs. */
export interface ProxyHealthPorts {
  list(): Promise<readonly ProxyHealthRow[]>;
  check(id: string): Promise<ProxyCheckResult>;
  markHealthy(id: string, latencyMs: number): Promise<void>;
  markDown(id: string, error: string): Promise<void>;
  /** Called once after a sweep that turned any proxy on or off, so routing reloads. */
  onChange(): void;
  notify?(text: string): Promise<void>;
}

/** Outcome of one sweep. */
export interface ProxySweepResult {
  readonly checked: number;
  readonly healthy: number;
  readonly down: readonly string[];
  readonly recovered: readonly string[];
}

/** Monitor settings. */
export interface ProxyHealthOptions {
  readonly intervalMs: number;
  readonly concurrency?: number;
  /** Consecutive failed checks before a proxy is turned off; one bad check is often a blip. */
  readonly failuresToDisable?: number;
  readonly firstDelayMs?: number;
}

const listNames = (names: readonly string[]): string => (names.length <= 15 ? names.join(", ") : `${names.slice(0, 15).join(", ")} +${names.length - 15}`);

/**
 * Creates a monitor that checks every proxy on a schedule, turns off ones that keep
 * failing, and turns back on the ones it turned off once they work again. Proxies an
 * admin switched off by hand are never touched.
 *
 * @param ports Storage and notification.
 * @param options Schedule and thresholds.
 * @returns Controls for the monitor.
 */
export function createProxyHealthMonitor(ports: ProxyHealthPorts, options: ProxyHealthOptions) {
  const concurrency = Math.max(1, options.concurrency ?? 8);
  const threshold = Math.max(1, options.failuresToDisable ?? 2);
  const streaks = new Map<string, number>();
  let timer: ReturnType<typeof setTimeout> | null = null;
  let running = false;
  let stopped = true;

  const sweep = async (): Promise<ProxySweepResult> => {
    if (running) return { checked: 0, healthy: 0, down: [], recovered: [] };
    running = true;
    try {
      const rows = (await ports.list()).filter((row) => row.active || row.autoDisabled);
      const down: string[] = [];
      const recovered: string[] = [];
      let healthy = 0;
      let next = 0;
      const known = new Set(rows.map((row) => row.id));
      for (const id of streaks.keys()) if (!known.has(id)) streaks.delete(id);
      await Promise.all(Array.from({ length: Math.min(concurrency, rows.length) }, async () => {
        for (;;) {
          const row = rows[next++];
          if (row === undefined) return;
          const result = await ports.check(row.id).catch((error: unknown): ProxyCheckResult => ({ ok: false, latencyMs: 0, error: error instanceof Error ? error.message : "check failed" }));
          if (result.ok) {
            healthy += 1;
            streaks.delete(row.id);
            await ports.markHealthy(row.id, result.latencyMs);
            if (!row.active) recovered.push(row.name);
            continue;
          }
          const streak = (streaks.get(row.id) ?? 0) + 1;
          streaks.set(row.id, streak);
          if (row.active && streak >= threshold) {
            await ports.markDown(row.id, result.error ?? "proxy unreachable");
            down.push(row.name);
          }
        }
      }));
      if (down.length > 0 || recovered.length > 0) ports.onChange();
      if (ports.notify !== undefined) {
        const lines: string[] = [];
        if (down.length > 0) lines.push(`⚠️ <b>Proxy mati (${down.length})</b>\n${listNames(down)}`);
        if (recovered.length > 0) lines.push(`✅ <b>Proxy pulih (${recovered.length})</b>\n${listNames(recovered)}`);
        if (rows.length > 0 && healthy === 0) lines.push("🚨 <b>Semua proxy gagal.</b> Provider yang memakai proxy tidak bisa melayani request.");
        if (lines.length > 0) await ports.notify(`${lines.join("\n\n")}\n\nSehat: ${healthy}/${rows.length}`).catch(() => undefined);
      }
      return { checked: rows.length, healthy, down, recovered };
    } finally {
      running = false;
    }
  };

  const schedule = (delayMs: number): void => {
    if (stopped) return;
    timer = setTimeout(() => {
      void sweep().catch((error: unknown) => console.warn(`[proxy-health] sweep failed: ${String(error)}`)).finally(() => schedule(options.intervalMs));
    }, delayMs);
    (timer as { unref?: () => void }).unref?.();
  };

  return {
    sweep,
    /** Starts checking on the schedule; does nothing when the interval is 0. */
    start(): void {
      if (!stopped || options.intervalMs <= 0) return;
      stopped = false;
      schedule(options.firstDelayMs ?? 30_000);
    },
    stop(): void {
      stopped = true;
      if (timer !== null) clearTimeout(timer);
      timer = null;
    },
  };
}
