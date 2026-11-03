import { describe, expect, test } from "bun:test";
import { ProviderCircuit, countsAgainstProvider, deprioritizeOpenProviders } from "./provider-circuit.js";

function clock(start = 1_000_000) {
  let now = start;
  return { now: () => now, advance: (ms: number) => { now += ms; } };
}

describe("ProviderCircuit", () => {
  test("stays closed below the minimum attempts", () => {
    const time = clock();
    const circuit = new ProviderCircuit({ nowMs: time.now, minAttempts: 8 });
    for (let i = 0; i < 7; i++) circuit.record("p", true);
    expect(circuit.isOpen("p")).toBe(false);
  });

  test("opens when most recent attempts fail, then closes after the open period", () => {
    const time = clock();
    const changes: Array<[string, boolean]> = [];
    const circuit = new ProviderCircuit({ nowMs: time.now, minAttempts: 8, failureRate: 0.6, openMs: 60_000, onChange: (id, open) => changes.push([id, open]) });
    for (let i = 0; i < 3; i++) circuit.record("p", false);
    for (let i = 0; i < 5; i++) circuit.record("p", true);
    expect(circuit.isOpen("p")).toBe(true);
    expect(changes).toEqual([["p", true]]);
    time.advance(60_001);
    expect(circuit.isOpen("p")).toBe(false);
  });

  test("a healthy mix does not open", () => {
    const time = clock();
    const circuit = new ProviderCircuit({ nowMs: time.now });
    for (let i = 0; i < 20; i++) circuit.record("p", i % 3 === 0);
    expect(circuit.isOpen("p")).toBe(false);
  });

  test("a success while open closes it at once", () => {
    const time = clock();
    const changes: Array<[string, boolean]> = [];
    const circuit = new ProviderCircuit({ nowMs: time.now, onChange: (id, open) => changes.push([id, open]) });
    for (let i = 0; i < 10; i++) circuit.record("p", true);
    expect(circuit.isOpen("p")).toBe(true);
    circuit.record("p", false);
    expect(circuit.isOpen("p")).toBe(false);
    expect(changes).toEqual([["p", true], ["p", false]]);
  });

  test("old outcomes age out of the window", () => {
    const time = clock();
    const circuit = new ProviderCircuit({ nowMs: time.now, windowMs: 60_000 });
    for (let i = 0; i < 7; i++) circuit.record("p", true);
    time.advance(61_000);
    circuit.record("p", true);
    expect(circuit.isOpen("p")).toBe(false);
    expect(circuit.snapshot()[0]?.attempts).toBe(1);
  });
});

describe("countsAgainstProvider", () => {
  test("counts provider-wide trouble only", () => {
    expect(countsAgainstProvider({ kind: "network_unavailable", routeScope: "proxy", statusCode: 502 })).toBe(true);
    expect(countsAgainstProvider({ kind: "provider_unavailable", routeScope: null, statusCode: 503 })).toBe(true);
    expect(countsAgainstProvider({ kind: "invalid_request", routeScope: null, statusCode: 500 })).toBe(true);
    expect(countsAgainstProvider({ kind: "quota_exceeded", routeScope: "account", statusCode: 402 })).toBe(false);
    expect(countsAgainstProvider({ kind: "provider_unavailable", routeScope: "account", statusCode: 503 })).toBe(false);
    expect(countsAgainstProvider({ kind: "invalid_request", routeScope: null, statusCode: 400 })).toBe(false);
  });
});

describe("deprioritizeOpenProviders", () => {
  test("moves open providers to the back and keeps them as a last resort", () => {
    const time = clock();
    const circuit = new ProviderCircuit({ nowMs: time.now });
    for (let i = 0; i < 10; i++) circuit.record("bad", true);
    const plan = [{ id: "1", providerId: "bad" }, { id: "2", providerId: "good" }, { id: "3", providerId: "bad" }, { id: "4", providerId: "good" }];
    expect(deprioritizeOpenProviders(plan, circuit).map((c) => c.id)).toEqual(["2", "4", "1", "3"]);
    const only = [{ id: "1", providerId: "bad" }];
    expect(deprioritizeOpenProviders(only, circuit).map((c) => c.id)).toEqual(["1"]);
  });
});
