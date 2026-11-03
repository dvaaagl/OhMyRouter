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
  readonly results: ReadonlyArray<{ readonly name: string; readonly state: "pending" | "running" | "done" | "failed"; readonly url: string; readonly error: string }>;
}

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
    mutationFn: () => (platform === "vercel"
      ? apiPost<{ jobId: string }>("/proxies/relay/vercel", { token, teamId, count: Number(count), ...(prefix === "" ? {} : { prefix }) })
      : apiPost<{ jobId: string }>("/proxies/relay/cloudflare", { accounts, ...(prefix === "" ? {} : { prefix }) })),
    onSuccess: (result) => {
      setJobId(result.jobId);
      // Tokens are only needed for this run, so they leave the form immediately.
      setToken("");
      setAccounts("");
      setCredentials([]);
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
            <div><Label htmlFor="relay-team">Team ID (optional)</Label><Input id="relay-team" value={teamId} onChange={(event) => setTeamId(event.target.value)} /></div>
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
          <Button type="button" disabled={!ready || running} onClick={() => deploy.mutate()}><Rocket size={12} /> {running ? "Deploying…" : "Deploy"}</Button>
        </div>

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
            <p role="status" className="border-b border-white/5 px-3 py-2 text-sm font-semibold">{finished ? `Finished: ${done} added, ${failed} failed` : `Deploying ${done + failed} of ${job.data.total}…`}</p>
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
