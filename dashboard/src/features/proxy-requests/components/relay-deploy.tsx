import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useEffect, useState } from "react";
import { CheckCircle2, Cloud, Rocket, Triangle, XCircle } from "lucide-react";

import { Badge } from "../../../components/ui/badge";
import { Button } from "../../../components/ui/button";
import { Card, CardHeader } from "../../../components/ui/card";
import { Input, Label } from "../../../components/ui/input";
import { apiGet, apiPost } from "../../../lib/api";
import { getErrorMessage } from "../../../lib/helpers.js";
import { toast } from "../../../lib/toast";

type Platform = "vercel" | "cloudflare";

interface RelayJob {
  readonly id: string;
  readonly total: number;
  readonly status: "running" | "completed";
  readonly results: ReadonlyArray<{ readonly name: string; readonly state: "pending" | "running" | "done" | "failed" | "skipped"; readonly url: string; readonly error: string }>;
  readonly team?: string | null;
  readonly pausedUntil?: number | null;
  readonly stopped?: keyof typeof STOPPED;
}

interface ImportResult {
  readonly team: string | null;
  readonly projects: number;
  readonly added: number;
  readonly existing: number;
  readonly open: number;
  readonly repair: readonly string[];
  readonly complete: boolean;
}

const STOPPED = {
  project_limit: "This Vercel account reached its project limit. Use another account or delete old projects.",
  daily_limit: "Vercel's deployment limit is reached for now. Try again later, then use Find existing relays to finish the rest.",
  invalid_token: "Vercel rejected the token while deploying. Create a new one and use Find existing relays to finish the rest.",
  timeout: "The job reached its 45 minute limit. Use Find existing relays to finish the rest.",
} as const;

interface CredentialResult {
  readonly label: string;
  readonly ready: boolean;
  readonly verdict: string;
  readonly zones: readonly string[];
}

const textareaClass = "min-h-[120px] w-full rounded-xl border border-[var(--inner-border)] bg-[var(--bg-1)] p-3 font-mono text-xs";

