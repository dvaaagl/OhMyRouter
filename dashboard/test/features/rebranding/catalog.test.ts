import { describe, expect, test } from "vitest";

import { groupByProvider, modelsToLoad, suggestedName } from "../../../src/features/rebranding/catalog";

const catalog = [
  { id: "step/step-5-preview", provider: "step" },
  { id: "step/step-3.7-flash", provider: "step" },
  { id: "river/deepseek-ai/DeepSeek V4", provider: "river" },
];

describe("rebranding catalog helpers", () => {
  test("suggests the model part with characters customers can send", () => {
    expect(suggestedName("step/step-5-preview")).toBe("step-5-preview");
    expect(suggestedName("river/deepseek-ai/DeepSeek V4")).toBe("deepseek-ai/DeepSeek-V4");
  });

  test("loads every active model once", () => {
    expect(modelsToLoad(catalog, []).map((row) => row.target)).toEqual(catalog.map((row) => row.id));
    expect(modelsToLoad(catalog, modelsToLoad(catalog, []))).toEqual([]);
  });

  test("keeps existing rows and resolves name clashes across providers", () => {
    const loaded = modelsToLoad([...catalog, { id: "other/step-5-preview", provider: "other" }], [{ id: "my-name", target: "step/step-5-preview" }, { id: "step-3.7-flash", target: "x/y" }]);
    expect(loaded.map((row) => row.target)).not.toContain("step/step-5-preview");
    expect(loaded).toContainEqual({ id: "step-step-3.7-flash", target: "step/step-3.7-flash" });
    expect(loaded).toContainEqual({ id: "step-5-preview", target: "other/step-5-preview" });
  });

  test("groups models by provider in name order", () => {
    expect(groupByProvider(catalog).map((group) => [group.provider, group.models.length])).toEqual([["river", 1], ["step", 2]]);
  });
});
