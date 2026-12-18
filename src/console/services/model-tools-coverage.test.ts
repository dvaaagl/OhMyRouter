// Guards the console's per-provider model tools (Probe, Test all, Detect context, Detect context all).
// The console pages are generic over the registry, so these tools reach every provider as long as each
// adapter can run one chat. A provider or bridge added later that cannot do that fails here.
import { expect, test } from "bun:test";
import { createDefaultRegistry } from "../../providers/default-registry.js";
import { CustomProviderAdapter } from "../../providers/api-key/custom-provider.js";
import { createContextProbeService } from "./context-probe.js";
import type { PostgresPool } from "../../persistence/pool.js";

/** A pool with no accounts and no models, so no request ever leaves the test. */
const emptyPool = ((..._args: unknown[]) => Promise.resolve([])) as unknown as PostgresPool;

test("every registered provider can run the model test and context detection", async () => {
  const registry = await createDefaultRegistry();
  const adapters = registry.list();
  expect(adapters.length).toBeGreaterThan(0);
  for (const adapter of adapters) {
    const id = adapter.metadata.id;
    const callable = adapter as unknown as { call?: unknown; rawChat?: unknown; resolveTarget?: unknown; mapError?: unknown; models?: { get?: unknown } };
    expect({ id, call: typeof callable.call }).toEqual({ id, call: "function" });
    expect({ id, resolveTarget: typeof callable.resolveTarget }).toEqual({ id, resolveTarget: "function" });
    expect({ id, mapError: typeof callable.mapError }).toEqual({ id, mapError: "function" });
    expect({ id, modelsGet: typeof callable.models?.get }).toEqual({ id, modelsGet: "function" });
  }
});

test("custom providers (and anything added from the console) carry the raw chat that context detection uses", () => {
  expect(typeof (CustomProviderAdapter.prototype as unknown as { rawChat?: unknown }).rawChat).toBe("function");
});

test("context detection accepts every registered provider instead of refusing it as unsupported", async () => {
  const registry = await createDefaultRegistry();
  const service = createContextProbeService(registry, emptyPool);
  for (const adapter of registry.list()) {
    // Providers that need no account would start a real probe; their path is the same adapter call checked above.
    if (adapter.metadata.credentialKind === "none") continue;
    const id = adapter.metadata.id;
    const result = await service.start({ provider: id, model: `${id}/any-model` });
    // With no account stored the only acceptable refusal is "add an account", never "unsupported provider".
    expect({ id, code: result.code, status: result.status }).toEqual({ id, code: "invalid_request", status: 400 });
    expect(result.message ?? "").toContain("no active account");
  }
});

test("context detection still refuses a provider that does not exist", async () => {
  const service = createContextProbeService(await createDefaultRegistry(), emptyPool);
  const result = await service.start({ provider: "no-such-provider", model: "x" });
  expect(result.status).toBe(404);
});
