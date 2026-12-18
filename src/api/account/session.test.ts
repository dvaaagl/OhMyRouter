import { describe, expect, test } from "bun:test";
import { accountSigningKey, keyFingerprint, readCookie, sessionCookie, signAccountSession, verifyAccountSession } from "./session.js";

const KEY = accountSigningKey(Buffer.alloc(32, 7));
const NOW = 1_800_000_000_000;

describe("account session", () => {
  test("round-trips claims signed with the same key", () => {
    const token = signAccountSession({ apiKeyId: "key-1", fingerprint: keyFingerprint("hash"), expiresAt: NOW + 1000 }, KEY);
    expect(verifyAccountSession(token, KEY, NOW)).toEqual({ apiKeyId: "key-1", fingerprint: keyFingerprint("hash"), expiresAt: NOW + 1000 });
  });

  test("rejects expired, tampered, foreign-key and malformed tokens", () => {
    const token = signAccountSession({ apiKeyId: "key-1", fingerprint: "f", expiresAt: NOW + 1000 }, KEY);
    expect(verifyAccountSession(token, KEY, NOW + 1000)).toBeNull();
    const [payload, signature] = token.split(".");
    const forged = Buffer.from(JSON.stringify({ k: "key-2", f: "f", e: NOW + 1000 })).toString("base64url");
    expect(verifyAccountSession(`${forged}.${signature}`, KEY, NOW)).toBeNull();
    expect(verifyAccountSession(token, accountSigningKey(Buffer.alloc(32, 8)), NOW)).toBeNull();
    expect(verifyAccountSession(`${payload}`, KEY, NOW)).toBeNull();
    expect(verifyAccountSession("a.b.c", KEY, NOW)).toBeNull();
    expect(verifyAccountSession("x".repeat(600), KEY, NOW)).toBeNull();
  });

  test("a new key hash gives a new fingerprint", () => {
    expect(keyFingerprint("old")).not.toBe(keyFingerprint("new"));
    expect(keyFingerprint("old")).toHaveLength(16);
  });

  test("cookie is HttpOnly, Strict and scoped to /account", () => {
    const set = sessionCookie("tok", true);
    expect(set).toContain("HttpOnly");
    expect(set).toContain("SameSite=Strict");
    expect(set).toContain("Path=/account");
    expect(set).toContain("Secure");
    expect(sessionCookie(null, false)).toContain("Max-Age=0");
    expect(sessionCookie(null, false)).not.toContain("Secure");
  });

  test("reads one cookie among several", () => {
    const request = new Request("http://x/", { headers: { cookie: "a=1; omr_account=abc.def; b=2" } });
    expect(readCookie(request, "omr_account")).toBe("abc.def");
    expect(readCookie(request, "missing")).toBeNull();
  });
});
