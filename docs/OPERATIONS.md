# Operations

> Merged: Environment + Persistence + Performance + Deployment — single ops manual.

```mermaid
graph TD
  Env --> Runtime --> Persistence --> Telemetry --> Retention
  Runtime --> ProxyPort --> Coordination
```

```text
ASCII: Env(.env) -> Runtime(limits) -> Pool/Migrate -> Coordination(Redis/local) -> Telemetry(SQLite/D1) -> Backup/Retention
```

## 1. Environment

`.env.example` is the source of truth. Active lines are required for the normal runtime; commented values are optional overrides.

## Mandatory (validated fail-fast in `src/runtime/runtime.ts`)

```dotenv
PORT=12800
DATABASE_URL=postgres://cartethyia:cartethyia@127.0.0.1:5432/cartethyia
APP_SECRET=change-me-32-chars-min
PROXY_API_KEY=change-me-proxy-key
```

`PORT` is bounded 1-65535 fallback 12800 (`boundedPort` in `src/runtime/runtime.ts`); `DATABASE_URL` must be `postgres://`|`postgresql://` with hostname (`requireDatabaseUrl` in `src/runtime/runtime.ts` + `src/persistence/pool.ts`); `APP_SECRET` sole source `deriveCredentialEncryptionKey` SHA-256 (`src/runtime/runtime.ts` + `src/persistence/crypto.ts` `resolveEncryptionKey`), production requires ≥32 chars and non-placeholder — runtime pattern `(?:^|[^a-z0-9])(?:change-me|replace-with|password)` and persistence pattern `^(?:change-me|replace-with|replace_me|password|secret|default|example)(?:[-_].*)?$`; `APP_SECRET_PREV` is optional previous-key fallback for rotation (`src/persistence/crypto.ts` `decryptWithKey` tries `APP_SECRET_PREV` SHA-256 when primary fails); `PROXY_API_KEY` required in production (`assertProductionBootstrapSecrets` in `src/runtime/runtime.ts`). The first console account is created through the setup UI; there is no console-password environment variable. `PUBLIC_ORIGIN` (CORS/public URL), `SQLITE_PATH` (default `./data/telemetry.db` in `src/runtime/runtime.ts`), `DISABLE_LANDING_PAGE` (not read in `RuntimeConfig`), `HOST` (default `0.0.0.0`), `REDIS_URL` (optional), `TRUST_PROXY` (default `false`), `TELEMETRY_D1_*` (optional) are optional with defaults — code falls back, not crash.

## Optional backend and network settings

```dotenv
REDIS_URL=redis://127.0.0.1:6379/0
HOST=0.0.0.0
SQLITE_PATH=./data/telemetry.db
PUBLIC_ORIGIN=https://your.domain
DISABLE_LANDING_PAGE=false
TELEMETRY_D1_URL=https://...
TELEMETRY_D1_TOKEN=...
TRUST_PROXY=false
APP_SECRET_PREV=<previous-app-secret-for-rotation>
```

D1 is selected only when both D1 values are present (`src/persistence/telemetry/pipeline.ts` `if (d1Url && d1Token) D1TelemetryStore else SqliteTelemetryStore`). Otherwise telemetry uses `SQLITE_PATH`. Redis (`REDIS_URL` `redis://`|`rediss://`) remains optional with bounded local fallback (5k keys `src/persistence/coordination.ts` + 15s TTL cache `src/persistence/telemetry/cache/redis.ts` `cartethyia:telemetry:cache:*` + `LPUSH cartethyia:telemetry:stream`). `TRUST_PROXY` ownership is `src/api/guard.ts` (`isTrustProxyEnabled`/`clientIpOf`/`clientIpForBan` with `CACHED_TRUST_PROXY` snapshot plus dynamic `Bun.env` read) — when trusted, first valid `x-forwarded-for` IP is used, otherwise only `x-real-ip` (both validated via `isIpLiteral`); `clientIpForBan` additionally falls back to `remoteAddress`/`ip` or `127.0.0.1`. `HOST` defaults `0.0.0.0` via `parseHost`; `APP_SECRET_PREV` is only consulted on decrypt failure for key rotation.

## Bounded request and stream limits

```dotenv
CARTETHYIA_MAX_REQUEST_BODY_BYTES=10485760   # 10MiB [64KiB-64MiB] fallback 10MiB, enforced per-request via src/api/guard.ts:computeBodyLimit() (clamped 64KiB-64MiB; CACHED_BODY_LIMIT is deprecated snapshot)
CARTETHYIA_MAX_STREAM_LINE_BYTES=65536       # 64KiB [4KiB-64KiB] effective hard cap src/proxy/transport/sse.ts:MAX_SSE_LINE
CARTETHYIA_MAX_STREAM_EVENT_BYTES=65536      # 64KiB [4KiB-64KiB] effective hard cap MAX_SSE_EVENT
CARTETHYIA_MAX_STREAM_BUFFERED_BYTES=524288  # 512KiB [64KiB-512KiB] effective hard cap MAX_SSE_BUFFERED
CARTETHYIA_MAX_STREAM_BYTES=10485760         # 10MiB [1MiB-64MiB] cumulative stream-byte cap
CARTETHYIA_MAX_STREAM_EVENTS=100000          # [1k-100k] effective hard cap MAX_SSE_EVENTS
CARTETHYIA_MAX_ROUTE_TRANSITION_ROUTES=4096    # [16-100k]
CARTETHYIA_MAX_ROUTE_TRANSITIONS_PER_ROUTE=512 # [8-4096]
```

Runtime limits are parsed as integers and clamped in `src/runtime/runtime.ts` `boundedIntegerFromEnv`/`resolveLimits` and `src/runtime/limits.ts`, with effective stream caps enforced by `src/proxy/transport/sse.ts` (`MAX_SSE_LINE`/`MAX_SSE_EVENT` 64KiB, `MAX_SSE_BUFFERED` 512KiB, `MAX_SSE_EVENTS` 100k). Raw `src/runtime/limits.ts` allows larger stream ranges (e.g. 8MiB line) but `STREAM_BOUNDS` caps them to the task-spec hard limits via `Math.min(..., MAX_SSE_*)` — env overrides can narrow but never exceed 64KiB/512KiB/100k. The production body fallback is 10 MiB and is enforced per-request by `src/api/guard.ts` `computeBodyLimit()` (not the deprecated `CACHED_BODY_LIMIT` snapshot). Stream limits also include `CARTETHYIA_MAX_STREAM_FRAMES_PER_PUSH` [32-4096], `CARTETHYIA_MAX_STREAM_FRAMES_PER_EVENT` [64-8192], and `CARTETHYIA_MAX_STREAM_BYTES` 10MiB [1MiB-64MiB] as cumulative-byte guard. `CARTETHYIA_MAX_STREAM_BYTES` as a docs ghost referred to the wrong name — use `CARTETHYIA_MAX_STREAM_BUFFERED_BYTES` for buffered cap; `maxStreamBytes` remains a separate cumulative guard in `STREAM_BOUNDS`. Upstream waits decide how fast a stalled attempt fails over to the next route:

