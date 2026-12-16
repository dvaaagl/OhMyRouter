import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useState } from "react";
import { HeartPulse, Play, Square } from "lucide-react";

import { Badge } from "../../components/ui/badge";
import { Button } from "../../components/ui/button";
import { Card, CardHeader } from "../../components/ui/card";
import { StatePanel } from "../../components/ui/state";
import { apiGet, apiPatch, apiPost } from "../../lib/api";
import { getErrorMessage } from "../../lib/helpers.js";
import { toast } from "../../lib/toast";

type Verdict = "ok" | "dead" | "limited" | "failed" | "unsupported";

interface ScanItem {
  readonly id: string;
  readonly name: string;
  readonly provider: string;
  readonly active: boolean;
  readonly verdict: Verdict;
  readonly status: number | null;
  readonly latencyMs: number | null;
  readonly message: string;
}

interface ScanJob {
  readonly id: string;
  readonly total: number;
  readonly status: "running" | "done" | "stopped";
  readonly items: ScanItem[];
}

const VERDICTS: Record<Verdict, { label: string; tone: "ok" | "err" | "warn" | "default" }> = {
  dead: { label: "Refused", tone: "err" },
  limited: { label: "Limited", tone: "warn" },
  failed: { label: "Failed", tone: "warn" },
  ok: { label: "Healthy", tone: "ok" },
  unsupported: { label: "No check", tone: "default" },
};
const ORDER = Object.keys(VERDICTS) as Verdict[];

/** Checks every stored API-key account and turns off the ones providers refuse. */
export function AccountHealthPage() {
  const queryClient = useQueryClient();
  const [jobId, setJobId] = useState<string | null>(null);
  const [filter, setFilter] = useState<Verdict | null>(null);
  const [disabled, setDisabled] = useState<ReadonlySet<string>>(new Set());
  const scan = useQuery({
    queryKey: ["account-scan", jobId],
    queryFn: () => apiGet<ScanJob>(`/account-scans/${jobId}`),
    enabled: jobId !== null,
    refetchInterval: (query) => (query.state.status === "error" || (query.state.data !== undefined && query.state.data.status !== "running") ? false : 1_000),
  });
  const start = useMutation({
    mutationFn: () => apiPost<ScanJob>("/account-scans", {}),
    onSuccess: (job) => { setFilter(null); setDisabled(new Set()); setJobId(job.id); },
    onError: (error) => toast.error(getErrorMessage(error)),
  });
  const stop = useMutation({ mutationFn: () => apiPost(`/account-scans/${jobId}/stop`, {}), onError: (error) => toast.error(getErrorMessage(error)) });
  const turnOff = useMutation({
    // The batch route takes at most 500 accounts per call.
    mutationFn: async (ids: string[]) => {
      for (let i = 0; i < ids.length; i += 500) await apiPatch("/accounts/batch", { ids: ids.slice(i, i + 500), active: false });
    },
    onSuccess: (_result, ids) => {
      setDisabled((current) => new Set([...current, ...ids]));
      toast.success(`${ids.length} accounts turned off`);
      void queryClient.invalidateQueries({ queryKey: ["accounts"] });
    },
    onError: (error) => toast.error(getErrorMessage(error)),
  });

  const job = scan.data;
  const running = job?.status === "running";
  const items = [...(job?.items ?? [])].sort((left, right) => ORDER.indexOf(left.verdict) - ORDER.indexOf(right.verdict) || left.provider.localeCompare(right.provider));
  const refused = items.filter((item) => item.verdict === "dead" && item.active && !disabled.has(item.id)).map((item) => item.id);
  const shown = filter === null ? items : items.filter((item) => item.verdict === filter);

  return (
    <div className="space-y-4">
      <Card>
        <CardHeader title="Account Health" sub="Asks each provider for its model list with every stored API key. Uses no tokens." icon={HeartPulse}>
          {running
            ? <Button variant="secondary" size="sm" disabled={stop.isPending} onClick={() => stop.mutate()}><Square size={12} /> Stop</Button>
            : <Button size="sm" disabled={start.isPending} onClick={() => start.mutate()}><Play size={12} /> Scan accounts</Button>}
          {refused.length > 0 && !running && <Button variant="secondary" size="sm" className="text-[var(--red)]" disabled={turnOff.isPending} onClick={() => { if (window.confirm(`Turn off ${refused.length} refused accounts? You can turn them back on from Providers.`)) turnOff.mutate(refused); }}>Turn off {refused.length} refused</Button>}
        </CardHeader>
        <div className="space-y-3 px-4 pb-4">
          <p className="text-xs text-[var(--text-2)]">Some providers list models without checking the key, so “Healthy” means reachable, not proven usable. OAuth accounts are checked on Quota Management.</p>
          {job !== undefined && (
            <>
              <progress className="h-2 w-full" aria-label="Scan progress" max={Math.max(job.total, 1)} value={job.total === 0 ? 1 : job.items.length} />
              <div className="flex flex-wrap items-center gap-2 text-xs">
                <span className="tabular-nums text-[var(--text-2)]">{job.items.length}/{job.total} checked{job.status === "stopped" ? " · stopped" : ""}</span>
                {ORDER.map((verdict) => {
                  const count = items.filter((item) => item.verdict === verdict).length;
                  return count === 0 ? null : <button key={verdict} type="button" aria-pressed={filter === verdict} className={filter !== null && filter !== verdict ? "opacity-50" : ""} onClick={() => setFilter(filter === verdict ? null : verdict)}><Badge tone={VERDICTS[verdict].tone}>{VERDICTS[verdict].label} {count}</Badge></button>;
                })}
              </div>
            </>
          )}
        </div>
      </Card>
      {scan.isError && <StatePanel kind="error" title="The scan is no longer available" description="Scans are forgotten when the server restarts. Start a new one." />}
      {jobId === null && <StatePanel kind="empty" title="No scan yet" description="Start a scan to check every API-key account." />}
      {job !== undefined && job.total === 0 && <StatePanel kind="empty" title="No API-key accounts" description="Add an account on Providers first." />}
      {shown.length > 0 && (
        <Card>
          <ul className="divide-y divide-white/5">
            {shown.map((item) => (
              <li key={item.id} className="flex flex-wrap items-center justify-between gap-2 px-4 py-2.5 text-sm">
                <span className="min-w-0"><span className="font-semibold">{item.provider}</span> <span className="break-all text-[var(--text-2)]">{item.name}</span>{(!item.active || disabled.has(item.id)) && <span className="text-xs text-[var(--text-3)]"> · off</span>}</span>
                <span className="flex items-center gap-2 text-xs text-[var(--text-2)]">{item.message}{item.latencyMs === null ? "" : ` ${item.latencyMs} ms`} <Badge tone={VERDICTS[item.verdict].tone}>{VERDICTS[item.verdict].label}</Badge></span>
              </li>
            ))}
          </ul>
        </Card>
      )}
    </div>
  );
}
