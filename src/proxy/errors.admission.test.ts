import { describe, expect, test } from "bun:test";
import { admissionRejection } from "./errors.js";
import { normalizeInternalFailure } from "./types/error-types.js";

describe("admission rejections", () => {
  test("keep their own message and are not relabelled as provider failures", () => {
    const failure = admissionRejection({ kind: "quota_exceeded", safeMessage: "API key token balance is used up. Top up from the Telegram bot." });
    const normalized = normalizeInternalFailure(failure, { statusCode: 429 } as never);
    expect(normalized.statusCode).toBe(429);
    expect(normalized.safeMessage).toContain("token balance is used up");
    expect(normalized.source).toBe("client");
  });

  test("a suspended key is 403 authorization_denied with its message", () => {
    const failure = normalizeInternalFailure(admissionRejection({ kind: "key_suspended", safeMessage: "API key suspended for exceeding fair use." }));
    expect(failure.kind).toBe("authorization_denied");
    expect(failure.statusCode).toBe(403);
    expect(failure.safeMessage).toContain("suspended");
  });
});
