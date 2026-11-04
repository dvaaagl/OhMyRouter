import type { Elysia } from "elysia";
import { errorResponse, jsonResponse } from "../../api/errors.js";
import type { RoutingState } from "../../api/v1.js";
import type { ConsoleDependencies } from "../api.js";

/** One cooldown with the key's name and provider filled in. */
export interface DescribedCooldown {
  readonly accountId: string;
  readonly accountName: string | null;
  readonly provider: string | null;
  readonly modelId: string | null;
  readonly until: string;
  readonly strikes: number;
}

/** The routing state as the console shows it. */
export interface RoutingStateView {
  readonly circuits: RoutingState["circuits"];
  readonly cooldowns: readonly DescribedCooldown[];
  readonly generatedAt: string;
}

/**
 * Adds key names and providers to a routing state, and drops providers with no recent attempts.
 *
 * @param state Live routing state.
 * @param accounts Known provider keys by id.
 * @returns The view sent to the console.
 */
export function describeRoutingState(state: RoutingState, accounts: ReadonlyMap<string, { readonly name: string; readonly provider: string }>): RoutingStateView {
  return {
    circuits: state.circuits.filter((circuit) => circuit.attempts > 0 || circuit.open).sort((left, right) => Number(right.open) - Number(left.open) || right.failures - left.failures || left.providerId.localeCompare(right.providerId)),
    cooldowns: state.cooldowns.map((entry) => {
      const account = accounts.get(entry.accountId);
      return { accountId: entry.accountId, accountName: account?.name ?? null, provider: account?.provider ?? null, modelId: entry.modelId, until: entry.until, strikes: entry.strikes };
    }),
    generatedAt: state.generatedAt,
  };
}

/**
 * Reads a cooldown-clear request body.
 *
 * @param body Request body.
 * @returns The key and optional model, or null when the body is invalid.
 */
export function parseClearCooldown(body: unknown): { readonly accountId: string; readonly modelId: string | null } | null {
  if (typeof body !== "object" || body === null || Array.isArray(body)) return null;
  const record = body as Record<string, unknown>;
  const accountId = typeof record.accountId === "string" ? record.accountId.trim() : "";
  if (accountId.length === 0 || accountId.length > 200) return null;
  if (record.modelId === undefined || record.modelId === null) return { accountId, modelId: null };
  if (typeof record.modelId !== "string" || record.modelId.trim().length === 0 || record.modelId.length > 512) return null;
  return { accountId, modelId: record.modelId.trim() };
}

/**
 * Registers the live routing health routes.
 *
 * @param app Console app.
 * @param deps Console dependencies.
 */
export function registerRoutingRoutes(app: Elysia, deps: ConsoleDependencies): void {
  const router = app as unknown as { get: (path: string, handler: (ctx: unknown) => unknown) => unknown; post: (path: string, handler: (ctx: unknown) => unknown) => unknown };
  router.get("/console/api/routing/state", async () => {
    const state = deps.proxy?.routingState?.();
    if (state === undefined) return errorResponse(501, "capability_unsupported", "Routing state is not available");
    const ids = [...new Set(state.cooldowns.map((entry) => entry.accountId))];
    const accounts = new Map<string, { name: string; provider: string }>();
    if (ids.length > 0 && deps.pool !== undefined) {
      const rows = (await deps.pool`SELECT id, name, provider FROM provider_accounts WHERE id = ANY(${deps.pool.array(ids, "TEXT")})`) as unknown as Array<{ id: string; name: string; provider: string }>;
      for (const row of rows) accounts.set(row.id, { name: row.name, provider: row.provider });
    }
    return jsonResponse(describeRoutingState(state, accounts));
  });
  router.post("/console/api/routing/cooldowns/clear", async (context) => {
    const parsed = parseClearCooldown((context as { body: unknown }).body);
    if (parsed === null) return errorResponse(400, "invalid_request", "accountId is required; modelId must be a model id or null");
    const clear = deps.proxy?.clearCooldown;
    if (clear === undefined) return errorResponse(501, "capability_unsupported", "Routing state is not available");
    await clear(parsed.accountId, parsed.modelId);
    return jsonResponse({ ok: true });
  });
}
