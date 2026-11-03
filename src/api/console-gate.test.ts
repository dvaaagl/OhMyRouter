import { describe, expect, test } from "bun:test";

import { CONSOLE_GATE_COOKIE, createConsoleGate } from "./console-gate.js";

const KEY = "k3y-for-tests-0123456789";
const gate = createConsoleGate({ CONSOLE_ACCESS_KEY: KEY })!;
const req = (path: string, cookie?: string): Request => new Request(`http://127.0.0.1:12800${path}`, cookie === undefined ? {} : { headers: { cookie } });

function cookieFrom(response: Response): string {
  return (response.headers.get("set-cookie") ?? "").split(";")[0] ?? "";
}

describe("console gate", () => {
  test("is off without a key", () => {
    expect(createConsoleGate({})).toBeNull();
  });

  test("rejects a short key at startup", () => {
    expect(() => createConsoleGate({ CONSOLE_ACCESS_KEY: "short" })).toThrow();
  });

  test("hides every console page and API without the key", () => {
    for (const path of ["/console", "/console/login", "/console/api/login", "/dashboard"]) {
      expect(gate.handle(req(path))?.status).toBe(404);
    }
  });

  test("leaves public routes alone", () => {
    for (const path of ["/", "/v1/models", "/v1/payments/webhook", "/health", "/share/abc", "/assets/app.js"]) {
      expect(gate.handle(req(path))).toBeNull();
    }
  });

  test("the right key sets a cookie and removes the key from the URL", () => {
    const response = gate.handle(req(`/console/login?access=${KEY}&next=1`))!;
    expect(response.status).toBe(302);
    expect(response.headers.get("location")).toBe("/console/login?next=1");
    expect(response.headers.get("set-cookie")).toContain("HttpOnly");
    expect(cookieFrom(response)).not.toContain(KEY);
  });

  test("a wrong key looks like any unknown route", () => {
    expect(gate.handle(req("/console/login?access=wrong-key-value-123456"))?.status).toBe(404);
  });

  test("the cookie lets the console and its API through", () => {
    const cookie = cookieFrom(gate.handle(req(`/console?access=${KEY}`))!);
    expect(gate.handle(req("/console/login", cookie))).toBeNull();
    expect(gate.handle(req("/console/api/login", cookie))).toBeNull();
  });

  test("a forged or old cookie is refused", () => {
    expect(gate.handle(req("/console", `${CONSOLE_GATE_COOKIE}=forged`))?.status).toBe(404);
    const other = createConsoleGate({ CONSOLE_ACCESS_KEY: "another-key-0123456789" })!;
    const oldCookie = cookieFrom(other.handle(req("/console?access=another-key-0123456789"))!);
    expect(gate.handle(req("/console", oldCookie))?.status).toBe(404);
  });

  test("marks the cookie Secure behind HTTPS", () => {
    const response = gate.handle(new Request(`http://127.0.0.1/console?access=${KEY}`, { headers: { "x-forwarded-proto": "https" } }))!;
    expect(response.headers.get("set-cookie")).toContain("Secure");
  });
});
