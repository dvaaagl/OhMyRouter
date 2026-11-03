import type { PostgresPool } from "../../persistence/pool.js";
import { createRelaySecretService } from "../../relay/secret.js";

const VERCEL_API = "https://api.vercel.com";
const CF_API = "https://api.cloudflare.com/client/v4";
const CF_AUTH_ERROR_CODES = new Set([6003, 6103, 6111, 9106, 9109, 10000, 10001]);
const MAX_BULK = 100;
const MAX_WORKERS = 10;
const JOB_TTL_MS = 60 * 60 * 1000;
const MAX_JOBS = 100;
const POLL_INTERVAL_MS = 3000;
const POLL_ATTEMPTS = 40;

/**
 * Renders the relay handler. Requests must carry the shared secret, so the deployment
 * is not an open proxy for whoever finds its URL.
 *
 * @param secret Shared relay secret.
 * @returns JavaScript source of an async request handler.
 */
export function relayHandlerSource(secret: string): string {
  return `async function handler(request) {
  const json = (status, message) => new Response(JSON.stringify({ error: message }), { status, headers: { "content-type": "application/json" } });
  if (request.headers.get("x-relay-secret") !== ${JSON.stringify(secret)}) return json(401, "Invalid relay secret");
  const target = request.headers.get("x-relay-target");
  const path = request.headers.get("x-relay-path") || "/";
  if (!target) return json(400, "Missing x-relay-target header");
  let url;
  try {
    url = new URL(target);
    if (url.protocol !== "https:" || url.username || url.password || !path.startsWith("/")) throw new Error("invalid");
    url = new URL(path, url.origin);
  } catch {
    return json(400, "Invalid relay target");
  }
  const headers = new Headers(request.headers);
  for (const name of [...headers.keys()]) {
    if (name === "host" || name === "connection" || name.startsWith("x-relay-") || name === "x-upstream-path" || name.startsWith("x-forwarded-") || name.startsWith("x-vercel-") || name.startsWith("cf-") || name === "x-real-ip") headers.delete(name);
  }
  const hasBody = request.method !== "GET" && request.method !== "HEAD";
  const response = await fetch(url.toString(), { method: request.method, headers, body: hasBody ? request.body : undefined, redirect: "manual", ...(hasBody ? { duplex: "half" } : {}) });
  return new Response(response.body, { status: response.status, headers: response.headers });
}`;
}

/** Files of one Vercel relay deployment. */
export function vercelRelayFiles(secret: string): Array<{ file: string; data: string }> {
  return [
    { file: "api/relay.js", data: `export const config = { runtime: "edge" };\n\n${relayHandlerSource(secret)}\n\nexport default handler;\n` },
    { file: "package.json", data: JSON.stringify({ name: "omop-relay", version: "1.0.0" }) },
    { file: "vercel.json", data: JSON.stringify({ rewrites: [{ source: "/(.*)", destination: "/api/relay" }] }) },
  ];
}

/** Source of one Cloudflare Worker relay module. */
export function cloudflareRelayScript(secret: string): string {
  return `${relayHandlerSource(secret)}\n\nexport default { fetch: handler };\n`;
}

/** One line of the bulk Cloudflare input. */
export interface CfAccount {
  readonly label: string;
  readonly accountId: string;
  readonly token: string;
  readonly domain: string | null;
}

/**
 * Parses bulk accounts, one `name/email|accountID|apiToken[|domain]` per line.
 *
 * @param input Textarea value.
 * @returns Valid accounts and per-line errors. Errors never repeat the line, which holds a token.
 */
export function parseCfAccounts(input: string): { readonly accounts: CfAccount[]; readonly errors: string[] } {
  const accounts: CfAccount[] = [];
  const errors: string[] = [];
  input.split(/\r?\n/).forEach((raw, index) => {
    const line = raw.trim();
    if (line === "") return;
    const parts = line.split("|").map((part) => part.trim());
    const [label, accountId, token, domain] = parts;
    if (parts.length < 3 || parts.length > 4 || !label || !accountId || !token) {
      errors.push(`line ${index + 1}: expected name|accountID|apiToken[|domain]`);
      return;
    }
    accounts.push({ label, accountId, token, domain: domain || null });
  });
  return { accounts, errors };
}

/** Result of one relay in a job. */
export interface RelayResult {
  readonly name: string;
  state: "pending" | "running" | "done" | "failed";
  url: string;
  error: string;
}

/** A deployment job the console polls. */
export interface RelayJob {
  readonly id: string;
  readonly kind: "vercel" | "cloudflare";
  readonly total: number;
  readonly createdAt: number;
  status: "running" | "completed";
  readonly results: RelayResult[];
}

