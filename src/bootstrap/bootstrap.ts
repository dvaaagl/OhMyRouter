import type { Elysia } from "elysia";

import { createProxyPort as createProxyPortFromModule } from "./proxy-port.js";
import { createApplication, type ApplicationPorts, type PersistencePorts } from "./application.js";
import { createPostgresPersistence } from "./persistence.js";
import { bindConnectionServer } from "../api/connection-timeout.js";
import { cancelScheduledGc, getInFlightCount, scheduleGlobalGc } from "../runtime/in-flight.js";
import { loadRuntimeConfig, type RuntimeConfig } from "../runtime/runtime.js";
import { createMontanaConfigRuntime } from "../runtime/montana-config.js";
import { isWeakConsolePassword } from "../console/services/console-password.js";
import type { PostgresPool } from "../persistence/pool.js";

/**
 * Refuses to serve in production while the console password is one that is guessed
 * first; elsewhere it only warns, so local development keeps working.
 *
 * @param pool PostgreSQL pool.
 * @param env Environment.
 * @throws When NODE_ENV is production and the password is weak.
 */
async function assertConsolePasswordSafe(pool: PostgresPool, env: Record<string, string | undefined>): Promise<void> {
  const rows = (await pool`SELECT password_hash FROM settings WHERE id = 1`.catch(() => [])) as unknown as Array<{ password_hash: string | null }>;
  if (!(await isWeakConsolePassword(rows[0]?.password_hash ?? null))) return;
  const message = "The console password is too easy to guess. Change it with: CONSOLE_NEW_PASSWORD='<long random password>' bun run console:password";
  if (env.NODE_ENV?.trim() === "production") throw new Error(message);
  console.warn(`[security] ${message}`);
}

export interface StartOptions {
  readonly env?: Record<string, string | undefined>;
  readonly createPersistence?: (config: RuntimeConfig) => Promise<PersistencePorts> | PersistencePorts;
  readonly createApplicationPorts?: (persistence: PersistencePorts, config: RuntimeConfig) => Promise<ApplicationPorts> | ApplicationPorts;
}

export async function startServer(options: StartOptions = {}): Promise<{ readonly app: Elysia; readonly stop: () => Promise<void> }> {
  const config = loadRuntimeConfig(options.env);
  const montana = await createMontanaConfigRuntime({ configDir: options.env?.MONTANA_CONFIG_DIR });

  let persistence: PersistencePorts;
  try {
    persistence = options.createPersistence ? await options.createPersistence(config) : await createPostgresPersistence(config);
  } catch (error) {
    await montana.close();
    throw error;
  }

  const appPorts: ApplicationPorts = options.createApplicationPorts
    ? await options.createApplicationPorts(persistence, config)
    : {
        proxy: await createProxyPortFromModule(
          persistence.pool,
          config,
          persistence.registry,
          persistence.telemetry,
          persistence.routeRepositories,
          persistence.abuseMonitor,
        ),
      };

  const application = createApplication({ config, persistence, application: appPorts });

  // Elysia fetch handler is compatible with Bun.serve — await readiness already ensured via persistence lifecycle.
  const readiness = await persistence.readiness();
  if (!readiness.ok) throw new Error(`persistence not ready: ${readiness.reason ?? "unknown"}`);
  if (options.createPersistence === undefined) await assertConsolePasswordSafe(persistence.pool, options.env ?? Bun.env);

  const server = Bun.serve({
    hostname: config.host,
    port: config.port,
    idleTimeout: 30,
    fetch: (request, bunServer) => {
      bindConnectionServer(request, bunServer);
      return application.app.fetch(request);
    },
  });
  // Tests pass their own persistence and never poll Telegram with a real token.
  if (options.createPersistence === undefined && Bun.env.NODE_ENV !== "test") {
    persistence.telegram?.start();
    persistence.proxyHealth?.start();
  }
  const gcTimer = config.limits.gcIntervalMs > 0
    ? setInterval(() => scheduleGlobalGc(), config.limits.gcIntervalMs)
    : null;
  gcTimer?.unref();

  console.log(
    `[cartethyia] listening on ${server.url} coordination=${persistence.coordination.kind}${
      persistence.coordination.degraded()
        ? " (degraded: redis configured but unreachable, using local fallback)"
        : ""
    }`,
  );

  let stopping = false;
  const stop = async (): Promise<void> => {
    if (stopping) return;
    stopping = true;
    if (gcTimer !== null) clearInterval(gcTimer);
    cancelScheduledGc();
    server.stop();
    const drainDeadline = Date.now() + 10_000;
    while (getInFlightCount() > 0 && Date.now() < drainDeadline) await Bun.sleep(50);
    try { await persistence.telegram?.stop(); } catch {}
    try { await persistence.close(); } catch {}
    try { await montana.close(); } catch {}
  };

  const onSignal = (): void => {
    void stop().finally(() => process.exit(0));
  };
  process.on("SIGTERM", onSignal);
  process.on("SIGINT", onSignal);

  return { app: application.app, stop };
}
