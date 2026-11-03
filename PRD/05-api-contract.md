# 05 — API Contract

Full reference: `docs/API.md`. This file lists what a build must provide.

## 1. Public endpoints

| Method | Path | Auth | Purpose |
|---|---|---|---|
| `GET` | `/health` | none | Liveness, `x-cartethyia-version`, `no-store` |
| `GET` | `/health/ready` | none | 200 `{status:"ready", version}` when PostgreSQL and migrations are ready, else 503 `{status:"not_ready", reason}` |
| `GET` | `/health/overhead` | API key | Router overhead percentiles per phase |
| `GET` | `/metrics` | API key | Prometheus `cartethyia_overhead_*` |
| `POST` | `/v1/chat/completions` | API key | OpenAI Chat surface |
| `POST` | `/v1/responses` | API key | OpenAI Responses surface |
| `POST` | `/v1/responses/compact` | API key | Responses compaction |
| `POST` | `/v1/messages` | API key | Anthropic Messages surface |
| `GET` | `/v1/models` | API key | Models this key may use (public names when rebranding is on) |
| `GET` | `/v1/catalog`, `/v1/store` | none | Public catalog and store data for the website |
| `POST` | `/v1/payments/webhook` | shared secret | Payment gateway callback |
| `POST` | `/v1/*` | API key | Declared same-ecosystem passthrough only |

Authentication: `Authorization: Bearer <key>` or `x-api-key: <key>`.

## 2. Request handling contract

```mermaid
flowchart LR
  R[Request] --> A{Auth ok?}
  A -- no --> E401[401 envelope]
  A -- yes --> B{Body within limit and valid?}
  B -- no --> E400[400/413 envelope]
  B -- yes --> M{Model allowed and found?}
  M -- no --> E404[404 model_not_found]
  M -- yes --> C{Candidates after capability filter?}
  C -- none --> E400c[400 capability_unsupported\n'missing: ...']
  C -- some --> U[Upstream attempts]
  U -- success --> OK[200 JSON or SSE]
  U -- fail before commit --> EU[upstream status preserved\nor 502/503]
  U -- fail after commit --> ST[typed stream terminal]
```

```text
auth -> body -> model (rebrand/allowlist) -> capability filter -> attempts -> 200 | envelope (pre-commit) | stream terminal (post-commit)
```

## 3. Error envelope

Every JSON error before the stream starts:

```json
{ "error": { "type": "error", "code": "<code>", "message": "<safe message>", "request_id": "<id>" } }
```

Headers: `x-request-id` (same value), `cache-control: no-store`, security headers.

| Code | Typical HTTP | Cause |
|---|---|---|
| `authentication_failed` | 401 | Missing/invalid/revoked key |
| `invalid_request` | 400 / 413 | Malformed body, empty model, body too large |
| `model_not_found` | 404 | Unknown model, or not in the rebranding list for API-key traffic |
| `ambiguous_model` | 400 | Bare model name owned by several providers |
| `capability_unsupported` | 400 | No candidate supports tools / web search / images / PDF / video / surface; message names what is missing |
| `quota_exceeded`, `concurrency_exceeded` | 429 | Key or provider limits |
| `rate_limit_error` (`provider_rate_limited`) | 429 | Upstream rate limit after failover |
| `provider_unavailable` | upstream status (e.g. 500, 504) or 503 | Upstream failure; upstream status preserved |
| `network_unavailable` | 502 | Connect/first-byte timeout, proxy failure |
| `request_timeout` (`stream_timeout`) | 502 | Idle or total deadline |
| `request_cancelled` | — | Client closed the connection (telemetry status 0) |
| `internal_error` | 502 | Router bug — must be investigated |

Rules: `writeErrorResponse` is the only serializer; it keeps `failure.statusCode` and the upstream provider code. Codes are typed, never derived from substring matching of provider text.

## 4. Streaming

- SSE `text/event-stream`, framed per the client's protocol (OpenAI chunks with `[DONE]`; Anthropic event types).
- Stream bounds: line, event, buffer and total byte/event caps (`STREAM_BOUNDS`, `CARTETHYIA_MAX_STREAM_*`).
- Once the first visible event is sent, no retry; a failure ends the stream with a typed terminal event.
- Tool calls stream with stable ids; anonymous tool calls and fabricated empty results are forbidden.

## 5. Console API (authenticated)

Mounted under `/console/api/*`, composed in `src/console/api.ts`. Session cookie after password login; optional hidden login path via `CONSOLE_ACCESS_KEY`; per-IP rate limit and brute-force bans.

| Router (`src/console/routes/`) | Covers |
|---|---|
| `auth.ts` | Login, logout, password change, session |
| `providers.ts` | Built-in and custom providers, health check, model discovery |
| `accounts.ts` | Provider accounts, OAuth login sessions, quota refresh |
| `catalog.ts` | Models, aliases, combos, rebranding |
| `customers.ts`, `buyers.ts` | API keys, limits, share links, customer records |
| `provider-proxy.ts`, `wireguard.ts` | Proxies, provider/account proxy assignment, WireGuard pool |
| `system.ts` | Settings, backup/restore, observability (requests, usage, logs, overhead, top IPs) |
| `coolify.ts` | Server monitoring targets |
| `persona.ts`, `playground.ts` | Persona and test playground |

## 6. Identity rules

- Upstream requests carry reference-client identities (headers, user agents) per provider profile, never the router's own name or version.
- The router's version appears only on `/health*`, the dashboard and logs.

---

© 2026 **Oh My Omop** — Oh My Omop Router Gateway PRD. Licensed under [GPL-3.0](CREDITS-AND-LICENSE.md).
