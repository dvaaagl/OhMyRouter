# 06 — Deploy and Operations

Full runbook: `docs/DEPLOY.md` and `docs/OPERATIONS.md`. This file is the summary a builder needs, plus lessons from running it.

> **No secrets in this document.** Values such as passwords, API keys, `APP_SECRET`, webhook secrets, bridge header secrets, server IPs and admin IDs are shown only as `<placeholders>`. Keep the real values in the server's `.env` files (mode `600`) and a password manager — never in docs, chat or git.

## 1. Production layout

```mermaid
flowchart LR
  I[Internet] --> CF[Cloudflare proxy]
  CF -->|TLS, Origin Certificate| CADDY[caddy:2\n:80 :443]
  CADDY --> APP[app\nomop-router image :12800]
  CADDY -->|/bridge/* + secret header| BRIDGE[opencode-bridge\nsystemd]
  APP --> PG[(postgres:16-alpine\nvolume pgdata)]
  APP --> DATA[(volume appdata\ntelemetry.db)]
  APP --> PAY[saweria sidecar\nsystemd :4100]
```

```text
Cloudflare -> Caddy (origin cert) -> app:12800 -> postgres (internal only)
app -> appdata volume (telemetry) ; app -> payment sidecar ; Caddy /bridge/* -> opencode-bridge
```

| Path on server | Content |
|---|---|
| `/opt/omop/app/` | Source, `Dockerfile`, `docker-compose.prod.yml`, `Caddyfile`, `.env` (secret), `certs/` |
| `/opt/omop/backups/` | Database dumps, pre-deploy file backups |
| `/opt/opencode-bridge/` | OpenCode free-model bridge (systemd `opencode-bridge.service`) |
| `/opt/omop/saweria-sidecar/` | QRIS payment sidecar (systemd `omop-saweria.service`, env in `/etc/omop-saweria.env`) |

| Docker volume | Content |
|---|---|
| `omop_pgdata` | PostgreSQL data |
| `omop_appdata` | `telemetry.db` (+ WAL), `montana/upstream.json` |
| `omop_caddydata`, `omop_caddyconfig` | Caddy state |

## 2. Server preparation

1. Linux VPS with Docker Engine and the Compose plugin; swap if RAM < 2 GB.
2. Firewall: allow SSH first, then 80/443. PostgreSQL is never published.
3. SSH with keys; disable password login once a key works.
4. Cloudflare: DNS record proxied, SSL mode "Full (strict)", Origin Certificate saved as `certs/origin.pem` + `certs/origin-key.pem`.

## 3. Configuration (`.env`)

| Variable | Value |
|---|---|
| `NODE_ENV` | `production` |
| `HOST` / `PORT` | `0.0.0.0` / `12800` |
| `PUBLIC_ORIGIN` | `https://<domain>` |
| `TRUST_PROXY` | `true` (behind Caddy + Cloudflare) |
| `APP_SECRET` | `<random, ≥ 32 chars>` — never change after data exists; it decrypts every stored credential |
| `PROXY_API_KEY` | `<random>` |
| `DATABASE_URL` | `postgres://<user>:<password>@postgres:5432/<db>` |
| `POSTGRES_PASSWORD` | `<random>` (used by the postgres service) |
| `SQLITE_PATH` | `/app/data/telemetry.db` |
| `CONSOLE_ACCESS_KEY` | `<random, ≥ 16 chars>` (hidden admin login) |
| `TELEGRAM_BOT_TOKEN`, `TELEGRAM_BOT_USERNAME`, `TELEGRAM_ADMIN_IDS` | `<from BotFather>`, `<bot username>`, `<admin ids>` |
| `PAYMENT_GATEWAY_URL`, `PAYMENT_WEBHOOK_SECRET` | `<sidecar URL>`, `<random, ≥ 32 chars, same as sidecar>` |
| `CARTETHYIA_PROXY_HEALTH_INTERVAL_MS` | `300000` (0 disables) |

Set the console password with `CONSOLE_NEW_PASSWORD='<long random>' bun run console:password`; production refuses a guessable one.

## 4. Build and start

```sh
cd /opt/omop/app
docker compose -f docker-compose.prod.yml build app
docker compose -f docker-compose.prod.yml up -d
docker inspect -f '{{.State.Health.Status}}' omop-app-1     # expect: healthy
curl -s https://<domain>/health/ready                        # expect: {"status":"ready",...}
```

The image is multi-stage: Bun installs deps and builds the dashboard, `bun build --compile` produces `/app/bin/cartethyia`, Go builds `wireproxy`; the runtime stage runs as a non-root user with a health check on `/health/ready`. Migrations run at startup.

