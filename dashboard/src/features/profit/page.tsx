import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useState } from "react";
import { Banknote, Cable } from "lucide-react";

import { Badge } from "../../components/ui/badge";
import { Button } from "../../components/ui/button";
import { Card, CardHeader } from "../../components/ui/card";
import { Input } from "../../components/ui/input";
import { StatePanel } from "../../components/ui/state";
import { Tabs } from "../../components/ui/tabs";
import { apiGet, apiPut } from "../../lib/api";
import { formatTokens } from "../../lib/format";
import { getErrorMessage } from "../../lib/helpers.js";
import { toast } from "../../lib/toast";

interface Cost { readonly monthlyIdr: number; readonly perMillionIdr: number }
interface Report {
  readonly days: number;
  readonly rows: ReadonlyArray<{ readonly name: string; readonly kind: "package" | "trial" | "internal" | "unused"; readonly orders: number; readonly revenueIdr: number; readonly weightedTokens: number; readonly costIdr: number; readonly profitIdr: number }>;
  readonly providers: ReadonlyArray<{ readonly provider: string; readonly weightedTokens: number; readonly costIdr: number; readonly cost: Cost | null }>;
  readonly revenueIdr: number;
  readonly costIdr: number;
  readonly profitIdr: number;
  readonly unpriced: readonly string[];
}

const KEY = ["shop-profit"];
const idr = (value: number): string => `${value < 0 ? "−" : ""}Rp${Math.abs(value).toLocaleString("id-ID")}`;

/** Provider prices as typed text; an empty pair means the price is unknown. */
function CostEditor({ report }: { readonly report: Report }) {
  const queryClient = useQueryClient();
  const [draft, setDraft] = useState<Record<string, { monthly: string; perMillion: string }>>({});
  const valueOf = (row: Report["providers"][number]) => draft[row.provider] ?? { monthly: row.cost === null ? "" : String(row.cost.monthlyIdr), perMillion: row.cost === null ? "" : String(row.cost.perMillionIdr) };
  const save = useMutation({
    mutationFn: () => {
      const costs: Record<string, Cost> = {};
      for (const row of report.providers) {
        const value = valueOf(row);
        if (value.monthly.trim() === "" && value.perMillion.trim() === "") continue;
        costs[row.provider] = { monthlyIdr: Number(value.monthly || 0), perMillionIdr: Number(value.perMillion || 0) };
      }
      return apiPut("/shop/profit/costs", { costs });
    },
    onSuccess: async () => { toast.success("Prices saved"); await queryClient.invalidateQueries({ queryKey: KEY }); setDraft({}); },
    onError: (error) => { toast.error(getErrorMessage(error)); },
  });
  return (
    <Card>
      <CardHeader title="What providers cost you" sub="Fill in the monthly fee, the price per 1M tokens, or both. Enter 0 for a free provider." icon={Cable} />
      {report.providers.length === 0 ? <p className="text-sm text-[var(--text-2)]">No provider has served a request in this period.</p> : (
        <form onSubmit={(event) => { event.preventDefault(); save.mutate(); }}>
          <ul className="divide-y divide-white/5">
            {report.providers.map((row) => {
              const value = valueOf(row);
              const change = (part: Partial<typeof value>): void => setDraft({ ...draft, [row.provider]: { ...value, ...part } });
              return (
                <li key={row.provider} className="grid grid-cols-2 items-end gap-3 py-3 sm:grid-cols-[1fr_10rem_10rem]">
                  <div className="col-span-2 min-w-0 sm:col-span-1">
                    <div className="flex flex-wrap items-center gap-2"><span className="break-words text-sm font-semibold">{row.provider}</span>{row.cost === null && <Badge tone="warn">No price</Badge>}</div>
                    <p className="text-xs text-[var(--text-2)]">{formatTokens(row.weightedTokens)} tokens · {row.cost === null ? "cost unknown" : idr(row.costIdr)}</p>
                  </div>
                  <label className="text-xs text-[var(--text-2)]">Rp per month<Input className="mt-1" type="number" min={0} step="any" value={value.monthly} onChange={(event) => change({ monthly: event.target.value })} /></label>
                  <label className="text-xs text-[var(--text-2)]">Rp per 1M tokens<Input className="mt-1" type="number" min={0} step="any" value={value.perMillion} onChange={(event) => change({ perMillion: event.target.value })} /></label>
                </li>
              );
            })}
          </ul>
          <div className="mt-3 flex justify-end"><Button type="submit" disabled={save.isPending || Object.keys(draft).length === 0}>{save.isPending ? "Saving…" : "Save prices"}</Button></div>
        </form>
      )}
    </Card>
  );
}

