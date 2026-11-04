import { useMutation, useQuery } from "@tanstack/react-query";
import { Activity, RefreshCw, RotateCcw, Snowflake } from "lucide-react";
import { useEffect, useState } from "react";
import { Badge } from "../../components/ui/badge";
import { Button } from "../../components/ui/button";
import { Card, CardHeader } from "../../components/ui/card";
import { StatePanel } from "../../components/ui/state";
import { apiGet, apiPost } from "../../lib/api";
import { getErrorMessage } from "../../lib/helpers.js";
import { toast } from "../../lib/toast";

interface Circuit { providerId: string; open: boolean; openUntil: string | null; attempts: number; failures: number }
interface Cooldown { accountId: string; accountName: string | null; provider: string | null; modelId: string | null; until: string; strikes: number }
interface RoutingState { circuits: Circuit[]; cooldowns: Cooldown[]; generatedAt: string }

const REFRESH_MS = 5_000;

/** "in 3m 20s" from now, ticking with `now`. */
function remaining(until: string, now: number): string {
  const seconds = Math.max(0, Math.round((Date.parse(until) - now) / 1000));
  if (seconds < 60) return `${seconds}s`;
  const minutes = Math.floor(seconds / 60);
  return `${minutes}m ${String(seconds % 60).padStart(2, "0")}s`;
}

const th = "px-3 py-2 font-semibold";
const td = "px-3 py-2.5";

