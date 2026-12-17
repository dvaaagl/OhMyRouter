import { afterEach, describe, expect, test } from "bun:test";
import { alertAdmins, alertedRecently, resetAdminAlertsForTest, setAdminNotifier } from "./admin-alerts.js";
import { isCreditExhausted, isCreditFailure } from "./rate-limit.js";
import { parseUpstreamFailure } from "../proxy/transport/errors.js";
import { writeErrorResponse } from "../proxy/events/commit.js";
import { createInternalFailure } from "../proxy/errors.js";
import type { InternalFailure } from "../proxy/types/error-types.js";

async function failureFor(status: number, body: unknown): Promise<InternalFailure> {
  try {
    await parseUpstreamFailure(new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } }), "mordiem");
  } catch (error) {
    return error as InternalFailure;
  }
  throw new Error("expected a failure");
}

describe("credit exhaustion", () => {
  test("a 429 with an insufficient_credits code is an empty balance, not a rate limit", async () => {
    const failure = await failureFor(429, { error: { code: "insufficient_credits", message: "Rate limit exceeded" } });
    expect(failure.kind).toBe("quota_exceeded");
    expect(failure.routeScope).toBe("account");
    expect(isCreditFailure(failure)).toBe(true);
  });

  test("a balance named only in the message still gets a code", async () => {
    const failure = await failureFor(403, { error: { message: "Your account has insufficient balance" } });
    expect(failure.kind).toBe("quota_exceeded");
    expect(failure.upstream?.providerCode).toBe("insufficient_credits");
    expect(isCreditFailure(failure)).toBe(true);
  });

  test("a plain rate limit stays a rate limit", async () => {
    const failure = await failureFor(429, { error: { code: "rate_limit_exceeded", message: "Too many requests per minute" } });
    expect(failure.kind).toBe("provider_rate_limited");
    expect(isCreditFailure(failure)).toBe(false);
  });

  test("the matcher ignores unrelated statuses and text", () => {
    expect(isCreditExhausted(402)).toBe(true);
    expect(isCreditExhausted(500, "insufficient_credits")).toBe(false);
    expect(isCreditExhausted(429, "slow down")).toBe(false);
    expect(isCreditExhausted(400, null, "You are out of credits")).toBe(true);
  });
});

describe("public error responses", () => {
  const body = (response: ReturnType<typeof writeErrorResponse>) => (response.body as { value: { error: { type: string; message: string } } }).value.error;

  test("an unexpected internal failure is a retryable 503, not a bare 502", () => {
    const response = writeErrorResponse(createInternalFailure({ kind: "internal_error" }), "r1");
    expect(response.status).toBe(503);
    expect(body(response).type).toBe("provider_unavailable");
    expect(response.headers.get("retry-after")).toBe("10");
  });

  test("an upstream account without credit tells the buyer to retry, not that their quota is gone", () => {
    const response = writeErrorResponse(createInternalFailure({ kind: "quota_exceeded", statusCode: 429, retryable: true, routeScope: "account" }), "r2");
    expect(response.status).toBe(503);
    expect(body(response).type).toBe("provider_unavailable");
    expect(response.headers.get("retry-after")).toBe("60");
  });

  test("a rate limit keeps 429 and uses the upstream hint", () => {
    const now = Date.parse("2026-12-17T00:00:00Z");
    const response = writeErrorResponse(createInternalFailure({ kind: "provider_rate_limited", statusCode: 429, retryable: true, routeScope: "account", retryAt: new Date(now + 42_000).toISOString() }), "r3", now);
    expect(response.status).toBe(429);
    expect(response.headers.get("retry-after")).toBe("42");
  });

  test("a client mistake keeps its status and gets no retry hint", () => {
    const response = writeErrorResponse(createInternalFailure({ kind: "invalid_request", statusCode: 400, retryable: false, routeScope: null, safeMessage: "bad field" }), "r4");
    expect(response.status).toBe(400);
    expect(body(response).message).toBe("bad field");
    expect(response.headers.get("retry-after")).toBeNull();
  });
});

describe("admin alerts", () => {
  afterEach(() => resetAdminAlertsForTest());

  test("the same alert is sent once per quiet period", async () => {
    const sent: string[] = [];
    setAdminNotifier(async (text) => { sent.push(text); });
    expect(alertAdmins("credit:x", "a", 60_000, 1_000)).toBe(true);
    expect(alertAdmins("credit:x", "b", 60_000, 30_000)).toBe(false);
    expect(alertAdmins("credit:y", "c", 60_000, 30_000)).toBe(true);
    expect(alertAdmins("credit:x", "d", 60_000, 62_000)).toBe(true);
    await Promise.resolve();
    expect(sent).toEqual(["a", "c", "d"]);
    expect(alertedRecently("credit:x", 10_000, 63_000)).toBe(true);
    expect(alertedRecently("credit:z", 10_000, 63_000)).toBe(false);
  });
});
