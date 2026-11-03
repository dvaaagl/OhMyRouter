# 03 — Build Plan (from zero to production)

Build in this order. Each phase ends in something that runs and is tested; later phases plug into earlier ones without rewriting them.

```mermaid
flowchart TB
  P0[0 Repo & tooling] --> P1[1 Runtime config & health]
  P1 --> P2[2 PostgreSQL persistence]
  P2 --> P3[3 Canonical types & normalize]
  P3 --> P4[4 Transport]
  P4 --> P5[5 Provider contract & first provider]
  P5 --> P6[6 Request execution & errors]
  P6 --> P7[7 Routing]
  P7 --> P8[8 More surfaces & translation]
  P8 --> P9[9 Telemetry]
  P9 --> P10[10 Console API & auth]
  P10 --> P11[11 Dashboard]
  P11 --> P12[12 Provider catalog]
  P12 --> P13[13 Security hardening]
  P13 --> P14[14 Sales: rebranding, keys, bot, payments]
  P14 --> P15[15 Packaging & deploy]
  P15 --> P16[16 Verification & operations]
```

```text
0 tooling -> 1 config/health -> 2 postgres -> 3 types/normalize -> 4 transport -> 5 provider -> 6 execute
-> 7 routing -> 8 surfaces -> 9 telemetry -> 10 console -> 11 dashboard -> 12 providers -> 13 security
-> 14 sales -> 15 deploy -> 16 verify/operate
```

| Phase | Output | Rough size |
|---|---|---|
| 0–2 | Server boots, connects to PostgreSQL, migrates, answers `/health/ready` | small |
| 3–6 | One OpenAI-compatible upstream works end to end, stream and non-stream | large |
| 7–9 | Multi-provider routing with failover and telemetry | large |
| 10–11 | Admin can configure everything from the browser | large |
| 12–14 | Full provider catalog, hardening, selling | large |
| 15–16 | Running in production with backups and rollback | medium |

---

## Phase 0 — Repository and tooling

**Do**
1. `bun init`; set `"type": "module"`, `"private": true`.
2. `tsconfig.json`: `strict`, `noUncheckedIndexedAccess`, `verbatimModuleSyntax`, `module: NodeNext`, `target: es2022`, `noEmit: true`.
3. Add dependencies: `elysia`, `drizzle-orm`, `socks-proxy-agent`, `fflate`; dev: `typescript`, `@types/bun`, `drizzle-kit`, `knip`.
4. Scripts: `dev` (`bun run --watch src/main.ts`), `test`, `test:unit` (`./src`), `test:contract` (`./test`), `build` (`bun build --compile --minify --bytecode --target bun --outfile bin/cartethyia src/main.ts`), `version:check`.
5. Single-source version: `package.json`, `dashboard/package.json` and `src/runtime` read the same value; `scripts/dev/sync-versions.ts --check` fails on drift.
6. `AGENTS.md` with the conventions (naming, no barrels, one implementation per concern, doc comments on exports).

**Accept when** `bunx tsc --noEmit` and `bun run version:check` pass on an empty `src/main.ts`.

## Phase 1 — Runtime config and health

**Do**
1. `src/runtime/runtime.ts`: load env fail-fast — `PORT`, `DATABASE_URL` (must be `postgres://` with a host), `APP_SECRET` (≥ 32 chars), `PROXY_API_KEY` (required in production). Bounded integers for every `CARTETHYIA_*` limit (`boundedIntegerFromEnv(name, default, min, max)`).
2. `src/runtime/limits.ts`: body, stream line/event/buffer/bytes, telemetry cache, GC interval, rate-limit window.
3. `src/main.ts` → `src/bootstrap/bootstrap.ts` composes everything; graceful shutdown on `SIGTERM`.
4. `src/api/v1.ts`: `GET /health` (liveness, `x-cartethyia-version`, `no-store`).
5. `.env.example` is the source of truth for variables.

**Accept when** missing/invalid mandatory env stops the process with a clear message, and `GET /health` returns 200.

## Phase 2 — PostgreSQL persistence

