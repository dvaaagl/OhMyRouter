# Saweria QRIS gateway (base)

Sidecar between Oh My Omop and your licensed **PG Saweria Webhook** package. The package itself is not in this repository because its license forbids redistribution.

```text
Telegram bot ──POST /invoices (signed)──► this sidecar ──► PG Saweria ──► saweria.co
Buyer scans QR and pays
Oh My Omop ◄──POST /v1/payments/webhook (signed)── PG Saweria, after it detects payment
```

## Setup

1. Extract `PG Saweria Webhook.zip` outside this repository and run `npm install` there.
2. Generate one shared secret, for example with `openssl rand -hex 32`.
3. Start the sidecar:

   ```sh
   PG_SAWERIA_PATH=/opt/pg-saweria-webhook \
   SAWERIA_USERNAME=omop \
   PAYMENT_WEBHOOK_SECRET=<secret> \
   WEBHOOK_URL=https://your.domain/v1/payments/webhook \
   node deploy/saweria-gateway/server.js
   ```

4. Set these on Oh My Omop and restart it:

   ```dotenv
   PAYMENT_GATEWAY_URL=http://127.0.0.1:4100
   PAYMENT_WEBHOOK_SECRET=<same secret>
   ```

Without these variables the bot uses a static QRIS image and admin review.

## Before going live

- **Test with a real small payment.** The package treats an empty `qr_string` as paid. Also let one invoice expire unpaid and confirm no key is delivered.
- **This is not an official Saweria API.** The package reads a public page and posts to Saweria's donation endpoint with browser-like headers and generated donor details, so it can break without notice. Check that this use fits Saweria's terms.
- **Keep one instance running.** Invoices are tracked in memory, so a restart during a payment loses that invoice's notification. Such orders need manual checking against your Saweria dashboard.
- **Keep it private.** Leave `HOST` on loopback and never expose port 4100 publicly.
