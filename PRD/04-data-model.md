# 04 — Data Model

Two stores with different jobs:

| Store | Owns | Rules |
|---|---|---|
| PostgreSQL | Configuration, credentials, routing, security, quota, store/sales | Durable authority. Changes only through numbered migrations in `drizzle/pg/`. Credentials always encrypted with a key derived from `APP_SECRET`. |
| SQLite (default) or D1 | Request telemetry, bounded payload captures, console logs | Bounded and disposable. Not included in configuration backups. |

The schema definition lives in `src/persistence/schema/pg.ts` (Drizzle) and the SQL in `drizzle/pg/001_initial.sql` … (29 files at the time of writing). Telemetry schema lives in `src/persistence/telemetry/store/sqlite/schema.ts`.

## 1. PostgreSQL entity map

```mermaid
erDiagram
  provider_accounts ||--o| provider_account_health : has
  provider_accounts ||--o{ account_model_locks : locks
  provider_accounts ||--o| oauth_refresh_leases : refresh
  provider_accounts ||--o{ provider_account_quota : quota
  proxies ||--o{ provider_accounts : "optional egress"
  proxies ||--o| proxy_health : health
  custom_providers ||--o{ provider_models : "models (by slug/id)"
  api_keys ||--o{ share_links : shares
  cli_tools ||--o{ cli_mappings : maps
  telegram_users ||--o{ store_orders : places
  store_packages ||--o{ store_orders : sells
  store_orders ||--o| store_keys : delivers
```

```text
provider_accounts 1-1 provider_account_health, 1-n account_model_locks, 1-1 oauth_refresh_leases, 1-n provider_account_quota
proxies 1-n provider_accounts (optional), 1-1 proxy_health
custom_providers -> provider_models ; api_keys -> share_links ; cli_tools -> cli_mappings
telegram_users -> store_orders <- store_packages ; store_orders -> store_keys
```

## 2. PostgreSQL tables

### 2.1 Core and security

| Table | Purpose | Key columns |
|---|---|---|
| `schema_migrations` | Applied migrations ledger | `version`, `name`, `checksum`, `applied_at` |
| `settings` | Single row (`id = 1`): console password hash and app settings | `password_hash`, `password_version`, `settings_json` |
| `console_sessions` | Dashboard login sessions | session id, expiry |
| `access_rules`, `filter_rules` | Request access and content filter/sanitize rules | pattern, action |
| `ip_bans` | Banned client IPs | inet PK, reason, `ban_expires_at` |
| `rate_limit_counters` | Durable rate-limit windows | key, window, count |

### 2.2 Customer keys

| Table | Purpose | Key columns |
|---|---|---|
| `api_keys` | Customer API keys | `key_hash` (lookup), `key_prefix` (display), `key_encrypted` (recoverable copy), `active`, `rate_limit_rpm`, `daily/monthly/one_time_token_limit`, `max_concurrent_requests`, `max_ips`, `provider_allowlist`, `model_allowlist`, `model_denylist`, notes, `revoked_at` |
| `share_links` | Public share page for a key | token, key id, expiry |
| `buyers` | Customer records | contact, linked keys |

### 2.3 Providers and routing

| Table | Purpose | Key columns |
|---|---|---|
| `provider_accounts` | One upstream credential (API key or OAuth) | `provider`, `name`, `credential_kind`, `credential_encrypted`, `credential_hint`, `proxy_id`, `priority`, `active`, `cooldown_until`, `cooldown_level` |
| `provider_account_health` | Last failure per account | `status`, `error_kind`, `status_code`, `retry_at`, `failure_count` |
| `account_model_locks` | Account × model temporarily blocked | `retry_at`, `error_kind` |
| `oauth_refresh_leases` | One refresher per account across instances | `owner_id`, `generation`, `lease_until_ms` |
| `provider_account_quota` | Cached quota (ephemeral, not backed up) | account, window, remaining |
| `provider_models` | Model enablement and discovered metadata per provider | PK (`provider`, `model_id`), `enabled`, `source` (`manual`/`discovered`), `metadata_json` (context, pricing, categories) |
| `custom_providers` | DB-defined providers | `slug`, `type` (`openai-compatible`/`anthropic-compatible`), `base_url`, `credential_encrypted`, `timeout_seconds` (1–300), `models_json`, `headers_json`, `query_params_json`, `compatibility_profile_json`, `anthropic_profile_json`, `surfaces_json`, `quirks_json`, `native_passthrough` |
| `model_aliases` | Alias → model | `alias`, `model` |
| `combos` | Named model groups | `models_json`, `strategy` (`fallback`/`round-robin`), `sticky_limit` |
| `cli_tools`, `cli_mappings` | Per-client model mappings with key allowlists | source model, target, allowed key ids |

