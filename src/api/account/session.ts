import { createHash, createHmac, timingSafeEqual } from "node:crypto";

/** Name of the customer-portal session cookie. */
export const ACCOUNT_COOKIE = "omr_account";
/** How long a portal session lasts. */
export const ACCOUNT_SESSION_MS = 7 * 86_400_000;

/** What a valid session token says. */
export interface AccountSessionClaims {
  /** API key id the session belongs to. */
  readonly apiKeyId: string;
  /** Short fingerprint of the key hash at login; a rotated key no longer matches. */
  readonly fingerprint: string;
  /** Expiry, epoch milliseconds. */
  readonly expiresAt: number;
}

const b64 = (value: Buffer | string): string => Buffer.from(value).toString("base64url");

/**
 * Fingerprint of a stored key hash. Sessions carry it so rotating a key signs out every
 * other browser that logged in with the old secret.
 *
 * @param keyHash The `api_keys.key_hash` value.
 * @returns 16 hex characters.
 */
export function keyFingerprint(keyHash: string): string {
  return createHash("sha256").update(`omr-account:${keyHash}`).digest("hex").slice(0, 16);
}

/**
 * Derives the signing key for portal sessions from the app's encryption key, so no new
 * secret has to be configured and console sessions never share a key with customers.
 *
 * @param encryptionKey Key from `resolveEncryptionKey()`.
 * @returns A 32-byte HMAC key.
 */
export function accountSigningKey(encryptionKey: Buffer): Buffer {
  return createHash("sha256").update(encryptionKey).update("omr-account-session-v1").digest();
}

/**
 * Signs a session token: `payload.signature`, both base64url.
 *
 * @param claims Session claims.
 * @param signingKey Key from `accountSigningKey`.
 * @returns The cookie value.
 */
export function signAccountSession(claims: AccountSessionClaims, signingKey: Buffer): string {
  const payload = b64(JSON.stringify({ k: claims.apiKeyId, f: claims.fingerprint, e: claims.expiresAt }));
  const signature = b64(createHmac("sha256", signingKey).update(payload).digest());
  return `${payload}.${signature}`;
}

/**
 * Verifies a session token's signature and expiry. The caller still checks that the key
 * exists, is not revoked and still has the same fingerprint.
 *
 * @param token Cookie value.
 * @param signingKey Key from `accountSigningKey`.
 * @param now Current time in milliseconds.
 * @returns The claims, or null when the token is forged, malformed or expired.
 */
export function verifyAccountSession(token: string, signingKey: Buffer, now = Date.now()): AccountSessionClaims | null {
  if (token.length > 512) return null;
  const dot = token.indexOf(".");
  if (dot <= 0 || dot !== token.lastIndexOf(".")) return null;
  const payload = token.slice(0, dot);
  const given = Buffer.from(token.slice(dot + 1), "base64url");
  const expected = createHmac("sha256", signingKey).update(payload).digest();
  if (given.length !== expected.length || !timingSafeEqual(given, expected)) return null;
  let parsed: unknown;
  try {
    parsed = JSON.parse(Buffer.from(payload, "base64url").toString("utf8"));
  } catch {
    return null;
  }
  if (typeof parsed !== "object" || parsed === null) return null;
  const { k, f, e } = parsed as { k?: unknown; f?: unknown; e?: unknown };
  if (typeof k !== "string" || typeof f !== "string" || typeof e !== "number") return null;
  if (e <= now) return null;
  return { apiKeyId: k, fingerprint: f, expiresAt: e };
}

/**
 * Reads one cookie from a request.
 *
 * @param request Incoming request.
 * @param name Cookie name.
 * @returns The value, or null.
 */
export function readCookie(request: Request, name: string): string | null {
  const header = request.headers.get("cookie");
  if (header === null) return null;
  for (const part of header.split(";")) {
    const eq = part.indexOf("=");
    if (eq === -1) continue;
    if (part.slice(0, eq).trim() === name) return decodeURIComponent(part.slice(eq + 1).trim());
  }
  return null;
}

/**
 * Builds the Set-Cookie header for a session, or for clearing it.
 *
 * @param value Token, or null to clear.
 * @param secure Add `Secure` (HTTPS).
 * @param maxAgeSeconds Lifetime when setting.
 * @returns Header value.
 */
export function sessionCookie(value: string | null, secure: boolean, maxAgeSeconds = ACCOUNT_SESSION_MS / 1000): string {
  const base = `${ACCOUNT_COOKIE}=${value === null ? "" : encodeURIComponent(value)}; Path=/account; HttpOnly; SameSite=Strict`;
  return `${base}${secure ? "; Secure" : ""}; Max-Age=${value === null ? 0 : Math.floor(maxAgeSeconds)}`;
}
