# PRD — Oh My Omop Router Gateway (Cartethyia)

This folder documents how to build the router from an empty repository to a production deployment: what the product must do, how it is put together, and the order to build it in.

| File | Read it for |
|---|---|
| [01-product-requirements.md](01-product-requirements.md) | Goals, users, functional and non-functional requirements, success metrics, scope |
| [02-architecture.md](02-architecture.md) | Tech stack, module ownership, request path, routing and translation rules |
| [03-build-plan.md](03-build-plan.md) | The build from zero to done, phase by phase, with acceptance criteria |
| [04-data-model.md](04-data-model.md) | PostgreSQL configuration schema and SQLite/D1 telemetry schema |
| [05-api-contract.md](05-api-contract.md) | Public `/v1` surfaces, health endpoints, error envelope, console API |
| [06-deploy-and-operations.md](06-deploy-and-operations.md) | Docker/Caddy/Cloudflare deployment, operations, incident lessons |
| [omop-header-oc-bridge.md](omop-header-oc-bridge.md) | Complete opencode-bridge header reference: every hop, gate anchors, sessions, responses, env, troubleshooting (placeholders only) |
| [CREDITS-AND-LICENSE.md](CREDITS-AND-LICENSE.md) | Author, credits and license (GPL-3.0, © Oh My Omop) |

```mermaid
flowchart LR
  PRD[01 Requirements] --> ARCH[02 Architecture]
  ARCH --> PLAN[03 Build plan]
  PLAN --> DATA[04 Data model]
  PLAN --> API[05 API contract]
  PLAN --> OPS[06 Deploy & operations]
```

```text
Requirements -> Architecture -> Build plan -> { Data model, API contract, Deploy & operations }
```

## Sources and accuracy

- Written from the repository source (`src/`, `drizzle/pg/`, `dashboard/`, `docs/`, `AGENTS.md`) and from the live production deployment audit on 2026-11-02.
- The production copy at `/opt/omop/app` is ahead of the local repository (it carries conversation-affinity routing, route cooldowns, connection-timeout handling and the 2026-11-02 fixes). Where the two differ, this PRD describes the production behaviour and says so.
- Exact dependency versions live in `package.json`, `dashboard/package.json` and the lockfiles. This PRD names packages, not pinned versions, except where a version is part of a requirement.
- Deeper reference material stays in `docs/` (`ARCHITECTURE.md`, `API.md`, `OPERATIONS.md`, `PROVIDERS.md`, `DEPLOY.md`, `HARDENING.md`). This PRD links to them instead of copying them.

---

© 2026 **Oh My Omop** — Oh My Omop Router Gateway PRD. Licensed under [GPL-3.0](CREDITS-AND-LICENSE.md).