export function RoutingHealthPage() {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    const timer = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(timer);
  }, []);
  const { data, isLoading, isError, error, refetch, isFetching } = useQuery<RoutingState>({
    queryKey: ["console", "routing-state"],
    queryFn: () => apiGet<RoutingState>("/routing/state"),
    refetchInterval: REFRESH_MS,
    refetchIntervalInBackground: false,
  });
  const clear = useMutation({
    mutationFn: (entry: Cooldown) => apiPost<{ ok: boolean }>("/routing/cooldowns/clear", { accountId: entry.accountId, modelId: entry.modelId }),
    onSuccess: () => { toast.success("Cooldown cleared; the key is tried first again"); void refetch(); },
    onError: (err) => toast.error(getErrorMessage(err, "Unable to clear the cooldown")),
  });

  if (isLoading) return <StatePanel className="flex min-h-0 flex-1 flex-col items-center justify-center" kind="loading" title="Loading routing state" description="Reading circuits and cooldowns…" />;
  if (isError || data === undefined) return <StatePanel className="flex min-h-0 flex-1 flex-col items-center justify-center" kind="error" title="Unable to load routing state" description={getErrorMessage(error, "Check the console session and retry.")} action={<Button variant="secondary" onClick={() => void refetch()}>Retry</Button>} />;

  const openCount = data.circuits.filter((circuit) => circuit.open).length;
  const wholeKeys = data.cooldowns.filter((entry) => entry.modelId === null).length;

  return (
    <div className="dashboard-page flex min-h-0 flex-1 flex-col gap-4">
      <div className="flex flex-wrap items-center gap-2 rounded-xl border border-[var(--inner-border)] bg-[var(--surface-1)] p-2 text-[11px]">
        <Badge tone={openCount > 0 ? "err" : "ok"}>{openCount} open circuit{openCount === 1 ? "" : "s"}</Badge>
        <Badge tone={data.cooldowns.length > 0 ? "warn" : "ok"}>{data.cooldowns.length} cooldown{data.cooldowns.length === 1 ? "" : "s"}</Badge>
        {wholeKeys > 0 && <Badge tone="err">{wholeKeys} whole key{wholeKeys === 1 ? "" : "s"} (402 / spent)</Badge>}
        <span className="ml-auto flex items-center gap-1 text-[10px] text-[var(--text-3)]"><span className="inline-block size-1.5 animate-pulse rounded-full bg-[var(--green)]" /> Live · every 5 s · in memory, resets on restart</span>
        <Button variant="ghost" size="icon" className="size-8" title="Refresh" aria-label="Refresh" disabled={isFetching} onClick={() => void refetch()}><RefreshCw size={14} className={isFetching ? "animate-spin" : undefined} /></Button>
      </div>

      <Card>
        <CardHeader title="Provider circuits" sub="Last 60 s. A provider opens at 8+ attempts with 60% failing; its routes then go last for 60 s, and one success closes it." icon={Activity} />
        {data.circuits.length === 0 ? (
          <div className="py-6 text-center text-[11px] text-[var(--text-3)]">No provider attempts in the last minute.</div>
        ) : (
          <div className="overflow-x-auto rounded-xl border border-[var(--inner-border)]">
            <table className="w-full min-w-[520px] border-collapse text-xs">
              <thead>
                <tr className="border-b border-[var(--inner-border)] text-left text-[10.5px] uppercase tracking-wider text-[var(--text-3)]">
                  <th className={th}>Provider</th><th className={th}>State</th><th className={`${th} text-right`}>Failed / attempts</th><th className={`${th} text-right`}>Failure rate</th><th className={`${th} text-right`}>Held back for</th>
                </tr>
              </thead>
              <tbody>
                {data.circuits.map((circuit) => {
                  const rate = circuit.attempts === 0 ? 0 : circuit.failures / circuit.attempts;
                  return (
                    <tr key={circuit.providerId} className="border-b border-[var(--inner-border)] last:border-0">
                      <td className={`${td} font-semibold`}>{circuit.providerId}</td>
                      <td className={td}><Badge tone={circuit.open ? "err" : rate >= 0.3 ? "warn" : "ok"}>{circuit.open ? "Open" : rate >= 0.3 ? "Degraded" : "Healthy"}</Badge></td>
                      <td className={`${td} text-right tabular-nums`}>{circuit.failures} / {circuit.attempts}</td>
                      <td className={`${td} text-right tabular-nums`}>{Math.round(rate * 100)}%</td>
                      <td className={`${td} text-right tabular-nums text-[var(--text-2)]`}>{circuit.openUntil === null ? "—" : remaining(circuit.openUntil, now)}</td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        )}
      </Card>

      <Card>
        <CardHeader title="Key cooldowns" sub="Keys that hit a rate or quota limit are tried last until the time runs out. Each quota strike doubles the wait, up to 30 minutes." icon={Snowflake} iconColor="var(--teal)" />
        {data.cooldowns.length === 0 ? (
          <div className="py-6 text-center text-[11px] text-[var(--text-3)]">No key is cooling down.</div>
        ) : (
          <div className="overflow-x-auto rounded-xl border border-[var(--inner-border)]">
            <table className="w-full min-w-[640px] border-collapse text-xs">
              <thead>
                <tr className="border-b border-[var(--inner-border)] text-left text-[10.5px] uppercase tracking-wider text-[var(--text-3)]">
                  <th className={th}>Provider</th><th className={th}>Key</th><th className={th}>Scope</th><th className={`${th} text-right`}>Strikes</th><th className={`${th} text-right`}>Ends in</th><th className={`${th} text-right`}><span className="sr-only">Actions</span></th>
                </tr>
              </thead>
              <tbody>
                {data.cooldowns.map((entry) => (
                  <tr key={`${entry.accountId}:${entry.modelId ?? "*"}`} className="border-b border-[var(--inner-border)] last:border-0">
                    <td className={`${td} font-semibold`}>{entry.provider ?? "—"}</td>
                    <td className={td} title={entry.accountId}>{entry.accountName ?? <span className="font-mono text-[var(--text-3)]">{entry.accountId.slice(0, 12)}…</span>}</td>
                    <td className={td}>{entry.modelId === null ? <Badge tone="err">Whole key</Badge> : <span className="font-mono text-[11px] text-[var(--text-2)]">{entry.modelId}</span>}</td>
                    <td className={`${td} text-right tabular-nums`}>{entry.strikes > 0 ? entry.strikes : "—"}</td>
                    <td className={`${td} text-right tabular-nums text-[var(--text-2)]`}>{remaining(entry.until, now)}</td>
                    <td className={`${td} text-right`}>
                      <Button variant="ghost" size="sm" disabled={clear.isPending} onClick={() => clear.mutate(entry)} title="End this cooldown now"><RotateCcw size={13} /> Retry now</Button>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </Card>
    </div>
  );
}
