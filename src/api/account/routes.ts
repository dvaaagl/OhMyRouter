import { Elysia } from "elysia";
import { applySecurityHeaders, deploymentIsHttps } from "../errors.js";
import type { AccountKeyRow, AccountService } from "./service.js";
import { ACCOUNT_COOKIE, ACCOUNT_SESSION_MS, readCookie, sessionCookie, signAccountSession, verifyAccountSession } from "./session.js";

/** Abuse controls shared with the rest of the public surface. */
export interface AccountGuardPorts {
  readonly clientIp: (request: Request) => string | null;
  readonly isBanned: (ip: string) => Promise<boolean>;
  readonly touch: (ip: string, scope: "account" | "account-login", limitPerMinute: number) => Promise<{ readonly count: number }>;
}

/** Dependencies of the customer portal API. */
export interface AccountRouterOptions {
  readonly service: AccountService;
  readonly signingKey: Buffer;
  readonly guard: AccountGuardPorts;
  readonly now?: () => number;
}

/** Requests per minute per IP for the whole portal API. */
const API_PER_MINUTE = 120;
/** Login attempts per minute per IP; each one is a guess at a secret. */
const LOGIN_PER_MINUTE = 8;

function json(data: unknown, status = 200, extra?: Headers): Response {
  const headers = extra ?? new Headers();
  headers.set("content-type", "application/json; charset=utf-8");
  applySecurityHeaders(headers, { noStore: true });
  return new Response(JSON.stringify(data), { status, headers });
}

function fail(status: number, code: string, message: string): Response {
  return json({ error: { code, message } }, status);
}

function isSecure(request: Request): boolean {
  if (deploymentIsHttps() || new URL(request.url).protocol === "https:") return true;
  return (request.headers.get("x-forwarded-proto") ?? "").split(",")[0]?.trim() === "https";
}

/** A cross-site form or script cannot send JSON with a matching Origin; SameSite=Strict covers the rest. */
function sameOrigin(request: Request): boolean {
  const origin = request.headers.get("origin");
  if (origin === null) return true;
  try {
    const host = request.headers.get("x-forwarded-host") ?? request.headers.get("host") ?? new URL(request.url).host;
    return new URL(origin).host === host.split(",")[0]?.trim();
  } catch {
    return false;
  }
}

async function readBody(request: Request, parsed: unknown): Promise<Record<string, unknown>> {
  if (parsed !== undefined && parsed !== null && typeof parsed === "object") return parsed as Record<string, unknown>;
  try {
    const value: unknown = await request.json();
    return value !== null && typeof value === "object" ? (value as Record<string, unknown>) : {};
  } catch {
    return {};
  }
}

/**
 * Answers one portal API request. Kept free of Elysia so it can be tested with plain Requests.
 *
 * @param options Service, signing key and guards.
 * @param request Incoming request.
 * @param parsedBody Body Elysia already parsed, if any.
 * @returns The response.
 */