```dotenv
CARTETHYIA_CONNECT_TIMEOUT_MS=10000      # [2_000-60_000] send request -> response headers (incl. egress proxy)
CARTETHYIA_FIRST_BYTE_TIMEOUT_MS=30000   # [5_000-300_000] headers -> first body byte
```

Both live in `src/runtime/limits.ts:upstreamTimeouts`. A custom provider can override them for itself with `connectTimeoutMs` / `firstByteTimeoutMs` in its compatibility profile (see PROVIDERS.md). Idle (60s) and total (10min) waits are fixed; the total covers all provider retries.

`CARTETHYIA_REQUEST_LOGS` (`src/runtime/runtime.ts:requestLoggingEnabled` — `!== "0"` enables, default enabled) is the request-log toggle; `.env.example` exposes it as `#CARTETHYIA_REQUEST_LOGS=0` (commented `0` disables). When enabled, console request logging pipelines use `src/persistence/telemetry/*`.

## Memory, telemetry and overhead

```dotenv
CARTETHYIA_TELEMETRY_CACHE_MB=32              # clamp 4-256 → PRAGMA cache_size=-MB*1024 per src/persistence/telemetry/store/sqlite/connection.ts
CARTETHYIA_MAX_TRACKED_IPS=0
CARTETHYIA_MAX_TRACKED_KEYS=0
CARTETHYIA_LOGIN_MAX_TRACKED_IPS=0
CARTETHYIA_GC_INTERVAL_MS=600000
CARTETHYIA_OVERHEAD_TRACKING=1
CARTETHYIA_OVERHEAD_SAMPLE_RATE=1
CARTETHYIA_OVERHEAD_SAMPLES_PER_PHASE=8192
CARTETHYIA_OVERHEAD_STREAM_SAMPLE_RATE=0.01
CARTETHYIA_DNS_CACHE_TTL_MS=60000
CARTETHYIA_HEDGE_DELAY_MS=300
```

`CARTETHYIA_TELEMETRY_CACHE_MB` defaults to 32 MiB and is clamped 4-256 → `PRAGMA cache_size=-MB*1024` per `src/persistence/telemetry/store/sqlite/connection.ts`. Telemetry capture is always bounded; overhead sampling controls retained measurements, not request correctness (`src/runtime/overhead.ts`: up to 64 marks per request, up to 64 phases retained via LRU, ~13 hot phases instrumented; `CARTETHYIA_OVERHEAD_SAMPLES_PER_PHASE` clamped 128-65536 default 8192). `CARTETHYIA_MAX_TRACKED_IPS/KEYS/LOGIN` default 10000, `CARTETHYIA_GC_INTERVAL_MS` 600000, plus `CARTETHYIA_OVERHEAD_TRACKING/SAMPLE_RATE/SAMPLES_PER_PHASE/STREAM_SAMPLE_RATE`, `CARTETHYIA_DNS_CACHE_TTL_MS`, `CARTETHYIA_HEDGE_DELAY_MS`. Optional commented values `0` in `.env.example` mean adaptive/unbounded in docs shorthand — runtime clamps to documented defaults (10000/600000) when `0` or missing.

## Server bind

```dotenv
HOST=0.0.0.0
```

`HOST` defaults to `0.0.0.0` via `parseHost` in `src/runtime/runtime.ts` (max 255 chars, empty → `0.0.0.0`). Listed in `.env.example` under “Server bind” as a commented override; `PORT` is mandatory and bounded 1-65535 via `boundedPort`.

## Routing transitions

```dotenv
CARTETHYIA_MAX_ROUTE_TRANSITION_ROUTES=4096    # [16-100k]
CARTETHYIA_MAX_ROUTE_TRANSITIONS_PER_ROUTE=512 # [8-4096]
```

Owned by `src/runtime/runtime.ts:resolveLimits` (`boundedIntegerFromEnv` 4096/512 defaults) and `src/runtime/limits.ts:runtimeMemoryLimits`. Also grouped under “Bounded request and stream limits” above; `.env.example` duplicates them under “Routing transitions” for operator visibility. Clamped per-request via `boundedIntegerFromEnv`; used by `src/proxy/routing/*` transition guards.

## Login tracking

```dotenv
CARTETHYIA_LOGIN_MAX_TRACKED_IPS=10000  # [0-1_000_000], 0=adaptive fallback to 10000
```

Owned by `src/runtime/runtime.ts:resolveLimits` and `src/runtime/limits.ts`. Shares the same clamp as `CARTETHYIA_MAX_TRACKED_IPS/KEYS` (default 10000, clamped 0-1_000_000 via `boundedIntegerFromEnv`). `.env.example` exposes it under “Login tracking” (`#CARTETHYIA_LOGIN_MAX_TRACKED_IPS=10000`); `ENVIRONMENT.md` previously listed it only inside the memory block — now explicit. Consumed by login/IP-ban tracking in `src/persistence/repositories/security.ts` + `src/api/guard.ts`.

## Global rate limit

```dotenv
CARTETHYIA_RATE_LIMIT_MAX_REQUESTS=100  # [1-1_000_000] fallback 100
CARTETHYIA_RATE_LIMIT_WINDOW_MS=60000   # [1_000-86_400_000] fallback 60000 (60s)
```

Owned by `src/runtime/runtime.ts:resolveLimits` and `src/runtime/limits.ts:runtimeMemoryLimits` (`boundedIntegerFromEnv` 100 / 60000). `.env.example` lists them under “Global rate limit” as commented overrides (`#CARTETHYIA_RATE_LIMIT_MAX_REQUESTS=200` / `#CARTETHYIA_RATE_LIMIT_WINDOW_MS=60000` in the template — runtime default is 100/60000, template shows a common operator override). Not to be confused with per-IP `BRUTEFORCE_*/SUSPICIOUS_*/OPEN_ENDPOINT_RATE_LIMIT_PER_MIN/CONSOLE_RATE_LIMIT_PER_MIN` in “Security and rate limits” which are `src/api/guard.ts` + `src/persistence/repositories/security.ts`.

## Memory-constrained mode

```dotenv
CARTETHYIA_LOW_MEM=false  # "1" | "true" (case-insensitive) → low-mem
```

