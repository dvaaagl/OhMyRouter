# Infrastructure Hardening — Uptime, Performance, and Security

Production target: VPS `43.156.77.42`, domain `https://omop.ai.id` (Cloudflare, proxied), stack from [DEPLOY.md](DEPLOY.md) (`app` + `postgres:16` + `caddy:2`).

This document has two parts:

1. [Infrastructure optimization and downtime prevention](#part-1--infrastructure-optimization-and-downtime-prevention)
2. [Security and server protection](#part-2--security-and-server-protection)

Each item says **why**, **what to do**, and how to **verify**. Items marked **(owner)** need Cloudflare or VPS-provider dashboard access. Values in `<angle brackets>` are secrets or choices; never commit them.

```text
                    ┌──────────────────────── Cloudflare ────────────────────────┐
 Customers (SDK) ──▶│ DDoS · WAF rules · rate limit on /v1 · challenge on browser │
 Browsers ─────────▶│ pages only · TLS Full (strict) · origin-pull client cert    │
                    └──────────────────────────────┬─────────────────────────────┘
                                                   │ 443, Cloudflare IPs only
                    ┌──────────────── VPS 43.156.77.42 ─────────────────────────┐
                    │ Provider firewall: 80/443 from Cloudflare, 22 from owner  │
                    │ caddy ── verifies Cloudflare client cert ──▶ app:12800    │
                    │                                   │                        │
                    │                    postgres (private network only)        │
                    └───────────────────────────────────┼───────────────────────┘
                                                        ▼
                         Upstream providers (direct, or via relays/proxies)
```

---

# Part 1 — Infrastructure optimization and downtime prevention

## 1.1 What was measured

These numbers come from tests on the current build; use them as the baseline after deploying.

| Measurement | Result |
|---|---|
| Single request, direct to CodeBuddy CN (`deepseek-v4-flash`, non-stream) | ~1.4 s |
| Same request through a Vercel relay | ~3.2 s |
| 20 concurrent requests through relays (`/v1`, real keys) | 40/40 OK, p50 3.7 s non-stream / 2.5 s stream, first token p50 2.2 s |
| 50 concurrent requests through relays | 100/100 OK, p50 2.7 s, p95 4.1 s, first token p50 2.5 s |
| Proxy egress check through a relay (average) | ~2.1 s |

Conclusions:

- **The router is not the bottleneck.** Going from 20 to 50 concurrent users did not raise latency.
- **The relay hop is the largest added latency** (about 1.5–2 s per request). Latency work should focus on the network path, not the server.

## 1.2 Reduce latency

| Action | Why | How |
|---|---|---|
| Keep the VPS close to the upstreams | Every request crosses VPS → upstream. Most relays already exit from AWS Singapore | Prefer a Singapore or Hong Kong VPS for CodeBuddy CN and Asian providers |
| Use proxies only where a separate IP is needed | Each relay adds ~1.5–2 s | Console → provider → **Apply Proxy** → **Off** for providers with no flag risk |
| Prefer dedicated/ISP proxies in the same region for providers that need one IP per key | Faster and more stable than serverless relays | Add them in Proxy & Requests; keep **One fixed IP per key** |
| Tell customers to stream long answers | Streaming shows the first token in ~2 s; non-stream waits for the full answer. Cloudflare also ends a response that takes longer than about 100 s to start (error 524) | Document `"stream": true` for long outputs in customer docs |
| Do not compress SSE at the reverse proxy | Compression buffers streams | The Caddyfile in DEPLOY.md has no `encode` directive; keep it that way |

## 1.3 Remove single points of failure

| Risk | Current state | Action |
|---|---|---|
| **All 100 relays on Vercel** | One fair-use block takes every relay down at once. An earlier Vercel account was blocked for `fastOriginTransfer` | Spread proxies across platforms: Vercel + Cloudflare Workers relays + a few dedicated proxies. Watch Vercel bandwidth daily |
| A relay dies between requests | **Handled.** The proxy monitor checks every proxy every 5 min, turns off ones that fail twice, turns them back on when they recover, and alerts Telegram admins | Keep `CARTETHYIA_PROXY_HEALTH_INTERVAL_MS=300000` (minimum 60000). Never set 0 in production |
| A provider key is exhausted or banned | **Handled.** Round-robin with failover to the next key | Keep at least 3–5 keys per provider you sell. Remove dead keys promptly |
| A whole provider is down | Not handled automatically for a single model | Create **Combos** (fallback chains) for the best-selling models, e.g. CodeBuddy CN first, another provider second |
| The VPS itself | One server | Daily backups ([1.6](#16-backups-and-recovery)); a documented rebuild path (DEPLOY.md). Add a second server only after the first is stable ([1.8](#18-scaling-path)) |
| Postgres | One container with a named volume | Daily `pg_dump`, copied off the server |

## 1.4 Keep the app running

| Mechanism | State | Note |
|---|---|---|
| Restart on crash | `restart: unless-stopped` in `docker-compose.prod.yml` | Docker restarts a container that exits |
| Startup failures exit with code 1 | Built in | A failed start (bad secret, weak console password, DB unreachable) exits instead of hanging, so the restart policy and logs show it |
| Health check | `/health/ready` every 30 s in compose | Returns `{"status":"ready"}` only when the database is reachable and migrations are applied |
| Graceful shutdown | Built in | On `SIGTERM` the server stops accepting connections and waits up to 10 s for in-flight requests |
| Unhealthy-but-running container | **Not restarted by Docker Compose** | Optional: add an `autoheal` container, or rely on external monitoring ([1.5](#15-monitoring-and-alerts)) and restart manually |
| Bounded memory for telemetry and streams | Built in | Limits are configurable with `CARTETHYIA_*` variables (see `.env.example`) |

Add container resource limits so one service cannot starve the others. Add to each service in `docker-compose.prod.yml` and adjust to the VPS size:

```yaml
  app:
    deploy:
      resources:
        limits:
          memory: 1536M
  postgres:
    deploy:
      resources:
        limits:
          memory: 768M
  caddy:
    deploy:
      resources:
        limits:
          memory: 256M
```

Check usage first with `docker stats --no-stream` under normal load, then set limits with headroom.

## 1.5 Monitoring and alerts

| What | How | Alert to |
|---|---|---|
| Site up | External uptime monitor (UptimeRobot, Better Stack, or similar) on `https://omop.ai.id/health` every 1–5 min | Telegram / email |
| App ready | Monitor `https://omop.ai.id/health/ready` (expects `"status":"ready"`) | Telegram / email |
| Proxies | Built-in proxy monitor | Telegram admins (automatic) |
| Errors | Console → Console Log: rising `502`, `503`, `network_unavailable`, `authentication_failed` | Check daily |
| Disk | Cron check, alert at 80 % | Telegram via the bot token, or email |
| Container health | `docker compose -f docker-compose.prod.yml ps` shows `healthy` | Manual / monitor |

Do **not** point uptime monitors at `/console/*`; those return 404 when the admin access key is enabled.

Disk alert example (add to crontab, every 30 min). Uses the bot token from `.env`:

```sh
cat > /opt/omop/disk-alert.sh <<'EOF'
#!/bin/sh
set -eu
. /opt/omop/app/.env
use=$(df --output=pcent / | tail -1 | tr -dc '0-9')
if [ "$use" -ge 80 ]; then
  curl -s "https://api.telegram.org/bot${TELEGRAM_BOT_TOKEN}/sendMessage" \
    -d chat_id="${TELEGRAM_ADMIN_IDS%%,*}" -d text="Disk ${use}% on omop.ai.id VPS" >/dev/null
fi
EOF
chmod 700 /opt/omop/disk-alert.sh
( crontab -l 2>/dev/null; echo "*/30 * * * * /opt/omop/disk-alert.sh" ) | crontab -
```

## 1.6 Backups and recovery

- **Daily `pg_dump`** with 14-day retention (script in DEPLOY.md §10).
- **Copy backups off the VPS** (another server, object storage, or the owner's PC). A backup on the same disk does not survive a lost VPS.
- **Store `APP_SECRET` separately from backups.** Without it, stored provider keys, proxy passwords, and the relay secret cannot be decrypted.
- **Test a restore monthly** into a scratch database:

```sh
cd /opt/omop/app
docker compose -f docker-compose.prod.yml exec -T postgres createdb -U omop restore_test
docker compose -f docker-compose.prod.yml cp /opt/omop/backups/omop-$(date +%F).dump postgres:/tmp/t.dump
docker compose -f docker-compose.prod.yml exec -T postgres pg_restore -U omop -d restore_test --no-owner /tmp/t.dump
docker compose -f docker-compose.prod.yml exec -T postgres psql -U omop -d restore_test -c "select count(*) from provider_accounts;"
docker compose -f docker-compose.prod.yml exec -T postgres dropdb -U omop restore_test
```

## 1.7 Host tuning

```sh
# Faster, more stable TCP under many concurrent streams
cat <<'EOF' | sudo tee /etc/sysctl.d/90-omop.conf
net.core.somaxconn = 4096
net.ipv4.tcp_max_syn_backlog = 4096
net.ipv4.ip_local_port_range = 10240 65535
net.ipv4.tcp_fin_timeout = 15
net.core.default_qdisc = fq
net.ipv4.tcp_congestion_control = bbr
EOF
sudo sysctl --system
sysctl net.ipv4.tcp_congestion_control   # expect: bbr

# Docker daemon: keep containers running during daemon restarts/upgrades
echo '{ "live-restore": true }' | sudo tee /etc/docker/daemon.json
sudo systemctl restart docker
```

If `/etc/docker/daemon.json` already exists, merge the key instead of overwriting the file. `bbr` needs a kernel that ships it (standard on current Ubuntu/Debian); if the last command does not print `bbr`, remove those two lines.

Database pool: the app uses up to 20 Postgres connections by default (`CARTETHYIA_DB_POOL_MAX`, range 5–100). The default fits one instance; raise it only if logs show pool waits.

## 1.8 Scaling path

1. **Scale up first.** One instance handled 50 concurrent requests without added latency. A larger VPS (more CPU/RAM) is the cheapest next step.
2. **Scale out only with these changes:**
   - Run **Redis** (`REDIS_URL`). Without it, round-robin position, circuit-breaker state, and rate-limit counters live in each process's memory.
   - Run the **Telegram bot in exactly one instance**. Leave `TELEGRAM_BOT_TOKEN` empty in every other instance, or they conflict (`409 Conflict`).
   - Run the **proxy health monitor in one instance** (`CARTETHYIA_PROXY_HEALTH_INTERVAL_MS=0` elsewhere) to avoid duplicate checks.
   - Put all instances behind Caddy (multiple `reverse_proxy` upstreams) or a load balancer.

---

# Part 2 — Security and server protection

## 2.1 Threat model

| Threat | Main defense |
|---|---|
| Volumetric DDoS (L3/L4) | Cloudflare, plus an origin that accepts only Cloudflare |
| HTTP floods (L7) on the website | Cloudflare WAF + challenge on browser pages |
| HTTP floods on the API | Cloudflare rate limiting + the app's per-IP and per-key limits |
| Bypassing Cloudflare by hitting `43.156.77.42` directly | Provider firewall allowlist + Authenticated Origin Pulls |
| Admin takeover | Hidden console (`CONSOLE_ACCESS_KEY`), strong password, brute-force ban, challenge on `/console*` |
| Stolen customer keys | Per-key IP limit, RPM, concurrency; revoke/rotate from console or bot |
| Scraping | Only public data is exposed (model catalog, package prices); share pages use unguessable tokens |
| Server compromise (SSH, packages) | Key-only SSH, fail2ban, automatic security updates |
| Leaked secrets | Rotation, `chmod 600`, no secrets in chat or tickets |

## 2.2 Cloudflare configuration (owner)

**Rule of thumb: challenges only for pages opened in a browser. Never on `/v1/*`.** Customers call the API from SDKs, IDEs, and agents that cannot solve a challenge; challenging `/v1` breaks every customer.

Paths that must never get a challenge:

- `/v1/*` — customer API, including `/v1/payments/webhook`
- `/health`, `/health/ready` — uptime monitors

| Setting | Value |
|---|---|
| SSL/TLS mode | **Full (strict)** |
| Always Use HTTPS | On |
| Minimum TLS version | 1.2 |
| Authenticated Origin Pulls | On ([2.3](#23-lock-the-origin-to-cloudflare)) |
| **Bot Fight Mode** | **Off.** On the Free plan it applies to the whole zone and cannot be skipped per path, so it can block legitimate API clients |
| Browser Integrity Check | On is acceptable for browser pages; if any API client gets blocked, add a skip rule for `/v1/` |
| Caching | Do not cache `/v1/*` or `/console/*` (Cloudflare does not cache JSON/HTML by default; do not add Cache Everything rules for these paths) |
| Under Attack Mode | **Emergency only**, and scoped to website paths with a Configuration Rule — zone-wide it challenges `/v1` too |

### WAF custom rules (Security → WAF → Custom rules)

Create in this order. Plan quotas are limited (on the Free plan, about 5 custom rules and 1 rate-limiting rule at the time of writing — confirm in the dashboard).

1. **Challenge the admin area** — Action: *Managed Challenge*

   ```
   starts_with(http.request.uri.path, "/console") or starts_with(http.request.uri.path, "/dashboard")
   ```

2. **Block obvious junk** — Action: *Block*. Common scanner targets that this app never serves:

   ```
   (http.request.uri.path contains "/wp-") or
   (http.request.uri.path contains ".php") or
   (http.request.uri.path contains "/.env") or
   (http.request.uri.path contains "/.git")
   ```

3. **Optional — challenge risky regions on website pages only** — Action: *Managed Challenge*. Use only if attacks come from regions with no customers; the `not` clause keeps the API open:

   ```
   (ip.src.country in {"XX" "YY"}) and not starts_with(http.request.uri.path, "/v1/") and not starts_with(http.request.uri.path, "/health")
   ```

### Rate limiting rule (Security → WAF → Rate limiting rules)

Protect the API from floods without a challenge:

| Field | Value |
|---|---|
| Expression | `starts_with(http.request.uri.path, "/v1/")` |
| Characteristics | IP |
| Threshold | Start high, e.g. a few hundred requests per 10 s per IP; lower it after watching real traffic |
| Action | Block, for the plan's allowed duration |

Behind the rule, the app still enforces per-IP limits (`OPEN_ENDPOINT_RATE_LIMIT_PER_MIN`, default 500 per minute) and each customer key's RPM, concurrency, and IP limits.

### Turnstile

Not needed. The site has no public forms (purchases happen in the Telegram bot), and the console is already hidden behind the access key, a strong password, and the managed challenge in rule 1.

## 2.3 Lock the origin to Cloudflare

`43.156.77.42` is known. Without these steps an attacker sends traffic straight to the VPS and every Cloudflare protection is skipped. The app also trusts `CF-Connecting-IP` for the client IP, which is only safe when only Cloudflare can connect.

### A. Provider firewall allowlist (owner)

In the VPS provider's security group (not ufw — Docker-published ports bypass ufw):

| Port | Source |
|---|---|
| 443/tcp, 80/tcp | Cloudflare ranges only: <https://www.cloudflare.com/ips-v4> and <https://www.cloudflare.com/ips-v6> |
| 22/tcp | Owner's IP only |
| Everything else | Deny |

Review the Cloudflare ranges a few times a year; they change rarely.

### B. Authenticated Origin Pulls (mTLS from Cloudflare to Caddy)

Cloudflare presents a client certificate on every request to the origin; Caddy rejects connections without it. This protects the origin even if the firewall is misconfigured.

1. **(owner)** Cloudflare → SSL/TLS → Origin Server → **Authenticated Origin Pulls: On**.
2. On the VPS, save Cloudflare's origin-pull CA certificate (published in Cloudflare's *Authenticated Origin Pulls* documentation; verify the URL there):

   ```sh
   curl -fsSL https://developers.cloudflare.com/ssl/static/authenticated_origin_pull_ca.pem \
     -o /opt/omop/app/certs/cloudflare-origin-pull-ca.pem
   head -1 /opt/omop/app/certs/cloudflare-origin-pull-ca.pem   # expect: -----BEGIN CERTIFICATE-----
   ```

3. Change the `tls` line in the Caddyfile:

   ```caddyfile
   omop.ai.id {
   	tls /certs/origin.pem /certs/origin-key.pem {
   		client_auth {
   			mode require_and_verify
   			trust_pool file /certs/cloudflare-origin-pull-ca.pem
   		}
   	}

   	reverse_proxy app:12800 {
   		header_up X-Forwarded-For {http.request.header.CF-Connecting-IP}
   		header_up X-Real-IP {http.request.header.CF-Connecting-IP}
   	}
   }
   ```

   `trust_pool file` is the syntax for current Caddy 2 releases. If the Caddy version in use rejects it, use `trusted_ca_cert_file /certs/cloudflare-origin-pull-ca.pem` instead.

4. Reload and verify:

   ```sh
   cd /opt/omop/app && docker compose -f docker-compose.prod.yml restart caddy
   curl -sS -o /dev/null -w '%{http_code}\n' https://omop.ai.id/health            # through Cloudflare: 200
   curl -sk -o /dev/null -w '%{http_code}\n' --resolve omop.ai.id:443:43.156.77.42 https://omop.ai.id/health   # direct: TLS error or 000
   ```

Turn Authenticated Origin Pulls on in Cloudflare **before** restarting Caddy with `client_auth`, or the site goes down until both sides match.

### C. Do not leak the origin

- No DNS-only (grey cloud) records pointing at `43.156.77.42` (`mail`, `ftp`, `direct`, test subdomains).
- Do not send email from the VPS IP; use an external mail service.
- Keep the IP out of public pages, docs shared outside the team, and screenshots.

## 2.4 Server hardening

### SSH

```sh
# Key-only login. Add your public key to ~/.authorized_keys FIRST and confirm a key login works.
sudo sed -i 's/^#\?PasswordAuthentication .*/PasswordAuthentication no/' /etc/ssh/sshd_config
sudo sed -i 's/^#\?PermitRootLogin .*/PermitRootLogin prohibit-password/' /etc/ssh/sshd_config
sudo sed -i 's/^#\?KbdInteractiveAuthentication .*/KbdInteractiveAuthentication no/' /etc/ssh/sshd_config
sudo sshd -t && sudo systemctl reload ssh
```

Keep the current session open and test a new SSH login in a second terminal before closing it.

### fail2ban (SSH brute force)

```sh
sudo apt-get install -y fail2ban
cat <<'EOF' | sudo tee /etc/fail2ban/jail.local
[sshd]
enabled  = true
maxretry = 5
findtime = 10m
bantime  = 1h
EOF
sudo systemctl enable --now fail2ban
sudo fail2ban-client status sshd
```

### Automatic security updates

```sh
sudo apt-get install -y unattended-upgrades
sudo dpkg-reconfigure -f noninteractive unattended-upgrades
systemctl status unattended-upgrades --no-pager | head -3
```

Unattended upgrades do not reboot by default. Reboot during a quiet hour after kernel updates (`/var/run/reboot-required` exists).

### Host firewall

`ufw` allows `22`, `80`, `443` (DEPLOY.md §2). It protects host services; container ports are controlled by the provider firewall ([2.3 A](#a-provider-firewall-allowlist-owner)).

### Docker

- Never add `ports:` to `postgres` or `app` in `docker-compose.prod.yml`.
- The app container already runs as a non-root user (`gosu` in the entrypoint).
- Pull base images during updates (`docker compose ... build --pull app`) to pick up OS security fixes.
- Check exposure after every change:

  ```sh
  sudo ss -tlnp | grep -E ':(5432|12800)\b' || echo "private ports not exposed"
  ```

## 2.5 Application security controls

Already built in; keep them enabled.

| Control | Setting |
|---|---|
| Hidden admin console | `CONSOLE_ACCESS_KEY` (16+ chars). Without the gate cookie every `/console` route returns 404. See [ADMIN-LOGIN.md](ADMIN-LOGIN.md) |
| Strong console password | `NODE_ENV=production` refuses to start with a commonly guessed password; the console's password forms reject them too |
| Console brute-force ban | 10 failed logins → IP banned for 6 hours |
| Console rate limit | `CONSOLE_RATE_LIMIT_PER_MIN` (default 200 per IP) |
| Public API rate limit | `OPEN_ENDPOINT_RATE_LIMIT_PER_MIN` (default 500 per IP) |
| Per customer key | RPM, parallel requests, maximum distinct IPs — set per customer in Console → Customers |
| Real client IP | `TRUST_PROXY=true` + Caddy forwarding `CF-Connecting-IP`. Required for IP limits and bans to work |
| Request size limits | `CARTETHYIA_MAX_REQUEST_BODY_BYTES` and stream limits (`.env.example`) |
| Secrets at rest | Provider keys, proxy passwords, and the relay secret are encrypted with `APP_SECRET` |
| Startup secret checks | Placeholder/short `APP_SECRET` or `PROXY_API_KEY` stops startup in production |

## 2.6 Secrets management

- `.env` and `certs/*.pem`: `chmod 600`, owned by the deploy user.
- **Rotate anything ever shared in plain text** (chat, tickets, screenshots): Telegram bot token, Vercel/Cloudflare tokens, provider keys.
- `APP_SECRET`: back it up offline. Changing it makes every stored credential unreadable; there is no re-encryption tool, so a change means re-adding provider keys, proxy passwords, and the relay secret.
- `CONSOLE_ACCESS_KEY`: share the admin URL only privately; rotate it if it leaks (restart `app`; every browser needs the new link).
- Never paste secrets into the console log, Telegram broadcasts, or support messages.

## 2.7 Incident runbook

| Incident | Signs | Response |
|---|---|---|
| **DDoS on the website** | Cloudflare analytics spike, slow pages | Turn on Under Attack Mode **scoped to website paths** (Configuration Rule excluding `/v1/`). Tighten WAF rule 3 |
| **Flood on the API** | Many `429`/blocked events from few IPs | Lower the `/v1/` rate-limit threshold; block offending IPs/ASNs in a WAF rule |
| **Origin attacked directly** | Load on the VPS without matching Cloudflare traffic | Confirm the provider firewall allowlist and Authenticated Origin Pulls; check `ss -tn` for non-Cloudflare sources |
| **Relays failing** | Telegram alert "Proxy mati", many `network_unavailable` | Check Vercel/Cloudflare account status (fair-use blocks); add proxies from another platform; set **Off** temporarily for providers that can run direct |
| **Provider outage** | Errors for one provider's models | Point Combos/rebranded models to another provider |
| **Customer key abused or leaked** | One key with many IPs or traffic spikes | Revoke/rotate the key (Console → Customers, or the bot); lower its RPM or max IPs |
| **Admin access suspected** | Unknown console sessions or changes | Rotate `CONSOLE_ACCESS_KEY` and the console password (signs out all sessions); review Console Log; rotate provider keys if exposed |
| **Disk full** | Disk alert, write errors | `docker system prune -f` (unused images), prune old backups after copying them off, check log caps |
| **App down** | Uptime alert, `health/ready` failing | `docker compose -f docker-compose.prod.yml ps` and `logs --tail=100 app`; fix the reported cause; restore from backup if the database is damaged |

## 2.8 Checklist

Uptime and performance:

- [ ] Relays spread across at least two platforms, plus some dedicated proxies
- [ ] 3–5 keys per sold provider; Combos for best-selling models
- [ ] Apply Proxy **Off** for providers that do not need separate IPs
- [ ] External uptime monitor on `/health` and `/health/ready`
- [ ] Disk alert cron; container memory limits set
- [ ] Daily backups copied off the VPS; monthly restore test done
- [ ] `bbr` enabled; Docker `live-restore` on

Security:

- [ ] Cloudflare: Full (strict), HTTPS only, TLS 1.2+, Bot Fight Mode off
- [ ] WAF rules 1–2 in place; rate-limit rule on `/v1/`; no challenge on `/v1/*` or `/health`
- [ ] Provider firewall: 80/443 from Cloudflare only, 22 from the owner only
- [ ] Authenticated Origin Pulls on, and the direct-IP test fails
- [ ] No grey-cloud DNS records pointing at the VPS
- [ ] SSH key-only, fail2ban, unattended upgrades
- [ ] `CONSOLE_ACCESS_KEY` set; strong console password; leaked secrets rotated
- [ ] `.env` and certificates `chmod 600`; `APP_SECRET` backed up offline

Related: [DEPLOY.md](DEPLOY.md) · [ADMIN-LOGIN.md](ADMIN-LOGIN.md) · [OPERATIONS.md](OPERATIONS.md)
