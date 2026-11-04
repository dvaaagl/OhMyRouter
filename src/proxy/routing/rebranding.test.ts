import { describe, expect, test } from "bun:test";

import { createPublicPorts } from "../../bootstrap/public-ports.js";
import type { PostgresPool } from "../../persistence/pool.js";
import type { ProviderRegistry } from "../../providers/registry.js";
import { parseRebrandConfig, rebrandingFor, RebrandingStore, unknownRebrandProvider, withFallbackRoutes } from "./rebranding.js";

const entry = { id: "brand-1", target: "real/model-a" };

const storeWith = (value: unknown): RebrandingStore => new RebrandingStore((async () => (value === undefined ? [] : [{ value }])) as never);

describe("rebranding config", () => {
  test("accepts valid settings and normalizes optional fields", () => {
    expect(parseRebrandConfig({ enabled: true, brand: " omop ", entries: [{ ...entry, contextLength: 1000, capabilities: { vision: true } }] })).toEqual({
      enabled: true,
      brand: "omop",
      entries: [{ id: "brand-1", target: "real/model-a", name: "", contextLength: 1000, maxOutput: 0, vision: true }],
    });
  });

  test("refuses settings that would break routing", () => {
    expect(typeof parseRebrandConfig({ enabled: true, entries: [] })).toBe("string");
    expect(typeof parseRebrandConfig({ enabled: false, entries: [{ id: "a b", target: "x/y" }] })).toBe("string");
    expect(typeof parseRebrandConfig({ enabled: false, entries: [{ id: "a", target: "no-provider" }] })).toBe("string");
    expect(typeof parseRebrandConfig({ enabled: false, entries: [{ id: "x/y", target: "x/y" }] })).toBe("string");
    expect(typeof parseRebrandConfig({ enabled: false, entries: [entry, entry] })).toBe("string");
    expect(parseRebrandConfig({ enabled: false, entries: [] })).toEqual({ enabled: false, brand: "", entries: [] });
  });
});

describe("rebranding fallbacks", () => {
  test("keeps a clean, ordered fallback list and resolves it", async () => {
    const parsed = parseRebrandConfig({ enabled: true, entries: [{ ...entry, fallbacks: [" alt/model-b ", "real/model-a", "alt/model-b", "", "other/model-c"] }] });
    expect(parsed).toEqual({ enabled: true, brand: "", entries: [{ id: "brand-1", target: "real/model-a", name: "", contextLength: 0, maxOutput: 0, vision: false, fallbacks: ["alt/model-b", "other/model-c"] }] });
    const store = storeWith(JSON.stringify(parsed));
    await store.load();
    expect(store.resolve("brand-1")).toEqual({ kind: "target", target: "real/model-a", fallbacks: ["alt/model-b", "other/model-c"] });
  });

  test("refuses malformed or too many fallbacks", () => {
    expect(typeof parseRebrandConfig({ enabled: false, entries: [{ ...entry, fallbacks: "alt/model-b" }] })).toBe("string");
    expect(typeof parseRebrandConfig({ enabled: false, entries: [{ ...entry, fallbacks: ["no-provider"] }] })).toBe("string");
    expect(typeof parseRebrandConfig({ enabled: false, entries: [{ ...entry, fallbacks: ["a/1", "b/2", "c/3", "d/4", "e/5"] }] })).toBe("string");
  });
});

describe("rebranding store", () => {
  test("translates listed names and refuses everything else, including real names", async () => {
    const store = storeWith(JSON.stringify({ enabled: true, entries: [entry] }));
    await store.load();
    expect(store.resolve("brand-1")).toEqual({ kind: "target", target: "real/model-a", fallbacks: [] });
    expect(store.resolve("real/model-a")).toEqual({ kind: "not_found" });
  });

  test.each([
    ["disabled", JSON.stringify({ enabled: false, entries: [entry] })],
    ["empty", JSON.stringify({ enabled: true, entries: [] })],
    ["corrupt", "{not json"],
    ["invalid", JSON.stringify({ enabled: true, entries: [{ id: "", target: "" }] })],
  ])("%s settings fall back to the normal catalog", async (_name, value) => {
    const store = storeWith(value);
    await store.load();
    expect(store.isActive()).toBe(false);
    expect(store.resolve("anything")).toEqual({ kind: "inactive" });
  });
});

