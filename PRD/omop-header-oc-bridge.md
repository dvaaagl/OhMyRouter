# OpenCode Bridge — Complete Header Reference

Every header on every hop between the router and the OpenCode free tier, with full examples.

> **Placeholders only.** This file contains no credentials, domains or server addresses. Replace each `<...>` with your own value. Keep the real values in the server's `.env` / provider settings and a password manager, never in git.

| Placeholder | Meaning |
|---|---|
| `<your-domain>` | Public domain served by the reverse proxy |
| `<bridge-secret>` | Shared secret between the router provider and the reverse proxy |
| `<bridge-host>:<bridge-port>` | Where `opencode-bridge` listens (default port `20129`) |
| `<channel>/<semver>/<name>` | Parts of an OpenCode CLI User-Agent, e.g. a release channel, a version ≥ 2.0.0 and a client name |
| `<project-id>` | sha1 project id, the way the OpenCode CLI derives it |
| `ses_<session-id>` | OpenCode session id (prefix `ses_`) |
| `<trace-id>`, `<span-id>`, `<parent-span-id>` | Random hex: 32, 16 and 16 characters |
| `<log-id>` | Upstream correlation id |

---

## 1. Request path

```mermaid
flowchart LR
  R[Router\nprovider opencode-free] -->|POST https://your-domain/bridge/v1/...\nX-Bridge-Secret| C[Reverse proxy\nbridge matcher]
  C -->|strip /bridge\nX-Forwarded-For, X-Real-IP| B[opencode-bridge\nbridge-host:bridge-port]
  B -->|Bearer public\nopencode User-Agent\nsession + trace headers| U[OpenCode free tier]
  U -->|x-opencode-log-id, cf-ray| B
  B -->|X-OpenCode-Gate, X-OpenCode-Log-Id,\nRetry-After| R
```

```text
router --(X-Bridge-Secret)--> reverse proxy /bridge/* --(strip prefix)--> bridge --(Bearer public + opencode identity)--> OpenCode
router <--(X-OpenCode-Gate / Log-Id / Retry-After)-- bridge <--(x-opencode-log-id)-- OpenCode
```

| Hop | Who sets the headers | Section |
|---|---|---|
| Router → reverse proxy | Router provider settings | §2 |
| Reverse proxy → bridge | Reverse proxy | §3 |
| Bridge → OpenCode | Bridge (`buildUpstreamHeaders`) | §4 |
| OpenCode → bridge | Upstream | §6 |
| Bridge → router | Bridge | §7 |

---

## 2. Router → reverse proxy

### 2.1 Provider settings

| Field | Value |
|---|---|
| Type | `openai-compatible` |
| Base URL | `https://<your-domain>/bridge/v1` |
| Timeout | `120` s |
| Custom headers | `X-Bridge-Secret: <bridge-secret>` |

### 2.2 Request headers

```http
POST /bridge/v1/chat/completions HTTP/1.1
Host: <your-domain>
Content-Type: application/json
Accept: text/event-stream
X-Bridge-Secret: <bridge-secret>
User-Agent: opencode/<channel>/<semver>/<name>
X-OpenCode-Client: cli
X-OpenCode-Project: <project-id>
X-OpenCode-Session: ses_<session-id>
X-Session-Affinity: ses_<session-id>
```

| Header | Required | Behaviour |
|---|---|---|
| `Content-Type` | **Yes** | `application/json` only |
| `X-Bridge-Secret` | **Yes** | The reverse proxy routes to the bridge only when the path is `/bridge/*` **and** this header matches. Otherwise the request falls through to the router app and never reaches the bridge. |
| `Accept` | No | The bridge decides on SSE from `"stream": true` in the body, not from this header |
| `Authorization` | No | Ignored. The bridge has no client authentication. |
| `User-Agent` | No | Forwarded upstream only when it matches `^opencode/[a-z0-9-]+/(\d+)\.\d+\.\d+/[a-z0-9-]+$` with major version ≥ 2. Otherwise the bridge uses its own identity UA. |
| `X-OpenCode-Client` | No | `cli` or `desktop`; any other value becomes `cli` |
| `X-OpenCode-Project` | No | When absent, the bridge derives it from its own checkout |
| Session headers | No | See §5 |

### 2.3 Request body

