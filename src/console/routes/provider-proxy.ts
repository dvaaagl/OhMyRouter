import type { Elysia } from "elysia";

import { errorResponse, jsonResponse } from "../../api/errors.js";
import { toResponse } from "../../api/guard.js";
import type { ConsoleDependencies } from "../api.js";
import type { createProviderProxyService } from "../services/provider-proxy.js";

type Handler = (ctx: { readonly params: Record<string, string>; readonly body: unknown; readonly request: Request }) => unknown;
interface Router {
  get(path: string, handler: Handler): unknown;
  put(path: string, handler: Handler): unknown;
}

/**
 * Registers the Apply Proxy routes used by every provider page.
 *
 * @param app Console app.
 * @param deps Console dependencies.
 */
export function registerProviderProxyRoutes(app: Elysia, deps: ConsoleDependencies): void {
  const router = app as unknown as Router;
  const service = (deps.services as unknown as { providerProxy?: ReturnType<typeof createProviderProxyService> }).providerProxy;
  const unavailable = (): Response => errorResponse(501, "capability_unsupported", "provider proxy settings not configured");
  router.get("/console/api/providers/:id/proxy", async ({ params }) => (service === undefined ? unavailable() : toResponse(await service.get(params.id ?? ""))));
  router.put("/console/api/providers/:id/proxy", async ({ params, body }) => (service === undefined ? unavailable() : toResponse(await service.put(params.id ?? "", body))));
  router.get("/console/api/provider-proxy/modes", async ({ request }) => {
    if (service === undefined) return unavailable();
    const ids = (new URL(request.url).searchParams.get("ids") ?? "").split(",").filter((id) => id !== "").slice(0, 200);
    return jsonResponse(await service.modes(ids));
  });
}