type Fetch = typeof fetch;

const sanitize = (message: string, secrets: readonly string[]): string => secrets.reduce((text, secret) => (secret === "" ? text : text.replaceAll(secret, "***")), message).slice(0, 300);

async function vercelCall(fetchImpl: Fetch, token: string, path: string, init: RequestInit = {}): Promise<Record<string, any>> { // Vercel JSON; callers read known fields.
  const response = await fetchImpl(`${VERCEL_API}${path}`, { ...init, headers: { authorization: `Bearer ${token}`, "content-type": "application/json" }, signal: AbortSignal.timeout(30_000) });
  const body = (await response.json().catch(() => ({}))) as Record<string, any>;
  if (!response.ok) throw new Error(`Vercel ${response.status}: ${String(body.error?.message ?? "request failed")}`);
  return body;
}

interface CfEnvelope {
  readonly success?: boolean;
  readonly errors?: ReadonlyArray<{ readonly code?: number; readonly message?: string }>;
  readonly result?: unknown;
}

/** Calls Cloudflare with a scoped token, falling back to a Global API Key when the label is an email. */
async function cfCall(fetchImpl: Fetch, account: CfAccount, path: string, init: RequestInit = {}): Promise<CfEnvelope> {
  const send = async (auth: Record<string, string>): Promise<CfEnvelope> => {
    const headers = new Headers(init.headers);
    for (const [name, value] of Object.entries(auth)) headers.set(name, value);
    const response = await fetchImpl(`${CF_API}${path}`, { ...init, headers, signal: AbortSignal.timeout(30_000) });
    return ((await response.json().catch(() => ({ success: false, errors: [{ code: 10000, message: "non-JSON response" }] }))) as CfEnvelope);
  };
  const first = await send({ authorization: `Bearer ${account.token}` });
  const authFailed = first.success !== true && (first.errors ?? []).some((error) => CF_AUTH_ERROR_CODES.has(error.code ?? 0));
  if (!authFailed || !account.label.includes("@")) return first;
  return send({ "x-auth-email": account.label, "x-auth-key": account.token });
}

const cfError = (envelope: CfEnvelope): string => {
  const error = envelope.errors?.[0];
  return `Cloudflare ${error?.code ?? "error"}: ${error?.message ?? "request failed"}`;
};

async function activeZones(fetchImpl: Fetch, account: CfAccount): Promise<Array<{ id: string; name: string }>> {
  const envelope = await cfCall(fetchImpl, account, `/zones?per_page=50&status=active&account.id=${encodeURIComponent(account.accountId)}`);
  if (envelope.success !== true) throw new Error(`zone: ${cfError(envelope)}`);
  return Array.isArray(envelope.result) ? (envelope.result as Array<{ id: string; name: string }>) : [];
}

const randomSuffix = (): string => crypto.randomUUID().replaceAll("-", "").slice(0, 6);

/**
 * Creates the relay deployment service. Platform tokens are used for one run and never stored.
 *
 * @param pool PostgreSQL pool.
 * @param onMutation Called after relays are added to the proxy pool.
 * @param fetchImpl Injectable fetch for tests.
 * @param pollIntervalMs Injectable delay between Vercel status checks.
 * @returns Service operations.
 */
