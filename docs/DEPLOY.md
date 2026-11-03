# Production Deployment — Oh My Omop Router Gateway

Target:

| Item | Value |
|---|---|
| VPS public IP | `43.156.77.42` |
| Domain | `https://omop.ai.id` (DNS on **Cloudflare**, proxied) |
| App port (internal only) | `12800` |
| Stack | Docker Compose: `app` (Bun binary) + `postgres:16` + `caddy:2` (TLS reverse proxy) |

This document is written for an operator or a coding agent. Follow the steps in order. Every value in `<angle brackets>` is a secret or a choice the owner must supply; never invent one and never commit one.

---

## 0. Rules for the deploying agent

1. **Do not use the repository's `docker-compose.yml` in production.** It publishes Postgres (`5432`) and the app (`12800`) on every interface with a default database password, and it does not pass the Telegram, console-gate, or tuning variables into the container. Use the `docker-compose.prod.yml` in [section 5](#5-create-the-production-files).
2. **Keep `APP_SECRET` identical to the source installation** when migrating data ([Path A](#path-a-recommended--migrate-existing-data)). It is the only key that decrypts stored provider keys, proxy passwords, and the relay secret. A different value makes every provider key unreadable and every Vercel/Cloudflare relay reject traffic (`Invalid relay secret`).
3. **Only one server may run the Telegram bot for a given token.** Two instances polling the same token fight (`409 Conflict`). Stop the old local server once production is live ([section 9](#9-switch-traffic-and-stop-the-old-server)).
4. **Never expose Postgres or port 12800 to the internet.** Only Caddy publishes ports `80` and `443`.
5. **Do not print or log secrets** (`APP_SECRET`, `PROXY_API_KEY`, bot token, database password, `CONSOLE_ACCESS_KEY`, provider keys).
6. The production image runs with `NODE_ENV=production`. Startup **refuses** a commonly guessed console password (for example `admin123`) and exits with code 1. Set a strong password **before** dumping the database ([A1](#a1-on-the-source-pc-set-a-strong-console-password)).
7. If a step fails, stop and report the exact error. Do not work around a security check.

---

## 1. Prerequisites

### VPS

- Linux x86_64. Ubuntu 22.04/24.04 LTS or Debian 12 is assumed; confirm with `cat /etc/os-release`.
- **At least 2 GB RAM.** The image build compiles the dashboard and a Bun binary. Check with `free -h`; on 1 GB add swap first ([1.1](#11-swap-only-if-ram--2-gb)).
- At least 10 GB free disk (`df -h`).
- SSH access as root or a sudo user (referred to as `<ssh-user>`).
- Outbound internet (Docker Hub, Go module proxy, provider APIs).

### Owner actions (need dashboard access the agent may not have)

| Action | Where |
|---|---|
| Point `omop.ai.id` A record to `43.156.77.42`, **Proxied** (orange cloud) | Cloudflare → DNS |
| Create an Origin Certificate for `omop.ai.id` and `*.omop.ai.id` | Cloudflare → SSL/TLS → Origin Server |
| Set SSL/TLS mode to **Full (strict)** | Cloudflare → SSL/TLS → Overview |
| Open inbound `80`, `443` (ideally only from Cloudflare IP ranges) and `22` (ideally only from the owner's IP) | VPS provider firewall / security group |
| Rotate leaked secrets: Telegram bot token (@BotFather), Vercel token, any provider key ever shared in plain text | Each provider's dashboard |

`omop.ai.id` already answers through Cloudflare today. Confirm in Cloudflare that its origin record points to `43.156.77.42` before going live.

### 1.1 Swap (only if RAM < 2 GB)

```sh
sudo fallocate -l 2G /swapfile && sudo chmod 600 /swapfile
sudo mkswap /swapfile && sudo swapon /swapfile
echo '/swapfile none swap sw 0 0' | sudo tee -a /etc/fstab
```

---

## 2. Prepare the VPS

```sh
ssh <ssh-user>@43.156.77.42

sudo apt-get update && sudo apt-get -y upgrade
sudo apt-get install -y ca-certificates curl ufw

# Docker Engine + Compose plugin (official convenience script)
curl -fsSL https://get.docker.com | sudo sh
sudo systemctl enable --now docker
docker --version && docker compose version

# Host firewall (SSH first so the session is not cut)
sudo ufw allow 22/tcp
sudo ufw allow 80/tcp
sudo ufw allow 443/tcp
sudo ufw --force enable

sudo mkdir -p /opt/omop/app /opt/omop/backups /opt/omop/app/certs
sudo chown -R "$USER":"$USER" /opt/omop
```

> **Docker bypasses ufw for published ports.** Ports published by containers (here `80`/`443` from Caddy) are reachable regardless of ufw rules. To allow `80`/`443` only from Cloudflare, use the VPS provider's security group (recommended) rather than ufw. Postgres and the app are not published, so they stay private.

---

## 3. Choose a data path

| Path | When | Result |
|---|---|---|
| **A — Migrate (recommended)** | Keep everything already configured locally: provider keys (e.g. 22 CodeBuddy CN keys), 100 relays, Apply Proxy settings, model rebranding, customers, API keys, Telegram store data | Production starts exactly as the local console looks now |
| **B — Fresh install** | Start empty | Everything must be added again in the console |

Usage history and request logs (SQLite telemetry) are not migrated on either path; they start fresh by design.

### Path A (recommended) — migrate existing data

Steps A1–A3 run **on the source PC** (the Windows machine running the local server at `http://127.0.0.1:12800`), in Git Bash, from the project root. The source database is PostgreSQL **16.x**, database `cartethyia`; production uses `postgres:16`, so a dump restores directly.

#### A1. On the source PC: set a strong console password

```sh
CONSOLE_NEW_PASSWORD='<new long random console password, 12+ chars>' bun run console:password
```

This signs out all console sessions. Without it, production refuses to start.

#### A2. On the source PC: dump the database

Use a PostgreSQL **16** `pg_dump`. Either a local client:

```sh
# DATABASE_URL is the value from the local .env
pg_dump --format=custom --no-owner --no-acl --dbname="<local DATABASE_URL>" --file=omop.dump
```

or Docker Desktop, if no client is installed (replace the host part of the URL with `host.docker.internal`):

```sh
docker run --rm -v "$PWD:/out" postgres:16-alpine \
  pg_dump --format=custom --no-owner --no-acl \
  --dbname="postgres://<user>:<password>@host.docker.internal:<port>/cartethyia" \
  --file=/out/omop.dump
```

After the dump, **do not change anything in the local console** (new keys, orders, settings) — those changes would not reach production.

#### A3. On the source PC: read the values production must reuse

From the local `.env`, copy these for the production `.env` (transfer them privately, never through chat or a ticket):

- `APP_SECRET` — **must be reused exactly**.
- `PROXY_API_KEY` — reuse or replace (replacing only affects clients that use it).
- `TELEGRAM_BOT_USERNAME`, `TELEGRAM_ADMIN_IDS` (`router_omop_bot`, `1876061650`).
- `TELEGRAM_BOT_TOKEN` — use the **newly rotated** token, not the old one.

Do **not** copy `DATABASE_URL`, `SQLITE_PATH`, `WIREPROXY_BIN`, `WIREGUARD_CONFIG_DIR`, or `WIREGUARD_START_PORT`; those hold local Windows paths.

### Path B — fresh install

Skip A1–A3. Generate a new `APP_SECRET` in [section 5](#5-create-the-production-files). After first start, open the console with the access link and create the first admin password on the setup page.

---

## 4. Upload the application

On the **source PC**, from the project root (Git Bash):

```sh
tar --exclude=./node_modules --exclude=./dashboard/node_modules --exclude=./dashboard/dist \
    --exclude=./data --exclude=./bin --exclude=./.env \
    -czf omop-app.tgz .
scp omop-app.tgz <ssh-user>@43.156.77.42:/opt/omop/
scp omop.dump    <ssh-user>@43.156.77.42:/opt/omop/   # Path A only
```

On the **VPS**:

```sh
cd /opt/omop/app && tar -xzf /opt/omop/omop-app.tgz
ls Dockerfile package.json dashboard drizzle/pg src >/dev/null && echo "source OK"
```

The `.env` file is intentionally not uploaded; production gets its own in the next step.

---

## 5. Create the production files

All files live in `/opt/omop/app`.

### 5.1 `.env` (production)

Generate fresh random values on the VPS where needed:

```sh
rand() { openssl rand -hex "$1"; }
echo "POSTGRES_PASSWORD=$(rand 24)"
echo "CONSOLE_ACCESS_KEY=$(rand 24)"
echo "APP_SECRET=$(rand 32)"        # Path B only. Path A reuses the source value.
echo "PROXY_API_KEY=$(rand 24)"     # only if not reusing the source value
```

Create `/opt/omop/app/.env`:

```env
# ── Server ───────────────────────────────────────────
NODE_ENV=production
HOST=0.0.0.0
PORT=12800
PUBLIC_ORIGIN=https://omop.ai.id
# Behind Caddy + Cloudflare: read the client IP from forwarded headers.
TRUST_PROXY=true
DISABLE_LANDING_PAGE=false

# ── Secrets ──────────────────────────────────────────
# Path A: the exact value from the source .env. Path B: newly generated.
APP_SECRET=<64 hex chars>
PROXY_API_KEY=<long random key>

# ── Database (service name "postgres" inside the compose network) ──
POSTGRES_PASSWORD=<generated>
DATABASE_URL=postgres://omop:<same POSTGRES_PASSWORD>@postgres:5432/omop

# ── Telemetry (persisted in the appdata volume) ──────
SQLITE_PATH=/app/data/telemetry.db

# ── Hidden admin login (docs/ADMIN-LOGIN.md) ─────────
CONSOLE_ACCESS_KEY=<generated, 16+ chars>

# ── Telegram bot ─────────────────────────────────────
TELEGRAM_BOT_TOKEN=<rotated token from @BotFather>
TELEGRAM_BOT_USERNAME=router_omop_bot
TELEGRAM_ADMIN_IDS=1876061650

# ── Proxy health monitor (default 5 min; 0 disables) ─
CARTETHYIA_PROXY_HEALTH_INTERVAL_MS=300000
```

```sh
chmod 600 /opt/omop/app/.env
```

`POSTGRES_PASSWORD` inside `DATABASE_URL` must be URL-safe; hex values from `openssl rand -hex` are.

### 5.2 Cloudflare Origin Certificate

The owner creates it in Cloudflare → SSL/TLS → Origin Server → **Create Certificate** (RSA, hostnames `omop.ai.id` and `*.omop.ai.id`, 15 years) and provides both PEM blocks. Save them on the VPS:

```sh
nano /opt/omop/app/certs/origin.pem       # paste the certificate
nano /opt/omop/app/certs/origin-key.pem   # paste the private key
chmod 600 /opt/omop/app/certs/*.pem
```

Then set Cloudflare SSL/TLS mode to **Full (strict)**.

> Alternative without an Origin Certificate: temporarily set the DNS record to **DNS only** (grey cloud), remove the `tls` line from the Caddyfile so Caddy obtains a Let's Encrypt certificate, then switch back to Proxied. Renewals can fail later if Cloudflare forces HTTPS on `/.well-known/acme-challenge/`, so the Origin Certificate is preferred.

### 5.3 `Caddyfile`

```caddyfile
omop.ai.id {
	tls /certs/origin.pem /certs/origin-key.pem

	reverse_proxy app:12800 {
		# Cloudflare puts the visitor's IP in CF-Connecting-IP. The app reads the first
		# X-Forwarded-For entry when TRUST_PROXY=true, so pass the real client IP there.
		# Per-key IP limits, IP bans, and rate limits depend on this.
		header_up X-Forwarded-For {http.request.header.CF-Connecting-IP}
		header_up X-Real-IP {http.request.header.CF-Connecting-IP}
	}
}

# Only if a www record exists in Cloudflare:
# www.omop.ai.id {
# 	tls /certs/origin.pem /certs/origin-key.pem
# 	redir https://omop.ai.id{uri} permanent
# }
```

Caddy flushes `text/event-stream` responses immediately, so streaming works without extra settings. Because `CF-Connecting-IP` is trusted, allow `80`/`443` only from Cloudflare in the provider firewall; otherwise a client that reaches the origin directly could fake its IP.

### 5.4 `docker-compose.prod.yml`

```yaml
name: omop

x-logging: &logging
  driver: json-file
  options:
    max-size: "20m"
    max-file: "5"

services:
  app:
    build:
      context: .
      dockerfile: Dockerfile
    image: omop-router:latest
    restart: unless-stopped
    mem_limit: 1g        # keeps one runaway process from starving Postgres on a 2 GB host
    init: true
    env_file: .env
    volumes:
      - appdata:/app/data
    expose:
      - "12800"
    depends_on:
      postgres:
        condition: service_healthy
    healthcheck:
      test: ["CMD-SHELL", "wget -qO- http://127.0.0.1:12800/health/ready >/dev/null || exit 1"]
      interval: 30s
      timeout: 5s
      start_period: 30s
      retries: 3
    logging: *logging

  postgres:
    image: postgres:16-alpine
    restart: unless-stopped
    environment:
      POSTGRES_USER: omop
      POSTGRES_PASSWORD: ${POSTGRES_PASSWORD:?set POSTGRES_PASSWORD in .env}
      POSTGRES_DB: omop
    volumes:
      - pgdata:/var/lib/postgresql/data
    healthcheck:
      test: ["CMD-SHELL", "pg_isready -U omop -d omop"]
      interval: 5s
      timeout: 5s
      retries: 10
      start_period: 10s
    logging: *logging
    # No "ports:" on purpose — the database is reachable only inside this network.

  caddy:
    image: caddy:2
    restart: unless-stopped
    ports:
      - "80:80"
      - "443:443"
    volumes:
      - ./Caddyfile:/etc/caddy/Caddyfile:ro
      - ./certs:/certs:ro
      - caddydata:/data
      - caddyconfig:/config
    depends_on:
      - app
    logging: *logging

volumes:
  pgdata:
  appdata:
  caddydata:
  caddyconfig:
```

Compose reads `.env` in this directory both for `env_file` and for `${POSTGRES_PASSWORD}`.

---

## 6. Build

```sh
cd /opt/omop/app
docker compose -f docker-compose.prod.yml build app
```

The build installs dependencies, builds the dashboard, compiles the Bun binary, and builds `wireproxy`. Expect several minutes. An out-of-memory kill means swap is needed ([1.1](#11-swap-only-if-ram--2-gb)).

Each build leaves cache behind (5.4 GB had piled up on production by 2026-11-04). Clear it now and then with `docker builder prune -f`; it does not touch running containers, images, or volumes.

---

## 7. Database

Start only Postgres first:

```sh
docker compose -f docker-compose.prod.yml up -d postgres
docker compose -f docker-compose.prod.yml ps postgres    # wait for "healthy"
```

**Path A — restore the dump into the empty database, before the app ever starts:**

```sh
docker compose -f docker-compose.prod.yml cp /opt/omop/omop.dump postgres:/tmp/omop.dump
docker compose -f docker-compose.prod.yml exec -T postgres \
  pg_restore -U omop -d omop --no-owner --role=omop --exit-on-error /tmp/omop.dump
docker compose -f docker-compose.prod.yml exec -T postgres \
  psql -U omop -d omop -c "select count(*) as provider_keys from provider_accounts;" \
                       -c "select count(*) as proxies from proxies;"
docker compose -f docker-compose.prod.yml exec -T postgres rm /tmp/omop.dump
```

The counts must match the local console (for example 22 `cbcn` keys among the provider keys, 100 proxies).

**Path B:** nothing to do. The app creates the schema on first start.

The app runs pending migrations automatically at startup (advisory-locked, checksum-verified), so a restored database from an older version is upgraded in place.

---

## 8. Start and verify

```sh
docker compose -f docker-compose.prod.yml up -d
docker compose -f docker-compose.prod.yml ps
docker compose -f docker-compose.prod.yml logs --tail=50 app
```

Expected log lines:

- A line starting with `[cartethyia] listening on` and ending with `coordination=local`
- `[telegram] bot started @router_omop_bot ...`
- **No** `startup failed`. If the app restarts in a loop, read [Troubleshooting](#11-troubleshooting).

### Verification checklist

Run from the VPS unless noted. All must pass.

| # | Check | Command / action | Expected |
|---|---|---|---|
| 1 | App healthy inside the network | `docker compose -f docker-compose.prod.yml exec app wget -qO- http://127.0.0.1:12800/health/ready` | `{"status":"ready",...}` |
| 2 | Public health through Cloudflare | `curl -sS https://omop.ai.id/health` | 200 |
| 3 | Landing page | Open `https://omop.ai.id/` in a browser | Site loads, no "Console" link in the menu |
| 4 | Console hidden | `curl -s -o /dev/null -w '%{http_code}\n' https://omop.ai.id/console/login` | `404` |
| 5 | Console login API hidden | `curl -s -o /dev/null -w '%{http_code}\n' -X POST https://omop.ai.id/console/api/login` | `404` |
| 6 | Admin access link | Browser: `https://omop.ai.id/console/login?access=<CONSOLE_ACCESS_KEY>` | Redirects to `/console/login` without the key; login page shows |
| 7 | Admin login | Sign in with the console password | Console opens |
| 8 | Data present (Path A) | Console → Providers, Proxy & Requests, Model Rebranding | Same as local |
| 9 | Customer API needs a key | `curl -s -o /dev/null -w '%{http_code}\n' https://omop.ai.id/v1/models` | `401` |
| 10 | Real chat | `curl -sS https://omop.ai.id/v1/chat/completions -H "Authorization: Bearer <customer API key>" -H 'content-type: application/json' -d '{"model":"<rebranded model id>","messages":[{"role":"user","content":"Say ok"}],"max_tokens":16}'` | 200 with a reply |
| 11 | Streaming | Same as 10 with `"stream":true` | `data:` chunks then `[DONE]` |
| 12 | Proxies reachable (Path A) | Console → Proxy & Requests → test one relay | Test OK |
| 13 | Proxy monitor running | After ~1 minute: `docker compose -f docker-compose.prod.yml exec -T postgres psql -U omop -d omop -c "select count(*) from proxies where last_test_at > now() - interval '10 minutes';"` | Equals the proxy count |
| 14 | Telegram bot | Send `/start` to `@router_omop_bot` | Bot answers; admin menu for the admin ID |
| 15 | Private ports closed | `sudo ss -tlnp \| grep -E ':(5432\|12800)\b'` on the host | No public listener on `0.0.0.0` for 5432 or 12800 |
| 16 | Real client IP | Make one API call, then open Console → Console Log and look at the request's client IP | Your real IP, not a Cloudflare address |

Give the owner the admin URL: `https://omop.ai.id/console/login?access=<CONSOLE_ACCESS_KEY>`, privately.

---

## 9. Switch traffic and stop the old server

Once every check passes:

1. **Stop the local server on the source PC** so its Telegram bot and proxy monitor stop. With a rotated bot token, the old token is already dead, but stop it anyway so two routers do not use the same provider keys from different places.
2. Point customers and clients to `https://omop.ai.id/v1`.
3. Keep `omop.dump` in a safe, private place as the pre-migration backup; delete it from `/opt/omop/` on the VPS.

---

## 10. Operations

### Logs

```sh
docker compose -f docker-compose.prod.yml logs -f app
docker compose -f docker-compose.prod.yml logs -f caddy
```

Log files are capped by the `x-logging` block (5 × 20 MB per service).

### Daily database backup

```sh
cat > /opt/omop/backup.sh <<'EOF'
#!/bin/sh
set -eu
cd /opt/omop/app
f="/opt/omop/backups/omop-$(date +%F).dump"
docker compose -f docker-compose.prod.yml exec -T postgres pg_dump -U omop -d omop --format=custom > "$f"
find /opt/omop/backups -name 'omop-*.dump' -mtime +14 -delete
EOF
chmod 700 /opt/omop/backup.sh
( crontab -l 2>/dev/null; echo "30 3 * * * /opt/omop/backup.sh" ) | crontab -
/opt/omop/backup.sh && ls -lh /opt/omop/backups
```

Copy backups off the VPS regularly. A backup is useless without the matching `APP_SECRET`; store that separately and safely.

### Restore from a backup

```sh
cd /opt/omop/app
docker compose -f docker-compose.prod.yml stop app
docker compose -f docker-compose.prod.yml cp /opt/omop/backups/omop-YYYY-MM-DD.dump postgres:/tmp/r.dump
docker compose -f docker-compose.prod.yml exec -T postgres \
  pg_restore -U omop -d omop --no-owner --role=omop --clean --if-exists /tmp/r.dump
docker compose -f docker-compose.prod.yml start app
```

### Update to a new version

```sh
# on the source PC: create a new omop-app.tgz as in section 4 and upload it
cd /opt/omop/app
/opt/omop/backup.sh                                   # backup first
docker tag omop-router:latest omop-router:previous    # keep a rollback image
tar -xzf /opt/omop/omop-app.tgz                       # .env, Caddyfile, certs, compose file are not in the archive
docker compose -f docker-compose.prod.yml build app
docker compose -f docker-compose.prod.yml up -d app
docker compose -f docker-compose.prod.yml logs --tail=50 app
```

Migrations run automatically on start.

### Roll back

```sh
cd /opt/omop/app
docker tag omop-router:previous omop-router:latest
docker compose -f docker-compose.prod.yml up -d --no-build app
```

If the failed version already migrated the database, restore the backup taken before the update as well.

### Change the console password in production

The production image contains only the compiled server, not the `console:password` script. Either change it in the console (Settings → change password), or run the script from the source tree against the production database:

```sh
cd /opt/omop/app
docker run --rm --network omop_default -v "$PWD:/src" -w /src \
  -e DATABASE_URL="postgres://omop:<POSTGRES_PASSWORD>@postgres:5432/omop" \
  -e CONSOLE_NEW_PASSWORD='<new long random password>' \
  oven/bun:1.4.0-debian sh -c "bun install --frozen-lockfile >/dev/null && bun run console:password"
```

### Rotate the admin access key

Set a new `CONSOLE_ACCESS_KEY` in `.env`, then `docker compose -f docker-compose.prod.yml up -d app`. Every browser must use the new access link.

---

## 11. Troubleshooting

| Symptom | Cause | Fix |
|---|---|---|
| `app` restarts in a loop; log says `The console password is too easy to guess` | Weak console password and `NODE_ENV=production` | Set a strong password ([10](#change-the-console-password-in-production)), then restart `app` |
| Log: `APP_SECRET must be ...` or `PROXY_API_KEY must be a non-placeholder key` | Placeholder or short secret | Use generated values |
| Log: `CONSOLE_ACCESS_KEY must be at least 16 characters` | Key too short | Generate a longer key |
| Providers fail with decryption errors; relays answer `Invalid relay secret` | `APP_SECRET` differs from the source installation | Put back the exact source `APP_SECRET` and restart |
| `persistence not ready` | Postgres not healthy or wrong `DATABASE_URL` | `docker compose ... ps`; check `POSTGRES_PASSWORD` matches inside `DATABASE_URL` |
| Cloudflare `525/526` | Origin certificate missing/invalid, or SSL mode not Full (strict) | Re-save the Origin Certificate; check the Caddy log |
| Cloudflare `521/522` | Caddy down or ports 80/443 blocked at the provider firewall | `docker compose ... ps caddy`; open the ports |
| Cloudflare `524` on long non-stream requests | Cloudflare closes a response that takes longer than about 100 s to start | Use `"stream": true` for long outputs (CodeBuddy non-stream answers wait for the full generation) |
| `/console/login` returns 404 for the admin | No gate cookie in this browser | Open the access link again |
| Telegram `409 Conflict` in logs | Another server polls the same bot token | Stop the other server, or rotate the token |
| All customers share one IP in the console | Real IP not forwarded | Check the Caddyfile `header_up` lines and `TRUST_PROXY=true` |
| Build killed / `exit code 137` | Out of memory | Add swap ([1.1](#11-swap-only-if-ram--2-gb)) |
| Many `network_unavailable` errors | Relays down (often a Vercel fair-use block) | Check Console → Proxy & Requests; the proxy monitor alerts Telegram admins and turns dead relays off |
| Many `402 quota_exceeded` from one provider | A key's balance is spent | Top it up or turn it off. The router already cools a 402 key down for 1→30 min, so other keys answer first |
| Log line `circuit open` for a provider | Most attempts to that provider failed in the last minute | Its routes go last for 60 s; names with a fallback model keep working. Check the provider, its keys and its proxy |
| `network_unavailable` at exactly 10 s, then a retry | Upstream holds headers back past `CARTETHYIA_CONNECT_TIMEOUT_MS` | Raise `connectTimeoutMs` in that provider's compatibility profile |
| Disk above 85% | Docker build cache | `docker builder prune -f` |

---

## 12. Final security checklist

- [ ] Leaked secrets rotated: Telegram bot token, Vercel token, provider keys shared in plain text.
- [ ] Strong console password (12+ characters, not a common one).
- [ ] `CONSOLE_ACCESS_KEY` set; admin URL shared only privately.
- [ ] `.env` and `certs/*.pem` are `chmod 600`.
- [ ] Postgres and port 12800 not published (check 15 passes).
- [ ] Provider firewall: `80`/`443` from Cloudflare ranges, `22` from the owner's IP.
- [ ] Cloudflare SSL/TLS mode **Full (strict)**.
- [ ] Daily backup cron installed and one backup verified; `APP_SECRET` stored safely off the server.
- [ ] Local source server stopped.

Next: apply [HARDENING.md](HARDENING.md) (Cloudflare rules, origin lockdown with Authenticated Origin Pulls, SSH/fail2ban, monitoring, backups).

Related: [ADMIN-LOGIN.md](ADMIN-LOGIN.md) (hidden console), [OPERATIONS.md](OPERATIONS.md) (proxy monitor, Apply Proxy, CodeBuddy streaming).
