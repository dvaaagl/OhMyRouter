// Base sidecar connecting Oh My Omop to your licensed "PG Saweria Webhook" package.
// The package is not part of this repository: its license forbids redistribution.
// Install it outside the repo and point PG_SAWERIA_PATH at it. See README.md.
const { createServer } = require("node:http");
const { createHmac, timingSafeEqual } = require("node:crypto");
const { readFileSync } = require("node:fs");
const path = require("node:path");

const required = ["PG_SAWERIA_PATH", "SAWERIA_USERNAME", "PAYMENT_WEBHOOK_SECRET", "WEBHOOK_URL"];
for (const name of required) {
  if (!process.env[name]) throw new Error(`${name} is required`);
}
const secret = process.env.PAYMENT_WEBHOOK_SECRET;
if (secret.length < 32) throw new Error("PAYMENT_WEBHOOK_SECRET must be at least 32 characters");

const { SaweriaWebhookGateway } = require(path.resolve(process.env.PG_SAWERIA_PATH, "src/gateway"));

const gateway = new SaweriaWebhookGateway({
  saweriaUsername: process.env.SAWERIA_USERNAME,
  webhookUrl: process.env.WEBHOOK_URL,
  webhookSecret: secret,
  // Unpaid invoices tracked here are lost if this process restarts; keep it running during payments.
  paymentTimeout: Number(process.env.INVOICE_TIMEOUT_MS || 15 * 60 * 1000),
});

const signatureOk = (rawBody, signature) => {
  const expected = Buffer.from(`sha256=${createHmac("sha256", secret).update(rawBody).digest("hex")}`);
  const received = Buffer.from(String(signature || ""));
  return expected.length === received.length && timingSafeEqual(expected, received);
};

const reply = (res, status, body) => {
  res.writeHead(status, { "content-type": "application/json" });
  res.end(JSON.stringify(body));
};

const server = createServer((req, res) => {
  if (req.method === "GET" && req.url === "/health") return reply(res, 200, { ok: true, pending: gateway.pendingCount });
  if (req.method !== "POST" || req.url !== "/invoices") return reply(res, 404, { error: "not found" });
  let rawBody = "";
  req.on("data", (chunk) => {
    rawBody += chunk;
    if (rawBody.length > 16384) req.destroy();
  });
  req.on("end", async () => {
    if (!signatureOk(rawBody, req.headers["x-omop-signature"])) return reply(res, 401, { error: "invalid signature" });
    try {
      const { orderId, amount, meta } = JSON.parse(rawBody);
      const invoice = await gateway.createInvoice({ orderId, amount, meta });
      reply(res, 201, {
        transactionId: invoice.transactionId,
        amount: invoice.amount,
        expiresAt: invoice.expiresAt,
        qrPngBase64: readFileSync(invoice.qrImagePath).toString("base64"),
      });
    } catch (error) {
      console.error("[saweria-gateway] invoice failed:", error.message);
      reply(res, 502, { error: "invoice failed" });
    }
  });
});

// Binds to loopback by default: nothing outside this machine should reach it.
server.listen(Number(process.env.PORT || 4100), process.env.HOST || "127.0.0.1", () => {
  console.log(`[saweria-gateway] listening for ${process.env.SAWERIA_USERNAME}`);
});

for (const signal of ["SIGINT", "SIGTERM"]) {
  process.on(signal, () => {
    gateway.shutdown();
    server.close(() => process.exit(0));
  });
}