/** Revenue against upstream cost, per package. */
export function ProfitPage() {
  const [days, setDays] = useState("30");
  const query = useQuery({ queryKey: [...KEY, days], queryFn: () => apiGet<Report>(`/shop/profit?days=${days}`), placeholderData: (previous) => previous });
  if (query.isError) return <StatePanel kind="error" title="Profit could not be loaded" description={getErrorMessage(query.error)} action={<Button variant="secondary" onClick={() => void query.refetch()}>Retry</Button>} />;
  if (query.data === undefined) return <StatePanel kind="loading" title="Loading profit" />;
  const report = query.data;
  return (
    <div className="space-y-4">
      <Card>
        <CardHeader title="Profit" sub="Paid orders minus what their traffic cost upstream." icon={Banknote}>
          <Tabs tabs={[{ id: "7", label: "7 days" }, { id: "30", label: "30 days" }]} value={days} onChange={setDays} ariaLabel="Profit period" />
        </CardHeader>
        <dl className="grid grid-cols-1 gap-2 sm:grid-cols-3">
          {([["Revenue", report.revenueIdr, ""], ["Cost", report.costIdr, ""], ["Profit", report.profitIdr, report.profitIdr < 0 ? "text-[var(--red)]" : "text-[var(--green)]"]] as const).map(([label, value, tone]) => (
            <div key={label} className="rounded-xl border border-[var(--inner-border)] p-3"><dt className="text-xs text-[var(--text-2)]">{label}</dt><dd className={`text-lg font-semibold tabular-nums ${tone}`}>{idr(value)}</dd></div>
          ))}
        </dl>
        {report.unpriced.length > 0 && <p className="mt-3 rounded-xl bg-[var(--orange-soft)] p-3 text-sm text-[var(--orange)]">Profit is too high: these providers have no price yet: {report.unpriced.join(", ")}. Fill them in below.</p>}
      </Card>
      {report.rows.length === 0 ? <StatePanel kind="empty" title="Nothing sold or used yet" description="Packages appear here after their first sale or request." /> : (
        <Card>
          <ul className="divide-y divide-white/5">
            {report.rows.map((row) => (
              <li key={`${row.kind}-${row.name}`} className="flex items-center justify-between gap-3 py-3 first:pt-0 last:pb-0">
                <div className="min-w-0">
                  <p className="break-words text-sm font-semibold">{row.name}</p>
                  <p className="text-xs text-[var(--text-2)]">{row.kind === "package" ? `${row.orders} paid orders · ` : ""}{formatTokens(row.weightedTokens)} tokens</p>
                </div>
                <div className="shrink-0 text-right tabular-nums">
                  <p className={`text-sm font-semibold ${row.profitIdr < 0 ? "text-[var(--red)]" : row.kind === "package" ? "text-[var(--green)]" : ""}`}>{idr(row.profitIdr)}</p>
                  <p className="text-xs text-[var(--text-2)]">{idr(row.revenueIdr)} in · {idr(row.costIdr)} cost</p>
                </div>
              </li>
            ))}
          </ul>
          <p className="mt-3 text-xs text-[var(--text-3)]">A sale counts on the day it was paid, while its traffic costs money until it expires. Cached tokens count at the abuse policy's cache weight.</p>
        </Card>
      )}
      <CostEditor report={report} />
    </div>
  );
}
