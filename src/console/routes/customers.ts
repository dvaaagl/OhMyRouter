import type { Elysia } from "elysia";

import { errorResponse, jsonResponse } from "../../api/errors.js";
import { toResponse } from "../../api/guard.js";
import { mediaEndpointsFor, parseMediaSettings } from "../../proxy/media-endpoints.js";
import { modelPromptsFor, parseModelPrompts } from "../../proxy/model-prompts.js";
import { providerRoutingFor } from "../../proxy/routing/provider-routing.js";
import type { ConsoleDependencies } from "../api.js";
import { listKeyUsage } from "../services/key-usage.js";
import type { createCustomersService } from "../services/customers.js";
import type { createRelayDeployService } from "../services/relay-deploy.js";

type Handler = (ctx: any /* Elysia ctx */) => unknown;
type Router = { get(path: string, handler: Handler): unknown; patch(path: string, handler: Handler): unknown; post(path: string, handler: Handler): unknown; put(path: string, handler: Handler): unknown };

/**
 * Registers customer key management and anti-reseller notice routes.
 *
 * @param app Elysia application.
 * @param deps Console dependencies.
 */
export function registerCustomersRoutes(app: Elysia, deps: ConsoleDependencies): void {
  const router = app as unknown as Router;
  const service = (deps.services as unknown as { customers?: ReturnType<typeof createCustomersService> }).customers;
  const unavailable = (): Response => errorResponse(501, "capability_unsupported", "customer management not configured");
  router.get("/console/api/customers", async () => (service === undefined ? unavailable() : jsonResponse(await service.list())));
  router.patch("/console/api/customers/:id", async ({ params, body }) => (service === undefined ? unavailable() : toResponse(await service.update(params.id, body))));
  router.post("/console/api/customers/:id/rotate", async ({ params }) => (service === undefined ? unavailable() : toResponse(await service.rotate(params.id))));
  router.post("/console/api/customers/:id/revoke", async ({ params }) => (service === undefined ? unavailable() : toResponse(await service.revoke(params.id))));
  router.post("/console/api/customers/bulk", async ({ body }) => (service === undefined ? unavailable() : toResponse(await service.bulk(body))));
  router.post("/console/api/customers/:id/remove-ip", async ({ params, body }) => (service === undefined ? unavailable() : toResponse(await service.removeIp(params.id, (body as { ip?: unknown } | null)?.ip))));
  const prompts = deps.pool === undefined ? null : modelPromptsFor(deps.pool);
  router.get("/console/api/model-prompts", async () => (prompts === null ? unavailable() : jsonResponse({ entries: await prompts.load() })));
  router.put("/console/api/model-prompts", async ({ body }) => {
    if (prompts === null) return unavailable();
    const entries = parseModelPrompts(body);
    if (typeof entries === "string") return errorResponse(400, "invalid_request", entries);
    await prompts.save(entries);
    return jsonResponse({ entries });
  });
  const media = deps.pool === undefined ? null : mediaEndpointsFor(deps.pool);
  router.get("/console/api/media-endpoints", async () => (media === null ? unavailable() : jsonResponse(await media.load())));
  router.put("/console/api/media-endpoints", async ({ body }) => {
    if (media === null) return unavailable();
    const settings = parseMediaSettings(body);
    if (typeof settings === "string") return errorResponse(400, "invalid_request", settings);
    await media.save(settings);
    return jsonResponse(settings);
  });
  router.get("/console/api/key-usage", async () => (deps.pool === undefined ? unavailable() : jsonResponse(await listKeyUsage(deps.pool as Parameters<typeof listKeyUsage>[0]))));
  router.get("/console/api/resellers", async () => (service === undefined ? unavailable() : jsonResponse(await service.resellers())));
  router.get("/console/api/packages", async () => (service === undefined ? unavailable() : jsonResponse(await service.packages())));
  router.post("/console/api/packages", async ({ body }) => (service === undefined ? unavailable() : toResponse(await service.createPackage(body))));
  router.patch("/console/api/packages/:id", async ({ params, body }) => (service === undefined ? unavailable() : toResponse(await service.updatePackage(params.id, body))));
  router.post("/console/api/customers/:id/reset-ips", async ({ params }) => (service === undefined ? unavailable() : toResponse(await service.resetIps(params.id))));
  const relay = (deps.services as unknown as { relayDeploy?: ReturnType<typeof createRelayDeployService> }).relayDeploy;
  router.post("/console/api/proxies/relay/vercel", async ({ body }) => (relay === undefined ? unavailable() : toResponse(await relay.startVercel(body))));
  router.post("/console/api/proxies/relay/vercel/import", async ({ body }) => (relay === undefined ? unavailable() : toResponse(await relay.importVercel(body))));
  router.post("/console/api/proxies/relay/cloudflare", async ({ body }) => (relay === undefined ? unavailable() : toResponse(await relay.startCloudflare(body))));
  router.post("/console/api/proxies/relay/cloudflare/test", async ({ body }) => (relay === undefined ? unavailable() : toResponse(await relay.testCloudflare(body))));
  router.get("/console/api/proxies/relay/jobs/:id", ({ params }) => {
    const job = relay?.status(params.id) ?? null;
    return job === null ? errorResponse(404, "model_not_found", "relay job not found") : jsonResponse(job);
  });
  const contextLimits = deps.services.contextLimits;
  router.get("/console/api/context-limits", async () => (contextLimits === undefined ? unavailable() : jsonResponse(await contextLimits.list())));
  router.put("/console/api/context-limits", async ({ body }) => (contextLimits === undefined ? unavailable() : toResponse(await contextLimits.save(body))));
  const rebranding = deps.services.rebranding;
  router.get("/console/api/rebranding", async () => (rebranding === undefined ? unavailable() : jsonResponse(await rebranding.get())));
  router.put("/console/api/rebranding", async ({ body }) => (rebranding === undefined ? unavailable() : toResponse(await rebranding.save(body))));
  const providerSwitch = deps.services.providerSwitch;
  router.get("/console/api/provider-switch", async () => (providerSwitch === undefined ? unavailable() : jsonResponse(await providerSwitch.get())));
  router.put("/console/api/provider-switch", async ({ body }) => (providerSwitch === undefined ? unavailable() : toResponse(await providerSwitch.set(body))));
  const routing = deps.pool === undefined ? null : providerRoutingFor(deps.pool);
  const routingState = (store: NonNullable<typeof routing>) => ({ roundRobinAll: store.roundRobinAll, stickyAll: store.stickyAll, mode: store.mode, stickyKeys: store.stickyKeys() });
  router.get("/console/api/routing/settings", () => (routing === null ? unavailable() : jsonResponse(routingState(routing))));
  router.put("/console/api/routing/settings", async ({ body }) => {
    if (routing === null) return unavailable();
    const input = (body ?? {}) as { roundRobinAll?: unknown; mode?: unknown };
    if (input.mode !== undefined) {
      if (input.mode !== "priority" && input.mode !== "round-robin" && input.mode !== "sticky") return errorResponse(400, "invalid_request", "mode must be priority, round-robin or sticky");
      await routing.setMode(input.mode);
      return jsonResponse(routingState(routing));
    }
    if (typeof input.roundRobinAll !== "boolean") return errorResponse(400, "invalid_request", "roundRobinAll must be true or false");
    await routing.setRoundRobinAll(input.roundRobinAll);
    return jsonResponse(routingState(routing));
  });
  router.get("/console/api/reseller-notice", async () => (service === undefined ? unavailable() : jsonResponse(await service.getNotice())));
  router.put("/console/api/reseller-notice", async ({ body }) => (service === undefined ? unavailable() : toResponse(await service.saveNotice(body))));
}
