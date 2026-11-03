import { describe, expect, test } from "bun:test";

import { createProxyHealthMonitor, type ProxyCheckResult, type ProxyHealthRow } from "./proxy-health.js";

function setup(rows: ProxyHealthRow[], results: Record<string, boolean>) {
  const state = new Map(rows.map((row) => [row.id, { ...row }]));
  const notes: string[] = [];
  let changes = 0;
  const monitor = createProxyHealthMonitor({
    list: async () => [...state.values()],
    check: async (id): Promise<ProxyCheckResult> => ({ ok: results[id] === true, latencyMs: 10, error: "down" }),
    markHealthy: async (id) => { const row = state.get(id)!; state.set(id, { ...row, active: true, autoDisabled: false }); },
    markDown: async (id) => { const row = state.get(id)!; state.set(id, { ...row, active: false, autoDisabled: true }); },
    onChange: () => { changes += 1; },
    notify: async (text) => { notes.push(text); },
  }, { intervalMs: 0, failuresToDisable: 2 });
  return { monitor, state, notes, changes: () => changes };
}

describe("proxy health monitor", () => {
  test("turns a proxy off only after two failed checks in a row", async () => {
    const { monitor, state, changes } = setup([{ id: "a", name: "A", active: true, autoDisabled: false }], { a: false });
    await monitor.sweep();
    expect(state.get("a")?.active).toBe(true);
    await monitor.sweep();
    expect(state.get("a")?.active).toBe(false);
    expect(changes()).toBe(1);
  });

  test("turns a proxy it disabled back on when it works again", async () => {
    const results: Record<string, boolean> = { a: true };
    const { monitor, state, notes } = setup([{ id: "a", name: "A", active: false, autoDisabled: true }], results);
    const result = await monitor.sweep();
    expect(result.recovered).toEqual(["A"]);
    expect(state.get("a")?.active).toBe(true);
    expect(notes.join()).toContain("pulih");
  });

  test("never touches a proxy an admin switched off", async () => {
    const { monitor, state } = setup([{ id: "a", name: "A", active: false, autoDisabled: false }], { a: true });
    const result = await monitor.sweep();
    expect(result.checked).toBe(0);
    expect(state.get("a")?.active).toBe(false);
  });

  test("warns when every proxy fails", async () => {
    const { monitor, notes } = setup([{ id: "a", name: "A", active: true, autoDisabled: false }], { a: false });
    await monitor.sweep();
    expect(notes.join()).toContain("Semua proxy gagal");
  });

  test("a recovery resets the failure count", async () => {
    const results: Record<string, boolean> = { a: false };
    const { monitor, state } = setup([{ id: "a", name: "A", active: true, autoDisabled: false }], results);
    await monitor.sweep();
    results.a = true;
    await monitor.sweep();
    results.a = false;
    await monitor.sweep();
    expect(state.get("a")?.active).toBe(true);
  });
});