export function createRelayDeployService(pool: PostgresPool, onMutation: () => void, fetchImpl: Fetch = fetch, pollIntervalMs = POLL_INTERVAL_MS) {
  const jobs = new Map<string, RelayJob>();
  const secrets = createRelaySecretService(pool);

  /** Uses the existing shared secret, creating one on first deployment. */
  const ensureSecret = async (): Promise<string> => {
    const existing = await secrets.getSecret();
    if (existing !== null) return existing;
    const created = `${crypto.randomUUID()}${crypto.randomUUID()}`.replaceAll("-", "");
    const saved = await secrets.update({ secret: created });
    if (!saved.ok) throw new Error("could not store the relay secret");
    return created;
  };

  const newJob = (kind: RelayJob["kind"], names: readonly string[]): RelayJob => {
    const now = Date.now();
    for (const [id, job] of jobs) if (job.createdAt < now - JOB_TTL_MS || jobs.size >= MAX_JOBS) jobs.delete(id);
    const job: RelayJob = { id: `rj_${crypto.randomUUID()}`, kind, total: names.length, createdAt: now, status: "running", results: names.map((name) => ({ name, state: "pending", url: "", error: "" })) };
    jobs.set(job.id, job);
    return job;
  };

  /** A deployed relay must refuse requests without the secret before it may carry traffic. */
  const assertRelayLive = async (url: string): Promise<void> => {
    let status = 0;
    for (let attempt = 0; attempt < 5; attempt += 1) {
      const response = await fetchImpl(url, { signal: AbortSignal.timeout(15_000) }).catch(() => null);
      status = response?.status ?? 0;
      if (status === 401) return;
      await Bun.sleep(pollIntervalMs);
    }
    throw new Error(`relay did not answer as expected (HTTP ${status})`);
  };

  const saveRelay = async (name: string, url: string): Promise<void> => {
    const host = new URL(url).hostname;
    await pool`INSERT INTO proxies (id, name, protocol, is_relay, host, port, active) VALUES (${crypto.randomUUID()}, ${name}, 'https', true, ${host}, 443, true)`;
    onMutation();
  };

  const runEach = async <T>(job: RelayJob, items: readonly T[], workers: number, work: (item: T, result: RelayResult) => Promise<string>, secretsOf: (item: T) => string[]): Promise<void> => {
    let next = 0;
    const worker = async (): Promise<void> => {
      for (;;) {
        const index = next;
        next += 1;
        const item = items[index];
        const result = job.results[index];
        if (item === undefined || result === undefined) return;
        result.state = "running";
        try {
          result.url = await work(item, result);
          result.state = "done";
        } catch (error) {
          result.state = "failed";
          result.error = sanitize(error instanceof Error ? error.message : String(error), secretsOf(item));
        }
      }
    };
    await Promise.all(Array.from({ length: Math.min(workers, items.length) }, worker));
    job.status = "completed";
  };

  const deployVercel = async (token: string, teamId: string | null, name: string, secret: string): Promise<string> => {
    const team = teamId === null ? "" : `?teamId=${encodeURIComponent(teamId)}`;
    const created = await vercelCall(fetchImpl, token, `/v13/deployments${team}`, { method: "POST", body: JSON.stringify({ name, target: "production", files: vercelRelayFiles(secret), projectSettings: { framework: null } }) });
    await vercelCall(fetchImpl, token, `/v9/projects/${encodeURIComponent(name)}${team}`, { method: "PATCH", body: JSON.stringify({ ssoProtection: null }) });
    for (let attempt = 0; attempt < POLL_ATTEMPTS; attempt += 1) {
      const state = await vercelCall(fetchImpl, token, `/v13/deployments/${encodeURIComponent(String(created.id))}${team}`);
      if (state.readyState === "READY") {
        const host = (Array.isArray(state.alias) ? state.alias[0] : null) ?? state.url;
        if (typeof host !== "string") throw new Error("Vercel returned no deployment URL");
        const url = `https://${host}`;
        await assertRelayLive(url);
        await saveRelay(name, url);
        return url;
      }
      if (state.readyState === "ERROR" || state.readyState === "CANCELED") throw new Error(`Vercel deployment ${String(state.readyState).toLowerCase()}`);
      await Bun.sleep(pollIntervalMs);
    }
    throw new Error("Vercel deployment did not finish within 2 minutes");
  };

  const deployCloudflare = async (account: CfAccount, name: string, secret: string): Promise<string> => {
    const zones = await activeZones(fetchImpl, account);
    const zone = account.domain === null ? zones[0] : zones.find((row) => row.name === account.domain);
    if (zone === undefined) throw new Error(account.domain === null ? "account has no active zone" : `zone ${account.domain} not found in this account`);
    const form = new FormData();
    form.set("metadata", JSON.stringify({ main_module: "worker.js", compatibility_date: "2025-01-01" }));
    form.set("worker.js", new Blob([cloudflareRelayScript(secret)], { type: "application/javascript+module" }), "worker.js");
    const upload = await cfCall(fetchImpl, account, `/accounts/${encodeURIComponent(account.accountId)}/workers/scripts/${encodeURIComponent(name)}`, { method: "PUT", body: form });
    if (upload.success !== true) throw new Error(`upload: ${cfError(upload)}`);
    const hostname = `${name}.${zone.name}`;
    const attached = await cfCall(fetchImpl, account, `/accounts/${encodeURIComponent(account.accountId)}/workers/domains`, {
      method: "PUT",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ hostname, service: name, environment: "production", zone_id: zone.id }),
    });
    if (attached.success !== true) throw new Error(`domain: ${cfError(attached)}`);
    const url = `https://${hostname}`;
    await assertRelayLive(url);
    await saveRelay(name, url);
    return url;
  };

  return {
    /** Starts deploying Vercel relays; the run continues after this returns. */
    async startVercel(body: unknown): Promise<{ ok: boolean; status: number; data?: unknown; message?: string }> {
      const v = (body ?? {}) as Record<string, unknown>;
      const token = typeof v.token === "string" ? v.token.trim() : "";
      if (token === "") return { ok: false, status: 400, message: "Vercel token is required" };
      const count = Number(v.count ?? 1);
      if (!Number.isInteger(count) || count < 1 || count > MAX_BULK) return { ok: false, status: 400, message: `count must be between 1 and ${MAX_BULK}` };
      const prefix = typeof v.prefix === "string" && /^[a-z0-9-]{1,40}$/.test(v.prefix) ? v.prefix : "omop-relay";
      const teamId = typeof v.teamId === "string" && v.teamId.trim() !== "" ? v.teamId.trim() : null;
      const secret = await ensureSecret();
      const batch = randomSuffix();
      const names = Array.from({ length: count }, (_, index) => `${prefix}-${batch}-${index + 1}`);
      const job = newJob("vercel", names);
      void runEach(job, names, 3, (name) => deployVercel(token, teamId, name, secret), () => [token, secret]);
      return { ok: true, status: 202, data: { jobId: job.id, total: count } };
    },

    /** Starts deploying Cloudflare relays, one per account line. */
    async startCloudflare(body: unknown): Promise<{ ok: boolean; status: number; data?: unknown; message?: string }> {
      const v = (body ?? {}) as Record<string, unknown>;
      const { accounts, errors } = parseCfAccounts(typeof v.accounts === "string" ? v.accounts : "");
      if (errors.length > 0) return { ok: false, status: 400, message: errors.slice(0, 5).join("; ") };
      if (accounts.length === 0) return { ok: false, status: 400, message: "no valid accounts: expected name|accountID|apiToken, one per line" };
      if (accounts.length > MAX_BULK) return { ok: false, status: 400, message: `at most ${MAX_BULK} accounts per run` };
      const prefix = typeof v.prefix === "string" && /^[a-z0-9-]{1,40}$/.test(v.prefix) ? v.prefix : "cloudflare-relay";
      const workers = Math.min(MAX_WORKERS, Math.max(1, Number.isInteger(v.workers) ? (v.workers as number) : MAX_WORKERS));
      const secret = await ensureSecret();
      const batch = randomSuffix();
      const names = accounts.map((_, index) => `${prefix}-${batch}-${index + 1}`);
      const job = newJob("cloudflare", names);
      const items = accounts.map((account, index) => ({ account, name: names[index] as string }));
      void runEach(job, items, workers, ({ account, name }) => deployCloudflare(account, name, secret), ({ account }) => [account.token, secret]);
      return { ok: true, status: 202, data: { jobId: job.id, total: accounts.length, workers } };
    },

    /** Reports each account's readiness without changing anything. */
    async testCloudflare(body: unknown): Promise<{ ok: boolean; status: number; data?: unknown; message?: string }> {
      const v = (body ?? {}) as Record<string, unknown>;
      const { accounts, errors } = parseCfAccounts(typeof v.accounts === "string" ? v.accounts : "");
      if (errors.length > 0) return { ok: false, status: 400, message: errors.slice(0, 5).join("; ") };
      if (accounts.length === 0) return { ok: false, status: 400, message: "no valid accounts: expected name|accountID|apiToken, one per line" };
      const results: Array<{ label: string; ready: boolean; verdict: string; zones: string[] }> = [];
      let next = 0;
      await Promise.all(Array.from({ length: Math.min(MAX_WORKERS, accounts.length) }, async () => {
        for (;;) {
          const account = accounts[next];
          next += 1;
          if (account === undefined) return;
          const access = await cfCall(fetchImpl, account, `/accounts/${encodeURIComponent(account.accountId)}`).catch(() => null);
          if (access === null) {
            results.push({ label: account.label, ready: false, verdict: "Cloudflare could not be reached", zones: [] });
            continue;
          }
          if (access.success !== true) {
            const code = access.errors?.[0]?.code;
            results.push({ label: account.label, ready: false, verdict: code === 9109 ? "Account ID does not match this token" : `Token rejected (${sanitize(cfError(access), [account.token])})`, zones: [] });
            continue;
          }
          const zones = await activeZones(fetchImpl, account).catch(() => null);
          if (zones === null) results.push({ label: account.label, ready: false, verdict: "Token cannot read zones", zones: [] });
          else if (zones.length === 0) results.push({ label: account.label, ready: false, verdict: "Account has no active zone", zones: [] });
          else results.push({ label: account.label, ready: true, verdict: "Ready to deploy", zones: zones.map((zone) => zone.name) });
        }
      }));
      return { ok: true, status: 200, data: { results } };
    },

    status(id: string): RelayJob | null {
      return jobs.get(id) ?? null;
    },
  };
}