Owned by `src/persistence/pool.ts` (`isLowMem` check: `=== "1"` or `toLowerCase()==="true"`). When enabled, pool defaults trim `max 20 → 10` and cap `maxUpper 50 → 10` to fit small instances. Clamp helper is `Math.min(hi, Math.max(lo, floor(v)))`. `.env.example` default `#CARTETHYIA_LOW_MEM=false`. Unrelated to `CARTETHYIA_TELEMETRY_CACHE_MB` which tunes SQLite `PRAGMA cache_size`.

## WireGuard WARP toggle

```dotenv
CARTETHYIA_ENABLE_WARP=false  # "1" enables POST /console/api/wireguard/warp/create
```

Owned by `src/console/api.ts:warp/create` guard (`if (Bun.env.CARTETHYIA_ENABLE_WARP !== "1") return 404`). `.env.example` default `#CARTETHYIA_ENABLE_WARP=false`. When `"1"`, the console route spawns `bun run scripts/warp-generate.ts` (which itself reads `WARP_API_URL`, `WARP_MTU`, `GOMEMLIMIT/GOGC` — warp-only, not Bun proxy env). See also `WIREPROXY_BIN`/`WIREGUARD_CONFIG_DIR`/`WIREGUARD_START_PORT` under “WireGuard pool”.

## Codex proxy toggle

```dotenv
CARTETHYIA_CODEX_PROXY=true  # "true" enables Codex upstream path
```

Owned by `src/proxy/request/attempt.ts:CODEX_PROXY_ENABLED` (`Bun.env.CARTETHYIA_CODEX_PROXY === "true"` — string equality, unset → disabled). `.env.example` default `#CARTETHYIA_CODEX_PROXY=true`. Gates the Codex provider path; other providers unaffected. Unified to `Bun.env` per Phase 1.6 (was `process.env`).

## Security and rate limits

```dotenv
BRUTEFORCE_MAX_FAILURES=10
BRUTEFORCE_BAN_DURATION_MS=21600000
SUSPICIOUS_MAX_FAILURES=10
SUSPICIOUS_BAN_DURATION_MS=1800000
OPEN_ENDPOINT_RATE_LIMIT_PER_MIN=500
CONSOLE_RATE_LIMIT_PER_MIN=200
```

`TRUST_PROXY` gates `clientIpOf`/`clientIpForBan` in `src/api/guard.ts` (`x-forwarded-for` first-valid-IP when trusted else `x-real-ip`, validated via `isIpLiteral`; `CACHED_TRUST_PROXY` snapshot plus dynamic `Bun.env` read). `BRUTEFORCE_*/SUSPICIOUS_*` via `src/persistence/repositories/security.ts` + `src/runtime/runtime.ts`. Provider API keys are managed through the console, not stored as provider-specific `.env` values.

## WireGuard pool (Go sidecar, not Bun proxy)

```dotenv
WIREPROXY_BIN=./bin/wireproxy.exe
WIREGUARD_CONFIG_DIR=./data/wireguard
WIREGUARD_START_PORT=11080
```

These `.env.example` values configure the Go sidecar (`vendor/wireproxy` + `src/bootstrap/proxy-port.ts` wiring); they are not required by the Bun proxy process. `WIREPROXY_BIN` defaults to `./bin/wireproxy.exe` on Windows (as in `.env.example`) and `./bin/wireproxy` on Unix — `src/console/api.ts` falls back to `./bin/wireproxy.exe` when unset; use the platform-appropriate path. `CARTETHYIA_URL` is not in `.env.example` — sidecar wiring uses `src/bootstrap/proxy-port.ts` directly. Warp-specific `WARP_API_URL=https://api.cloudflareclient.com/v0a737/reg` + `WARP_MTU=1280` + `GOMEMLIMIT/GOGC` belong to `scripts/warp-generate.ts` only.

## Removed legacy variables

Do not add `POSTGRES_USER`, `POSTGRES_PASSWORD`, `POSTGRES_DB`, `CONSOLE_JWT_SECRET`, `CREDENTIAL_ENCRYPTION_KEY`, `BOOTSTRAP_PROXY_API_KEY`, `BOOTSTRAP_PROXY_API_KEY_NAME`, or `TELEMETRY_TURSO_*` (no code path — `.env` priority comment stale, runtime only checks `TELEMETRY_D1_*` per `src/runtime/runtime.ts` + `src/persistence/telemetry/pipeline.ts`). They are not runtime configuration paths.

## Version check

```sh
bun run version:check
bun run version:sync
```

The checked version is currently `2.1.0-beta`.

## Reproduce environment validation

Validate the version and runtime configuration locally:

```sh
bunx tsc --noEmit
bun run version:check
bun run scripts/dev/doctor.ts
```

`version:check` confirms the three version sources (`package.json`, `dashboard/package.json`, `src/runtime/runtime.ts` via `scripts/dev/sync-versions.ts`) match `2.1.0-beta`. `doctor.ts` reports Bun/platform information (`Bun >=1.4`), required environment variables, PostgreSQL connectivity (`Bun.SQL` SELECT1 8s), migration status (`--status` 15s), and optional Redis PING 5s (`Bun.RedisClient`). It may report a database warning when PostgreSQL is intentionally unavailable (verify tolerates fallback `postgres://cartethyia:cartethyia@127.0.0.1:5432/cartethyia` via `scripts/dev/verify.ts`); it must not be treated as a successful readiness check.

## 2. Persistence

## Authority split

```text
PostgreSQL  → configuration, credentials, routing, security, quota and migrations
SQLite/D1   → request telemetry, bounded payload artifacts and console logs
Redis       → optional coordination, cache and stream visibility; not durable authority
```

`DATABASE_URL` is mandatory. `SQLITE_PATH` is the local telemetry default. D1 is selected only when both `TELEMETRY_D1_URL` and `TELEMETRY_D1_TOKEN` are present.

## PostgreSQL layout

```text
src/persistence/
├─ pool.ts                 connection/readiness and redacted diagnostics
├─ migrate.ts              schema migrations and advisory lock
├─ crypto.ts               APP_SECRET-derived credential encryption
├─ backup.ts               bounded configuration backup/restore
├─ coordination.ts         Redis/local revision, rate and in-flight coordination
├─ types.ts                persistence DTOs
├─ persistence-contracts.ts repository contracts
├─ repositories/           accounts, API keys, settings, proxies, routing config,
│                          filter rules, CLI tools, security and quota
├─ drizzle/pg/             Drizzle PG artifacts (20 SQL + meta/_journal.json, migrate.ts via readMigrationFiles + advisory lock 727727 SHA256 contiguous 1..20)
├─ runtime/quota-worker.ts background provider quota refresh
└─ telemetry/              pipeline, stores, ring buffer, cache and retention
```