**Do**
1. `src/persistence/pool.ts`: pool from `DATABASE_URL`, statement and idle-in-transaction timeouts, redacted diagnostics.
2. `src/persistence/migrate.ts`: read `drizzle/pg/*.sql` + `meta/_journal.json`; take advisory lock `727727`; verify SHA-256 checksum and contiguous versions in `schema_migrations`; run each migration in a transaction.
3. `001_initial.sql` with the core tables (see [04-data-model.md](04-data-model.md)); later changes are new numbered files, never edits.
4. `src/persistence/crypto.ts`: AES key = SHA-256(`APP_SECRET`); every stored credential column is encrypted.
5. Repositories per domain under `src/persistence/repositories/` (accounts, API keys, settings, proxies, routing config, security, quota). Mutations invalidate the route snapshot.
6. `src/persistence/coordination.ts`: Redis when `REDIS_URL` works, otherwise bounded in-memory; expose `degraded()` in the startup log and console health.
7. `GET /health/ready`: 200 `{status:"ready", version}` when the pool answers and migrations are applied, else 503.

**Accept when** a fresh database migrates once, a second boot is a no-op, a tampered migration file is refused, and `/health/ready` flips correctly when PostgreSQL stops.

## Phase 3 — Canonical types and normalization

**Do**
1. `src/proxy/types/`: `ProxyRequest` (model, stream, ordered messages of `ContentPart`, tools as `NormalizedTool`, `ToolChoice`, `ResponseFormatConstraint`, reasoning flag + config, limits, `sourceSurface`, optional bounded `wirePayload`), `StreamEvent` (`message_start`, `text_delta`, `thinking_delta`, `tool_call_start/delta`, `usage`, `message_stop` with reason/error), `InternalFailure` + `ApplicationErrorKind`, `RequiredRouteCapabilities`.
2. `src/proxy/normalize/openai/chat.ts` first (`normalizeChatRequest`), then `responses.ts`, then `anthropic/normalize.ts`. Each returns `{ok:true, request}` or a typed protocol error (e.g. `model: must not be empty`).
3. `src/proxy/normalize/tools.ts`: classify tools structurally (function / hosted / native / opaque); repair tool-call ids and orphans in one place.
4. `src/proxy/normalize/detection.ts`: one ingress detection — explicit header, recognized user agent, body shape, bounded system marker, endpoint.

**Accept when** unit tests cover each surface's fixtures, including tools, images, reasoning effort, and malformed bodies.

## Phase 4 — Transport

**Do**
1. `src/proxy/transport/abort.ts`: `AbortCoordinator` with connect, first-body, idle and total timers and a recorded cause.
2. `src/proxy/transport/network.ts`: SSRF guard at dispatch (and for each redirect), DNS cache, proxy fetchers (HTTP, SOCKS, relay).
3. `src/proxy/transport/fetch.ts`: `executeFetch` maps abort causes to typed failures (`client_aborted`, `network_unavailable`, `stream_timeout`); `readJsonObject` with byte bounds.
4. `src/proxy/transport/sse.ts`: byte-oriented SSE parser with line/event/buffer/total caps.
5. `src/proxy/transport/errors.ts`: `parseUpstreamFailure(response, providerId)` → `UpstreamError` with status, provider code/type, retry-after and upstream request id.

**Accept when** tests prove each timer fires with the right cause, private IPs are refused, and oversized streams stop with a typed error.

## Phase 5 — Provider contract and the first provider

**Do**
1. `Adapter` interface (`src/proxy/types/request.ts`): `metadata`, `capabilities`, `models` catalog, `resolveTarget`, `call`, `mapError`, optional `discoverModels`, `callPassthrough`.
2. `capabilitiesOf(seed)` defaults: streaming and tools on; reasoning, images, PDF, video, search off. Declare real capabilities per model.
3. `src/proxy/upstream/openai.ts`: `dispatchChatCompletions` (build payload, fetch, parse JSON or SSE into canonical events).
4. First adapter: an OpenAI-compatible API-key provider extending `ApiKeyProviderBase`.
5. `src/providers/registry.ts`: one definition per provider; `createDefaultRegistry`.

**Accept when** a contract test with a mocked upstream returns the right text, tool calls and usage for stream and non-stream.

## Phase 6 — Request execution and the error contract

