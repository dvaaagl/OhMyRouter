import { describe, expect, test } from "bun:test";
import { createPublicPorts } from "./public-ports.js";
import type { ProviderRegistry } from "../providers/registry.js";
import type { PostgresPool } from "../persistence/pool.js";

const registry = {
  list: () => [
    { metadata: { id: "anthropic" }, models: { list: [{ id: "claude-a", displayName: "Claude A", context: { inputTokens: 1000 } }, { id: "claude-off" }] } },
    { metadata: { id: "unsold" }, models: { list: [{ id: "free-model" }] } },
  ],
} as unknown as ProviderRegistry;

function fakePool(): PostgresPool {
  return ((strings: TemplateStringsArray) => {
    const query = strings.join("?");
    if (query.includes("FROM provider_accounts")) return Promise.resolve([{ provider: "anthropic" }, { provider: "step" }, { provider: "orphan" }]);
    if (query.includes("FROM custom_providers")) return Promise.resolve([{ id: "uuid-step", slug: "step", models_json: [{ id: "step-json" }, "step-text"] }]);
    if (query.includes("FROM provider_models")) {
      return Promise.resolve([
        { provider: "anthropic", model_id: "claude-off", enabled: false },
        { provider: "uuid-step", model_id: "step-db", enabled: true },
        { provider: "uuid-step", model_id: "step-off", enabled: false },
        { provider: "uuid-gone", model_id: "stale", enabled: true },
      ]);
    }
    return Promise.resolve([]);
  }) as unknown as PostgresPool;
}

describe("public catalog port", () => {
  test("lists only sellable models and resolves custom provider ids to slugs", async () => {
    const entries = await createPublicPorts(fakePool(), registry).publicCatalog.list();

    expect(entries.map((entry) => entry.id)).toEqual(["anthropic/claude-a", "step/step-db", "step/step-json", "step/step-text"]);
    expect(entries[0]).toEqual({ id: "anthropic/claude-a", provider: "anthropic", name: "Claude A", contextTokens: 1000 });
  });
});
