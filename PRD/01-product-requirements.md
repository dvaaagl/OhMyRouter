# 01 — Product Requirements

## 1. Summary

Oh My Omop Router Gateway (code name **Cartethyia**) is a self-hosted AI proxy. Clients speak the API they already know (OpenAI Chat, OpenAI Responses, Anthropic Messages); the router authenticates them, picks an upstream model across many providers and accounts, translates the request to that upstream's protocol, and streams the answer back in the client's protocol. An authenticated dashboard lets the owner manage providers, keys, routing, customers and sales, and see every request.

```mermaid
flowchart LR
  subgraph Clients
    A[Coding agents\nHermes, Claude Code, Codex, OpenClaw]
    B[SDK users\nOpenAI / Anthropic SDK]
  end
  subgraph Router[Oh My Omop Router]
    G[Auth + limits] --> N[Normalize] --> P[Route plan] --> T[Translate + dispatch]
  end
  subgraph Upstreams
    U1[API-key providers]
    U2[OAuth providers]
    U3[Custom OpenAI/Anthropic-compatible]
  end
  A --> G
  B --> G
  T --> U1 & U2 & U3
  Owner[Owner / admin] --> D[Dashboard + Telegram bot]
  D --> Router
```

```text
Clients (agents, SDKs) --API key--> Router [auth -> normalize -> plan -> translate] --> Upstream providers
Owner --> Dashboard / Telegram bot --> Router configuration (PostgreSQL)
```

## 2. Problem

| Problem | Effect today | What the router must do |
|---|---|---|
| Every provider has its own protocol, auth and quirks | Clients must be rewritten per provider | One stable public API per protocol family, translated per upstream |
| Free and paid upstream accounts hit rate limits and quota | Agents fail mid-task | Pool many accounts and proxies, fail over before the answer starts |
| Reselling access needs keys, limits and billing | Manual key handling, no usage view | Issued API keys, per-key controls, store bot with QRIS payment |
| Upstream model names leak the real supplier | Customers see internal routing | Model rebranding: a public catalog that maps to real targets |
| No visibility when requests fail | Errors cannot be explained | Per-request telemetry, payload capture, console logs, health endpoints |

## 3. Users

| User | Needs |
|---|---|
| **Owner / admin** | Add providers and accounts, set routing, issue and revoke keys, watch usage and errors, deploy and update |
| **Customer (API key holder)** | A base URL and key that work with their existing client; stable model names; clear errors |
| **Buyer (Telegram)** | Pick a package, pay by QRIS, receive a key without waiting for a human |
| **Coding agent** (Hermes, Claude Code, Codex, OpenClaw, OpenAI/Anthropic SDKs) | Streaming, tool calls, reasoning, long contexts, correct protocol framing |

## 4. Goals and success metrics

| Goal | Metric | Target |
|---|---|---|
| Requests succeed | Share of requests ending 2xx, excluding client cancels and customer errors (4xx from bad input) | ≥ 98% per day |
| Router adds little latency | Router overhead p99 (`/health/overhead`) | < 50 ms non-stream, < 20 ms to first forwarded byte |
| Failures are explainable | Failed requests with a typed `error_kind` and `request_id` | 100% |
| No silent errors from the router itself | `capability_unsupported` and `internal_error` caused by router config | 0 after configuration review |
| Fast recovery | Time to roll back a bad deploy | < 5 minutes (tagged previous image) |

## 5. Functional requirements

### 5.1 Public API (FR-API)

| ID | Requirement |
|---|---|
| FR-API-1 | Accept `POST /v1/chat/completions` (OpenAI Chat), `POST /v1/responses` and `/v1/responses/compact` (OpenAI Responses), `POST /v1/messages` (Anthropic Messages). |
| FR-API-2 | Authenticate with `Authorization: Bearer <key>` or `x-api-key: <key>`. |
| FR-API-3 | Support streaming (SSE) and non-streaming for every surface. |
| FR-API-4 | Preserve tool calls (ordered, each with an id), tool results, images, PDFs, reasoning content and prompt-cache hints across translation. |
| FR-API-5 | `GET /v1/models` lists the models the calling key may use; with rebranding on, only the public names. |
| FR-API-6 | Every pre-commit error uses one JSON envelope `{ error: { type, code, message, request_id } }` plus an `x-request-id` header. After the stream has started, errors end the stream with a typed terminal event, never a second JSON body. |
| FR-API-7 | Passthrough (`/v1/*`) only for an explicit same-ecosystem declaration; it still passes auth, SSRF, header, lifecycle and kill-switch checks. |

### 5.2 Routing (FR-RT)

| ID | Requirement |
|---|---|
| FR-RT-1 | Resolve a requested model through rebranding → CLI mapping → alias → combo → `provider/model` or bare-model index. |
| FR-RT-2 | Filter candidates on capabilities the request needs (tools, hosted search, images, PDF, video, protocol surface) **before** leasing an account or proxy. A reasoning hint is optional and never rejects a request (owner decision 2026-11-02). |
| FR-RT-3 | Combos support `fallback` (ordered) and `round-robin` (with sticky limit). |
| FR-RT-4 | Account selection supports priority and round-robin, health, quota, model locks and cooldowns; one conversation stays on one account so prompt caches hit. |
| FR-RT-5 | Retry or fail over only before the first byte is committed to the client; never retry after semantic commit. |
| FR-RT-6 | One total deadline per request; each attempt gets the remaining budget, retries never extend it. |
| FR-RT-7 | Outbound traffic can go direct, through per-provider/per-account HTTP or SOCKS proxies, relays, or a WireGuard pool. |

