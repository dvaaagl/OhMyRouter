# OhMyRouter

<p align="center"><img src="image/banner.png" alt="OhMyRouter: self-hosted AI API router with a Telegram store" width="100%"></p>

<p align="center">
  <a href="https://github.com/dvaaagl/OhMyRouter/stargazers"><img alt="Stars" src="https://img.shields.io/github/stars/dvaaagl/OhMyRouter?style=flat-square&color=8f8aff"></a>
  <a href="https://github.com/dvaaagl/OhMyRouter/forks"><img alt="Forks" src="https://img.shields.io/github/forks/dvaaagl/OhMyRouter?style=flat-square&color=22d3ee"></a>
  <a href="https://github.com/dvaaagl/OhMyRouter/commits/main"><img alt="Last commit" src="https://img.shields.io/github/last-commit/dvaaagl/OhMyRouter?style=flat-square&color=34d399"></a>
  <img alt="Bun" src="https://img.shields.io/badge/runtime-Bun%201.4-f9f1e1?style=flat-square">
  <img alt="TypeScript" src="https://img.shields.io/badge/TypeScript-strict-3178c6?style=flat-square">
</p>

> A self-hosted AI API router with a built-in Telegram store. You sell API keys and your buyers point any OpenAI- or Anthropic-compatible tool at it.

OhMyRouter is one Bun + Elysia server. It answers the OpenAI Chat Completions, OpenAI Responses and Anthropic Messages APIs, routes each request to the provider accounts you configure, translates between protocols on the fly, and meters every key. Around that core it adds the things you need to run a small API business: a Telegram bot that sells packages and delivers keys, free trials, referrals, tickets, fair-use enforcement, maintenance mode and a web console to manage all of it.

---

## Contents

