# 02 — Architecture

## 1. Tech stack

| Layer | Choice | Notes |
|---|---|---|
| Runtime | Bun | Runs TypeScript directly; `bun build --compile` produces the production binary |
| HTTP framework | Elysia | Public `/v1`, health, console API and static dashboard |
| Language | TypeScript `strict`, `noUncheckedIndexedAccess`, `verbatimModuleSyntax`, `module: NodeNext`, `target: es2022` | `tsconfig.json` is `noEmit: true` |
| Config database | PostgreSQL 16 | Drizzle SQL artifacts in `drizzle/pg/`, applied by the app's own migrator |
| Telemetry | SQLite (`bun:sqlite`, WAL) or Cloudflare D1 | D1 only when both `TELEMETRY_D1_URL` and `TELEMETRY_D1_TOKEN` are set |
| Coordination / cache | Redis (optional) | Automatic in-memory fallback |
| Dashboard | React 19, Vite, Tailwind CSS 4, TanStack Query, React Router, Recharts, Radix | Built into `dashboard/dist`, served by the router |
| Outbound | Native `fetch`, `socks-proxy-agent`, Go `wireproxy` sidecar for WireGuard | No vendor AI SDKs |
| Other libraries | `@bufbuild/protobuf` (Cursor/Devin), `@noble/curves` (WARP keys), `fflate`, `drizzle-orm` | See `package.json` |
| Tests | `bun test` (backend), Vitest (dashboard) | `*.test.ts` only |
| Edge | Caddy 2 with a Cloudflare Origin Certificate, behind Cloudflare | `docker-compose.prod.yml` |

## 2. Module ownership

```text
src/main.ts           entry point
src/bootstrap/        composition: runtime config, persistence, registry, proxy port, console wiring, lifecycle
src/api/              public HTTP boundary: /v1/*, /health*, /metrics, guards, connection timeouts
src/proxy/            the proxy core (single source of truth)
  types/              canonical types: ProxyRequest, ContentPart, StreamEvent, routing, errors
  normalize/          client protocol -> canonical request (openai chat/responses, anthropic)
  routing/            route plan, accounts, CLI mapping, capability, rebranding
  request/            prepare -> attempt -> execute (lease, retry budget, commit gate)
  translate/          canonical -> wire payloads, cross-surface responses, stream, cache plan
  upstream/           protocol dispatchers (openai, anthropic, gemini) and stream aggregation
  transport/          fetch, SSE parser, AbortCoordinator, SSRF/network, error parsing
  events/             stream lifecycle, tool assembly, commit, single error serializer
  policy/             provider quirk profiles (data) and their one projection
src/providers/        provider registry, api-key/ and oauth-provider/ adapters, discovery, quota fetch, web search
src/auth/             OAuth drivers, login sessions, token refresh
src/compression/      token saver, filter policy
src/persistence/      PostgreSQL pool, migrations, crypto, repositories, backup, coordination, telemetry pipeline
src/runtime/          version, limits, admission, concurrency, in-flight, overhead metrics
src/console/          authenticated console API (routes/ + services/)
src/telegram/         store bot, orders, payments client
src/relay/, src/persona/  relay deployment helpers, persona sync
dashboard/            React admin dashboard
deploy/               sidecars (e.g. saweria-gateway)
drizzle/pg/           SQL migrations + journal
```

Rules from `AGENTS.md` that shape the layout:

- One production request path and one commit policy.
- Provider quirks and execution policy are registered once, as data, in `src/proxy/policy/profiles.ts`; `applyProviderQuirkPolicy` / `applyRequiredProviderHeaders` exist only in `src/proxy/policy/projection.ts`.
- Client-facing errors have exactly one serializer: `writeErrorResponse` in `src/proxy/events/commit.ts`.
- Every `parseUpstreamFailure(response, …)` call passes the real `providerId`.
- No barrel re-exports that hide ownership; import from the owning file.

## 3. Request path

```mermaid
sequenceDiagram
  participant C as Client
  participant G as Guard (api/)
  participant N as Normalize
  participant RB as Rebrand + CLI mapping
  participant PL as Route plan
  participant AT as Attempt (lease)
  participant AD as Provider adapter
  participant UP as Upstream
  participant EV as Events / commit
  C->>G: POST /v1/... + key
  G->>G: auth, IP ban, rate limit, bounded body read
  G->>N: ProxyIngressContext (one requestId)
  N->>RB: canonical ProxyRequest
  RB->>PL: mapped model + required capabilities
  PL->>AT: ordered candidates (capability-filtered)
  AT->>AT: lease account + proxy, remaining deadline
  AT->>AD: adapter.call()
  AD->>UP: translated wire payload
  UP-->>AD: JSON or SSE
  AD-->>EV: canonical stream events
  EV-->>C: client-protocol frames (or one error envelope pre-commit)
  EV-->>EV: telemetry finish + console log
```