**Do**
1. `src/proxy/request/prepare.ts` → `attempt.ts` → `execute.ts`: one total deadline; per attempt lease account + proxy + concurrency slot, call the adapter with the remaining budget, wait for the first visible event, release on every path.
2. Commit gate: retry/failover only before the first visible event; after that, errors become a typed stream terminal.
3. `src/proxy/events/commit.ts`: `writeErrorResponse` — the only error-to-Response mapping; keeps `statusCode` and `upstream.providerCode`.
4. Surface encoders turn canonical events into OpenAI Chat / Responses / Anthropic frames; `[DONE]` where the protocol needs it.
5. Telemetry hooks `start/recordFirstByte/recordFirstToken/finish` (status 0 = client aborted).

**Accept when** contract tests in `test/` cover: success, retry before commit, no retry after commit, deadline exhaustion, client abort, and the error envelope with `x-request-id`.

## Phase 7 — Routing

**Do**
1. Route snapshot (`getRouteSnapshot`): provider models, aliases, combos, CLI mappings, accounts + health + quota + locks, proxies; cached, invalidated on mutation.
2. `src/proxy/routing/plan.ts` `createRoutePlan`: alias/combo expansion with depth and cycle guards, `provider/model` and bare-model index, ambiguity diagnostics, capability filter (reasoning excluded), wire-surface resolution, plan cache.
3. `src/proxy/routing/account.ts`: priority / round-robin, sticky limit, health and quota, model locks, cooldowns after failures, conversation affinity.
4. Network selection per provider/account (`providerProxy`, account proxy, direct providers).
5. `withoutUnsupportedReasoning` in `attempt.ts` for models that declare no reasoning.

**Accept when** `plan.test.ts` and `routing-reliability` tests cover fallback order, rotation, cycles, ambiguity, capability rejection with a "missing: …" message, and that reasoning never rejects.

## Phase 8 — More surfaces and cross-surface translation

**Do**
1. `/v1/responses`, `/v1/responses/compact`, `/v1/messages` routes.
2. `src/proxy/translate/request.ts` builders for each target; `cross-surface.ts` for non-stream documents; `stream.ts` for live re-encoding.
3. `src/proxy/translate/cache.ts`: one cache-plan owner (prompt cache keys, breakpoints).
4. `src/proxy/upstream/anthropic.ts`, `gemini.ts`; `aggregate-stream.ts` (`aggregateChatCompletion`) for stream-only upstreams.
5. Compatibility profiles for custom providers: query/headers, `streamUsage`, structured outputs, request rules, response metadata, `upstreamStream`.

**Accept when** a matrix test (client surface × upstream surface × stream on/off) passes for text, tools and reasoning.

## Phase 9 — Telemetry

**Do**
1. `src/persistence/telemetry/pipeline.ts`: bounded ring (5,000 records / 1 MiB), chunked flush (500), eager flush, requeue with drop-oldest, clean shutdown.
2. SQLite store (`WAL`, `synchronous=NORMAL`, bounded cache) with `request_events`, `request_payloads` (16 KiB capped, redacted), `console_logs`; D1 store with the same contract.
3. Aggregates for the dashboard (summary, charts, breakdowns, top IPs) and retention.
4. Overhead metrics: `/health/overhead`, `/metrics` (Prometheus).

**Accept when** a load test keeps memory flat and the dashboard queries return within budget.

## Phase 10 — Console API and auth

**Do**
1. `src/console/api.ts` composing `routes/{auth,providers,accounts,catalog,customers,buyers,coolify,persona,playground,provider-proxy,system,wireguard}.ts`.
2. Password login (hashed), sessions, optional hidden login (`CONSOLE_ACCESS_KEY`), per-IP rate limit and brute-force bans.
3. Services for providers (incl. custom providers with health check), accounts and OAuth login sessions, API keys, proxies and proxy health, backup/restore, catalog, observability.

**Accept when** every console route requires a session and `test/` contract tests cover CRUD and auth failures.

## Phase 11 — Dashboard

**Do**
1. `dashboard/` with Vite + React + Tailwind; features: overview, providers, combos, proxy-requests, usage, quota, console-log, customers, buyers, rebranding, reseller-notice, filter-sanitize, token-saver, banned, cli-tools, coolify, persona-playground, playground, settings, customization, login.
2. Build to `dashboard/dist`; `src/bootstrap/dashboard-static.ts` serves it.
3. Vitest tests in `dashboard/test/`.

