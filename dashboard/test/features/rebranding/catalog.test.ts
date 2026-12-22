import { describe, expect, test } from "vitest";

import { entryMatches, groupByProvider, matchModels, modelsToLoad, suggestedName } from "../../../src/features/rebranding/catalog";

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

describe("model search", () => {
  const models = [
    { id: "SubQ/subq-savant-1.4", provider: "SubQ" },
    { id: "SubQ/subq-savant-latest", provider: "SubQ" },
    { id: "sensenova/sensenova-6.8-flash", provider: "sensenova" },
    { id: "mistral/voxtral-mini-2602", provider: "mistral" },
  ];

  test("every typed word must appear, in any order", () => {
    expect(matchModels(models, "1.4 sav").map((model) => model.id)).toEqual(["SubQ/subq-savant-1.4"]);
    expect(matchModels(models, "  ").length).toBe(4);
    expect(matchModels(models, "nothing-like-this")).toEqual([]);
  });

  test("filters by provider and leaves out excluded models", () => {
    expect(matchModels(models, "", "SubQ").map((model) => model.id)).toEqual(["SubQ/subq-savant-1.4", "SubQ/subq-savant-latest"]);
    expect(matchModels(models, "savant", null, new Set(["SubQ/subq-savant-1.4"])).map((model) => model.id)).toEqual(["SubQ/subq-savant-latest"]);
  });

  test("names that start with the query rank first", () => {
    expect(matchModels(models, "sense")[0]?.id).toBe("sensenova/sensenova-6.8-flash");
    expect(matchModels([{ id: "x/aa-flash", provider: "x" }, { id: "y/flash-lite", provider: "y" }], "flash")[0]?.id).toBe("y/flash-lite");
  });
});

describe("rebrand list search", () => {
  const entries = [
    { id: "savant-pro", target: "SubQ/subq-savant-1.4", fallbacks: ["sensenova/sensenova-6.8-flash"] },
    { id: "flash", target: "deepseek/deepseek-v4.1-flash" },
    { id: "", target: "" },
  ];

  test("matches the customer name, the real model and fallbacks, keeping positions", () => {
    expect(entryMatches(entries, "savant").map((row) => row.index)).toEqual([0, 2]);
    expect(entryMatches(entries, "sensenova").map((row) => row.index)).toEqual([0, 2]);
    expect(entryMatches(entries, "deepseek flash").map((row) => row.index)).toEqual([1, 2]);
    expect(entryMatches(entries, "").map((row) => row.index)).toEqual([0, 1, 2]);
  });
});
