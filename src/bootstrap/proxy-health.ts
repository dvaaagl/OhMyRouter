import { testProxyEgress } from "../console/services/proxy-pool.js";
import type { PostgresPool } from "../persistence/pool.js";
import { decryptProxyPassword } from "../proxy/transport/proxy-entry.js";
import { createProxyHealthMonitor } from "../runtime/proxy-health.js";

/**
 * Builds the proxy health monitor on top of the proxies table.
 *
 * @param pool PostgreSQL pool.
 * @param onChange Reloads routing after proxies turn on or off.
 * @param notify Sends an admin alert, when a bot is configured.
 * @param env Environment, for the schedule.
 * @returns The monitor.
 */
export function createProxyHealth(pool: PostgresPool, onChange: () => void, notify: ((text: string) => Promise<void>) | undefined, env: Record<string, string | undefined>) {
  const intervalRaw = Number(env.CARTETHYIA_PROXY_HEALTH_INTERVAL_MS ?? 300_000);
  const intervalMs = Number.isFinite(intervalRaw) && intervalRaw >= 0 ? (intervalRaw === 0 ? 0 : Math.max(60_000, intervalRaw)) : 300_000;
  return createProxyHealthMonitor({
    async list() {
      const rows = (await pool`SELECT id, name, active, last_test_error FROM proxies`) as unknown as Array<{ id: string; name: string; active: boolean; last_test_error: string | null }>;
      return rows.map((row) => ({ id: String(row.id), name: String(row.name), active: row.active === true, autoDisabled: row.active !== true && row.last_test_error !== null }));
    },
    async check(id) {
      const rows = (await pool`SELECT protocol, is_relay, host, port, username, password_encrypted FROM proxies WHERE id = ${id}`) as unknown as Array<Record<string, unknown>>;
      const row = rows[0];
      if (row === undefined) return { ok: false, latencyMs: 0, error: "proxy removed" };
      return testProxyEgress(pool, {
        protocol: String(row.protocol ?? ""),
        host: String(row.host ?? ""),
        port: Number(row.port),
        username: typeof row.username === "string" ? row.username : null,
        password: decryptProxyPassword(row.password_encrypted),
        isRelay: row.is_relay === true,
      });
    },
    async markHealthy(id, latencyMs) {
      await pool`UPDATE proxies SET active = true, last_test_at = now(), last_test_success_at = now(), last_test_success_latency_ms = ${latencyMs}, last_test_error = NULL WHERE id = ${id}`;
    },
    async markDown(id, error) {
      await pool`UPDATE proxies SET active = false, last_test_at = now(), last_test_error_at = now(), last_test_error = ${error.slice(0, 500)} WHERE id = ${id}`;
    },
    onChange,
    ...(notify === undefined ? {} : { notify }),
  }, { intervalMs, concurrency: 8, failuresToDisable: 2 });
}