## 5. Safe update procedure

```mermaid
flowchart LR
  A[Compare server source\nwith local copy] --> B[Back up touched files\n+ tag current image]
  B --> C[Stage copy:\ntsc + bun test]
  C --> D[Apply to /opt/omop/app]
  D --> E[compose build app\n+ up -d app]
  E --> F[Health check]
  F --> G[Watch telemetry 15 min]
  G -->|bad| R[Roll back:\nprevious tag + restore files]
```

```text
diff source -> backup files + docker image tag before-<ts> -> staging tsc/tests -> apply -> build/up -> health -> watch telemetry -> (rollback if needed)
```

1. **Check which copy is newer.** The server copy may contain changes the local copy lacks. Compare file hashes before deploying from a laptop; deploying an older tree silently removes features.
2. `docker image tag omop-router:latest omop-router:before-<timestamp>` and copy the files you will change into `/opt/omop/backups/<timestamp>/`.
3. Copy the tree to a staging directory, apply the change, run `bunx tsc --noEmit` and `bun test --timeout 60000 ./src ./test`. Compare failures against the unpatched tree so pre-existing failures are not blamed on the change.
4. Apply, `docker compose -f docker-compose.prod.yml build app && docker compose -f docker-compose.prod.yml up -d app`.
5. Wait for `healthy`, then compare telemetry before/after for the same time window.
6. Rollback: retag `before-<timestamp>` as `latest`, restore the backed-up files, `up -d app`.

Restart only: `docker restart omop-app-1`. Host services: `systemctl restart opencode-bridge` / `omop-saweria`.

## 6. Monitoring

| Signal | Where | Healthy |
|---|---|---|
| Liveness / readiness | `/health`, `/health/ready`, container health | 200 / `ready` / `healthy` |
| Error mix | Dashboard request list; `request_events` grouped by `status, error_kind` | Mostly 200; 4xx only from customer mistakes |
| Per-request timeline | `console_logs` events `incoming → switch → failed/finished` | No repeated `switch` on the same account |
| Overhead | `/health/overhead`, `/metrics` | Stable p99 |
| Coordination | Startup log `coordination=local|redis`, console health `degraded` | Expected mode |
| Host services | `systemctl status opencode-bridge omop-saweria`, `journalctl -u <unit>` | `active` |

## 7. Backups

- Daily `pg_dump` of the PostgreSQL container into `/opt/omop/backups/`, rotated.
- Console backup export for configuration-only restores.
- Test a restore on a scratch database at least once per release cycle.
- Telemetry is not backed up; it is bounded and disposable.

## 8. Incident lessons (audit 2026-11-02)

| Symptom | Root cause | Fix / rule |
|---|---|---|
| ~1,900 × 400 `capability_unsupported` in 48 h, 0 ms duration | Agents (Hermes) send a reasoning hint on every turn; models without the reasoning flag were filtered out before routing | Reasoning is a soft capability; `withoutUnsupportedReasoning` drops it per model. Rejection messages now say what is missing. |
| StepFun `step-5-preview` 504 / 502 at ~55 s | Non-stream request: upstream sends headers only when done → router's 30 s connect timeout cut attempt 1, the retry resent the same prompt and got an upstream 504 | `compatibility_profile_json.upstreamStream = true` and `timeout_seconds = 300` for StepFun providers. Rule: slow non-stream upstreams must stream upstream. |
| 451 `censorship_blocked` from StepFun | Upstream content policy | Not a router bug; offer a fallback model. |
| 429 on OpenCode free models | Upstream rate limits behind the bridge; proxy rotation stayed on the same exit | Fix rotation in the bridge; add more exits or accounts. |
| 404 `model_not_found` | Client asked for a model outside the rebranding list | Expected; publish the public model list to customers. |
| Status 0 rows | Client closed the stream (cancel) | Not an error; exclude from success-rate math. |
| `internal_error` 502 with empty model | Unresolved (malformed client requests) | Must become a 400 `invalid_request`; investigate. |
| `upstreamStream` setting can disappear | The dashboard form does not know the field yet | Re-check `compatibility_profile_json` after editing a provider in the dashboard, or add the field to the form. |

General rules from the incident:

- Read the telemetry before changing code: group by `status, error_kind, provider`, then trace one request through `console_logs`.
- Confirm whether an error code came from the upstream (`error_provider_code` set) or from the router (status `null` → mapped).
- Never paste credentials into chats or tickets. If one leaks, rotate it immediately.

---

© 2026 **Oh My Omop** — Oh My Omop Router Gateway PRD. Licensed under [GPL-3.0](CREDITS-AND-LICENSE.md).
