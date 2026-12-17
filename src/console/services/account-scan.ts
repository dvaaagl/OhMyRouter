import { extractAccessTokenOrRaw } from "../../auth/contract.js";
import type { PostgresPool } from "../../persistence/pool.js";
import type { ProviderRegistry } from "../../providers/registry.js";
import { withEgressFetcher, type EgressFetch } from "../../proxy/transport/egress.js";
import type { ConsoleServiceResult } from "../../api/guard.js";
import { accountFetcher } from "./account-proxy.js";

/** `dead` means the provider refused the credential; `failed` covers everything that may pass later. */
export type ScanVerdict = "ok" | "dead" | "limited" | "failed" | "unsupported";

/** One scanned account. */
export interface ScanItem {
  readonly id: string;
  readonly name: string;
  readonly provider: string;
  readonly active: boolean;
  readonly verdict: ScanVerdict;
  readonly status: number | null;
  readonly latencyMs: number | null;
  readonly message: string;
}

/** A background scan and its results so far. */
export interface ScanJob {
  readonly id: string;
  readonly total: number;
  status: "running" | "done" | "stopped";
  items: ScanItem[];
  readonly startedAt: string;
}

/**
 * Classifies an account from how the provider answered its model list.
 *
 * @param models Number of models found, or null when discovery failed.
 * @param status Last HTTP status the provider returned, or null when it never answered.
 * @returns Verdict and a short explanation.
 */
export function scanVerdict(models: number | null, status: number | null): { readonly verdict: ScanVerdict; readonly message: string } {
  if (status === 401 || status === 403) return { verdict: "dead", message: "The provider refused this credential." };
  if (status === 402 || status === 429) return { verdict: "limited", message: "Out of quota or rate limited right now." };
  if (status === null) return models === null ? { verdict: "failed", message: "The provider did not answer." } : { verdict: "unsupported", message: "This provider has no live check." };
  if (models !== null && status < 400) return { verdict: "ok", message: `${models} models available.` };
  return { verdict: "failed", message: `The provider answered HTTP ${status}.` };
}

const CONCURRENCY = 4;
const MAX_ACCOUNTS = 2_000;
const MAX_JOBS = 10;

/**
 * Creates the scanner that checks stored accounts against their providers.
 *
 * It only lists models, so a scan costs no tokens, and it never changes an account by itself.
 *
 * @param pool PostgreSQL pool.
 * @param registry Provider adapters.
 * @param getCredential Decrypts an account's credential.
 * @returns Start, status and stop operations.
 */
export function createAccountScanService(pool: PostgresPool, registry: ProviderRegistry, getCredential: (accountId: string) => Promise<string | null>) {
  const jobs = new Map<string, ScanJob>();

  async function check(account: { id: string; name: string; provider: string; active: boolean }): Promise<ScanItem> {
    const base = { id: account.id, name: account.name, provider: account.provider, active: account.active };
    const adapter = registry.get(account.provider);
    if (adapter?.discoverModels === undefined) return { ...base, verdict: "unsupported", status: null, latencyMs: null, message: "This provider has no live check." };
    let status: number | null = null;
    const startedAt = performance.now();
    try {
      const stored = await getCredential(account.id);
      const credential = stored === null ? null : extractAccessTokenOrRaw(stored);
      if (credential === null || credential === "") return { ...base, verdict: "failed", status: null, latencyMs: null, message: "The stored credential could not be read." };
      const proxied = await accountFetcher(pool, account.provider, account.id);
      const egress: EgressFetch = async (url, init) => {
        const response = await (proxied === null ? fetch(url, init) : proxied(url, init));
        status = response.status;
        return response;
      };
      const models = await withEgressFetcher(egress, async () => (await adapter.discoverModels?.({ credential, signal: AbortSignal.timeout(20_000) })) ?? null);
      return { ...base, ...scanVerdict(models?.length ?? null, status), status, latencyMs: Math.round(performance.now() - startedAt) };
    } catch {
      // Provider errors can quote the credential, so only the verdict is reported.
      return { ...base, ...scanVerdict(null, status), status, latencyMs: Math.round(performance.now() - startedAt) };
    }
  }

  return {
    /**
     * Lists providers that have API-key accounts, so a scan can target one of them.
     *
     * @returns Provider ids with their account counts, largest first.
     */
    async providers(): Promise<Array<{ provider: string; accounts: number; active: number }>> {
      const rows = (await pool`SELECT provider, count(*)::int AS accounts, count(*) FILTER (WHERE active)::int AS active
        FROM provider_accounts WHERE credential_kind = 'api_key' GROUP BY provider ORDER BY count(*) DESC, provider`) as unknown as Array<{ provider: string; accounts: number; active: number }>;
      return rows.map((row) => ({ provider: String(row.provider), accounts: Number(row.accounts), active: Number(row.active) }));
    },
    /**
     * Starts a scan in the background.
     *
     * @param body Optional `provider` to scan only that provider's accounts.
     * @returns The new job.
     */
    async start(body: unknown): Promise<ConsoleServiceResult> {
      if ([...jobs.values()].some((job) => job.status === "running")) return { ok: false, status: 409, message: "a scan is already running" };
      const raw = (body as { provider?: unknown } | null)?.provider;
      const provider = typeof raw === "string" && raw.trim() !== "" ? raw.trim() : null;
      // OAuth accounts have their own check on the Quota page, which also refreshes their token.
      const accounts = (await pool`SELECT id, name, provider, active FROM provider_accounts WHERE credential_kind = 'api_key' AND (${provider}::text IS NULL OR provider = ${provider}) ORDER BY provider, priority, id LIMIT ${MAX_ACCOUNTS}`) as unknown as Array<{ id: string; name: string; provider: string; active: boolean }>;
      const job: ScanJob = { id: crypto.randomUUID(), total: accounts.length, status: accounts.length === 0 ? "done" : "running", items: [], startedAt: new Date().toISOString() };
      jobs.set(job.id, job);
      while (jobs.size > MAX_JOBS) jobs.delete(jobs.keys().next().value as string);
      const queue = accounts.map((row) => ({ id: String(row.id), name: String(row.name), provider: String(row.provider), active: row.active === true }));
      const worker = async (): Promise<void> => {
        for (let next = queue.shift(); next !== undefined && job.status === "running"; next = queue.shift()) job.items.push(await check(next));
      };
      void Promise.all(Array.from({ length: CONCURRENCY }, worker)).then(() => {
        if (job.status === "running") job.status = "done";
      });
      return { ok: true, status: 202, data: job };
    },
    /**
     * @param id Job id.
     * @returns The job, or null when unknown.
     */
    status(id: string): ScanJob | null {
      return jobs.get(id) ?? null;
    },
    /**
     * Stops a scan after the checks already in flight.
     *
     * @param id Job id.
     * @returns The job, or null when unknown.
     */
    stop(id: string): ScanJob | null {
      const job = jobs.get(id);
      if (job?.status === "running") job.status = "stopped";
      return job ?? null;
    },
  };
}
