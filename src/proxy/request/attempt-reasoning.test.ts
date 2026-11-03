import { describe, expect, test } from "bun:test";
import { withoutUnsupportedReasoning } from "./attempt.js";
import { capabilitiesOf, modelOf } from "../types/provider.js";
import type { Adapter, ProxyRequest } from "../types/request.js";

function adapterWith(models: ReturnType<typeof modelOf>[]): Pick<Adapter, "models"> {
  return { models: { list: models, get: (id: string) => models.find((model) => model.id === id) ?? null } };
}

const plain = capabilitiesOf({ surfaces: ["openai-chat"], reasoning: false });
const thinking = capabilitiesOf({ surfaces: ["openai-chat"], reasoning: true });

function request(overrides: Partial<ProxyRequest>): ProxyRequest {
  return { model: "m", reasoning: "enabled", reasoningConfig: { effort: "high" }, wirePayload: { model: "m", reasoning_effort: "high", reasoning: { effort: "high" }, thinking: { type: "enabled" }, temperature: 0.2 }, ...overrides } as unknown as ProxyRequest;
}

describe("withoutUnsupportedReasoning", () => {
  test("strips reasoning for a listed model without reasoning support", () => {
    const result = withoutUnsupportedReasoning(adapterWith([modelOf("m", "m", plain)]), "m", request({}));
    expect(result.reasoning).toBe("default");
    expect(result.reasoningConfig).toBeUndefined();
    expect(result.wirePayload).toEqual({ model: "m", temperature: 0.2 });
  });

  test("keeps reasoning for a model that supports it", () => {
    const input = request({});
    expect(withoutUnsupportedReasoning(adapterWith([modelOf("m", "m", thinking)]), "m", input)).toBe(input);
  });

  test("keeps reasoning for a model missing from the listed catalog", () => {
    const input = request({});
    expect(withoutUnsupportedReasoning(adapterWith([]), "m", input)).toBe(input);
  });

  test("leaves requests without a reasoning hint untouched", () => {
    const input = request({ reasoning: "default", reasoningConfig: undefined });
    expect(withoutUnsupportedReasoning(adapterWith([modelOf("m", "m", plain)]), "m", input)).toBe(input);
  });
});
