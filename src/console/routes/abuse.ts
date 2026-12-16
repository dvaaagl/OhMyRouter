import type { Elysia } from "elysia";
import { errorResponse, jsonResponse } from "../../api/errors.js";
import type { ConsoleDependencies } from "../api.js";
import type { AbusePolicyPatch } from "../services/abuse.js";

type Handler = (ctx: unknown) => unknown;
type Routes = { get: (path: string, handler: Handler) => unknown; post: (path: string, handler: Handler) => unknown; put: (path: string, handler: Handler) => unknown };

/** Console admin identity recorded in suspension history. */
const CONSOLE_ACTOR = "console";

/**
 * Registers fair-use and abuse routes. They call the same AbuseService as the Telegram bot,
 * so a ban, unban or policy change made in either place is immediately visible in the other.
 *
 * @param app Elysia application.
 * @param deps Console dependencies.
 */
export function registerAbuseRoutes(app: Elysia, deps: ConsoleDependencies): void {
  const routes = app as unknown as Routes;
  const service = () => deps.services.abuse;
  const unavailable = () => errorResponse(503, "provider_unavailable", "abuse control is not available");
  const idOf = (ctx: unknown): string => String((ctx as { params: { id: string } }).params.id);
  const bodyOf = (ctx: unknown): Record<string, unknown> => {
    const body = (ctx as { body?: unknown }).body;
    return typeof body === "object" && body !== null ? (body as Record<string, unknown>) : {};
  };

  routes.get("/console/api/abuse", async () => {
    const abuse = service();
    if (abuse === undefined) return unavailable();
    return jsonResponse(await abuse.overview());
  });

  routes.post("/console/api/abuse/keys/:id/unban", async (ctx) => {
    const abuse = service();
    if (abuse === undefined) return unavailable();
    const result = await abuse.unban(idOf(ctx), { kind: "admin", id: CONSOLE_ACTOR });
    if (result.ok) return jsonResponse({ ok: true });
    return errorResponse(result.reason === "not_found" ? 404 : 409, "invalid_request", result.reason === "not_suspended" ? "key is not suspended" : "key not found");
  });

  routes.post("/console/api/abuse/keys/:id/suspend", async (ctx) => {
    const abuse = service();
    if (abuse === undefined) return unavailable();
    const detail = typeof bodyOf(ctx).detail === "string" ? String(bodyOf(ctx).detail) : "";
    const applied = await abuse.suspend(idOf(ctx), CONSOLE_ACTOR, detail);
    return jsonResponse({ ok: true, applied });
  });

  routes.post("/console/api/abuse/keys/:id/budget", async (ctx) => {
    const abuse = service();
    if (abuse === undefined) return unavailable();
    const raw = bodyOf(ctx).tokens;
    if (raw !== null && (typeof raw !== "number" || !Number.isFinite(raw) || raw < 0)) return errorResponse(400, "invalid_request", "tokens must be a non-negative number or null");
    await abuse.setKeyBudget(idOf(ctx), raw === null || raw === 0 ? null : raw);
    return jsonResponse({ ok: true });
  });

  routes.post("/console/api/abuse/keys/:id/reset-unbans", async (ctx) => {
    const abuse = service();
    if (abuse === undefined) return unavailable();
    await abuse.resetSelfUnbans(idOf(ctx));
    return jsonResponse({ ok: true });
  });

  routes.get("/console/api/abuse/tokens", async () => {
    const abuse = service();
    if (abuse === undefined) return unavailable();
    return jsonResponse(await abuse.tokens());
  });

  routes.post("/console/api/abuse/keys/:id/tokens", async (ctx) => {
    const abuse = service();
    if (abuse === undefined) return unavailable();
    const delta = bodyOf(ctx).delta;
    if (typeof delta !== "number") return errorResponse(400, "invalid_request", "delta must be a number");
    try {
      const result = await abuse.addTokens(idOf(ctx), delta, CONSOLE_ACTOR);
      return result === null ? errorResponse(404, "invalid_request", "key not found") : jsonResponse({ ok: true, ...result });
    } catch (error) {
      return errorResponse(400, "invalid_request", error instanceof Error ? error.message : "invalid delta");
    }
  });

  routes.post("/console/api/abuse/keys/:id/unlimited", async (ctx) => {
    const abuse = service();
    if (abuse === undefined) return unavailable();
    await abuse.makeUnlimited(idOf(ctx), CONSOLE_ACTOR);
    return jsonResponse({ ok: true });
  });

  routes.put("/console/api/abuse/policy", async (ctx) => {
    const abuse = service();
    if (abuse === undefined) return unavailable();
    const body = bodyOf(ctx);
    const patch: Record<string, number | boolean> = {};
    for (const field of ["autoSuspend", "cachedWeight", "warnAt", "hammerRejects", "sharingRejects", "windowMinutes", "selfUnbanMax"] as const) {
      const value = body[field];
      if (typeof value === "number" || typeof value === "boolean") patch[field] = value;
    }
    try {
      await abuse.updatePolicy(patch as AbusePolicyPatch);
    } catch (error) {
      return errorResponse(400, "invalid_request", error instanceof Error ? error.message : "invalid policy");
    }
    return jsonResponse({ ok: true, policy: abuse.policy() });
  });
}
