import type { RequestSample, RequestSampleQuery } from "./interface.js";

const STORED_TIME = /^\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2}$/;

/**
 * Converts a window bound to the format `created_at` is stored in ("YYYY-MM-DD HH:MM:SS", UTC).
 * Columns are compared as text, and an ISO "T" sorts after the stored space, so an unconverted
 * ISO bound silently excludes every request of that same day.
 *
 * @param value ISO timestamp, or a value already in stored format.
 * @returns The comparable bound; unparseable input is returned unchanged.
 */
export function storedTime(value: string): string {
  if (STORED_TIME.test(value)) return value;
  const parsed = Date.parse(value);
  return Number.isNaN(parsed) ? value : new Date(parsed).toISOString().slice(0, 19).replace("T", " ");
}

const MAX_SAMPLES = 5_000;

/**
 * Builds the recent-request query shared by both telemetry stores.
 *
 * @param query Window, optional key filter, and per-model cap.
 * @returns SQL text and its parameters.
 */
export function sampleStatement(query: RequestSampleQuery): { readonly sql: string; readonly params: Array<string | number> } {
  const params: Array<string | number> = [storedTime(query.from)];
  let where = "created_at >= ?";
  if (query.apiKeyIds !== undefined) {
    where += ` AND +api_key_id IN (${query.apiKeyIds.map(() => "?").join(",")})`;
    params.push(...query.apiKeyIds);
  }
  params.push(query.perModel ?? MAX_SAMPLES, Math.min(query.limit ?? MAX_SAMPLES, MAX_SAMPLES));
  const sql = `SELECT * FROM (SELECT id, model, provider, api_key_id, status, error_kind, CASE WHEN started_at IS NOT NULL AND finished_at IS NOT NULL THEN (julianday(finished_at) - julianday(started_at)) * 86400000 ELSE NULL END AS duration_ms, tfft_ms, tffb_ms, input_tokens, output_tokens, cached_tokens, reasoning_tokens, created_at, ROW_NUMBER() OVER (PARTITION BY +model ORDER BY id DESC) AS rn FROM request_events WHERE ${where}) WHERE rn <= ? ORDER BY id DESC LIMIT ?`;
  return { sql, params };
}

const numberOrNull = (value: unknown): number | null => (value === null || value === undefined ? null : Number(value));

/**
 * Maps one row of {@link sampleStatement}.
 *
 * @param row Raw database row.
 * @returns The typed sample.
 */
export function toRequestSample(row: Readonly<Record<string, unknown>>): RequestSample {
  return {
    model: String(row.model ?? ""),
    provider: row.provider === null || row.provider === undefined ? null : String(row.provider),
    apiKeyId: row.api_key_id === null || row.api_key_id === undefined ? null : String(row.api_key_id),
    status: Number(row.status ?? 0),
    errorKind: row.error_kind === null || row.error_kind === undefined ? null : String(row.error_kind),
    durationMs: numberOrNull(row.duration_ms),
    ttftMs: numberOrNull(row.tfft_ms) ?? numberOrNull(row.tffb_ms),
    inputTokens: Number(row.input_tokens ?? 0),
    outputTokens: Number(row.output_tokens ?? 0),
    cachedTokens: Number(row.cached_tokens ?? 0),
    reasoningTokens: Number(row.reasoning_tokens ?? 0),
    at: `${String(row.created_at).replace(" ", "T")}Z`,
  };
}