export async function handleAccountRequest(options: AccountRouterOptions, request: Request, parsedBody?: unknown): Promise<Response> {
  const { service, signingKey, guard } = options;
  const now = options.now ?? Date.now;
  const url = new URL(request.url);
  const path = url.pathname.slice("/account/api".length) || "/";
  const method = request.method.toUpperCase();

  const ip = guard.clientIp(request);
  if (ip !== null) {
    if (await guard.isBanned(ip).catch(() => false)) return fail(403, "ip_banned", "Access denied.");
    const { count } = await guard.touch(ip, "account", API_PER_MINUTE).catch(() => ({ count: 0 }));
    if (count > API_PER_MINUTE) return fail(429, "rate_limited", "Too many requests. Wait a minute.");
  }
  if (method !== "GET" && method !== "HEAD") {
    if (!sameOrigin(request)) return fail(403, "bad_origin", "Cross-site request refused.");
    if (!(request.headers.get("content-type") ?? "").includes("application/json")) return fail(415, "json_required", "Send JSON.");
  }

  const secure = isSecure(request);
  const issue = (apiKeyId: string, fingerprint: string): Headers => {
    const headers = new Headers();
    headers.set("set-cookie", sessionCookie(signAccountSession({ apiKeyId, fingerprint, expiresAt: now() + ACCOUNT_SESSION_MS }, signingKey), secure));
    return headers;
  };

  if (path === "/login" && method === "POST") {
    if (ip !== null) {
      const { count } = await guard.touch(ip, "account-login", LOGIN_PER_MINUTE).catch(() => ({ count: 0 }));
      if (count > LOGIN_PER_MINUTE) return fail(429, "rate_limited", "Too many attempts. Wait a minute.");
    }
    const body = await readBody(request, parsedBody);
    const claims = typeof body.key === "string" ? await service.login(body.key) : null;
    // One message for every failure, so the answer never tells which keys exist.
    if (claims === null) return fail(401, "invalid_key", "That API key is not valid.");
    return json({ ok: true }, 200, issue(claims.apiKeyId, claims.fingerprint));
  }
  if (path === "/logout" && method === "POST") {
    const headers = new Headers();
    headers.set("set-cookie", sessionCookie(null, secure));
    return json({ ok: true }, 200, headers);
  }

  const token = readCookie(request, ACCOUNT_COOKIE);
  const claims = token === null ? null : verifyAccountSession(token, signingKey, now());
  const row: AccountKeyRow | null = claims === null ? null : await service.resolve(claims);
  if (row === null) {
    const headers = new Headers();
    if (token !== null) headers.set("set-cookie", sessionCookie(null, secure));
    return json({ error: { code: "signed_out", message: "Sign in with your API key." } }, 401, headers);
  }

  const result = (value: { ok: boolean; code?: string; message?: string }, status = 400): Response =>
    value.ok ? json(value) : json({ error: { code: value.code, message: value.message } }, value.code === "not_managed" || value.code === "expired" ? 403 : status);

  if (method === "GET") {
    switch (path) {
      case "/me":
        return json(await service.overview(row));
      case "/usage":
        return json(await service.usage(row, Number(url.searchParams.get("days") ?? 7)));
      case "/requests": {
        const cursorRaw = url.searchParams.get("cursor");
        const cursor = cursorRaw !== null && /^\d+$/.test(cursorRaw) ? Number(cursorRaw) : null;
        return json(await service.requests(row, { cursor, errorsOnly: url.searchParams.get("errors") === "1" }));
      }
      case "/ips":
        return json(await service.ips(row));
      case "/models":
        return json(await service.models(row));
      case "/orders":
        return json(await service.orders(row));
      case "/export.csv": {
        const headers = new Headers({
          "content-type": "text/csv; charset=utf-8",
          "content-disposition": `attachment; filename="oh-my-router-${row.keyPrefix.replace(/[^\w-]/g, "")}-requests.csv"`,
        });
        applySecurityHeaders(headers, { noStore: true });
        return new Response(await service.exportCsv(row), { headers });
      }
      default:
        return fail(404, "not_found", "Not found.");
    }
  }

  if (method === "POST") {
    const body = await readBody(request, parsedBody);
    switch (path) {
      case "/key/reveal":
        return result(await service.reveal(row), 409);
      case "/key/rotate": {
        const rotated = await service.rotate(row);
        if (!rotated.ok) return result(rotated);
        // This browser stays signed in; every other session of the old key ends.
        return json({ ok: true, key: rotated.key }, 200, issue(row.id, rotated.fingerprint));
      }
      case "/key/pause":
        return result(await service.setActive(row, false));
      case "/key/resume":
        return result(await service.setActive(row, true));
      case "/key/rename":
        return result(await service.rename(row, typeof body.name === "string" ? body.name : ""));
      case "/key/unban":
        return result(await service.unban(row));
      case "/key/unbind-ip": {
        const ip = typeof body.ip === "string" && body.ip.trim().length > 0 && body.ip.length <= 64 ? body.ip.trim() : null;
        const unbound = await service.unbindIp(row, ip);
        return result(unbound, !unbound.ok && unbound.code === "limit_reached" ? 429 : 409);
      }
      case "/key/test":
        return result(await service.test(row, typeof body.model === "string" ? body.model : null), 502);
      default:
        return fail(404, "not_found", "Not found.");
    }
  }
  return fail(405, "method_not_allowed", "Method not allowed.");
}

/**
 * Mounts the customer portal API under `/account/api/*`.
 *
 * @param options Service, signing key and guards.
 * @returns Elysia plugin.
 */
export function createAccountRouter(options: AccountRouterOptions) {
  const handler = async ({ request, body }: { request: Request; body?: unknown }): Promise<Response> => handleAccountRequest(options, request, body);
  return new Elysia().get("/account/api/*", handler).post("/account/api/*", handler);
}