- [Features](#features)
- [How it fits together](#how-it-fits-together)
- [Quick start (local)](#quick-start-local)
- [Configuration](#configuration)
- [Using the API](#using-the-api)
- [Web console](#web-console)
- [Telegram bot](#telegram-bot)
- [Keys, limits and queueing](#keys-limits-and-queueing)
- [Maintenance mode](#maintenance-mode)
- [Production deployment](#production-deployment)
- [Backups and restore](#backups-and-restore)
- [Updating and rolling back](#updating-and-rolling-back)
- [Development](#development)
- [Project layout](#project-layout)
- [Troubleshooting](#troubleshooting)
- [Further documentation](#further-documentation)
- [Credits and license](#credits-and-license)

---

## Features

**Router**
- Three API surfaces on one server: `/v1/chat/completions`, `/v1/responses` and `/v1/messages`, plus `/v1/models`, embeddings, images and audio.
- Real-time translation between OpenAI and Anthropic formats, including streaming, tool calls, images and prompt caching.
- Many built-in providers, OAuth accounts and custom OpenAI-compatible endpoints. Combos and aliases route one model name across several upstreams with failover.
- Model rebranding: buyers see your model names and never the real provider.
- Per-request upstream proxies: SOCKS5, HTTP(S), a WireGuard pool and Vercel relays, with health checks that disable a failing proxy and alert admins.
- Bounded runtime: body, stream and timeout limits, circuit breakers and key cooldowns, and latency and overhead metrics (`/metrics`).

**Store**
- A Telegram bot in Indonesian: browse packages, pay by QRIS or a payment gateway, upload proof, receive the key, renew, see usage and open support tickets.
- Unlimited (time-based) and per-token packages, each with its own parallel limit, requests per minute and daily fair-use cap.
- Promo codes, free trial (one per Telegram account), referral bonus days, compensation and a buyer funnel.
- A join gate that requires buyers to join your channel or group first.
- Broadcasts, expiry reminders, a top-buyer list and revenue and profit reports per package.

**Safety**
- Fair-use and abuse detection with automatic suspension, token balances and IP limits per key.
- Anti-reseller notices, IP bans and rate limits on the console.
- A console that answers 404 to anyone without the secret access link.
- Keys and provider credentials stored encrypted (AES-256-GCM).
- Nightly encrypted database backups delivered to admins on Telegram.

**Console**
- A web console (React) for everything the bot does, kept in sync with it, plus providers, routing, quotas, logs and settings.
- Six color themes, each with light and dark modes; a glass effect, custom backgrounds and a sidebar icon.

---

## How it fits together

```
 Buyer's tool (Claude Code, Cline, curl, SDKs)
        │  Bearer omp-…                       Telegram users
        ▼                                            │
 ┌──────────────── OhMyRouter (Bun + Elysia) ───────────────┐
 │  /v1/*  ── auth ── admission queue ── router ── upstream │──► AI providers
 │  /console  web console (React, served by the same app)   │    (via optional proxies)
 │  Telegram bot (long polling) ── store service            │
 └──────────────┬──────────────────────────┬────────────────┘
                │                          │
          PostgreSQL 16              SQLite telemetry
   (keys, accounts, orders,      (request events, usage)
    settings, store data)
```

In production it sits behind Caddy and Cloudflare: Cloudflare terminates TLS for visitors, and Caddy uses a Cloudflare Origin Certificate to reach the app container.

---

## Quick start (local)

Requirements: [Bun](https://bun.sh) 1.4 or newer, PostgreSQL 16, and Docker if you want the bundled database.

```bash
git clone https://github.com/dvaaagl/OhMyRouter.git
cd OhMyRouter
bun install
bun install --cwd dashboard

cp .env.example .env          # then edit the values marked mandatory
bun run infra:up              # starts PostgreSQL (and Redis) in Docker, optional
bun run db:migrate            # creates the schema
bun run build:dashboard       # builds the web console
bun run dev                   # API and console on http://127.0.0.1:12800
```

Open `http://127.0.0.1:12800/console`, set the console password on first visit, then add a provider under **Providers** and create a key under **Overview**.

Test it:

```bash
curl http://127.0.0.1:12800/v1/chat/completions \
  -H "Authorization: Bearer <your key>" \
  -H "Content-Type: application/json" \
  -d '{"model":"<model id from /v1/models>","messages":[{"role":"user","content":"Hello"}]}'
```

Windows users can run `bun run setup:win`; Linux and macOS users can run `bun run setup:unix`. Both scripts check the toolchain and create `.env`.

---

## Configuration

All configuration lives in `.env`. **Secrets belong only in `.env` on the server (mode 600), never in the code or in chat.** `.env.example` lists every option with comments; the important ones are:

| Variable | Required | Purpose |
|---|---|---|
| `PORT` | yes | HTTP port, default `12800`. |
| `PUBLIC_ORIGIN` | yes | Public URL, for example `https://router.example.com`. Used for links and CORS. |
| `APP_SECRET` | yes | At least 32 characters. Signs sessions and **encrypts stored keys and credentials**: losing it makes existing data unreadable. |
| `PROXY_API_KEY` | yes | Internal key for the proxy port. |
| `DATABASE_URL` | yes | PostgreSQL connection string. |
| `NODE_ENV` | production | `production` refuses a guessable console password. |
| `CONSOLE_ACCESS_KEY` | recommended | Hides the console: every `/console` URL answers 404 until it is opened once with `?access=<key>`. See [docs/ADMIN-LOGIN.md](docs/ADMIN-LOGIN.md). |
| `TRUST_PROXY` | behind a proxy | `true` to read the client IP from forwarded headers (Caddy or Cloudflare). |
| `SQLITE_PATH` | no | Telemetry database, default `./data/telemetry.db`. |
| `REDIS_URL` | no | Optional shared coordination; in-memory without it. |
| `TELEGRAM_BOT_TOKEN` | for the store | Bot token from @BotFather. Without it the bot and store features stay off. |
| `TELEGRAM_BOT_USERNAME` | for the store | Bot username without `@`. |
| `TELEGRAM_ADMIN_IDS` | for the store | Comma-separated Telegram user ids with admin rights. More can be added in the bot. |
| `PAYMENT_GATEWAY_URL` | no | Payment gateway endpoint; manual QRIS review is used without it. |
| `PAYMENT_WEBHOOK_SECRET` | no | Shared secret that verifies payment webhooks. |
| `SAWERIA_USERNAME` | no | Your Saweria username. With `SAWERIA_STREAM_KEY`, buyers pay on saweria.co/<username> and keys are sent automatically. |
| `SAWERIA_STREAM_KEY` | no | Saweria stream key; verifies the official Saweria webhook at `POST /v1/payments/saweria`. |
| `BACKUP_PASSPHRASE` | for backups | Encrypts the nightly Telegram backup. |
| `CARTETHYIA_CONNECT_TIMEOUT_MS` | no | How long one upstream attempt may stall before failover (2–60 s, default 10 s). |
| `CARTETHYIA_FIRST_BYTE_TIMEOUT_MS` | no | Wait for the first byte of an answer (5–300 s, default 30 s). |
| `CARTETHYIA_PROXY_HEALTH_INTERVAL_MS` | no | Proxy health check interval, default 5 minutes; `0` disables it. |

Generate strong values with `openssl rand -hex 32`. Change the console password with:

```bash
CONSOLE_NEW_PASSWORD='<long random>' bun run console:password
```

---

## Using the API

The base URL is your `PUBLIC_ORIGIN` followed by `/v1`. Authenticate with `Authorization: Bearer <key>` (OpenAI style) or `x-api-key: <key>` (Anthropic style). Call `GET /v1/models` to see the models a key may use.

**OpenAI SDK (Python)**

```python
from openai import OpenAI

client = OpenAI(base_url="https://router.example.com/v1", api_key="omp-...")
reply = client.chat.completions.create(
    model="<model id>",
    messages=[{"role": "user", "content": "Explain recursion in one sentence."}],
)
print(reply.choices[0].message.content)
```

**Anthropic Messages API**

```bash
curl https://router.example.com/v1/messages \
  -H "x-api-key: omp-..." -H "anthropic-version: 2023-06-01" -H "content-type: application/json" \
  -d '{"model":"<model id>","max_tokens":512,"messages":[{"role":"user","content":"Hi"}]}'
```

**Claude Code**

```bash
export ANTHROPIC_BASE_URL="https://router.example.com"   # no /v1 here
export ANTHROPIC_AUTH_TOKEN="omp-..."
export ANTHROPIC_MODEL="<model id>"
claude
```

**Cline, OpenCode, Cursor and other OpenAI-compatible tools**: choose "OpenAI Compatible", set the base URL to `https://router.example.com/v1`, paste the key and pick a model id.

Streaming (`"stream": true`), tool calling, images and conversation history work as they do with the original APIs. The full buyer guide, in Indonesian and with examples for curl, PowerShell, Python, Node.js and coding tools, is in [docs/PANDUAN-API.md](docs/PANDUAN-API.md). The full protocol reference is in [docs/API.md](docs/API.md).

### Errors

| Status | Meaning | What to do |
|---|---|---|
| `401` | Missing or wrong key | Check the key and the header. |
| `403` | Key expired, suspended or not allowed this model | Renew, or contact support. |
| `404` | Unknown model | Use an id from `/v1/models`. |
| `413` | Request too large | Shorten the input. |
| `429` | Waited 60 s and the key is still over its parallel or per-minute limit, or its token balance is used up | Slow down, or buy a larger package. |
| `503` | Maintenance mode, or no upstream available | Wait for the announcement in the bot. |

Every error has the same JSON shape: `{"error":{"type","code","message","request_id"}}`.

---

## Web console

Open `/console`; with `CONSOLE_ACCESS_KEY` set, use the access link from [docs/ADMIN-LOGIN.md](docs/ADMIN-LOGIN.md) first. The menu groups:

| Group | Pages |
|---|---|
| **Main** | Overview (endpoint, system health, API keys), Usage, Key Usage, Providers |
| **Store** | Orders & Promos, Support, Customers, Packages, Growth (trial, referrals, compensation, funnel), Profit, Maintenance |
| **Control** | Abuse & Tokens, Anti-Reseller, Model Rebranding, Model Prompts, Media, Buyers, Combos, Quota Management, Routing Health, Account Health, Proxy & Requests |
| **Tools** | Customization, Filter Sanitize, Token Saver, CLI Tools, Persona Playground, AI Playground, Coolify |
| **System** | Console Log, Settings (security, backup, runtime toggles) |

Store pages call the same service layer as the bot, so an order approved on the web delivers the key in Telegram exactly as if it had been approved in the bot.

**Themes.** Click the palette button in the header, or open **Customization → Theme**. The six themes are Indigo Glass, Aurora, Sunset, Deep Ocean, Neon Night and Graphite. Each follows the light/dark switch. The choice is stored in the browser.

---

## Telegram bot

Set `TELEGRAM_BOT_TOKEN`, `TELEGRAM_BOT_USERNAME` and `TELEGRAM_ADMIN_IDS`, then restart. The bot uses long polling, so it needs no public webhook.

**Buyers** (`/start`):
- **Beli paket**: pick a package, apply a promo, pay, upload proof and receive the key.
- **Key saya**: show, copy, renew or delete keys, and check expiry and usage.
- **Free trial**: one trial key per Telegram account (5 hours by default).
- **Undang teman**: a personal referral link. The inviter gets bonus days (3 by default) when the friend makes a first purchase.
- **Status**: live model status and latency. **Bantuan**: tickets and usage guides.

**Admins** (`/admin`, only for listed ids):
- **Toko**: packages, promos, free trial and referral settings.
- **Pelanggan**: buyer search, keys about to expire, broadcasts, compensation, top buyers and tickets.
- **Keuangan**: revenue reports, profit per package and the buyer funnel.
- **Sistem**: traffic, provider health, top models, abuse and tokens, and **Maintenance**.
- **Pengaturan**: payment details, join gate, admin list and texts.

Orders that need manual review arrive as messages with Approve and Reject buttons.

---

## Keys, limits and queueing

Each key has a parallel-request limit, requests per minute, an optional token balance, a daily fair-use cap, a maximum number of client IPs and an expiry date. Shop keys take these from their package.

**Requests over the parallel or per-minute limit wait instead of failing.** They join a first-in-first-out queue per key and go to the model as soon as a slot frees up. A request is answered `429` only if it is still waiting after 60 seconds, which is safely under Cloudflare's 100-second limit for a response to start. Waiting never counts as abuse. A client that disconnects leaves the queue at once.

Keys created in the console (not sold through the bot) are admin keys. An unlimited admin key is created with id `admin-unlimited`.

---

## Maintenance mode

Turn it on in the web console (**Store → Maintenance**) or in the bot (**Sistem → 🛠 Maintenance**). Both ask for confirmation.

- Every customer key is answered `503` with a maintenance message, while the admin keys you tick keep working.
- Every bot user receives an announcement, optionally with your note, and admins get a delivery report.
- Turning it off sends a "Maintenance selesai" message. Pressing the switch twice sends nothing new.
- Key expiry keeps running during maintenance. Use **Growth → Compensation** to give days back after a long one.

---

## Production deployment

The reference setup is one VPS with Docker Compose: `app` + `postgres:16-alpine` + `caddy`, behind Cloudflare.

1. **DNS.** Create proxied A records for your router domain in Cloudflare. If an agent or script manages DNS, give it an API token limited to **Zone → DNS → Edit for this one zone**, never the Global API Key.
2. **TLS.** Create a Cloudflare Origin Certificate, save it on the server as `certs/origin.pem` and `certs/origin-key.pem`, and set SSL mode to **Full (strict)**.
3. **Server layout.**
   ```
   /opt/omop/app        git checkout of this repository
   /opt/omop/deploy     compose.yml, .env (600), Caddyfile, certs/
   /opt/omop/backups    nightly dumps
   ```
4. **Secrets.** Write `/opt/omop/deploy/.env` with the values from [Configuration](#configuration). Set `NODE_ENV=production`, `TRUST_PROXY=true`, `CONSOLE_ACCESS_KEY` and `BACKUP_PASSPHRASE`, then run `chmod 600 .env`.
5. **Start.**
   ```bash
   cd /opt/omop/deploy
   docker compose build app
   docker compose up -d
   docker compose ps                      # app should become "healthy"
   curl -fsS https://router.example.com/health/ready
   ```
   Migrations run automatically at startup.
6. **Firewall.** Allow only SSH, 80 and 443. PostgreSQL stays inside the compose network.

[docs/DEPLOY.md](docs/DEPLOY.md) has the full step-by-step guide, including a sample `compose.yml` and `Caddyfile` and migrating an existing database.

---

## Backups and restore

`deploy/vps/backup.sh` runs nightly from cron. It dumps PostgreSQL, keeps 14 days locally and sends an AES-256-encrypted copy to every admin on Telegram. Failures are reported to the same chats.

```bash
install -m 700 /opt/omop/app/deploy/vps/backup.sh  /opt/omop/backup.sh
install -m 700 /opt/omop/app/deploy/vps/restore.sh /opt/omop/restore.sh
grep -q '^BACKUP_PASSPHRASE=' /opt/omop/deploy/.env || echo "BACKUP_PASSPHRASE=$(openssl rand -hex 32)" >> /opt/omop/deploy/.env
( crontab -l; echo '30 3 * * * /opt/omop/backup.sh' ) | crontab -

/opt/omop/backup.sh --local                                    # dump without Telegram, e.g. before a deploy
/opt/omop/restore.sh omop_restored omop-2026-12-16.dump.enc    # restore into a new database
```

**Keep `BACKUP_PASSPHRASE` and `APP_SECRET` outside the server**, for example in a password manager. You need both to read a backup. Details: [deploy/vps/README.md](deploy/vps/README.md).

---

## Updating and rolling back

```bash
/opt/omop/backup.sh --local
docker tag ohmyomop-router:latest ohmyomop-router:previous
cd /opt/omop/app && git fetch origin main && git checkout -B main origin/main
cd /opt/omop/deploy && docker compose build app && docker compose up -d app
docker compose ps        # wait for "healthy"
```

To roll back, run `docker tag ohmyomop-router:previous ohmyomop-router:latest && docker compose up -d app`. Migrations so far only add tables and columns, so the previous image keeps working with the newer database.

---

## Development

```bash
bun run dev                  # server with reload
bun run dev:dashboard        # console with Vite hot reload
bunx tsc --noEmit            # type check (run in the root and in dashboard/)
bun test ./src               # unit tests
bun test ./test              # contract tests (needs DATABASE_URL to a test database)
cd dashboard && bunx vitest run
```

Conventions: TypeScript strict mode and no SDK dependencies for providers. Bot texts are in Indonesian; the console, code and docs are in English. Every change ships with tests. The bot and the console share one service layer (`src/telegram/*-service.ts`) and must stay in sync.

---

## Project layout

```
src/
  api/            HTTP surfaces, auth guard, error envelope
  proxy/          request execution, routing, streaming, protocol translation
  providers/      provider registry, OAuth providers, API-key providers, model catalogs
  runtime/        admission queue, limits, maintenance gate, metrics
  compression/    response compression and token saver
  persona/        persona playground
  persistence/    PostgreSQL repositories, migrations, encryption, backup
  telegram/       bot, store, growth, maintenance, admin panels
  console/        console API routes and services
  bootstrap/      wiring and startup
dashboard/        React web console (Vite)
drizzle/pg/       PostgreSQL migrations (run automatically at startup)
deploy/vps/       backup and restore scripts
docs/             detailed documentation
relay/            Vercel relay function
vendor/wireproxy  WireGuard-to-SOCKS sidecar
test/             contract and integration tests
```

---

## Troubleshooting

| Symptom | Cause and fix |
|---|---|
| `/console` answers 404 | `CONSOLE_ACCESS_KEY` is set. Open `/console/login?access=<key>` once. |
| Many `429` with 0 ms latency | Older versions refused requests over the parallel limit at once. Update; they now queue. |
| `503` for every buyer | Maintenance mode is on. Turn it off in the console or the bot. |
| Bot silent | Check `TELEGRAM_BOT_TOKEN` and the logs (`docker compose logs app | grep telegram`). Only one process may poll a bot token. |
| `502`/`503` from a model | The upstream account failed. Check **Account Health** and **Routing Health**. |
| Stored keys unreadable after a move | `APP_SECRET` differs from the one that encrypted them. Restore the original value. |
| Console still shows an old look after an update | Hard refresh with Ctrl + Shift + R. |

---

## Further documentation

| File | Contents |
|---|---|
| [docs/PANDUAN-API.md](docs/PANDUAN-API.md) | Buyer guide (Indonesian): base URL, keys, examples, coding tools |
| [docs/API.md](docs/API.md) | API surfaces, limits, streaming and error contract |
| [docs/DEPLOY.md](docs/DEPLOY.md) | Full production deployment |
| [docs/ADMIN-LOGIN.md](docs/ADMIN-LOGIN.md) | Hidden console login |
| [docs/OPERATIONS.md](docs/OPERATIONS.md) | Day-to-day operations |
| [docs/HARDENING.md](docs/HARDENING.md) | Security hardening |
| [docs/PROVIDERS.md](docs/PROVIDERS.md) | Providers and accounts |
| [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md) | Internal architecture |
| [deploy/vps/README.md](deploy/vps/README.md) | Backups and restore |
| [CHANGELOG.md](CHANGELOG.md) | Release history |

---

## Credits and license

OhMyRouter is built on **Cartethyia**, a self-hosted Bun + Elysia AI proxy. Cartethyia is licensed under the GNU General Public License v3.0, the terms in [LICENSE](LICENSE), and this project is distributed under the same license.

Bundled third-party components keep their own licenses:
- [`vendor/wireproxy`](vendor/wireproxy) is ISC-licensed (see its `LICENSE`).
- WireGuard support builds on wireguard-go, gVisor netstack and amneziawg-go.