```text
main -> bootstrap -> api guard (auth, ban, rate, body) -> ingress context (requestId, client identity, surface)
     -> normalize (openai/anthropic) -> rebranding (API keys only) -> CLI mapping
     -> route plan (alias, combo, provider/model, capability filter) -> attempt (account + proxy lease, deadline)
     -> adapter.call -> transport (SSRF, AbortCoordinator, SSE) -> events (lifecycle, tool assembly, commit)
     -> surface encoder -> client ; telemetry + console log
```

### 3.1 Timeouts

`RequestLimits` is set once in `src/bootstrap/proxy-port.ts` and carried on every request:

| Limit | Value | Meaning |
|---|---|---|
| `connectTimeoutMs` | 30 s | Until upstream **response headers** arrive |
| `firstByteTimeoutMs` | 60 s | From headers to the first body byte |
| `idleTimeoutMs` | 60 s | Longest silence inside a stream |
| `totalTimeoutMs` | 10 min | Whole request; custom providers cap it further with `timeout_seconds` |

Consequence learned in production: an upstream that sends no headers until a **non-stream** answer is finished (StepFun) is cut at 30 s. Fix: `upstreamStream: true` on that provider so headers and tokens flow immediately.

### 3.2 Commit and retry

```mermaid
stateDiagram-v2
  [*] --> Planning
  Planning --> Attempt: candidate
  Attempt --> Attempt: retryable failure before commit (next account/candidate)
  Attempt --> Committed: first visible event sent to client
  Attempt --> Failed: non-retryable or budget exhausted
  Committed --> Completed: message_stop
  Committed --> Terminated: stream error (typed terminal, no JSON)
  Failed --> [*]: one error envelope
  Completed --> [*]
  Terminated --> [*]
```

## 4. Routing

| Step | Owner | Behaviour |
|---|---|---|
| Rebranding | `src/proxy/routing/rebranding.ts` | API-key traffic only. Enabled + unknown public id → 404 `model_not_found`. Known id → real `provider/model`. |
| CLI mapping | `src/proxy/routing/mapping.ts` / `account.ts` | Per-client model mapping with an allowlist of API keys. |
| Alias / combo | `src/proxy/routing/plan.ts` | Depth-limited, cycle-safe; combos `fallback` or `round-robin`. |
| Capability filter | `plan.ts` | Removes candidates lacking tools, hosted search, images, PDF, video or the needed surface. Diagnostic names what is missing. Reasoning never filters. |
| Reasoning projection | `withoutUnsupportedReasoning` in `src/proxy/request/attempt.ts` | Drops reasoning fields for listed catalog models without reasoning support. |
| Account order | `src/proxy/routing/account.ts` | Priority or round-robin, health, quota, model locks, cooldowns; conversation affinity keeps one conversation on one key (production). |
| Network | `src/proxy/transport/network.ts` | Direct, HTTP/SOCKS proxy, relay, or WireGuard SOCKS listener per tunnel. |

## 5. Translation

- Canonical model: ordered `ContentPart` (text, image, pdf, video, tool_use, tool_result, reasoning, …), `ToolChoice`, `ResponseFormatConstraint`.
- Payload builders: `buildChatPayload`, `buildResponsesPayload`, `buildMessagesPayload`, `buildGeminiPayload`. Each projects to the target's legal equivalent or throws `capability_unsupported` before dispatch.
- Same-surface requests may keep safe wire extensions (`preserveWireExtensions`), bounded in size.
- Streams are parsed to canonical events, checked by the lifecycle gate, and re-encoded for the client's surface. Non-stream answers are folded from the same events.
- Compatibility retry: when an upstream rejects an optional field (reasoning, cache hints, …), the field is removed and the request retried once.

## 6. Data authority

```mermaid
flowchart TB
  PG[(PostgreSQL\nconfig, credentials, routing,\nsecurity, quota, store)]
  TL[(SQLite / D1\nrequest_events, payloads,\nconsole_logs)]
  RD[(Redis optional\ncoordination, cache)]
  APP[Router process] --> PG
  APP --> TL
  APP -.fallback in-memory.-> RD
```

```text
PostgreSQL = durable config authority | SQLite/D1 = bounded telemetry | Redis = optional coordination (in-memory fallback)
```

## 7. Deployment topology (production)

```mermaid
flowchart LR
  U[Internet] --> CF[Cloudflare]
  CF -->|Origin cert TLS| CD[caddy:2 :443]
  CD -->|/bridge/* + secret header| BR[opencode-bridge\nsystemd, host]
  CD --> APP[app :12800\nomop-router image]
  APP --> PG[(postgres:16-alpine)]
  APP --> VOL[(appdata volume\ntelemetry.db, montana)]
  APP --> SW[omop-saweria\nsystemd on host :4100]
  APP --> UP[Upstream providers]
```

```text
Cloudflare -> Caddy (TLS origin cert) -> app:12800 -> postgres ; app -> upstreams ; Caddy /bridge/* -> opencode-bridge (host)
```

---

© 2026 **Oh My Omop** — Oh My Omop Router Gateway PRD. Licensed under [GPL-3.0](CREDITS-AND-LICENSE.md).
