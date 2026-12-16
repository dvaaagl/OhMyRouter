import type { PostgresPool } from "../../persistence/pool.js";
import { encryptWithKey, resolveEncryptionKey } from "../../persistence/crypto.js";
import { createRelaySecretService } from "../../relay/secret.js";
import { buildProxyFetcher } from "../../proxy/transport/network.js";
import { decryptProxyPassword, proxyUrl, redactProxyLogin, type ProxyConnectionFields } from "../../proxy/transport/proxy-entry.js";

const positive = (value: unknown, fallback: number): number => {
  const number = Number(value);
  return Number.isInteger(number) && number > 0 ? number : fallback;
};

/** Result of dialling a proxy. */
export interface ProxyEgressResult {
  readonly ok: boolean;
  readonly latencyMs: number;
  readonly error?: string;
  readonly egressIp?: string;
}

/**
 * Dials a proxy the way live traffic does, including its login or relay secret, and
 * reads the public IP it exits from. Shared by the Test button and the health monitor.
 *
 * @param pool PostgreSQL pool, for the relay secret.
 * @param target Proxy connection fields with a plaintext password.
 * @param timeoutMs Give up after this long.
 * @returns Whether the proxy works, its latency, and its exit IP.
 */
export async function testProxyEgress(pool: PostgresPool, target: ProxyConnectionFields & { readonly isRelay?: boolean }, timeoutMs = 10000): Promise<ProxyEgressResult> {
  const started = Date.now();
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const open = target.isRelay === true && ((await pool`SELECT 1 FROM proxies WHERE host = ${target.host} AND port = ${target.port} AND relay_open LIMIT 1`) as unknown as unknown[]).length > 0;
    const relaySecret = target.isRelay === true && !open ? await createRelaySecretService(pool).getSecret() : null;
    const fetcher = buildProxyFetcher({ url: proxyUrl(target), isRelay: target.isRelay === true, relaySecret });
    const response = await fetcher("https://api.ipify.org/?format=json", {
      headers: { accept: "application/json" },
      signal: controller.signal,
    });
    if (!response.ok) return { ok: false, latencyMs: Date.now() - started, error: `egress health returned HTTP ${response.status}` };
    const payload: unknown = await response.json();
    if (typeof payload !== "object" || payload === null || typeof (payload as { ip?: unknown }).ip !== "string") {
      return { ok: false, latencyMs: Date.now() - started, error: "egress health returned invalid JSON" };
    }
    return { ok: true, latencyMs: Date.now() - started, egressIp: (payload as { ip: string }).ip };
  } catch (error) {
    return { ok: false, latencyMs: Date.now() - started, error: redactProxyLogin(error instanceof Error ? error.message : "proxy health check failed", target) };
  } finally {
    clearTimeout(timeout);
  }
}

/**
 * Proxies console service — verbatim from bootstrap 912-927.
 */
