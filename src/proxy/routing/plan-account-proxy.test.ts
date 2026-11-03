import { describe, expect, test } from "bun:test";

import { DEFAULT_PROVIDER_PROXY, type ProviderProxyConfig } from "./account-proxy.js";
import { createRoutePlan } from "./plan.js";
import type { AccountCandidate, RoutingSnapshot } from "../types/routing.js";

const account = (accountId: string, proxyId: string | null, priority: number): AccountCandidate => ({
  id: accountId,
  accountId,
  providerId: "step",
  credentialKind: "api_key",
  healthy: true,
  health: null,
  enabled: true,
  quotaAvailable: true,
  modelLocks: null,
  priority,
  proxyId,
});

const snapshot = (accounts: readonly AccountCandidate[], config: ProviderProxyConfig = DEFAULT_PROVIDER_PROXY, pool = ["p1", "p2"]): RoutingSnapshot => ({
  revision: 1,
  createdAt: "2026-11-01T00:00:00.000Z",
  aliases: new Map(),
  combos: new Map(),
  providerPrefixes: new Map([["step", "step"]]),
  proxies: pool.map((id) => ({ id, healthy: true })),
  providerProxy: () => config,
  accounts,
  models: [{ providerId: "step", modelId: "m", upstreamModelId: "m", enabled: true } as unknown as RoutingSnapshot["models"][number]],
  ponytailEnabled: false,
  rtkConfig: null,
});

const plan = (input: RoutingSnapshot, affinity: string) => createRoutePlan({ requestedModel: "step/m", snapshot: input, sourceSurface: "chat", affinityKey: { namespace: "api_key", value: affinity } } as unknown as Parameters<typeof createRoutePlan>[0]).candidates;
const firstProxyOf = (input: RoutingSnapshot, affinity: string, accountId: string): string | null | undefined => plan(input, affinity).find((candidate) => candidate.accountId === accountId)?.proxyId;

describe("route plan key connections", () => {
  test("two keys never start on the same proxy when there are enough", () => {
    const input = snapshot([account("a", null, 1), account("b", null, 2)]);
    expect(firstProxyOf(input, "customer-1", "a")).not.toBe(firstProxyOf(input, "customer-1", "b"));
  });

  test("a key keeps its proxy whichever customer sends the request", () => {
    const input = snapshot([account("a", null, 1), account("b", null, 2)]);
    for (const customer of ["customer-1", "customer-2", "customer-3"]) expect(firstProxyOf(input, customer, "a")).toBe(firstProxyOf(input, "customer-1", "a"));
  });

  test("a cooling-down key keeps its slot, so other keys do not move", () => {
    const healthy = snapshot([account("a", null, 1), account("b", null, 2)]);
    const cooling = snapshot([{ ...account("a", null, 1), healthy: false }, account("b", null, 2)]);
    expect(firstProxyOf(cooling, "c", "b")).toBe(firstProxyOf(healthy, "c", "b"));
  });

  test("a bound key uses only its proxy", () => {
    expect(plan(snapshot([account("a", "p2", 1)]), "c").map((candidate) => candidate.proxyId)).toEqual(["p2"]);
  });

  test("a provider set to off connects directly", () => {
    expect(firstProxyOf(snapshot([account("a", null, 1)], { ...DEFAULT_PROVIDER_PROXY, mode: "off", explicit: true }), "c", "a")).toBeNull();
  });
});