`APP_SECRET` is the only credential-encryption source. There is no `CONSOLE_JWT_SECRET`, `CREDENTIAL_ENCRYPTION_KEY`, or `BOOTSTRAP_*` fallback.

Migrations run through the PostgreSQL pool with advisory lock `727727`. `src/persistence/migrate.ts` loads the Drizzle journal and SQL artifacts in `drizzle/pg/` with `readMigrationFiles()`, normalizes their sequential `001`–`020` tags into the existing `schema_migrations` ledger, validates SHA-256 checksums and contiguous versions, and runs each migration transactionally under `pg_advisory_lock/unlock`. Verify `drizzle/pg/meta/_journal.json` and the 20 SQL artifacts with `bun run doctor`. PostgreSQL readiness is part of `/health/ready`. Configuration repository mutations invalidate the local route snapshot immediately; multi-instance revision publication is supplied by the coordination boundary when configured (`src/bootstrap/persistence.ts` concurrent `ping + runMigrations + createTelemetryPipeline + createCoordination` → `coordination.kind ……

## Telemetry pipeline

`src/persistence/telemetry/pipeline.ts` owns a bounded ring and one shared flush promise:

- default queue cap: 5,000 events and 1 MiB estimated event bytes (`DEFAULT_MAX_RECORDS`/`DEFAULT_MAX_BYTES`);
- batches are written in chunks of 500 (`CHUNK_SIZE`);
- eager flush 100 records / 256 KiB (`EAGER_FLUSH`);
- retry caps `LOG_RETRY_CAP 2000` / `PAYLOAD_RETRY_CAP 1000`;
- concurrent `flush()` calls await the active write;
- failed batches are requeued into the bounded ring with drop-oldest accounting;
- shutdown stops timers, waits for active flushes, performs bounded 3 retries, then closes the store;
- query results use typed telemetry rows and cursor pagination;
- retention is incremental and yields between delete chunks.

Pipeline stats expose pending records/bytes, flush count, dropped records, degraded state, write failures, retrying records, and last failure time.
Store selection: `if (d1Url && d1Token) D1TelemetryStore else SqliteTelemetryStore` per `pipeline.ts:68` — `SQLITE_PATH` default `./data/telemetry.db` (`runtime.ts:284`), D1 is `D1TelemetryStore` HTTP batch bearer token.

## SQLite store

SQLite is the default local telemetry backend. It uses WAL and `synchronous=NORMAL`. The cache is file-backed and configurable through `CARTETHYIA_TELEMETRY_CACHE_MB` (default 32 MiB, clamped 4-256 → `PRAGMA cache_size=-MB*1024` per `src/persistence/telemetry/store/sqlite/connection.ts:14`). The store also sets `temp_store=FILE`, `wal_autocheckpoint=1000`, `journal_size_limit=67108864`, `busy_timeout=5000`, `auto_vacuum=INCREMENTAL`.

The schema contains:

- `request_events` — request/provider status, usage, timings and safe metadata;
- `request_payloads` — four bounded artifacts: client/provider request and provider/client response;
- `console_logs` — level, scope, timestamp and sanitized message.

The telemetry schema also carries indexes that match the real dashboard access paths: `request_events(trace_id)`, `request_events(created_at)`, `request_events(provider)`, `request_events(model)`, `request_events(api_key_id)`, and `console_logs(id, scope)`.

Payload capture is capped at 16 KiB, records `truncated`, `originalBytes`, and `capturedBytes`, and redacts credential/token material before storage.

## D1 store

D1 uses the same `TelemetryStore` contract and sends bounded batch statements over the configured HTTP endpoint when both `TELEMETRY_D1_URL`+`TELEMETRY_D1_TOKEN` present (else SQLite per `pipeline.ts:68`). It supports request-event writes/queries, summary/chart/breakdown/cache/trace aggregates, payload save/get, console log writes/queries/ordered streaming, and bounded retention deletes. D1 does not silently fall back to PostgreSQL or return fake empty-success results for unsupported operations.

## Redis

`REDIS_URL` (`redis://`|`rediss://`) is optional. The telemetry cache uses Redis when available (`src/persistence/telemetry/cache/redis.ts` `cartethyia:telemetry:cache:*` 15s TTL + `scan+del` invalidate + `LPUSH cartethyia:telemetry:stream LTRIM 0,9999`) and falls back to bounded in-memory `NoopCache` when no URL or `ping` fails. Coordination (`src/persistence/coordination.ts` `MAX_LOCAL_KEYS 5000` bounded `Map`, `incrRateCounter/incrInFlight` with TTL, `createRedisCoordination` → `degraded:true` fallback to `createLocalCoordination` on ping fail). Redis failure marks `pipeline stats degraded` but does not turn Redis into the durable event store.

## Backups and retention

`src/persistence/backup.ts` (`BACKUP_TABLES` 19, `CURRENT_BACKUP_VERSION` 2 in `src/persistence/types.ts:184`, `MAX_BACKUP_BYTES` 64 MiB, `MAX_ROWS_PER_TABLE` 100 000, `TABLE_COLUMNS` allowlist, streaming `BATCH_SIZE` 500) backs up PostgreSQL configuration data with bounded per-table work: `settings, api_keys, share_links, provider_accounts, provider_account_health, account_model_locks, provider_models, model_aliases, combos, custom_providers, proxies, proxy_health, proxy_settings, access_rules, console_sessions, cli_tools, cli_mappings, filter_rules, ip_bans` (excludes ephemeral `provider_account_quota` (quota cache, recreatable via refresh), telemetry SQLite/D1, `warp`/`security_offenses`/`request_payloads` dropped). Telemetry is intentionally excluded from PostgreSQL backups because SQLite/D1 is its authority.

Two export paths emit the same versioned JSON envelope `{ app:"cartethyia", version:2, exportedAt, tables }`:

- `exportBackup(pool)` — in-memory `BackupPayload`; single `SELECT <allowlisted columns> FROM <table> LIMIT 100000` per table (bounded allowlist `TABLE_COLUMNS`); retained for callers/tests that need the object shape.
- `exportBackupStream(pool)` — incremental `Response` (`content-type: application/json; charset=utf-8`, `content-disposition: attachment; filename="cartethyia-backup.json"`, `cache-control: no-store`); paginates each table with `OFFSET/LIMIT 500` batches, streams `tables:{...}` chunks via `ReadableStream`, enforces `MAX_BACKUP_BYTES` while emitting (tracks encoded byte length, calls `controller.error` and terminates before an oversized response). The HTTP download path is `POST /console/api/settings/backup` → `src/console/services/backup.ts:createBackupService` → `exportBackupStream()` after `verifyPassword`. Callers that need the object shape should use `exportBackup()`.

Restore validation (`validateRestorePayload`) rejects unknown `app`, unsupported `version` (must be 2), `JSON.stringify(payload).length > MAX_BACKUP_BYTES`, and invalid rows per `normalizeRows`; `applyRestore(pool, validation)` deletes/inserts in `DELETE_ORDER`/`INSERT_ORDER` within a transaction. Verify limits via `grep -rn "MAX_BACKUP_BYTES\|MAX_ROWS_PER_TABLE\|BATCH_SIZE" src/persistence/backup.ts` and `src/persistence/backup.test.ts:enforces MAX_BACKUP_BYTES during streaming`.

Telemetry retention (`src/persistence/telemetry/retention.ts`, invoked via the pipeline) is batched and yielding:

- `RETENTION_BATCH` 500 rows per `DELETE ... LIMIT 500`, `MAX_CHUNKS_PER_RUN` 8 chunks per invocation, `await Bun.sleep(0)` between chunks to yield.
- Cutoffs: `request_events.created_at` and `console_logs.ts` at 30 days, `request_payloads.updated_at` at 7 days (ISO `YYYY-MM-DD HH:mm:ss` cutoff).
- `console_logs` additionally capped to `MAX_CONSOLE_ROWS` 10 000 newest (`SELECT id ... ORDER BY id DESC LIMIT 1 OFFSET 10000` → `DELETE ... WHERE id <= ? LIMIT 500` loop, up to 8 chunks).
- Verify via `read src/persistence/telemetry/retention.ts` and `bun test src/persistence/telemetry --timeout 60000`.

## Reproduce persistence behavior

Run the store parity and pipeline reliability tests:

```sh
bun test src/persistence/telemetry/store/aggregate-parity.test.ts \
  src/persistence/telemetry/pipeline.test.ts \
  --timeout 60000
```

These tests exercise SQLite and a mocked D1 HTTP endpoint. They verify request-event writes, payload save/get, console-log write/query/stream, retention statements, concurrent flush/shutdown, failed-write requeue, drop accounting, and SQLite PRAGMA settings.

To inspect a local SQLite file after starting the server, use any SQLite client:

```sql
PRAGMA journal_mode;
PRAGMA synchronous;
PRAGMA temp_store;
PRAGMA wal_autocheckpoint;
PRAGMA journal_size_limit;
PRAGMA cache_size;
SELECT COUNT(*) FROM request_events;
SELECT COUNT(*) FROM console_logs;
```

Expected defaults are WAL, `synchronous=NORMAL`, `temp_store=FILE`, auto-checkpoint `1000`, journal limit `67108864`, and a negative cache size corresponding to the configured MiB value.

Payload records must report `truncated`, `originalBytes`, and `capturedBytes`; their stored text must not contain bearer/API-key material.

Capture-specific reproduction:

```sh
bun test src/proxy/request/capture.test.ts --timeout 60000
```

The test feeds a multi-megabyte secret-bearing value and tees a multi-megabyte provider response. It verifies that the response still reaches the caller, persisted capture stays at or below 16 KiB, `truncated` is true, the original byte count remains large, and secrets after the capture boundary are absent from stored text.

## 3. Performance

Cartethyia measures attributable local overhead separately from provider latency. Provider TTFT, upstream queueing and remote rate limits are not local SLO guarantees.

## Overhead tracking

`src/runtime/overhead.ts` uses request-scoped async storage (`AsyncLocalStorage`) with up to 64 marks per request (`MAX_MARKS_PER_REQUEST`) and up to 64 distinct phases retained (`MAX_PHASES`, LRU eviction; `RollingSamples` per phase, `DEFAULT_SAMPLES_PER_PHASE` 8192, clamped 128-65536 via `CARTETHYIA_OVERHEAD_SAMPLES_PER_PHASE`). Roughly ~13 hot path phases are instrumented in practice (ingress, auth/body, token estimation, route snapshot/plan/attempt/refresh, compression ponytail/RTK, protocol normalization, provider discovery `cursor`/`devin` inline, upstream DNS/fetch, stream framing, telemetry enqueue) but any `PHASE_PATTERN`-valid phase up to 64 may be recorded. Sampling controlled via `CARTETHYIA_OVERHEAD_TRACKING`/`SAMPLE_RATE`/`SAMPLES_PER_PHASE`/`STREAM_SAMPLE_RATE` + `CARTETHYIA_DNS_CACHE_TTL_MS`/`HEDGE_DELAY_MS`.

Sampling can be disabled or reduced through environment overrides. When disabled, the hot path avoids retaining phase reports.

## Endpoints

- `GET /health/overhead` — API-key authenticated overhead and telemetry snapshot.
- `GET /metrics` — API-key authenticated Prometheus exposition.
- Console performance endpoints mirror the same runtime snapshots behind the console session.

The dashboard polls performance data and displays percentile/max values per phase. Treat these values as local observations for the running process, not provider latency measurements.

## Dashboard hot paths

The dashboard keeps its busiest surfaces on shared, cached data paths instead of child-level fanout:

- the Usage page loads one snapshot family for summary, chart buckets, breakdown rows, cache summary, and recent requests; the request table is windowed and the detail drawer reuses cached rows when present;
- Console Log keeps lines newest-first, dedupes by `id`, precomputes searchable blobs, and defers the search term so typing does not re-filter the same string work on every keystroke;
- the shared API response parser reads the body once, the time tick scheduler sleeps when hidden, and the model picker virtualizes large option lists instead of rendering everything at once.

## Bounded memory and streaming

Performance protections are correctness boundaries:

- request bodies are capped by `CARTETHYIA_MAX_REQUEST_BODY_BYTES` 10MiB [64KiB-64MiB], enforced per-request via `src/api/guard.ts` `computeBodyLimit()` (clamped 64KiB-64MiB, fallback 10MiB; `CACHED_BODY_LIMIT` is a deprecated frozen snapshot);
- SSE line/event/buffer/event-count/cumulative-byte limits are bounded and clamped — effective hard caps `MAX_SSE_LINE` 64KiB / `MAX_SSE_EVENT` 64KiB / `MAX_SSE_BUFFERED` 512KiB / `MAX_SSE_EVENTS` 100k per `src/proxy/transport/sse.ts` (`STREAM_BOUNDS` caps env overrides via `Math.min(..., MAX_SSE_*)` so env [4KiB-64KiB]/[64KiB-512KiB]/[1k-100k] can narrow but never exceed task-spec caps; raw `src/runtime/limits.ts` allows larger ranges but is capped). Additional guards: `CARTETHYIA_MAX_STREAM_FRAMES_PER_PUSH` [32-4096], `CARTETHYIA_MAX_STREAM_FRAMES_PER_EVENT` [64-8192], `CARTETHYIA_MAX_STREAM_BYTES` 10MiB [1MiB-64MiB] cumulative;
- public stream pulls respect `ReadableStream.desiredSize`;
- payload capture stores at most 16 KiB plus one bounded capture chunk;
- telemetry uses a bounded ring 5k/1MiB chunk 500 eager 100/256KiB LOG 2000/PAYLOAD 1000 (`src/persistence/telemetry/pipeline.ts`), shared flush ownership and bounded degraded retries;
- SQLite defaults to a 32 MiB configurable page cache (`CARTETHYIA_TELEMETRY_CACHE_MB` clamp 4-256 → `PRAGMA cache_size=-MB*1024`) and `temp_store=FILE` `wal_autocheckpoint=1000` `journal_size_limit=67108864` (`src/persistence/telemetry/store/sqlite/connection.ts`), not a 256 MiB memory cache;
- route/session and API-key caches have explicit TTL/capacity boundaries.

## Tuning

Useful overrides are documented in [Environment](./ENVIRONMENT.md): overhead sampling, DNS cache TTL, hedge delay, request/stream limits, telemetry cache size, tracked-IP/key caps and GC interval. Change one boundary at a time and compare `/health/overhead`, `/metrics`, telemetry queue stats and process memory.

## Load exercise

When `scripts/k6-overhead.ts` is available in the checkout, use it against a running local instance with a test API key. Run non-streaming and streaming workloads separately; streaming tests must include slow consumers to validate desired-size gating and cancellation rather than measuring only provider latency.

## Reproduce bounded behavior

Run the focused deterministic suite:

```sh
bun test src/proxy/transport/sse.test.ts \
  src/proxy/transport/sse.test.ts \
  src/proxy/surface.test.ts \
  src/proxy/request/capture.test.ts \
  src/persistence/telemetry/pipeline.test.ts \
  --timeout 60000
```

Observe runtime overhead with a running server:

```sh
curl -sS http://127.0.0.1:12800/health/overhead \
  -H "x-api-key: $PROXY_API_KEY" | jq .
curl -sS http://127.0.0.1:12800/metrics \
  -H "x-api-key: $PROXY_API_KEY"
```

For a manual slow-consumer check, use `curl -N` without piping to a fast parser and watch provider/network telemetry. The public adapter must stop pulling when `desiredSize <= 0`; client cancellation must cancel the provider iterator. The deterministic surface-stream test covers this without a live provider.

## 4. Deployment (cross-OS)

### One-command setup

```sh
bun run setup        # unified cross-OS: .env ensure -> infra:up (Docker or local PG) -> db:migrate -> doctor
# aliases (same flow):
bun run setup:win    # Windows / Laragon
bun run setup:mac    # macOS / Homebrew
bun run setup:linux  # Linux / systemd
bash ./scripts/unix/setup.sh  # thin wrapper for macOS/Linux
```

| OS | Docker available | Docker unavailable (local fallback) |
|---|---|---|
| Windows | `docker compose up -d --wait` -> `postgres:16-alpine` | Laragon Start All / `net start postgresql-x64-16`, `DATABASE_URL` host `127.0.0.1:5432` |
| macOS | same | `brew services start postgresql@16` (auto-tried by infra:up), `lsof -i :5432` |
| Linux | same | `sudo systemctl start postgresql`, `pg_isready -h 127.0.0.1 -p 5432` |

`scripts/infra.ts` detects `docker compose` vs `docker-compose`, otherwise runs OS-aware `runLocalUp()` via `scripts/dev/_shared.ts` (`isWindows`/`isMacOS`/`isLinux`, `localPostgresHints()`, `tryAutoStartLocalPostgres()` best-effort for brew).

## Build & compose

- `Dockerfile` (`bun build --compile --minify --bytecode --target bun --outfile /out/cartethyia src/main.ts`) + `docker-compose.yml` (`12800:8080`, container `PORT=8080` / `EXPOSE 8080`, host `12800`) + `docker-entrypoint.sh` — `PUBLIC_ORIGIN`, `DATABASE_URL`, `APP_SECRET`, `PROXY_API_KEY`, optional `SQLITE_PATH` default `./data/telemetry.db` (SQLite telemetry only; D1 when both `TELEMETRY_D1_URL`+`TELEMETRY_D1_TOKEN`).
- Version lockstep `package.json` + `dashboard/package.json` + `src/runtime/runtime.ts:CARTETHYIA_VERSION` via `scripts/dev/sync-versions.ts` (`bun run version:check`/`sync`).

## Pre-flight validation

```sh
bunx tsc --noEmit
bun run version:check
bun run scripts/dev/doctor.ts   # or: bun run scripts/dev/verify.ts (tsc + legacy grep 0 + build + doctor with DB warning ok)
```

`scripts/dev/doctor.ts` via `scripts/dev/_shared.ts`: platform `Bun >=1.4` (checked via `Bun.version`/`process.platform`/`process.arch`, `Bun.spawn` argument arrays, `node:path`, Windows-safe — no Bash/`uname`/`whoami`/`grep`/`sed`), `compose file` existence, `src/persistence/migrate.ts` + `drizzle/pg` 20 artifacts, Docker variant detection (`docker compose` vs `docker-compose`), `DATABASE_URL` `Bun.SQL` `SELECT 1` 8s, `REDIS_URL` `Bun.RedisClient` PING 5s, `migrations --status` 15s (`src/persistence/migrate.ts --status` advisory lock `727727`). `scripts/dev/verify.ts` tolerates absent DB via fallback `postgres://cartethyia:cartethyia@127.0.0.1:5432/cartethyia` (doctor warning, not `ready`); direct `doctor` without `DATABASE_URL` fails `DATABASE_URL` validation. `T…

## Runtime bootstrap (`src/bootstrap/*`)

```text
bootstrap/bootstrap.ts → loadRuntimeConfig (src/runtime/runtime.ts) + pool/migrations/readiness (src/persistence/pool.ts + migrate.ts) + coordination (src/persistence/coordination.ts redis|local 5k keys, degraded flag) + telemetry pipeline (src/persistence/telemetry/pipeline.ts D1 iff both TELEMETRY_D1_URL+TOKEN else SQLite WAL/NORMAL cache 32MiB clamp 4-256) + default registry 46 (47 definitions: 10 oauth +37 api_key per `src/providers/registry.ts`/`src/providers/oauth-provider/provider-definitions.ts`/`src/providers/default-registry.ts` 41 eager +5 lazy `codex,claude,antigravity,cursor,devin` →46; `kimi-code` has no eager adapter) + proxy port (src/bootstrap/proxy-port.ts) + public guard (src/api/guard.ts) + console wiring (src/bootstrap/console-wiring.ts)
```

- PostgreSQL: 20 migrations `001_initial` → `020_telemetry_aggregates` contiguous SHA256 `pg_advisory_lock 727727`.
- Coordination: `kind redis|local` from `src/bootstrap/persistence.ts` `createCoordination` (ping fallback → `degraded:true`).
- Telemetry: ring `5000/1MiB` eager `100/256KiB` chunk `500` retry `LOG 2000/PAYLOAD 1000` + `MemoryCache LRU` + Redis `LPUSH` 15s.

## Backup & retention

- `src/persistence/backup.ts` `BACKUP_TABLES 19 v2` `CURRENT_BACKUP_VERSION 2` `MAX_BACKUP_BYTES 64MiB` `MAX_ROWS 100000` allowlist `TABLE_COLUMNS`: `settings, api_keys, share_links, provider_accounts, provider_account_health, account_model_locks, provider_models, model_aliases, combos, custom_providers, proxies, proxy_health, proxy_settings, access_rules, console_sessions, cli_tools, cli_mappings, filter_rules, ip_bans` (excludes `provider_account_quota`, `telemetry` SQLite/D1, dropped `warp`, `security_offenses`, `request_payloads`). Handled via `src/console/services/backup.ts` console API.

## WireGuard sidecar (optional)

- `vendor/wireproxy` (Go, `wireproxy` `wireguard-go` + `gvisor netstack`, 50 tunnels ~500MB) + `scripts/warp-generate.ts` (`@noble/curves` X25519). `.env` `WIREPROXY_BIN`, `WIREGUARD_CONFIG_DIR`, `WIREGUARD_START_PORT`, sidecar-only `GOMEMLIMIT/GOGC`, `CARTETHYIA_URL`. Warp `WARP_API_URL https://api.cloudflareclient.com/v0a737/reg` `WARP_MTU 1280` only for `warp-generate`.

## Reproduce deployment

```sh
bun run scripts/dev/verify.ts   # tsc + legacy grep 0 + `bun build --target bun src/main.ts` + doctor (DB warning ok, Windows-safe Bun.spawn)
bun build --target bun src/main.ts --outfile .tmp-verify-build.js && rm .tmp-verify-build.js  # verify's lightweight build check (Docker production build uses: bun build --compile --minify --bytecode --target bun --outfile /out/cartethyia src/main.ts)
bun test src/persistence/telemetry --timeout 60000
```

For live instance (host `12800` → container `8080`):

```sh
curl -i http://127.0.0.1:12800/health | grep x-cartethyia-version
curl -i http://127.0.0.1:12800/health/ready | jq .ready
curl -sS http://127.0.0.1:12800/health/overhead -H "x-api-key: $PROXY_API_KEY" | jq .telemetry
```

---
_Merged from ENVIRONMENT.md + PERSISTENCE.md + PERFORMANCE.md + DEPLOYMENT.md_

## Telegram store bot

Set `TELEGRAM_BOT_TOKEN`, `TELEGRAM_BOT_USERNAME`, and `TELEGRAM_ADMIN_IDS` to run the bot in the server process (`src/telegram/`). It uses long polling, so run only one instance per token; a second one receives 409 errors. It serves private chats only.

- **Durable state:** `telegram_users`, `store_packages`, `store_promos`, `store_orders`, `store_keys`, and `store_settings` in PostgreSQL. These tables are not part of the console backup, so back them up with `pg_dump`.
- **Packages:** tokens are unlimited. Keys carry the package's parallel request and RPM limits.
- **Expiry:** `api_keys` has no expiry column. A worker in the bot process checks every 5 minutes, warns 3 days ahead, and revokes expired keys. If the bot is disabled, sold keys do not expire.
- **Payments:** a static QRIS image with admin review by default. See `deploy/saweria-gateway/README.md` for automatic QRIS.
- **Look:** messages use HTML with Telegram custom emoji (`<tg-emoji>`, palette in `src/telegram/format.ts`). They render because the bot owner has Telegram Premium; buttons cannot carry custom emoji, so they use standard emoji. Texts editable from the bot: `welcome_text`, and per package `pkg_note:<package id>`, both in `store_settings`.
- **Admin panel:** live monitor (model status, requests per second), Traffic and Orders with auto-refresh, Top models, Top buyers (30 days), report with a 7-day revenue chart, packages, promos, broadcast, settings, and *Key akan habis* (keys ending within 3 days, with a button that sends the buyer an extra reminder).
- **Admin commands:** `/cari <id|@username>` opens a buyer, `/grant <id|@username>` opens the free-package picker for them. The buyer must have pressed Start once.
- **Daily report:** after 07:00 Jakarta time, once a day (`daily_report_sent` holds the date), admins get yesterday's revenue, 24-hour traffic and success rate, top models, active keys, and what needs attention. Settings → *Matikan laporan harian* sets `daily_report` to `off`. Code: `src/telegram/reports.ts`.
- **Buyer panel:** key details, live usage, one-tap key test against an allowed model, popular models (30 days, all users), packages and orders. The guide has setup snippets for cURL, Python, Node.js, Claude Code, opencode, and Cline / Roo.
- **Expiry reminders:** buyers are warned at 3 days left and again in the last day, each with a renew button. Both reuse `store_keys.warned_at`: the last-day claim fires when `warned_at` is older than one day before expiry, and runs first so a key bought with under a day left is warned once.
- **Live screens:** edit the same message every 2.5 s for one minute (`src/telegram/live.ts`); opening another screen stops the previous one.
- **Alerts:** each maintenance pass checks the last 15 minutes. At least 20 requests with 30% or more failing, a provider with accounts but none healthy, or a provider with 10+ requests and 70% or more failing (spent credit, upstream outage, broken proxy) sends one message to all admins; alerts then stay muted for 30 minutes (`alert_muted_until`).

## Customer controls and response notice

- **API keys:** generated keys start with `omp-`.
- **Usage page:** the requests table and key breakdown show each key's owner (key name or bot label) next to its prefix, to spot abuse.
- **Customers page (`/console/customers`):** edits RPM, parallel requests, active IP limit, plan, expiry, and label for keys sold through the bot. Changes apply to the next request.
- **IP limit:** counts distinct client IPs per key within the last hour, in process memory, so a restart clears it. Behind a reverse proxy, set `TRUST_PROXY=true` or every customer appears as one IP.
- **Anti-reseller notice (`/console/reseller-notice`):** appends a random text to a completed text response after a random number of successful responses per key. It covers streaming and non-streaming responses on OpenAI Chat, OpenAI Responses, and Anthropic Messages. It skips tool calls, JSON output, compaction, responses cut off by a length limit when streaming, and raw passthrough. Counters are in process memory and reset on restart.

## Relay deployment

**Proxy & Requests → Deploy Relay** creates relays on Vercel (`/console/api/proxies/relay/vercel`) or across Cloudflare accounts (`/console/api/proxies/relay/cloudflare`) and adds them to the proxy pool as `is_relay` entries.

- Each relay requires the shared relay secret, created on first deployment and stored encrypted. Changing that secret breaks deployed relays until they are redeployed.
- Platform tokens are used for one run and never stored. Job progress lives in memory for an hour.
- A relay joins the pool only after it refuses a request without the secret.
- Cloudflare relays publish on a Custom Domain, so each account needs an active zone.

## Key rotation

**Proxy & Requests → Routing Strategy → Round-robin all keys** controls which key each request starts from, for all providers including ones added later. It is on by default and stored in `settings_json.routing`.

- **On:** each request starts from the next key. The position is per process and resets on restart.
- **Off:** each request starts from the first key, unless that provider is set to round-robin.
- **Key order:** priority, then creation time.
- **Failover, in both modes:** a key that is out of balance, rate limited, or rejected moves the same request to the next key, up to 30 attempts within the request deadline. Failures not caused by the key, such as provider outages, keep the `maxAttempts` budget. A response that has started streaming is never retried.
- **Quota cooldown:** a key that runs out of quota cools down for 1 minute, doubling with each further quota failure in a row (2, 4, 8, 16, then 30 minutes) until it succeeds again. A 402 (balance spent) cools down the whole key; a 429 quota cools down only that model on the key. Plain rate limits stay at 1 minute. A cooling key is still tried as a last resort, so a provider with one key keeps answering.
- **Provider circuit:** when at least 8 attempts to one provider in the last minute ran and 60% or more failed for provider-wide reasons (network, timeouts, 5xx, provider unavailable), that provider's routes move behind every other route for 60 seconds. One success closes it at once. It never removes the only route. Opening and closing are logged under scope `routing` (`circuit open` / `circuit closed`). State is per process, in memory.
- **Per-provider waits:** a custom provider's compatibility profile may set `connectTimeoutMs` (wait for response headers) and `firstByteTimeoutMs` (wait for the first body byte), each clamped to 2,000–300,000 ms. They override `CARTETHYIA_CONNECT_TIMEOUT_MS` / `CARTETHYIA_FIRST_BYTE_TIMEOUT_MS` for that provider only. Raise them for upstreams that send headers late on long prompts; lower them to give up on a dead endpoint sooner.

## Model rebranding

**Control → Routing Health** (`GET /console/api/routing/state`, refreshed every 5 s) shows the live provider circuits (attempts and failures in the last 60 s, open or not) and every key cooldown: whole-key (402, spent balance) or one model on a key, with its quota strikes and time left. *Retry now* calls `POST /console/api/routing/cooldowns/clear` with `{accountId, modelId|null}` to end one early. The state lives in memory (`ProviderCircuit.snapshot()`, `AccountManager.cooldowns()`, exposed as `ProxyRequestPort.routingState`) and resets on restart; it is never on the public `/_health`.

**Control → Model Rebranding** (`/console/api/rebranding`) stores a white-label list in `store_settings` under `rebranding`.

- **While active:** `/v1/models`, `/v1/catalog`, the website, and the bot show only listed names whose target can answer. API key requests for anything else, including real model names, return 404. Internal and admin calls are not gated.
- **Hidden entries:** a target with no active account (unless the provider needs no credential) or a disabled model is left out.
- **Safe fallback:** disabled, empty, corrupt, or invalid settings fall back to the normal catalog.
- **Responses:** the `model` field reports the customer's name. Generated text is not changed, so a model can still name itself if asked.
- **Advertised values:** context and max output are informational; the target's real limits apply. A context of 0 uses the provider catalog when known.
- **Fallback models:** each entry may list up to four `fallbacks` (`provider/model`). Their routes are queued behind the target's, in order, so when every key of the target fails the same request continues on the next model. A name stays listed while its target or any fallback can answer. Fallbacks follow the API key's allow and deny lists like any other route.

## Provider keys and proxies

Each API key on a provider page can override Apply Proxy with Direct or one proxy. Live requests, Fetch Models, Health, and Test all use the same route.


## Apply Proxy and IP assignment

Each provider page has an Apply Proxy card. By default every key gets its own fixed proxy, regardless of which customer sends the request, so several keys never appear from one IP. Keys share only when there are fewer proxies than keys, and the card marks them as Shared.

- If a key's proxy is off or failing, the key fails over only to a proxy no other key holds. Otherwise the request moves to the next key.
- After a proxy is applied, a provider with no live proxy fails instead of using this server's IP. A provider nobody has configured connects directly while the proxy pool is empty.
- Adding a proxy, or removing a key, can move some keys to a new IP. Adding a key does not move existing keys.
- Token refresh and quota checks follow the key's proxy. OAuth login does not, because no key exists yet.
- `cursor` cannot use a proxy, because its HTTP/2 client connects directly. `codex` stays direct until a proxy is applied to it or `CARTETHYIA_CODEX_PROXY=true` is set.

## Before going live

- Set `NODE_ENV=production`. Startup then refuses a commonly guessed console password and exits with code 1, so a process manager sees the failure.
- Change the console password on the server: `CONSOLE_NEW_PASSWORD='<long random password>' bun run console:password`. It needs at least 12 characters and signs out every console session. The console's own password form also rejects commonly guessed passwords.
- Rotate any secret that was ever shared in plain text (bot token, platform tokens, provider keys). The router cannot do this for you.

## Proxy health monitor

The server checks every proxy every 5 minutes (`CARTETHYIA_PROXY_HEALTH_INTERVAL_MS`, minimum 60000, 0 disables), 8 at a time.

- A proxy that fails two checks in a row is turned off and leaves routing; keys move to other proxies.
- A proxy the monitor turned off is turned back on when a check succeeds.
- A proxy an admin switched off by hand is never checked or turned on.
- Changes are sent to Telegram admins, including an alert when every proxy fails.

## Hidden admin login

Set `CONSOLE_ACCESS_KEY` to hide the console behind `/console/login?access=<key>`. Without it, every console page and console API returns 404. See [ADMIN-LOGIN.md](ADMIN-LOGIN.md).

## Production deployment

Step-by-step VPS deployment (Docker Compose, Postgres, Caddy behind Cloudflare, data migration, backups, updates): [DEPLOY.md](DEPLOY.md).

## Hardening

Uptime, performance, Cloudflare rules, origin lockdown, server hardening, and the incident runbook: [HARDENING.md](HARDENING.md).
