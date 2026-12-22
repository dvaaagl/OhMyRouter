import { expect, test } from "bun:test";
import type { RequestSample } from "../persistence/telemetry/store/interface.js";
import type { BotDeps } from "./context.js";
import { contextLabel, modelStatuses, outcomeOf, parseStatusView, percentile, seconds, showModelStatus, statusTable, viewRows } from "./model-status.js";
import { showBuyerUsage } from "./usage-live.js";

const sample = (overrides: Partial<RequestSample> = {}): RequestSample => ({ model: "a", provider: "p", apiKeyId: "k1", status: 200, errorKind: null, durationMs: 2000, ttftMs: 500, inputTokens: 10, outputTokens: 30, cachedTokens: 0, reasoningTokens: 0, at: new Date().toISOString(), ...overrides });
const entry = (id: string, contextTokens: number | null = null) => ({ id, provider: "omop", name: null, contextTokens });
const failed = { status: 502, errorKind: "provider_unavailable" };

test("models are ordered green, yellow, red, then white, fastest first", () => {
  const rows = modelStatuses(["white-b", "dead", "slow", "green-slow", "white-a", "green-fast"].map((id) => entry(id)), [
    sample({ model: "dead", ...failed }),
    sample({ model: "slow", durationMs: 20_000 }),
    sample({ model: "green-slow", durationMs: 8_000 }),
    sample({ model: "green-fast", durationMs: 1_000 }),
  ]);
  expect(rows.map((row) => row.id)).toEqual(["green-fast", "green-slow", "slow", "dead", "white-a", "white-b"]);
  expect(rows.map((row) => row.level)).toEqual(["good", "good", "slow", "dead", "unknown", "unknown"]);
});

test("caller mistakes and key limits never make a model look down", () => {
  expect(outcomeOf(sample({ status: 400, errorKind: "invalid_request" }))).toBeNull();
  expect(outcomeOf(sample({ status: 499, errorKind: "client_aborted" }))).toBeNull();
  expect(outcomeOf(sample({ status: 429, errorKind: "provider_rate_limited", provider: null }))).toBeNull();
  expect(outcomeOf(sample({ status: 429, errorKind: "provider_rate_limited" }))).toBe("failed");
  expect(outcomeOf(sample({ status: 503, errorKind: "credential_unavailable", provider: null }))).toBe("failed");
  expect(modelStatuses([entry("a")], [sample({ status: 400, errorKind: "invalid_request" })])[0]?.level).toBe("unknown");
});

test("samples match qualified and bare model names, and ambiguous names are skipped", () => {
  expect(modelStatuses([entry("SubQ/x")], [sample({ provider: "SubQ", model: "x" })])[0]?.total).toBe(1);
  expect(modelStatuses([entry("x")], [sample({ provider: "SubQ", model: "SubQ/x" })])[0]?.total).toBe(1);
  expect(modelStatuses([entry("one/x"), entry("two/x")], [sample({ provider: null, model: "x" })]).every((row) => row.total === 0)).toBe(true);
});

test("latency numbers", () => {
  expect(percentile([5, 1, 3], 0.5)).toBe(3);
  expect(percentile([], 0.5)).toBeNull();
  const row = modelStatuses([entry("a")], [sample({ durationMs: 2000, ttftMs: 500, outputTokens: 30, reasoningTokens: 12 })])[0];
  expect(row?.ttftMs).toBe(500);
  expect(row?.tokensPerSecond).toBe(20);
  expect(row?.reasoningTokens).toBe(12);
  expect([seconds(850), seconds(1900), seconds(12_300)]).toEqual(["850ms", "1.9s", "12s"]);
  expect([contextLabel(200_000), contextLabel(1_000_000), contextLabel(1_048_576), contextLabel(4_194_304)]).toEqual(["200K", "1M", "1.0M", "4.2M"]);
});

function fakeDeps(samples: RequestSample[]) {
  const calls: Array<{ method: string; params: Record<string, unknown> }> = [];
  const queries: Array<Record<string, unknown>> = [];
  const deps = {
    client: { call: async (method: string, params: Record<string, unknown>) => { calls.push({ method, params }); return { message_id: 7 }; } },
    catalog: { list: () => [entry("a", 4_194_304), entry("b")] },
    telemetry: { getRequestSamples: async (query: Record<string, unknown>) => { queries.push(query); return samples; } },
    store: { keysOf: async () => [{ apiKeyId: "mine" }] },
  } as unknown as BotDeps;
  return { deps, calls, queries };
}

