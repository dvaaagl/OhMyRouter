import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { Database } from "bun:sqlite";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { sampleStatement } from "../samples.js";
import { ensureTelemetrySchema } from "./schema.js";
import { SqliteTelemetryStore } from "./writer.js";

const stored = (msAgo: number): string => new Date(Date.now() - msAgo).toISOString().slice(0, 19).replace("T", " ");
let dir = "";
let path = "";
let db: Database;

beforeAll(async () => {
  dir = await mkdtemp(join(tmpdir(), "telemetry-scan-"));
  path = join(dir, "t.db");
  db = new Database(path);
  ensureTelemetrySchema(db);
  const insert = db.prepare("INSERT INTO request_events (trace_id, endpoint, surface, provider, model, status, client_ip, api_key_id, meta_json, input_tokens, output_tokens, total_tokens, created_at) VALUES (?, '/v1', 'openai-chat', ?, ?, 200, '1.1.1.1', 'key-1', '{}', 10, 5, 15, ?)");
  for (let i = 0; i < 60; i++) insert.run(`old-${i}`, "p-old", "m-old", stored(2 * 86_400_000));
  for (let i = 0; i < 3; i++) insert.run(`new-${i}`, "p-new", "m-new", stored(60_000));
});

afterAll(async () => {
  db.close();
  await rm(dir, { recursive: true, force: true }).catch(() => undefined);
});

const plan = (sql: string, ...params: Array<string | number>): string =>
  (db.query(`EXPLAIN QUERY PLAN ${sql}`).all(...params) as Array<{ detail: string }>).map((row) => row.detail).join("\n");

describe("recent-window telemetry reads", () => {
  test("grouped reads touch only the window, not the whole history", async () => {
    const seen: string[] = [];
    const store = new SqliteTelemetryStore(path);
    const from = new Date(Date.now() - 15 * 60_000).toISOString();
    expect((await store.getBreakdown({ from }, "provider")).rows).toMatchObject([{ name: "p-new", requests: 3, total: 45 }]);
    const inner = (store as unknown as { db: Database }).db;
    const query = inner.query.bind(inner);
    inner.query = ((sql: string) => { seen.push(sql); return query(sql); }) as typeof inner.query;
    for (const dimension of ["provider", "model", "api_key"] as const) await store.getBreakdown({ from }, dimension);
    await store.getTopIps({ windowSeconds: 600, limit: 5 });
    store.close();
    expect(seen).toHaveLength(4);
    for (const sql of seen) {
      const text = plan(sql, ...(sql.includes("client_ip") ? [600, stored(600_000), 5] : [stored(900_000)]));
      expect(text).toContain("COVERING INDEX idx_request_events_window");
      expect(text).not.toContain("SCAN request_events");
    }
  });

  test("recent samples and per-key windows never fetch rows", () => {
    for (const query of [{ from: stored(900_000), perModel: 5 }, { from: stored(900_000), apiKeyIds: ["key-1"] }]) {
      const { sql, params } = sampleStatement(query);
      expect(plan(sql, ...params)).toContain("COVERING INDEX idx_request_events_window");
      expect(db.query(sql).all(...params)).toHaveLength(3);
    }
  });

  test("per-key totals are answered from the covering index", () => {
    expect(plan("SELECT SUM(total_tokens), COUNT(*), SUM(CASE WHEN created_at >= 'x' THEN total_tokens END), SUM(status >= 400) FROM request_events WHERE api_key_id = ?", "key-1")).toContain("COVERING INDEX idx_request_events_key_totals");
  });
});
