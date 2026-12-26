import { describe, expect, test } from "bun:test";

import { DEFAULT_PROVIDER_PROXY, DIRECT_PROXY, NO_PROXY_AVAILABLE, keylessRoutes, providerKeyRoutes, resolveProviderProxy, type ProviderProxyConfig } from "./account-proxy.js";

const keys = (...ids: string[]) => ids.map((accountId) => ({ accountId, proxyId: null }));
const first = (routes: ReadonlyMap<string, ReadonlyArray<string | null>>): Array<string | null | undefined> => [...routes.values()].map((value) => value[0]);
const explicit: ProviderProxyConfig = { ...DEFAULT_PROVIDER_PROXY, explicit: true };

describe("providerKeyRoutes", () => {
  test("every key gets its own proxy when there are enough", () => {
    const routes = first(providerKeyRoutes(keys("k1", "k2", "k3"), DEFAULT_PROVIDER_PROXY, ["p1", "p2", "p3", "p4"]));
    expect(new Set(routes).size).toBe(3);
  });

  test("a large key set is assigned once, then reused until keys or proxies change", () => {
    const many = keys(...Array.from({ length: 1_000 }, (_, index) => `big-${index}`));
    const pool = Array.from({ length: 160 }, (_, index) => `proxy-${index}`);
    const before = providerKeyRoutes(many, explicit, pool);
    const started = performance.now();
    for (let i = 0; i < 20; i++) expect(providerKeyRoutes(many, explicit, [...pool].reverse()).get("big-7")).toEqual(before.get("big-7"));
    expect(performance.now() - started).toBeLessThan(500);
    const gone = before.get("big-7")?.[0];
    expect(providerKeyRoutes(many, explicit, pool.filter((id) => id !== gone)).get("big-7")?.[0]).not.toBe(gone);
  });

  test("the same key keeps its proxy across requests and after a key is added", () => {
    const before = providerKeyRoutes(keys("k1", "k2"), DEFAULT_PROVIDER_PROXY, ["p1", "p2", "p3"]);
    const again = providerKeyRoutes(keys("k1", "k2"), DEFAULT_PROVIDER_PROXY, ["p1", "p2", "p3"], 99);
    const added = providerKeyRoutes(keys("k1", "k2", "k3"), DEFAULT_PROVIDER_PROXY, ["p1", "p2", "p3"]);
    expect(again.get("k1")?.[0]).toBe(before.get("k1")?.[0]);
    expect(added.get("k1")?.[0]).toBe(before.get("k1")?.[0]);
    expect(added.get("k2")?.[0]).toBe(before.get("k2")?.[0]);
  });

  test("keys share evenly only when there are more keys than proxies", () => {
    const routes = first(providerKeyRoutes(keys("k1", "k2", "k3", "k4"), DEFAULT_PROVIDER_PROXY, ["p1", "p2"]));
    expect(routes.filter((id) => id === "p1").length).toBe(2);
    expect(routes.filter((id) => id === "p2").length).toBe(2);
  });

  test("failover only uses proxies no other key holds", () => {
    const routes = providerKeyRoutes(keys("k1", "k2"), DEFAULT_PROVIDER_PROXY, ["p1", "p2", "p3"]);
    const owners = new Set([routes.get("k1")?.[0], routes.get("k2")?.[0]]);
    for (const value of routes.values()) for (const spare of value.slice(1)) expect(owners.has(spare as string)).toBe(false);
    expect(providerKeyRoutes(keys("k1", "k2"), DEFAULT_PROVIDER_PROXY, ["p1", "p2"]).get("k1")?.length).toBe(1);
  });

  test("automatic keys avoid a proxy bound to another key", () => {
    const routes = providerKeyRoutes([{ accountId: "k1", proxyId: "p1" }, { accountId: "k2", proxyId: null }], DEFAULT_PROVIDER_PROXY, ["p1", "p2"]);
    expect(routes.get("k1")).toEqual(["p1"]);
    expect(routes.get("k2")?.[0]).toBe("p2");
  });

  test("a key's own setting beats the provider's", () => {
    const off: ProviderProxyConfig = { ...explicit, mode: "off" };
    const routes = providerKeyRoutes([{ accountId: "a", proxyId: "p9" }, { accountId: "b", proxyId: DIRECT_PROXY }, { accountId: "c", proxyId: null }], off, ["p1"]);
    expect(routes.get("a")).toEqual(["p9"]);
    expect(routes.get("b")).toEqual([null]);
    expect(routes.get("c")).toEqual([null]);
  });

  test("selected mode only uses the chosen proxies", () => {
    const routes = first(providerKeyRoutes(keys("k1", "k2"), { ...explicit, mode: "selected", proxyIds: ["p2", "p3"] }, ["p1", "p2", "p3"]));
    expect(routes.includes("p1")).toBe(false);
  });

  test("an applied proxy setting with no live proxy fails instead of going direct", () => {
    expect(providerKeyRoutes(keys("k1"), explicit, []).get("k1")).toEqual([NO_PROXY_AVAILABLE]);
    expect(providerKeyRoutes(keys("k1"), { ...explicit, mode: "selected", proxyIds: ["dead"] }, ["p1"]).get("k1")).toEqual([NO_PROXY_AVAILABLE]);
    expect(providerKeyRoutes(keys("k1"), DEFAULT_PROVIDER_PROXY, []).get("k1")).toEqual([null]);
  });

  test("per-request rotation changes the first proxy each time", () => {
    const config: ProviderProxyConfig = { ...explicit, rotation: "per-request" };
    const seen = [0, 1, 2].map((tick) => providerKeyRoutes(keys("k1"), config, ["p1", "p2", "p3"], tick).get("k1")?.[0]);
    expect(new Set(seen).size).toBe(3);
  });

  test("a direct-only provider ignores every proxy setting", () => {
    const config = resolveProviderProxy("cursor", {}, [], "direct-only");
    expect(providerKeyRoutes([{ accountId: "a", proxyId: "p1" }], config, ["p1"]).get("a")).toEqual([null]);
  });

  test("keyless requests follow the provider setting", () => {
    expect(keylessRoutes(DEFAULT_PROVIDER_PROXY, ["p1"])).toEqual(["p1"]);
    expect(keylessRoutes({ ...explicit, mode: "off" }, ["p1"])).toEqual([null]);
  });
});

describe("resolveProviderProxy", () => {
  test("defaults to one fixed proxy per key", () => {
    expect(resolveProviderProxy("step", {}, [], undefined)).toEqual(DEFAULT_PROVIDER_PROXY);
  });

  test("off wins, stored settings apply, and direct-default stays off until applied", () => {
    expect(resolveProviderProxy("step", {}, ["step"], undefined).mode).toBe("off");
    expect(resolveProviderProxy("step", { step: { mode: "selected", proxyIds: ["p1"], rotation: "per-request" } }, [], undefined)).toEqual({ mode: "selected", proxyIds: ["p1"], rotation: "per-request", explicit: true, directOnly: false });
    expect(resolveProviderProxy("codex", {}, [], "direct-default").mode).toBe("off");
    expect(resolveProviderProxy("codex", { codex: { mode: "rotate" } }, [], "direct-default").mode).toBe("rotate");
  });
});