test("the status board renders for buyers and admins", async () => {
  const { deps, calls } = fakeDeps([sample()]);
  await showModelStatus(deps, { chatId: 1, messageId: 5 }, "buyer", 0, "nsx");
  await showModelStatus(deps, { chatId: 1, messageId: 5 }, "admin", Number.NaN, "stop");
  const buyer = String(calls[0]?.params.rich_message.html);
  expect(buyer).toContain("<h3>");
  expect(buyer).toContain("🟢 <code>a     100%   2.0s</code>");
  expect(buyer).toContain("⚪ <code>b</code>");
  expect(buyer).not.toContain("Error");
});

test("a buyer's live usage only reads that buyer's keys", async () => {
  const { deps, calls, queries } = fakeDeps([sample({ model: "<x>" })]);
  await showBuyerUsage(deps, { chatId: 1, messageId: 5 }, 42, false);
  expect(queries[0]?.apiKeyIds).toEqual(["mine"]);
  expect(calls[0]?.params.rich_message.html).toContain("&lt;x&gt;");
});

test("the status table aligns columns and cuts very long ids", () => {
  const rows = modelStatuses([entry("a-very-long-model-name-that-goes-on"), entry("b")], [sample({ model: "a-very-long-model-name-that-goes-on" })]);
  expect(statusTable(rows).split("\n")).toEqual([
    "a-very-long-model-name-th… 100%   2.0s",
    "b",
  ]);
});

test("admins see which errors the failing models returned", async () => {
  const { deps, calls } = fakeDeps([sample({ model: "b", status: 500, errorKind: "internal_error" })]);
  await showModelStatus(deps, { chatId: 1, messageId: 5 }, "admin", 0, "nsx");
  await showModelStatus(deps, { chatId: 1, messageId: 5 }, "buyer", 0, "nsx");
  expect(String(calls[0]?.params.rich_message.html)).toContain("↳ internal_error ×1");
  expect(String(calls[1]?.params.rich_message.html)).not.toContain("internal_error");
});

test("board settings parse from callback data and old buttons keep working", () => {
  expect(parseStatusView(undefined)).toEqual({ filter: "a", sort: "s", live: true });
  expect(parseStatusView("stop")).toEqual({ filter: "a", sort: "s", live: false });
  expect(parseStatusView("dfx")).toEqual({ filter: "d", sort: "s", live: false });
  expect(parseStatusView("izx")).toEqual({ filter: "i", sort: "z", live: false });
  expect(parseStatusView("??")).toEqual({ filter: "a", sort: "s", live: true });
});

test("filters keep one health level and sorts reorder", () => {
  const rows = modelStatuses(["c", "b", "a", "idle"].map((id) => entry(id)), [
    sample({ model: "a", durationMs: 9000 }),
    sample({ model: "b", durationMs: 1000 }),
    sample({ model: "c", ...failed }),
  ]);
  expect(viewRows(rows, { filter: "a", sort: "s" }).map((row) => row.id)).toEqual(["b", "a", "c"]);
  expect(viewRows(rows, { filter: "n", sort: "z" }).map((row) => row.id)).toEqual(["a", "b", "c", "idle"]);
  expect(viewRows(rows, { filter: "d", sort: "s" }).map((row) => row.id)).toEqual(["c"]);
  expect(viewRows(rows, { filter: "g", sort: "s" }).map((row) => row.id)).toEqual(["b", "a"]);
  expect(viewRows(rows, { filter: "i", sort: "s" }).map((row) => row.id)).toEqual(["idle"]);
});

test("the board shows the success bar, counts and filter buttons", async () => {
  const { deps, calls } = fakeDeps([sample(), sample({ model: "b", ...failed })]);
  await showModelStatus(deps, { chatId: 1, messageId: 5 }, "buyer", 0, "dsx");
  const html = String(calls[0]?.params.rich_message.html);
  expect(html).toContain("50%</b> sukses");
  expect(html).toContain("🔴 <code>b       0%      —</code>");
  expect(html).not.toContain("<code>a ");
  expect(html).toContain('data="s:status:0:as"');
  expect(html).toContain('data="s:status:0:dz"');
});

test("model rankings skip requests that never reached a model", async () => {
  const { namedModels } = await import("./format.js");
  expect(namedModels([{ name: "a", requests: 3 }, { name: "", requests: 984 }, { name: "  ", requests: 1 }, { name: null, requests: 2 }]).map((row) => row.name)).toEqual(["a"]);
});