**Accept when** `cd dashboard && bun run test` and `bun run build` pass and the request list shows live traffic.

## Phase 12 — Provider catalog

**Do**
1. API-key providers in `src/providers/api-key/` (OpenAI, Anthropic, Gemini, OpenRouter, DeepSeek, Groq, Mistral, Cerebras, Fireworks, NVIDIA, SiliconFlow, CodeBuddy, CodeBuddy CN, OpenCode, Qoder, Cline, Command Code, …).
2. OAuth providers in `src/providers/oauth-provider/` (Codex, Claude Code, Antigravity, GitHub Copilot; Cursor and Devin behind the optional profile because of large generated protobuf code).
3. `src/auth/`: login sessions, refresh worker with lead time and backoff; quota fetchers.
4. Custom providers from `custom_providers` rows; discovery via `/models` with static fallback.
5. Quirks as data in `src/proxy/policy/profiles.ts`.

**Accept when** `bun test src/providers` passes and each provider has a discovery or static catalog test.

## Phase 13 — Security hardening

**Do** — follow `docs/HARDENING.md`: SSRF everywhere, `TRUST_PROXY` gating, IP bans (`ip_bans`), rate-limit counters, security headers (CSP, HSTS behind HTTPS), refusing weak console passwords in production, redacted logs and payloads, encrypted credentials, bounded everything.

**Accept when** the hardening checklist is green and secrets never appear in logs or payload captures.

## Phase 14 — Sales: rebranding, keys, Telegram bot, payments

**Do**
1. Rebranding (`store_settings` key `rebranding`): public id → `provider/model`, advertised context/output/vision; gate API-key traffic only.
2. Key controls (limits, expiry, model allowlists), customers, share links, reseller notice.
3. `src/telegram/`: store bot (packages, promos, orders, keys), admin menu, maintenance mode.
4. Payments: `deploy/saweria-gateway` sidecar creates QRIS invoices; `/v1/payments/webhook` (secret ≥ 32 chars) settles each order once; static QRIS + manual approval as fallback.

**Accept when** an order goes from "awaiting payment" to "key delivered" exactly once even with repeated webhooks.

## Phase 15 — Packaging and deploy

**Do** — see [06-deploy-and-operations.md](06-deploy-and-operations.md):
1. Multi-stage `Dockerfile`: install deps, build dashboard, `bun build --compile` the router, build `wireproxy` in Go, copy into a slim Bun runtime image with a health check on `/health/ready`.
2. `docker-compose.prod.yml`: `app`, `postgres:16-alpine` (no published port), `caddy:2` (80/443) with volumes `pgdata`, `appdata`, `caddydata`, `caddyconfig`.
3. Cloudflare Origin Certificate in `certs/`, `Caddyfile` reverse proxy to `app:12800` with real client IP headers.

**Accept when** `docker compose -f docker-compose.prod.yml up -d` gives a healthy `app` and `https://<domain>/health/ready` returns ready.

## Phase 16 — Verification and operations

Run before every release (`AGENTS.md` §10):

```sh
bunx tsc --noEmit
bun run version:check
bun test --timeout 60000 ./src
bun test --timeout 60000 ./test
bun test --timeout 60000 src/providers
bun build --target bun src/main.ts --outfile /tmp/verify.js && rm /tmp/verify.js
bun run scripts/dev/verify.ts
cd dashboard && bun run test
```

Then: tag the running image before deploying, deploy, watch telemetry for 15 minutes (status mix, `error_kind`, durations), keep the rollback tag until the next release.

## Definition of done

- [ ] All verification commands pass (or known failures are listed with an owner).
- [ ] Every public error has a `request_id` and a typed `code`.
- [ ] No `capability_unsupported` or `internal_error` caused by router configuration in the last 24 h of telemetry.
- [ ] Backups run daily and a restore has been tested.
- [ ] Rollback image tag exists for the current release.
- [ ] Docs in `docs/` and this PRD match the shipped behaviour.

---

© 2026 **Oh My Omop** — Oh My Omop Router Gateway PRD. Licensed under [GPL-3.0](CREDITS-AND-LICENSE.md).