export function createProxiesService(pool: PostgresPool, onMutation: () => void = () => {}) {
  const testConnection = (target: ProxyConnectionFields & { readonly isRelay?: boolean }): Promise<ProxyEgressResult> => testProxyEgress(pool, target);

  return {
    async list() {
      const rows = (await pool`
        SELECT id, name, protocol, is_relay, host, port, username, password_encrypted,
               priority, weight, max_concurrency, active,
               last_used_at, created_at, updated_at, last_test_at,
               last_test_success_at, last_test_success_latency_ms,
               last_test_error_at, last_test_error, last_test_status_code
        FROM proxies
        ORDER BY priority, name, id
      `) as unknown as Array<Record<string, unknown>>;
      return rows.map((row) => ({
        id: String(row.id),
        name: String(row.name),
        protocol: String(row.protocol),
        isRelay: row.is_relay === true,
        host: String(row.host),
        port: Number(row.port),
        username: row.username === null || row.username === undefined ? null : String(row.username),
        passwordHint: row.password_encrypted ? "configured" : null,
        maxConcurrency: Number(row.max_concurrency ?? 8),
        weight: Number(row.weight ?? 100),
        active: row.active === true,
        lastUsedAt: row.last_used_at ?? null,
        createdAt: row.created_at ?? null,
        updatedAt: row.updated_at ?? null,
        lastTestAt: row.last_test_at ?? null,
        lastTestSuccessAt: row.last_test_success_at ?? null,
        lastTestSuccessLatencyMs: row.last_test_success_latency_ms ?? null,
        lastTestErrorAt: row.last_test_error_at ?? null,
        lastTestError: row.last_test_error ?? null,
        lastTestStatusCode: row.last_test_status_code ?? null,
      }));
    },
    async create(body: unknown) {
      const v = (body ?? {}) as Record<string, unknown>;
      const id = typeof v.id === "string" ? v.id : crypto.randomUUID();
      const host = typeof v.host === "string" ? v.host.trim() : "";
      const port = Number(v.port);
      const protocol = String(v.protocol ?? "http");
      if (host === "" || !Number.isInteger(port) || port < 1 || port > 65535) return { ok: false, status: 400, message: "host and valid port required" };
      if (protocol !== "http" && protocol !== "https" && protocol !== "socks5") return { ok: false, status: 400, message: "protocol must be http, https, or socks5" };
      const username = typeof v.username === "string" && v.username !== "" ? v.username : null;
      const passwordEncrypted = typeof v.password === "string" && v.password !== "" ? encryptWithKey(v.password, resolveEncryptionKey()) : null;
      await pool`INSERT INTO proxies (id, name, protocol, is_relay, host, port, username, password_encrypted, max_concurrency, weight, active) VALUES (${id}, ${String(v.name ?? id)}, ${protocol}, ${v.isRelay === true}, ${host}, ${port}, ${username}, ${passwordEncrypted}, ${positive(v.maxConcurrency, 8)}, ${positive(v.weight, 100)}, true)`;
      onMutation();
      return { ok: true, status: 201, data: { id } };
    },
    async update(id: string, body: unknown) {
      const v = (body ?? {}) as Record<string, unknown>;
      if (v.active !== undefined) await pool`UPDATE proxies SET active = ${v.active === true}, updated_at = now() WHERE id = ${id}`;
      if (v.host) await pool`UPDATE proxies SET host = ${String(v.host)}, updated_at = now() WHERE id = ${id}`;
      if (typeof v.name === "string" && v.name.trim() !== "") await pool`UPDATE proxies SET name = ${v.name.trim()}, updated_at = now() WHERE id = ${id}`;
      if (v.protocol === "http" || v.protocol === "https" || v.protocol === "socks5") await pool`UPDATE proxies SET protocol = ${v.protocol}, updated_at = now() WHERE id = ${id}`;
      if (v.port !== undefined && Number.isInteger(Number(v.port)) && Number(v.port) >= 1 && Number(v.port) <= 65535) await pool`UPDATE proxies SET port = ${Number(v.port)}, updated_at = now() WHERE id = ${id}`;
      if (v.username !== undefined) await pool`UPDATE proxies SET username = ${typeof v.username === "string" && v.username !== "" ? v.username : null}, updated_at = now() WHERE id = ${id}`;
      // A blank password keeps the stored one, because the form never receives it.
      if (typeof v.password === "string" && v.password !== "") await pool`UPDATE proxies SET password_encrypted = ${encryptWithKey(v.password, resolveEncryptionKey())}, updated_at = now() WHERE id = ${id}`;
      if (v.maxConcurrency !== undefined) await pool`UPDATE proxies SET max_concurrency = ${positive(v.maxConcurrency, 8)}, updated_at = now() WHERE id = ${id}`;
      if (v.weight !== undefined) await pool`UPDATE proxies SET weight = ${positive(v.weight, 100)}, updated_at = now() WHERE id = ${id}`;
      onMutation();
      return { ok: true, status: 200, data: {} };
    },
    async remove(id: string) { await pool`UPDATE provider_accounts SET proxy_id = NULL WHERE proxy_id = ${id}`; await pool`DELETE FROM proxies WHERE id = ${id}`; onMutation(); return { ok: true, status: 200, data: {} }; },
    async health() { const rows = (await pool`SELECT proxy_id, status FROM proxy_health`) as unknown as unknown; return rows; },
    async test(body: unknown) {
      const v = (body ?? {}) as Record<string, unknown>;
      const host = typeof v.host === "string" ? v.host.trim() : "";
      const port = Number(v.port);
      if (!host || !Number.isFinite(port) || port <= 0 || port > 65535) return { ok: false, status: 400, message: "host and valid port required", data: { ok: false, error: "host and valid port required" } };
      const result = await testConnection({ protocol: String(v.protocol ?? ""), host, port, username: typeof v.username === "string" ? v.username : null, password: typeof v.password === "string" ? v.password : null, isRelay: v.isRelay === true });
      if (result.ok) {
        await pool`UPDATE proxies SET active = true, last_test_at = now(), last_test_success_at = now(), last_test_success_latency_ms = ${result.latencyMs}, last_test_error = NULL WHERE host = ${host} AND port = ${port}`;
        onMutation();
        return { ok: true, status: 200, data: { ok: true, latencyMs: result.latencyMs, ...(result.egressIp === undefined ? {} : { egressIp: result.egressIp }) } };
      }
      await pool`UPDATE proxies SET active = false, last_test_at = now(), last_test_error_at = now(), last_test_error = ${result.error ?? "proxy unreachable"} WHERE host = ${host} AND port = ${port}`;
      onMutation();
      return { ok: false, status: 502, message: result.error ?? "proxy unreachable", data: { ok: false, latencyMs: result.latencyMs, error: result.error ?? "proxy unreachable" } };
    },
    async testOne(id: string) {
      const rows = (await pool`SELECT protocol, is_relay, host, port, username, password_encrypted FROM proxies WHERE id = ${id}`) as unknown as Array<Record<string, unknown>>;
      const row = rows[0];
      if (!row) return { ok: false, status: 404, code: "model_not_found" as const, message: `proxy ${id} not found` };
      const host = String(row.host ?? "");
      const port = Number(row.port);
      const result = await testConnection({ protocol: String(row.protocol ?? ""), host, port, username: row.username === null || row.username === undefined ? null : String(row.username), password: decryptProxyPassword(row.password_encrypted), isRelay: row.is_relay === true });
      if (result.ok) {
        await pool`UPDATE proxies SET active = true, last_test_at = now(), last_test_success_at = now(), last_test_success_latency_ms = ${result.latencyMs}, last_test_error = NULL WHERE id = ${id}`;
        onMutation();
        await pool`UPDATE wireguard_tunnels SET runtime_status = 'running', egress_ip = ${result.egressIp ?? null}, last_health_check_at = now(), last_error = NULL, updated_at = now() WHERE proxy_id = ${id}`;
      } else {
        await pool`UPDATE proxies SET active = false, last_test_at = now(), last_test_error_at = now(), last_test_error = ${result.error ?? "proxy unreachable"} WHERE id = ${id}`;
        onMutation();
        await pool`UPDATE wireguard_tunnels SET runtime_status = 'unhealthy', last_health_check_at = now(), last_error = ${result.error ?? "proxy unreachable"}, updated_at = now() WHERE proxy_id = ${id}`;
      }
      if (result.ok) return { ok: true, status: 200, data: { ok: true, latencyMs: result.latencyMs, proxyId: id, ...(result.egressIp === undefined ? {} : { egressIp: result.egressIp }) } };
      return { ok: false, status: 502, message: result.error ?? "proxy unreachable", data: { ok: false, latencyMs: result.latencyMs, proxyId: id, error: result.error ?? "proxy unreachable" } };
    },
  };
}