### 5.3 Providers (FR-PV)

| ID | Requirement |
|---|---|
| FR-PV-1 | One definition per built-in provider: API-key providers (OpenAI, Anthropic, Gemini, OpenRouter, DeepSeek, CodeBuddy, OpenCode, …) and OAuth providers (Codex, Claude Code, Antigravity, GitHub Copilot, Cursor, Devin). |
| FR-PV-2 | Any number of database-defined custom providers (`openai-compatible` or `anthropic-compatible`) with base URL, headers, query params, compatibility profile and timeout. |
| FR-PV-3 | Model discovery from `/models` (and OAuth catalogs) with a static fallback when discovery fails. |
| FR-PV-4 | Provider quirks are typed data, not scattered `if (providerId)` branches. |
| FR-PV-5 | OAuth tokens refresh before expiry; quota is fetched in the background where the provider exposes it. |
| FR-PV-6 | A custom provider may declare `upstreamStream: true` so the router always streams from it and collapses the stream for non-stream clients (needed for StepFun). |

### 5.4 Dashboard / console (FR-CON)

| ID | Requirement |
|---|---|
| FR-CON-1 | Password login with sessions; optional hidden login URL (`CONSOLE_ACCESS_KEY`). |
| FR-CON-2 | Manage providers, accounts (API keys and OAuth logins), custom providers, models, aliases, combos, proxies, WireGuard tunnels. |
| FR-CON-3 | Issue, limit and revoke customer API keys; share links. |
| FR-CON-4 | Model rebranding: public model id → real `provider/model`, with advertised context, max output and vision flag. |
| FR-CON-5 | Live request list (time, key, model, mode, status, tokens, TTFT, overhead, duration), usage charts, console log, per-request payload view. |
| FR-CON-6 | Filter/sanitize rules, token-saver (compression), IP bans, customers, buyers, store packages, reseller notice, persona, playground. |
| FR-CON-7 | Backup and restore of configuration (not telemetry). |

### 5.5 Sales (FR-SALE)

| ID | Requirement |
|---|---|
| FR-SALE-1 | Telegram bot lists packages, creates orders and delivers keys. |
| FR-SALE-2 | QRIS payment through the Saweria gateway sidecar; webhook marks orders paid exactly once. Without the gateway, a static QRIS image and admin approval. |
| FR-SALE-3 | Admin commands in the bot: settings, QRIS image, maintenance mode, sales and usage summaries. |

## 6. Non-functional requirements

| ID | Category | Requirement |
|---|---|---|
| NFR-1 | Security | `APP_SECRET` (≥ 32 chars) is the only credential-encryption source; all stored credentials are encrypted. |
| NFR-2 | Security | SSRF guard on every outbound URL, including redirects; no private-network targets. |
| NFR-3 | Security | Production refuses a guessable console password; brute-force and rate-limit bans per IP; `TRUST_PROXY` gates client-IP headers. |
| NFR-4 | Identity | The local version appears only on health, dashboard and logs. Upstream requests use reference-client identities, never the project identity. |
| NFR-5 | Bounded memory | Body, stream line/event/buffer, telemetry queue and caches are all capped and configurable through `CARTETHYIA_*` env vars. |
| NFR-6 | Availability | Redis is optional; coordination and telemetry cache fall back to in-memory automatically and report `degraded`. |
| NFR-7 | Durability | PostgreSQL is the configuration authority; migrations are checksummed, contiguous and run under an advisory lock. |
| NFR-8 | Observability | Every request has one `request_id`, a telemetry row, and console log events (`incoming`, `switch`, `failed`, …). |
| NFR-9 | Maintainability | TypeScript strict, small single-purpose modules, no barrels that hide ownership, one implementation per concern. |
| NFR-10 | Portability | Runs as one compiled Bun binary in Docker; Windows, macOS and Linux supported for development. |

## 7. Out of scope

- Hosting or fine-tuning models.
- Storing conversation history server-side, or summarizing history destructively.
- A public multi-tenant SaaS signup; customers get keys from the owner or the bot.
- Using `ai-sdk`, `@ai-sdk/*` or `@anthropic-ai/*` SDKs inside the router.

## 8. Constraints and decisions

| Decision | Reason |
|---|---|
| Bun + Elysia + TypeScript strict | One runtime for server, tests and the compiled binary |
| PostgreSQL for config, SQLite/D1 for telemetry | Config needs transactions and durability; telemetry needs cheap high-volume writes and bounded retention |
| No vendor SDKs | Full control over wire format, identity headers and streaming |
| Reasoning is a soft capability | Agents send reasoning hints on every turn; rejecting them produced ~1,900 failed requests in 48 h (audit 2026-11-02) |
| Rebranding gate applies only to API-key traffic | Admin and internal calls must still reach real model ids |

---

© 2026 **Oh My Omop** — Oh My Omop Router Gateway PRD. Licensed under [GPL-3.0](CREDITS-AND-LICENSE.md).
