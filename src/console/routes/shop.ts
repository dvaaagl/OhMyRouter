import type { Elysia } from "elysia";

import { errorResponse } from "../../api/errors.js";
import { toResponse } from "../../api/guard.js";
import type { ShopService } from "../../telegram/shop-service.js";
import type { ConsoleDependencies } from "../api.js";

interface Context {
  readonly params: Record<string, string>;
  readonly query: Record<string, string | undefined>;
  readonly body: unknown;
}
type Router = Record<"get" | "patch" | "post" | "put", (path: string, handler: (ctx: Context) => unknown) => unknown>;

/** Reads the image type from its first bytes; anything else is refused instead of guessed. */
function imageType(bytes: Uint8Array): string | null {
  if (bytes[0] === 0xff && bytes[1] === 0xd8) return "image/jpeg";
  if (bytes[0] === 0x89 && bytes[1] === 0x50) return "image/png";
  if (bytes[8] === 0x57 && bytes[9] === 0x45 && bytes[10] === 0x42 && bytes[11] === 0x50) return "image/webp";
  return null;
}

/**
 * Registers order, promo, ticket, growth and profit routes.
 *
 * @param app Elysia application.
 * @param deps Console dependencies.
 */
export function registerShopRoutes(app: Elysia, deps: ConsoleDependencies): void {
  const router = app as unknown as Router;
  const shop = deps.services.shop;
  const on = (method: keyof Router, path: string, run: (service: ShopService, ctx: Context) => ReturnType<ShopService["promos"]>): void => {
    router[method](`/console/api/shop${path}`, async (ctx) => (shop === undefined ? errorResponse(501, "capability_unsupported", "store not configured") : toResponse(await run(shop, ctx))));
  };
  on("get", "/orders", (service, { query }) => service.orders(query));
  on("get", "/maintenance", (service) => service.maintenance());
  on("put", "/maintenance", (service, { body }) => service.setMaintenance(body));
  on("post", "/orders/:id/approve", (service, { params }) => service.approve(params.id ?? ""));
  on("post", "/orders/:id/reject", (service, { params, body }) => service.reject(params.id ?? "", body));
  router.get("/console/api/shop/orders/:id/proof", async ({ params }) => {
    const bytes = (await shop?.proof(params.id ?? "")) ?? null;
    const type = bytes === null ? null : imageType(bytes);
    if (bytes === null || type === null) return errorResponse(404, "invalid_request", "payment proof not available");
    return new Response(bytes as Uint8Array<ArrayBuffer>, { headers: { "content-type": type, "cache-control": "private, max-age=300", "x-content-type-options": "nosniff" } });
  });
  on("get", "/promos", (service) => service.promos());
  on("post", "/promos", (service, { body }) => service.createPromo(body));
  on("patch", "/promos/:code", (service, { params, body }) => service.setPromoActive(params.code ?? "", body));
  on("get", "/tickets", (service, { query }) => service.tickets(query.closed === "1"));
  on("get", "/tickets/:id", (service, { params }) => service.ticket(params.id ?? ""));
  on("post", "/tickets/:id/reply", (service, { params, body }) => service.replyTicket(params.id ?? "", body));
  on("post", "/tickets/:id/close", (service, { params }) => service.closeTicket(params.id ?? ""));
  on("get", "/growth", (service, { query }) => service.growth(query.days));
  on("put", "/growth/settings", (service, { body }) => service.saveSettings(body));
  on("post", "/compensation", (service, { body }) => service.compensate(body));
  on("get", "/profit", (service, { query }) => service.profit(query.days));
  on("put", "/profit/costs", (service, { body }) => service.saveCosts(body));
}