```json
{
  "model": "<model-id>",
  "stream": true,
  "messages": [
    { "role": "system", "content": "You are a helpful assistant." },
    { "role": "user", "content": "Hello" }
  ],
  "tools": [
    {
      "type": "function",
      "function": {
        "name": "read",
        "description": "Read a file",
        "parameters": {
          "type": "object",
          "properties": { "filePath": { "type": "string" } },
          "required": ["filePath"]
        }
      }
    }
  ]
}
```

The upstream gate requires a tool named **`read`**. The bridge checks for it in the outgoing request (`GATE_ANCHOR_TOOL_NAMES`). Without it the gate answers with the same 403 it uses for a blocked IP.

### 2.4 curl

```bash
curl -N https://<your-domain>/bridge/v1/chat/completions \
  -H 'Content-Type: application/json' \
  -H 'X-Bridge-Secret: <bridge-secret>' \
  -H 'X-OpenCode-Session: ses_<session-id>' \
  -d '{"model":"<model-id>","stream":true,"messages":[{"role":"user","content":"Hello"}]}'

curl -s https://<your-domain>/bridge/v1/models -H 'X-Bridge-Secret: <bridge-secret>'
```

---

## 3. Reverse proxy → bridge

### 3.1 Caddy example

```caddy
<your-domain> {
    @bridge {
        path /bridge/*
        header X-Bridge-Secret <bridge-secret>
    }
    handle @bridge {
        uri strip_prefix /bridge
        reverse_proxy <bridge-host>:<bridge-port> {
            header_up X-Forwarded-For {http.request.header.CF-Connecting-IP}
            header_up X-Real-IP {http.request.header.CF-Connecting-IP}
        }
    }

    reverse_proxy app:<app-port>
}
```

### 3.2 Headers on this hop

| Header / field | Set by | Value |
|---|---|---|
| Path | Reverse proxy | `/bridge/v1/chat/completions` → `/v1/chat/completions` |
| `X-Forwarded-For` | Reverse proxy | `CF-Connecting-IP` (real client IP behind Cloudflare) |
| `X-Real-IP` | Reverse proxy | `CF-Connecting-IP` |
| `X-Bridge-Secret` | Passed through | Not stripped; the bridge ignores it |
| All other client headers | Passed through | Read by the bridge as in §2.2 and §5 |

### 3.3 CORS preflight

`OPTIONS` returns `204` with:

```http
Access-Control-Allow-Origin: <request-origin>
Vary: Origin
Access-Control-Allow-Methods: GET, POST, OPTIONS
Access-Control-Allow-Headers: Content-Type, Authorization, X-Requested-With, X-Session-Id, Session-Id, X-Conversation-Id, X-9r-Session-Id, X-OpenCode-Session, X-OpenCode-Session-Id, X-Session-Affinity, X-OpenCode-Client, X-OpenCode-Project
```

---

## 4. Bridge → OpenCode upstream

The bridge builds these headers itself on every inference request. The client does not send them.

### 4.1 Chat completions

```http
POST <opencode-upstream>/chat/completions HTTP/1.1
Authorization: Bearer public
Content-Type: application/json
Accept: */*
User-Agent: opencode/<channel>/<semver>/<name>
x-opencode-client: cli
x-opencode-project: <project-id>
x-opencode-session: ses_<session-id>
x-opencode-session-id: ses_<session-id>
x-session-affinity: ses_<session-id>
x-session-id: ses_<session-id>
traceparent: 00-<trace-id>-<span-id>-01
b3: <trace-id>-<span-id>-1-<parent-span-id>
```

| Header | Source | Gate anchor | Notes |
|---|---|---|---|
| `Authorization` | Constant `Bearer public` | — | Free tier only. Paid model ids are not passed through; an alias resolves to a free sibling. |
| `Content-Type` | Constant | — | |
| `Accept` | Constant `*/*` | — | Same as the CLI |
| `User-Agent` | Downstream if valid, else `OPENCODE_USER_AGENT` if valid, else identity UA | **Yes** | Missing UA, bare `opencode`, `Mozilla/5.0 …` or `curl/…` gets a 403 `FreeTierError`. The version is not checked for freshness. |
| `x-opencode-client` | Downstream (`cli`/`desktop`) or `cli` | — | |
| `x-opencode-project` | Downstream or derived | — | Never the literal `global` |
| `x-opencode-session` | Session id (§5) | **Yes** (any one session anchor) | Alone → 200 |
| `x-session-affinity` | Session id | **Yes** (any one session anchor) | Alone → 200 |
| `x-opencode-session-id` | Session id | — | Alone → 403 |
| `x-session-id` | Session id | — | |
| `traceparent` | Random per request | — | W3C trace context |
| `b3` | Random per request | — | Same trace as `traceparent` plus a parent span |

