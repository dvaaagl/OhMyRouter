# Admin Login Behind an Access Key

The admin console can be hidden behind a secret URL parameter. When it is on, every console URL answers with the same `404 Route not found` as a path that does not exist, unless the browser first opened the console with the access key. Visitors and scanners cannot tell that a console exists.

This is a layer in front of the console password, not a replacement for it. An admin still signs in with the password after opening the access link.

```mermaid
flowchart LR
  A[Browser opens /console/login] --> B{Gate cookie valid?}
  B -- yes --> C[Console login page]
  B -- no --> D{"?access= key correct?"}
  D -- yes --> E[302 to same URL without the key<br/>+ sets gate cookie] --> C
  D -- no / missing --> F[404 Route not found]
  C --> G[Sign in with console password]
```

## Turn it on

1. Generate a long random key (at least 16 characters; 48+ recommended):

   ```sh
   bun -e "console.log(crypto.randomUUID().replaceAll('-','') + crypto.randomUUID().replaceAll('-',''))"
   ```

2. Add it to the server's `.env`:

   ```env
   CONSOLE_ACCESS_KEY=<the key you generated>
   ```

3. Restart the server. A key shorter than 16 characters stops startup with an error.

## Sign in

Open the console with the key as the `access` parameter:

```
https://<your-domain>/console/login?access=<CONSOLE_ACCESS_KEY>
```

The server checks the key, stores a gate cookie, and redirects to `https://<your-domain>/console/login` without the key, so it does not stay in the address bar. Then sign in with the console password as usual.

The gate cookie lasts 30 days in that browser. Until it expires, `/console` opens normally without the parameter. A new browser, a private window, or cleared cookies need the access link again.

The parameter works on any console URL, for example `/console?access=<key>` or `/console/providers?access=<key>`.

## What is hidden and what is not

| Path | Without the gate cookie |
|---|---|
| `/console`, `/console/*` (all pages) | 404 |
| `/console/api/*` (including `/console/api/login`) | 404 |
| `/dashboard`, `/dashboard/*` (old redirect) | 404 |
| `/`, `/v1/*`, `/health`, `/share/*`, `/assets/*` | Unchanged |

Customer API traffic (`/v1/*`), the payment webhook (`/v1/payments/webhook`), share pages, and the public website keep working. The website hides its **Console** link while the gate is on.

Use `/health` for uptime monitoring. `/console/api/health` is hidden like the rest of the console.

## Rotate or turn off

- **Rotate:** set a new `CONSOLE_ACCESS_KEY` and restart. Every browser's gate cookie stops working immediately, including for admins already signed in; they need the new access link.
- **Turn off:** remove `CONSOLE_ACCESS_KEY` and restart. The console is reachable at `/console/login` again.

## Security notes

- **Treat the access link like a password.** Do not post it in group chats, tickets, or screenshots. Anyone with the link reaches the login page (they still need the password).
- **Reverse proxy logs.** The first request carries the key in its query string. Nginx, Cloudflare, and similar proxies usually log full URLs. Restrict who can read those logs, or rotate the key if a log is shared.
- **Use HTTPS.** Behind HTTPS (directly, or a proxy that sends `X-Forwarded-Proto: https`) the gate cookie is marked `Secure`. The cookie is always `HttpOnly` and `SameSite=Lax`.
- **The cookie never contains the key.** It holds an HMAC derived from the key, compared in constant time.
- **A wrong key looks like any unknown route.** Guessing gives no signal that the console exists, and a 16+ character random key cannot be guessed in practice.
- **Keep a strong console password.** With `NODE_ENV=production` the server refuses to start while the console password is a commonly guessed one. Change it on the server with:

  ```sh
  CONSOLE_NEW_PASSWORD='<long random password>' bun run console:password
  ```

## Troubleshooting

| Symptom | Cause | Fix |
|---|---|---|
| `/console/login` shows `Route not found` | No gate cookie in this browser (new browser, private window, cleared cookies, or expired after 30 days) | Open the access link again |
| Access link also shows `Route not found` | Key in the link does not match `CONSOLE_ACCESS_KEY`, or the key was rotated | Check the key in `.env`; copy it exactly |
| Server will not start: `CONSOLE_ACCESS_KEY must be at least 16 characters` | Key too short | Generate a longer key |
| Signed in yesterday, console is `Route not found` today | Key was rotated | Use the new access link |
| Uptime monitor reports the console down | Monitor points at a console URL | Point it at `/health` |

## Implementation

- Gate: `src/api/console-gate.ts` (unit tests in `src/api/console-gate.test.ts`).
- Wired as a pre-routing `request` hook in `src/bootstrap/application.ts`, so it runs before every router, including the dashboard static handler.
- The website reads `consoleLink` from `GET /v1/store` to decide whether to show its Console link.
