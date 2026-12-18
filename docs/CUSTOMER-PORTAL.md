# Customer portal (`/account`)

Buyers sign in with their API key and see and manage that one key, without the Telegram bot.

## Sign-in and session

- `POST /account/api/login` `{ "key": "<api key>" }` looks the key up by its hash. Revoked keys are refused; paused, suspended and expired keys may sign in so the buyer can see why the key refuses.
- The session is a stateless cookie `omr_account` (HttpOnly, SameSite=Strict, Path=/account, Secure on HTTPS, 7 days): `base64url(json{k, f, e}).HMAC-SHA256`. The signing key is derived from `APP_SECRET` with its own label, so no new secret is needed.
- `f` is a fingerprint of `api_keys.key_hash`. Rotating the key (from the bot, the console or the portal) ends every other session; a rotate from the portal re-issues this browser's cookie.
- Every failure answers `401 invalid_key`, so the endpoint never tells which keys exist.
- Guards: IP ban check, `account` rate limit 120/min/IP, `account-login` 8/min/IP. Writes need `content-type: application/json` and, when sent, a same-host `Origin`.

## Endpoints (`/account/api/*`, session required)

| Method | Path | What |
|---|---|---|
| GET | `/me` | status, plan, expiry, limits, quota, today's use, alerts, base URL, bot link |
| GET | `/usage?days=7\|30` | daily counters from `key_usage_daily` (Jakarta days) + per-model split from telemetry |
| GET | `/requests?cursor=&errors=1` | last 30 days, newest first, 50 a page |
| GET | `/ips` | IPs seen in the last 7 days (from up to 1000 requests) |
| GET | `/models` | models the key may call (rebrand-aware) with 15-minute health |
| GET | `/orders` | `store_orders` that bought or renewed the key |
| GET | `/export.csv` | up to 1000 requests from the last 30 days; formula cells are escaped |
| POST | `/key/reveal` | full key, decrypted |
| POST | `/key/rotate` | new secret; period unchanged |
| POST | `/key/pause`, `/key/resume` | toggle `active` |
| POST | `/key/rename` `{ name }` | store label, 1-32 chars |
| POST | `/key/unban` | self-unban, counted against `selfUnbanMax` |
| POST | `/key/test` `{ model? }` | one 32-token chat call through the router |
| POST | `/logout` | clears the cookie |

Rotate, pause, rename and unban need a key sold by the store (`store_keys` row) that has not ended; keys an admin made by hand are view-only (`403 not_managed`). Renewing and paying stay in the bot (deep link from `TELEGRAM_BOT_USERNAME`).

## What customers never see

Request rows drop provider, upstream account, proxy and upstream request ids. The model shown is the one the customer asked for (rebrands never leak the real model). Prompts and replies are never shown.

## Code

- `src/api/account/session.ts`: cookie signing and verification
- `src/api/account/service.ts`: queries and actions
- `src/api/account/routes.ts`: HTTP surface and guards
- `dashboard/account.html`, `dashboard/src/apps/account/*`: the page (ID/EN, light/dark)