Header names: `User-Agent` keeps its conventional casing and every `x-opencode-*` header is lowercase, so there is one spelling per name.

The header set comes from `identity.js`, which refreshes it lazily from OpenCode's public source (`UPDATE_MODE=reactive`, `IDENTITY_TTL_MS`). The anchors in `GATE_ANCHOR_HEADER_NAMES` (`user-agent`, `x-opencode-session`, `x-session-affinity`) are always sent, even if the recipe stops listing them. When the recipe asks for a header that has no derivable value, it is reported as unsent rather than sent empty.

### 4.2 Model discovery

```http
GET <opencode-upstream>/models HTTP/1.1
Authorization: Bearer public
User-Agent: opencode/<channel>/<semver>/<name>
```

The catalog is cached for `OPENCODE_CATALOG_TTL_MS` (default 6 h).

### 4.3 Egress

Upstream requests go out through the configured HTTP/HTTPS proxy as a `CONNECT` tunnel, so TLS stays local and the transport fingerprint does not change. SOCKS5 is refused. An empty proxy means a direct connection.

---

## 5. Session headers

`getPersistentSessionId` takes the first header present, in this order (each value is cut to 256 characters):

| Order | Header |
|---|---|
| 1 | `X-OpenCode-Session` |
| 2 | `X-OpenCode-Session-Id` |
| 3 | `X-Session-Id` |
| 4 | `Session-Id` |
| 5 | `X-Conversation-Id` |
| 6 | `X-9r-Session-Id` |

When none is present, the bridge derives a stable session from the message content. One conversation therefore keeps one upstream session, which also helps upstream prompt-cache hits. Send one fixed id per conversation; do not change it on every turn.

---

## 6. OpenCode upstream → bridge

| Header | Used for |
|---|---|
| `x-opencode-log-id` | Correlation id for a rejected or failed request; logged and forwarded as `X-OpenCode-Log-Id` |
| `cf-ray` | Logged with upstream errors |
| `cf-placement` | Logged with upstream errors |

---

## 7. Bridge → router (response)

### 7.1 Success, streaming

```http
HTTP/1.1 200 OK
Content-Type: text/event-stream; charset=utf-8
Cache-Control: no-cache, no-transform
Connection: keep-alive
X-Accel-Buffering: no
```

### 7.2 Success, non-streaming

```http
HTTP/1.1 200 OK
Content-Type: application/json
```

### 7.3 Gate refusal

```http
HTTP/1.1 403 Forbidden
Content-Type: application/json
Retry-After: 30
X-OpenCode-Gate: ip-throttled
X-OpenCode-Log-Id: <log-id>
```

```json
{ "error": { "message": "<upstream message>", "type": "FreeTierError", "code": 403 } }
```

### 7.4 Upstream error after proxy rotation

The status code is the upstream's own (passed through); `X-OpenCode-Gate: upstream-error` is added only when it is ≥ 500.

```http
HTTP/1.1 <upstream-status>
Content-Type: application/json
X-OpenCode-Gate: upstream-error
X-OpenCode-Egress-Rotation: 3
X-OpenCode-Log-Id: <log-id>
```

### 7.5 Response headers

| Header | When | Meaning |
|---|---|---|
| `X-OpenCode-Gate: ip-throttled` | 403 and the request shape was correct | Egress IP is throttled. Change or rotate the proxy. |
| `X-OpenCode-Gate: shape-rejected` | 403 and the shape audit failed | Bridge bug: missing UA, session header or `read` tool |
| `X-OpenCode-Gate: ip-abuse` | Upstream IP abuse block | Terminal: no retry and no identity refresh, because the block is keyed to the network IP |
| `X-OpenCode-Gate: upstream-error` | Upstream status ≥ 500 | Upstream fault |
| `X-OpenCode-Log-Id` | Upstream returned `x-opencode-log-id` | Quote it in bug reports |
| `X-OpenCode-Egress-Rotation` | Error after rotating egress | Number of rotations tried (`EGRESS_ROTATE_MAX`, default 3) |
| `Retry-After` | Gate refusal | Seconds, from `GATE_RETRY_COOLDOWN_MS` (default 30000 → `30`) |
| `X-Accel-Buffering: no` | Streaming | Disables proxy buffering for SSE |
| `Content-Type` | Always | `application/json` or `text/event-stream` |