`compatibility_profile_json` fields understood by the router: `query`, `headers`, `streamUsage` (`always`/`never`/`auto`), `structuredOutputs`, `requestRules`, `responseMetadata`, `upstreamStream` (`true` = always stream upstream, collapse for non-stream clients).

### 2.4 Network

| Table | Purpose | Key columns |
|---|---|---|
| `proxies` | HTTP/SOCKS proxies and relays | protocol, host, port, encrypted password, `is_relay` |
| `proxy_health` | Health checks per proxy | status, consecutive failures |
| `proxy_settings` | Proxy pool settings and provider proxy assignment | — |
| `wireguard_tunnels`, `wireguard_pool_settings` | WireGuard tunnels served by the `wireproxy` sidecar | config, port, enabled |

### 2.5 Monitoring and sales

| Table | Purpose |
|---|---|
| `coolify_servers`, `monitoring_targets`, `monitoring_status` | External server/service monitoring |
| `telegram_users` | Bot users and roles |
| `store_packages`, `store_promos` | What the bot sells |
| `store_orders` | Orders; `gateway_tx_id` unique; status moves `awaiting_payment` → paid → delivered once |
| `store_keys` | Keys delivered per order |
| `store_settings` | Key/value settings, including `rebranding` (`{enabled, brand, entries:[{id, target, name, contextLength, maxOutput, vision}]}`) and bot texts |

## 3. Telemetry schema (SQLite / D1)

| Table | Purpose | Notable columns |
|---|---|---|
| `request_events` | One row per request | `trace_id`, `endpoint`, `surface`, `provider`, `model`, `status` (0 = client aborted), `error_kind`, `error_provider_code`, `error_provider_type`, `error_upstream_request_id`, `error_retry_after_ms`, `client_ip`, `api_key_id`, `api_key_prefix`, `meta_json`, `input/output/cached/total_tokens`, `tffb_ms`, `tfft_ms`, `message_count`, `tool_count`, `image_count`, `started_at`, `finished_at` |
| `request_payloads` | Four captures per request: client request, provider request, provider response, client response | each capped at 16 KiB with `truncated`, `originalBytes`, `capturedBytes`; secrets redacted |
| `console_logs` | Structured log lines | `ts`, `level`, `scope`, `msg`, `context_json` (events `incoming`, `switch`, `failed`, …) |

Indexes match dashboard access paths: `trace_id`, `created_at`, `provider`, `model`, `status`, `api_key_id`, `(client_ip, created_at)`, `error_provider_code`.

SQLite settings: `journal_mode=WAL`, `synchronous=NORMAL`, file-backed cache (`CARTETHYIA_TELEMETRY_CACHE_MB`, default 32, clamped 4–256), `busy_timeout=5000`, incremental auto-vacuum.

## 4. Useful diagnostic queries

Run read-only, inside the app container (`bun` with `bun:sqlite`, `readonly: true`) or with `psql` inside the postgres container.

```sql
-- Error mix per model, last 24 h (telemetry)
SELECT model, provider, status, error_kind, count(*) n
FROM request_events
WHERE created_at > datetime('now','-24 hours')
GROUP BY 1,2,3,4 ORDER BY n DESC;

-- Timeline of one request (telemetry): incoming -> switch -> failed/finished
SELECT ts, level, msg FROM console_logs
WHERE context_json LIKE '%<request-id>%' ORDER BY id;

-- Custom provider settings without credentials (PostgreSQL)
SELECT slug, type, base_url, timeout_seconds, compatibility_profile_json
FROM custom_providers;
```

## 5. Backups

- `src/persistence/backup.ts` exports allow-listed configuration tables as a versioned JSON envelope; bounded rows and bytes.
- Excluded on purpose: `provider_account_quota` (recreatable), all telemetry.
- Database dumps of `omop_pgdata` go to the server's backup directory (see [06-deploy-and-operations.md](06-deploy-and-operations.md)).

---

© 2026 **Oh My Omop** — Oh My Omop Router Gateway PRD. Licensed under [GPL-3.0](CREDITS-AND-LICENSE.md).
