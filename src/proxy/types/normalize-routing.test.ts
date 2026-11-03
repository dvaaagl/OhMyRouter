import { describe, expect, test } from "bun:test";
import { normalizeInternalFailure, type InternalFailure } from "./error-types.js";

describe("normalizeInternalFailure keeps routing messages", () => {
  const routing = (kind: "model_not_found" | "capability_unsupported", safeMessage: string): InternalFailure => ({
    statusCode: kind === "model_not_found" ? 404 : 400,
    kind,
    retryable: false,
    routeScope: null,
    source: "internal",
    safeMessage,
    retryAt: null,
    failureCode: null,
    upstream: null,
  }) as InternalFailure;

  test("a key-ACL denial is not relabelled as a provider failure", () => {
    const message = 'Model "glm-5.2" is not enabled for this API key.';
    const result = normalizeInternalFailure(routing("model_not_found", message));
    expect(result.safeMessage).toBe(message);
    expect(result.safeMessage).not.toContain("Provider request failed");
  });

  test("a capability rejection keeps its explanation", () => {
    const message = "no candidate supports required capabilities for x (missing: tools)";
    expect(normalizeInternalFailure(routing("capability_unsupported", message)).safeMessage).toBe(message);
  });
});