The router parses error bodies through `parseUpstreamFailure` with `providerId = opencode-free`.

---

## 8. Bridge admin endpoints

| Method | Path | Access | Headers |
|---|---|---|---|
| GET | `/` | Loopback and `PANEL_ALLOWED_HOSTS` only | Response: `Content-Type: text/html; charset=utf-8`, `Cache-Control: no-store`, `X-Frame-Options: DENY` |
| GET/HEAD | `/api/proxy` | Same | JSON |
| POST | `/api/proxy/test` | Same | `Content-Type: application/json` |
| GET | `/health` | Any | JSON: version, models, egress, identity |
| GET | `/v1/models` | Any | JSON |

The panel also checks `Host`, `Origin` and `Sec-Fetch-Site`. A cross-site or non-allowlisted request gets `403` with `Cache-Control: no-store`.

---

## 9. Bridge environment variables that affect headers

| Variable | Default | Effect |
|---|---|---|
| `OPENCODE_USER_AGENT` | Empty (identity UA) | UA override. Must have the `opencode/<channel>/<semver>/<name>` shape, or it is ignored with a warning. |
| `UPDATE_MODE` | `reactive` | When the identity (UA, header set, session format) refreshes |
| `IDENTITY_TTL_MS` | `900000` | Identity cache lifetime |
| `OPENCODE_CATALOG_TTL_MS` | `21600000` | Model catalog cache lifetime |
| `GATE_RETRY_COOLDOWN_MS` | `30000` | Source of `Retry-After` |
| `EGRESS_ROTATE_MAX` | `3` | Maximum value of `X-OpenCode-Egress-Rotation` |
| `PANEL_ALLOWED_HOSTS` | Empty | Extra `Host` values allowed into the admin panel |
| `UPSTREAM_TIMEOUT_MS` | `120000` | Upstream request timeout |
| `MAX_BODY_BYTES` | `10485760` | Request body limit |

---

## 10. Troubleshooting

| Symptom | Likely cause | Check |
|---|---|---|
| Router 401/404 instead of a bridge answer | `X-Bridge-Secret` differs between the provider and the reverse proxy | Compare both values; reload the proxy after changing it |
| 403 + `X-OpenCode-Gate: ip-throttled` | Egress IP throttled | Change the proxy in the bridge panel; `bun gate-drill.js` |
| 403 + `X-OpenCode-Gate: shape-rejected` | Missing anchor | `bun verify.js --quick`; check the UA override and the `read` tool |
| 403 + `X-OpenCode-Gate: ip-abuse` | Network flagged upstream | New egress IP; retries will not help |
| 5xx + `X-OpenCode-Gate: upstream-error` | Upstream fault | `X-OpenCode-Log-Id`, `cf-ray` in the bridge log |
| Stream arrives in one block | Buffering on the path | Keep `X-Accel-Buffering: no`; no response buffering in the proxy |
| Every turn looks like a new conversation | No stable session header | Send one fixed `X-OpenCode-Session` per conversation |

---

## 11. Rules

- Never expose `<bridge-port>` publicly. The bridge has no client authentication; the reverse-proxy secret is the only gate.
- Rotate `<bridge-secret>` in **both** places at once, the router provider headers and the reverse-proxy config. A mismatch silently sends bridge traffic to the router app.
- Do not strip the `read` tool or the session headers in any router-side transform for this provider.
- Do not set `OPENCODE_USER_AGENT` to a value outside the gate-accepted shape.
- Never commit the real secret, domain-specific proxy config or proxy credentials.

---

© 2026 **Oh My Omop** — Oh My Omop Router Gateway PRD. Licensed under [GPL-3.0](CREDITS-AND-LICENSE.md).