describe("customer-facing lists", () => {
  const registry = {
    get: (id: string) => (id === "free" ? { metadata: { credentialKind: "none" } } : { metadata: { credentialKind: "api_key" } }),
    list: () => [{ metadata: { id: "real" }, models: { list: [{ id: "model-a", displayName: "Secret Name", context: { inputTokens: 5000 } }, { id: "org/model-z" }] } }],
  } as unknown as ProviderRegistry;

  async function ports(entries: unknown[], brand = "") {
    const pool = (async (strings: TemplateStringsArray) => {
      const query = strings.join("?");
      if (query.includes("FROM store_settings")) return [{ value: JSON.stringify({ enabled: true, brand, entries }) }];
      if (query.includes("FROM provider_accounts")) return [{ provider: "real" }];
      if (query.includes("FROM custom_providers")) return [];
      if (query.includes("FROM provider_models")) return [{ provider: "real", model_id: "off", enabled: false }];
      return [];
    }) as unknown as PostgresPool;
    await rebrandingFor(pool).load();
    return createPublicPorts(pool, registry);
  }

  test("show only servable entries, without the real provider or model", async () => {
    const port = await ports([
      { id: "good", target: "real/model-a" },
      { id: "custom-context", target: "real/model-a", contextLength: 9, maxOutput: 3, vision: true },
      { id: "no-key", target: "other/model-b" },
      { id: "switched-off", target: "real/off" },
      { id: "free-tier", target: "free/model-c" },
    ], "omop");
    const models = await port.models.list({ apiKeyId: "k" });
    expect(models.map((model) => model.id)).toEqual(["custom-context", "free-tier", "good"]);
    expect(models.every((model) => model.owned_by === "omop")).toBe(true);
    const catalog = await port.publicCatalog.list();
    expect(catalog.map((model) => model.id)).toEqual(["custom-context", "free-tier", "good"]);
    expect(catalog.find((model) => model.id === "good")).toEqual({ id: "good", provider: "omop", name: null, contextTokens: 5000 });
    expect(JSON.stringify([models, catalog])).not.toContain("real");
    expect(JSON.stringify([models, catalog])).not.toContain("Secret Name");
    expect(await port.rawCatalog()).toContainEqual(expect.objectContaining({ id: "real/model-a" }));
  });

  test("the raw catalog keeps the provider on model ids that contain a slash", async () => {
    const port = await ports([{ id: "good", target: "real/model-a" }]);
    const ids = (await port.rawCatalog()).map((model) => model.id);
    expect(ids).toContain("real/org/model-z");
    expect(ids).not.toContain("org/model-z");
  });

  test("uses the default brand when none is set", async () => {
    const port = await ports([{ id: "good", target: "real/model-a" }]);
    expect((await port.models.list({ apiKeyId: "k" }))[0]?.owned_by).toBe("omop");
  });
});

describe("withFallbackRoutes", () => {
  const plan = (requestedModel: string, ids: string[]) => ({ requestedModel, candidates: ids.map((id) => ({ id, providerId: id.split("/")[0] ?? "" })) });

  test("queues fallback routes after the target's, in order, without duplicates", () => {
    const merged = withFallbackRoutes(plan("main", ["river/a::k1", "river/a::k2"]), [plan("fb1", ["free/b::x", "river/a::k1"]), plan("fb2", ["river/c::k1"])]);
    expect(merged.candidates.map((c) => c.id)).toEqual(["river/a::k1", "river/a::k2", "free/b::x", "river/c::k1"]);
    expect(merged.requestedModel).toBe("main");
  });

  test("uses the first working fallback as the base when the target has no route", () => {
    const merged = withFallbackRoutes(plan("main", []), [plan("empty", []), plan("fb2", ["free/b::x"])]);
    expect(merged.candidates.map((c) => c.id)).toEqual(["free/b::x"]);
    expect(merged.requestedModel).toBe("fb2");
  });

  test("returns the plan unchanged when fallbacks add nothing", () => {
    const original = plan("main", ["river/a::k1"]);
    expect(withFallbackRoutes(original, [plan("fb", ["river/a::k1"])])).toBe(original);
  });
});

describe("unknownRebrandProvider", () => {
  const known = (id: string): boolean => id === "river" || id === "Step";
  const config = (target: string, fallbacks?: string[]) => ({ enabled: true, brand: "", entries: [{ id: "a", target, name: "", contextLength: 0, maxOutput: 0, vision: false, ...(fallbacks ? { fallbacks } : {}) }] });

  test("accepts targets and fallbacks that start with a known provider", () => {
    expect(unknownRebrandProvider(config("river/deepseek-ai/DeepSeek-V4.1-Flash-1017", ["Step/step-5-preview"]), known)).toBeNull();
  });

  test("refuses a target whose provider was dropped, naming the fix", () => {
    const message = unknownRebrandProvider(config("deepseek-ai/DeepSeek-V4.1-Flash-1017"), known);
    expect(message).toContain('"deepseek-ai" is not one');
    expect(message).toContain("provider/deepseek-ai/DeepSeek-V4.1-Flash-1017");
  });

  test("checks fallbacks too", () => {
    expect(unknownRebrandProvider(config("river/x", ["Qwen/Qwen3.8-27B-FP8"]), known)).toContain('"Qwen" is not one');
  });
});
