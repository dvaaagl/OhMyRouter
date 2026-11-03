import { createHmac, timingSafeEqual } from "node:crypto";

/** Name of the cookie that remembers a browser already opened the console with the key. */
export const CONSOLE_GATE_COOKIE = "omop_console_gate";
/** Query parameter that carries the access key. */
export const CONSOLE_GATE_PARAM = "access";
/** Shortest access key accepted, so it cannot be guessed. */
export const CONSOLE_GATE_MIN_LENGTH = 16;
const COOKIE_MAX_AGE_SECONDS = 30 * 24 * 60 * 60;

/** Hides every console route behind a secret URL parameter. */
export interface ConsoleGate {
  /**
   * Decides whether a request may reach the console.
   *
   * @param request Incoming request.
   * @returns A response to send instead (404 or a redirect that stores the cookie), or null to let the request through.
   */
  handle(request: Request): Response | null;
}

const isConsolePath = (pathname: string): boolean =>
  pathname === "/console" || pathname.startsWith("/console/") || pathname === "/dashboard" || pathname.startsWith("/dashboard/");

const sameSecret = (left: string, right: string): boolean => {
  const a = Buffer.from(left);
  const b = Buffer.from(right);
  return a.length === b.length && timingSafeEqual(a, b);
};

const readCookie = (request: Request, name: string): string | null => {
  for (const part of (request.headers.get("cookie") ?? "").split(";")) {
    const [key, ...value] = part.trim().split("=");
    if (key === name) return value.join("=");
  }
  return null;
};

/** The same body as any unknown route, so the console looks like it does not exist. */
const notFound = (): Response =>
  new Response(JSON.stringify({ error: { type: "error", code: "not_found", message: "Route not found", request_id: crypto.randomUUID() } }), {
    status: 404,
    headers: { "content-type": "application/json; charset=utf-8", "cache-control": "no-store" },
  });

/**
 * Creates the console gate from `CONSOLE_ACCESS_KEY`. Without the key the console is open as before.
 *
 * Opening any console URL with `?access=<key>` stores a cookie and redirects to the same URL
 * without the key, so it does not stay in the address bar. Without the cookie every console
 * page and console API returns the same 404 as an unknown route.
 *
 * @param env Environment.
 * @returns The gate, or null when no key is set.
 * @throws When the key is shorter than {@link CONSOLE_GATE_MIN_LENGTH}.
 */
export function createConsoleGate(env: Record<string, string | undefined>): ConsoleGate | null {
  const key = env.CONSOLE_ACCESS_KEY?.trim() ?? "";
  if (key === "") return null;
  if (key.length < CONSOLE_GATE_MIN_LENGTH) throw new Error(`CONSOLE_ACCESS_KEY must be at least ${CONSOLE_GATE_MIN_LENGTH} characters`);
  // The cookie holds a value derived from the key, never the key itself; changing the key signs every browser out.
  const token = createHmac("sha256", key).update("omop-console-gate-v1").digest("hex");

  return {
    handle(request) {
      const url = new URL(request.url);
      if (!isConsolePath(url.pathname)) return null;
      const offered = url.searchParams.get(CONSOLE_GATE_PARAM);
      if (offered !== null) {
        if (!sameSecret(offered, key)) return notFound();
        url.searchParams.delete(CONSOLE_GATE_PARAM);
        const secure = url.protocol === "https:" || request.headers.get("x-forwarded-proto") === "https";
        return new Response(null, {
          status: 302,
          headers: {
            location: `${url.pathname}${url.search}`,
            "set-cookie": `${CONSOLE_GATE_COOKIE}=${token}; Path=/; HttpOnly; SameSite=Lax; Max-Age=${COOKIE_MAX_AGE_SECONDS}${secure ? "; Secure" : ""}`,
            "cache-control": "no-store",
            "referrer-policy": "no-referrer",
          },
        });
      }
      const cookie = readCookie(request, CONSOLE_GATE_COOKIE);
      return cookie !== null && sameSecret(cookie, token) ? null : notFound();
    },
  };
}