/** Deploys Vercel and Cloudflare relays into the proxy pool from the admin console. */
export function RelayDeploySection() {
  const queryClient = useQueryClient();
  const [platform, setPlatform] = useState<Platform>("vercel");
  const [token, setToken] = useState("");
  const [teamId, setTeamId] = useState("");
  const [count, setCount] = useState("1");
  const [prefix, setPrefix] = useState("");
  const [accounts, setAccounts] = useState("");
  const [jobId, setJobId] = useState<string | null>(null);
  const [credentials, setCredentials] = useState<readonly CredentialResult[]>([]);
  const [imported, setImported] = useState<ImportResult | null>(null);

  const job = useQuery({
    queryKey: ["relay-job", jobId],
    queryFn: () => apiGet<RelayJob>(`/proxies/relay/jobs/${jobId}`),
    enabled: jobId !== null,
    refetchInterval: (query) => (query.state.data?.status === "completed" ? false : 2000),
  });
  const finished = job.data?.status === "completed";
  useEffect(() => {
    if (finished) void queryClient.invalidateQueries();
  }, [finished, queryClient]);

  const deploy = useMutation({
    mutationFn: (projectNames?: readonly string[]) => (platform === "vercel"
      ? apiPost<{ jobId: string }>("/proxies/relay/vercel", { token, teamId, count: Number(count), ...(projectNames === undefined ? {} : { projectNames }), ...(prefix === "" ? {} : { prefix }) })
      : apiPost<{ jobId: string }>("/proxies/relay/cloudflare", { accounts, ...(prefix === "" ? {} : { prefix }) })),
    onSuccess: (result) => {
      setJobId(result.jobId);
      // Tokens are only needed for this run, so they leave the form immediately.
      setToken("");
      setAccounts("");
      setCredentials([]);
      setImported(null);
    },
    onError: (error) => toast.error(getErrorMessage(error)),
  });
  const find = useMutation({
    mutationFn: () => apiPost<ImportResult>("/proxies/relay/vercel/import", { token, teamId }),
    onSuccess: (result) => {
      setImported(result);
      // The token stays only while the projects below still need it.
      if (result.repair.length === 0) setToken("");
      void queryClient.invalidateQueries();
    },
    onError: (error) => toast.error(getErrorMessage(error)),
  });
  const test = useMutation({
    mutationFn: () => apiPost<{ results: CredentialResult[] }>("/proxies/relay/cloudflare/test", { accounts }),
    onSuccess: (result) => setCredentials(result.results),
    onError: (error) => toast.error(getErrorMessage(error)),
  });

  const running = deploy.isPending || (jobId !== null && !finished);
  const ready = platform === "vercel" ? token.trim() !== "" : accounts.trim() !== "";
  const done = job.data?.results.filter((row) => row.state === "done").length ?? 0;
  const skipped = job.data?.results.filter((row) => row.state === "skipped").length ?? 0;
  const failed = job.data?.results.filter((row) => row.state === "failed").length ?? 0;

  return (
    <Card>
      <CardHeader title="Deploy Relay" sub="Create relays on Vercel or Cloudflare and add them to the proxy pool. Tokens are used once and never stored." icon={Rocket} />
      <div className="space-y-3 px-4 pb-4">
        <div role="tablist" aria-label="Relay platform" className="flex gap-2">
          <Button type="button" role="tab" aria-selected={platform === "vercel"} variant={platform === "vercel" ? "default" : "secondary"} size="sm" onClick={() => setPlatform("vercel")}><Triangle size={12} /> Vercel</Button>
          <Button type="button" role="tab" aria-selected={platform === "cloudflare"} variant={platform === "cloudflare" ? "default" : "secondary"} size="sm" onClick={() => setPlatform("cloudflare")}><Cloud size={12} /> Cloudflare Bulk</Button>
        </div>

        {platform === "vercel" ? (
          <div className="grid gap-3 md:grid-cols-4">
            <div className="md:col-span-2"><Label htmlFor="relay-token">Vercel token</Label><Input id="relay-token" type="password" autoComplete="off" value={token} onChange={(event) => setToken(event.target.value)} /></div>
            <div><Label htmlFor="relay-team">Team (optional)</Label><Input id="relay-team" placeholder="Found automatically" value={teamId} onChange={(event) => setTeamId(event.target.value)} /></div>
            <div><Label htmlFor="relay-count">Number of relays</Label><Input id="relay-count" type="number" min={1} max={100} value={count} onChange={(event) => setCount(event.target.value)} /></div>
          </div>
        ) : (
          <div>
            <Label htmlFor="relay-accounts">Accounts, one per line</Label>
            <textarea id="relay-accounts" autoComplete="off" spellCheck={false} className={textareaClass} placeholder="name-or-email|accountID|apiToken|optional-domain.com" value={accounts} onChange={(event) => setAccounts(event.target.value)} />
            <p className="mt-1 text-xs text-[var(--text-3)]">Each account needs an active domain. Token permissions: Account Settings Read, Zone Read, DNS Edit, Workers Scripts Edit.</p>
          </div>
        )}

        <div className="flex flex-wrap items-end gap-2">
          <div className="min-w-[200px]"><Label htmlFor="relay-prefix">Name prefix (optional)</Label><Input id="relay-prefix" placeholder={platform === "vercel" ? "omop-relay" : "cloudflare-relay"} value={prefix} onChange={(event) => setPrefix(event.target.value.toLowerCase())} /></div>
          {platform === "cloudflare" && <Button type="button" variant="secondary" disabled={!ready || test.isPending} onClick={() => test.mutate()}>{test.isPending ? "Checking…" : "Test credentials"}</Button>}
          {platform === "vercel" && <Button type="button" variant="secondary" disabled={!ready || running || find.isPending} onClick={() => find.mutate()}>{find.isPending ? "Checking projects…" : "Find existing relays"}</Button>}
          <Button type="button" disabled={!ready || running || find.isPending} onClick={() => deploy.mutate(undefined)}><Rocket size={12} /> {running ? "Deploying…" : "Deploy"}</Button>
        </div>

        {platform === "vercel" && <p className="text-xs text-[var(--text-3)]">Create a token at vercel.com/account/tokens. Its team is found automatically.</p>}

        {imported !== null && platform === "vercel" && (
          <div role="status" className="space-y-2 rounded-xl border border-[var(--inner-border)] p-3 text-sm">
            <p><b>{imported.added} added</b>, {imported.existing} already in the pool, out of {imported.projects} projects{imported.team === null ? "" : ` in ${imported.team}`}.{imported.complete ? "" : " Not every project could be checked in time."}</p>
            {imported.open > 0 && <p className="text-[var(--orange)]">{imported.open} of these relays have no secret, so anyone who knows their address can use them.</p>}
            {imported.repair.length > 0 && <div className="flex flex-wrap items-center justify-between gap-2"><p className="min-w-0 flex-1">{imported.repair.length} relay projects are empty, locked or use another secret. Fixing puts this router's relay on them.</p><Button type="button" size="sm" disabled={!ready || running} onClick={() => deploy.mutate(imported.repair.slice(0, 100))}>Fix {Math.min(100, imported.repair.length)} projects</Button></div>}
          </div>
        )}

        {credentials.length > 0 && (
          <ul className="divide-y divide-white/5 rounded-xl border border-[var(--inner-border)]">
            {credentials.map((row) => (
              <li key={row.label} className="flex flex-wrap items-center justify-between gap-2 px-3 py-2 text-sm">
                <span className="font-mono text-xs">{row.label}</span>
                <span className="text-xs text-[var(--text-2)]">{row.zones.join(", ")}</span>
                <Badge tone={row.ready ? "ok" : "err"}>{row.verdict}</Badge>
              </li>
            ))}
          </ul>
        )}

        {job.data !== undefined && (
          <div className="rounded-xl border border-[var(--inner-border)]">
            <p role="status" className="border-b border-white/5 px-3 py-2 text-sm font-semibold">{finished ? `Finished: ${done} added, ${failed} failed${skipped === 0 ? "" : `, ${skipped} not started`}` : `Deploying ${done + failed} of ${job.data.total}${job.data.team ? ` in ${job.data.team}` : ""}…`}</p>
            {!finished && typeof job.data.pausedUntil === "number" && <p className="border-b border-white/5 px-3 py-2 text-xs text-[var(--orange)]">Vercel asked to slow down. Continues by itself at {new Date(job.data.pausedUntil).toLocaleTimeString()}.</p>}
            {job.data.stopped !== undefined && <p className="border-b border-white/5 px-3 py-2 text-xs text-[var(--orange)]">{STOPPED[job.data.stopped]}</p>}
            <ul className="max-h-64 divide-y divide-white/5 overflow-auto">
              {job.data.results.map((row) => (
                <li key={row.name} className="flex flex-wrap items-center gap-2 px-3 py-2 text-xs">
                  {row.state === "done" ? <CheckCircle2 size={14} className="text-[var(--green)]" aria-hidden="true" /> : row.state === "failed" ? <XCircle size={14} className="text-[var(--red)]" aria-hidden="true" /> : null}
                  <span className="font-mono">{row.name}</span>
                  <span className="min-w-0 flex-1 break-all text-[var(--text-2)]">{row.state === "failed" ? row.error : row.url || row.state}</span>
                </li>
              ))}
            </ul>
          </div>
        )}
      </div>
    </Card>
  );
}
