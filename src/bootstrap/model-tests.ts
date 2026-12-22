import { createProbeService } from "../console/services/probe.js";
import type { PostgresPool } from "../persistence/pool.js";
import type { TelemetryPipeline } from "../persistence/telemetry/pipeline.js";
import type { ProviderRegistry } from "../providers/registry.js";
import { rebrandingFor } from "../proxy/routing/rebranding.js";
import { createModelTests, type ModelTests } from "../telegram/model-tests.js";

/**
 * Live tests of every rebranded model, sent the same way as the console's model test.
 *
 * @param pool PostgreSQL pool.
 * @param registry Provider registry.
 * @param getAccountCredential Reads a provider key.
 * @param telemetry Telemetry pipeline, so test requests show in the request log like console tests.
 * @returns Tests for the Telegram status board.
 */
export function rebrandModelTests(pool: PostgresPool, registry: ProviderRegistry, getAccountCredential: (accountId: string) => Promise<string | null>, telemetry: TelemetryPipeline): ModelTests {
  const probe = createProbeService(registry, getAccountCredential, pool, telemetry);
  return createModelTests({
    targets: () => {
      const config = rebrandingFor(pool).get();
      return config.enabled ? config.entries : [];
    },
    test: async (provider, model) => {
      const result = await probe.test({ provider, model });
      return result.ok && (result.data as { readonly ok?: unknown } | undefined)?.ok === true;
    },
  });
}
