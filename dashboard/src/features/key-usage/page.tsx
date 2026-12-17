import { useQuery } from "@tanstack/react-query";
import { useMemo, useState } from "react";
import { ChartNoAxesColumn } from "lucide-react";

import { Badge } from "../../components/ui/badge";
import { Button } from "../../components/ui/button";
import { Card, CardHeader } from "../../components/ui/card";
import { Input } from "../../components/ui/input";
import { StatePanel } from "../../components/ui/state";
import { apiGet } from "../../lib/api";
import { downloadBlob } from "../../lib/files";
import { getErrorMessage } from "../../lib/helpers.js";
import { toCsv } from "../overview/bulk-keys-dialog";
import { TrafficMap, type KeyOwner } from "./traffic-map";

interface Period { readonly requests: number; readonly tokens: number }
interface KeyUsage {
  readonly id: string;
  readonly name: string;
  readonly keyPrefix: string;
  readonly active: boolean;
  readonly plan: string | null;
  readonly customer: string | null;
  readonly lastUsedAt: string | null;
  readonly today: Period;
  readonly week: Period;
  readonly month: Period;
  readonly inputTokens: number;
  readonly outputTokens: number;
  readonly cachedTokens: number;
  readonly rejected: number;
}

const PERIODS = { today: "Today", week: "7 days", month: "30 days" } as const;
type PeriodKey = keyof typeof PERIODS;
const PERIOD_KEYS = Object.keys(PERIODS) as PeriodKey[];
const compact = new Intl.NumberFormat("en", { notation: "compact", maximumFractionDigits: 1 });

/** Shows which API keys use the most, with search and CSV export. */
export function KeyUsagePage() {
  const query = useQuery({ queryKey: ["key-usage"], queryFn: () => apiGet<{ today: string; items: KeyUsage[] }>("/key-usage"), refetchInterval: 30_000 });
  const [period, setPeriod] = useState<PeriodKey>("today");
  const [search, setSearch] = useState("");
  const owners = useMemo(() => {
    const map = new Map<string, KeyOwner>();
    for (const row of query.data?.items ?? []) map.set(row.id, { label: row.customer ?? row.name });
    return map;
  }, [query.data]);

  if (query.isError) return <StatePanel kind="error" title="Key usage could not be loaded" description={getErrorMessage(query.error)} action={<Button variant="secondary" onClick={() => void query.refetch()}>Retry</Button>} />;
  if (query.data === undefined) return <StatePanel kind="loading" title="Loading key usage" />;

  const all = query.data.items;
  const needle = search.trim().toLowerCase();
  const rows = all
    .filter((row) => needle === "" || [row.name, row.keyPrefix, row.plan, row.customer].some((value) => value?.toLowerCase().includes(needle)))
    .sort((left, right) => right[period].tokens - left[period].tokens || right[period].requests - left[period].requests);
  const total = (key: PeriodKey, field: keyof Period): number => all.reduce((sum, row) => sum + row[key][field], 0);
  const exportCsv = (): void => {
    const header = ["name", "key", "customer", "plan", "active", "today requests", "today tokens", "7d requests", "7d tokens", "30d requests", "30d tokens", "30d input", "30d output", "30d cached", "30d rejected", "last used"];
    downloadBlob(`key-usage-${query.data.today}.csv`, toCsv([header, ...rows.map((row) => [row.name, row.keyPrefix, row.customer ?? "", row.plan ?? "", row.active ? "yes" : "no", ...PERIOD_KEYS.flatMap((key) => [String(row[key].requests), String(row[key].tokens)]), String(row.inputTokens), String(row.outputTokens), String(row.cachedTokens), String(row.rejected), row.lastUsedAt ?? ""])]), "text/csv;charset=utf-8");
  };

  return (
    <div className="space-y-4">
      <TrafficMap owners={owners} />
      <Card>
        <CardHeader title="Key Usage" sub="Requests and tokens for every API key. Days start at 00:00 WIB." icon={ChartNoAxesColumn}>
          <Button variant="secondary" size="sm" disabled={rows.length === 0} onClick={exportCsv}>Export CSV</Button>
        </CardHeader>
        <div className="space-y-3 px-4 pb-4">
          <div className="grid grid-cols-3 gap-2">
            {PERIOD_KEYS.map((key) => (
              <button key={key} type="button" aria-pressed={period === key} onClick={() => setPeriod(key)} className={`min-w-0 rounded-xl border p-3 text-left ${period === key ? "border-[var(--accent)]" : "border-[var(--inner-border)]"}`}>
                <span className="block text-xs text-[var(--text-2)]">{PERIODS[key]}</span>
                <span className="block text-lg font-semibold tabular-nums">{compact.format(total(key, "tokens"))}</span>
                <span className="block text-xs tabular-nums text-[var(--text-2)]">{compact.format(total(key, "requests"))} requests</span>
              </button>
            ))}
          </div>
          <Input aria-label="Search keys" placeholder="Search by name, key, customer or plan" value={search} onChange={(event) => setSearch(event.target.value)} />
        </div>
      </Card>
      {rows.length === 0 ? <StatePanel kind="empty" title="No matching keys" description={all.length === 0 ? "Create an API key to see its usage here." : "Try a different search."} /> : (
        <Card>
          <ul className="divide-y divide-white/5">
            {rows.map((row) => (
              <li key={row.id} className="flex items-center justify-between gap-3 px-4 py-2.5 text-sm">
                <span className="min-w-0">
                  <span className="break-words font-semibold">{row.customer ?? row.name}</span>{!row.active && <> <Badge tone="default">Off</Badge></>}
                  <span className="block break-words text-xs text-[var(--text-2)]">{row.keyPrefix}…{row.plan === null ? "" : ` · ${row.plan}`}{row.rejected > 0 ? ` · ${row.rejected} rejected in 30 days` : ""}</span>
                </span>
                <span className="shrink-0 text-right tabular-nums">
                  <span className="block font-semibold">{compact.format(row[period].tokens)} tokens</span>
                  <span className="block text-xs text-[var(--text-2)]">{compact.format(row[period].requests)} requests</span>
                </span>
              </li>
            ))}
          </ul>
        </Card>
      )}
    </div>
  );
}
