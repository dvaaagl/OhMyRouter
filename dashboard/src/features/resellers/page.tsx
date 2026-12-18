import { useQuery } from "@tanstack/react-query";
import { useMemo, useState } from "react";
import { Handshake, RefreshCw } from "lucide-react";

import { Badge } from "../../components/ui/badge";
import { Button } from "../../components/ui/button";
import { Card, CardHeader } from "../../components/ui/card";
import { Input } from "../../components/ui/input";
import { apiGet } from "../../lib/api";
import { formatRelativeTime, formatTokens } from "../../lib/format";

interface KeyRow {
  readonly id: string;
  readonly keyPrefix: string;
  readonly label: string | null;
  readonly expiresAt: string;
  readonly running: boolean;
  readonly active: boolean;
  readonly suspended: boolean;
  readonly suspendReason: string | null;
  readonly maxIps: number | null;
  readonly lastUsedAt: string | null;
  readonly createdAt: string | null;
  readonly requests: number;
  readonly tokens: number;
}

interface SubKey extends KeyRow {
  readonly followsParent: boolean;
}

interface Reseller extends KeyRow {
  readonly telegramId: number;
  readonly username: string | null;
  readonly firstName: string;
  readonly packageName: string;
  readonly slots: number;
  readonly used: number;
  readonly subKeys: readonly SubKey[];
}

interface ResellersResponse {
  readonly summary: { readonly resellers: number; readonly activeResellers: number; readonly subKeys: number; readonly activeSubKeys: number; readonly slots: number };
  readonly items: readonly Reseller[];
}

const dateTime = (value: string): string => new Date(value).toLocaleString("id-ID", { timeZone: "Asia/Jakarta", day: "2-digit", month: "short", year: "numeric", hour: "2-digit", minute: "2-digit" });

/** One status badge: ended, suspended, paused, or live. */
function Status({ row }: { readonly row: KeyRow }) {
  if (!row.running) return <Badge>Ended</Badge>;
  if (row.suspended) return <Badge tone="err">Suspended{row.suspendReason === null ? "" : ` · ${row.suspendReason}`}</Badge>;
  if (!row.active) return <Badge tone="warn">Paused</Badge>;
  return <Badge tone="ok">Live</Badge>;
}

const lastUsed = (value: string | null): string => (value === null ? "never" : formatRelativeTime(value));

/** Resellers, their own keys, and every sub-key they minted for a customer. Read-only: resellers manage sub-keys in the bot. */
export function ResellersPage() {
  const [query, setQuery] = useState("");
  const { data, isLoading, isError, refetch } = useQuery({ queryKey: ["resellers"], queryFn: () => apiGet<ResellersResponse>("/resellers") });
  const needle = query.trim().toLowerCase();
  const shown = useMemo(() => {
    if (data === undefined) return [];
    if (needle === "") return data.items;
    const hit = (value: string | null | undefined): boolean => (value ?? "").toLowerCase().includes(needle);
    return data.items
      .map((item) => {
        const own = hit(item.username) || hit(item.firstName) || hit(String(item.telegramId)) || hit(item.keyPrefix) || hit(item.packageName);
        return own ? item : { ...item, subKeys: item.subKeys.filter((sub) => hit(sub.label) || hit(sub.keyPrefix)) };
      })
      .filter((item) => item.subKeys.length > 0 || hit(item.username) || hit(item.firstName) || hit(String(item.telegramId)) || hit(item.keyPrefix) || hit(item.packageName));
  }, [data, needle]);

  return (
    <div className="space-y-4">
      <Card>
        <CardHeader title="Resellers" sub="Who resells, which sub-key belongs to which customer, and until when. Sub-keys carry no anti-reseller notice; sharing detection still runs on each one." icon={Handshake} />
        {data !== undefined && (
          <div className="grid gap-3 px-4 pb-3 sm:grid-cols-4">
            {[
              ["Resellers", `${data.summary.activeResellers} live / ${data.summary.resellers}`],
              ["Sub-keys live", String(data.summary.activeSubKeys)],
              ["Slots on live plans", String(data.summary.slots)],
              ["Slots free", String(Math.max(0, data.summary.slots - data.summary.activeSubKeys))],
            ].map(([label, value]) => (
              <div key={label} className="rounded-xl border border-[var(--inner-border)] px-3 py-2">
                <p className="text-[11px] text-[var(--text-3)]">{label}</p>
                <p className="text-lg font-semibold tabular-nums">{value}</p>
              </div>
            ))}
          </div>
        )}
        <div className="flex flex-wrap gap-2 px-4 pb-4">
          <Input className="max-w-xs" placeholder="Search reseller, customer or key prefix" value={query} onChange={(event) => setQuery(event.target.value)} aria-label="Search resellers" />
          <Button variant="secondary" size="sm" onClick={() => void refetch()}><RefreshCw size={12} /> Refresh</Button>
        </div>
      </Card>

      {isLoading && <Card><p className="px-4 py-8 text-center text-sm text-[var(--text-2)]">Loading resellers…</p></Card>}
      {isError && <Card><p className="px-4 py-8 text-center text-sm text-[var(--red)]">Resellers could not be loaded.</p></Card>}
      {data !== undefined && data.items.length === 0 && (
        <Card><p className="px-4 py-8 text-center text-sm text-[var(--text-2)]">No resellers yet. A reseller appears here once someone buys a reseller package.</p></Card>
      )}
      {data !== undefined && data.items.length > 0 && shown.length === 0 && (
        <Card><p className="px-4 py-8 text-center text-sm text-[var(--text-2)]">Nothing matches “{query}”.</p></Card>
      )}

      {shown.map((item) => (
        <Card key={item.id}>
          <div className="flex flex-wrap items-start gap-3 px-4 pt-4">
            <div className="min-w-[240px] flex-1">
              <div className="flex flex-wrap items-center gap-2">
                <span className="text-sm font-semibold">{item.username === null ? item.firstName || "Unnamed" : `@${item.username}`}</span>
                <span className="text-xs text-[var(--text-3)]">Telegram {item.telegramId}</span>
                <Badge tone="accent">{item.packageName}</Badge>
                <Status row={item} />
              </div>
              <p className="mt-1 text-xs text-[var(--text-2)]">
                Reseller key <code>{item.keyPrefix}…</code> · {item.running ? `until ${dateTime(item.expiresAt)}` : `ended ${dateTime(item.expiresAt)}`} · last used {lastUsed(item.lastUsedAt)} · {item.requests.toLocaleString("id-ID")} requests
              </p>
            </div>
            <div className="text-right">
              <p className="text-[11px] text-[var(--text-3)]">Sub-keys</p>
              <p className="text-lg font-semibold tabular-nums">{item.used}/{item.slots}</p>
            </div>
          </div>
          {item.subKeys.length === 0 ? (
            <p className="px-4 pb-4 pt-3 text-xs text-[var(--text-3)]">No sub-keys yet.</p>
          ) : (
            <div className="overflow-x-auto px-4 pb-4 pt-3">
              <table className="w-full min-w-[720px] text-left text-xs">
                <thead className="text-[var(--text-3)]">
                  <tr>
                    <th className="py-1.5 pr-3 font-medium">Customer</th>
                    <th className="py-1.5 pr-3 font-medium">Key</th>
                    <th className="py-1.5 pr-3 font-medium">Term</th>
                    <th className="py-1.5 pr-3 font-medium">Ends</th>
                    <th className="py-1.5 pr-3 font-medium">Status</th>
                    <th className="py-1.5 pr-3 font-medium">Last used</th>
                    <th className="py-1.5 text-right font-medium">Usage</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-white/5">
                  {item.subKeys.map((sub) => (
                    <tr key={sub.id}>
                      <td className="py-2 pr-3 font-medium">{sub.label ?? "—"}</td>
                      <td className="py-2 pr-3"><code>{sub.keyPrefix}…</code></td>
                      <td className="py-2 pr-3">{sub.followsParent ? "♾ Follows plan" : "⏳ Fixed"}</td>
                      <td className="py-2 pr-3 tabular-nums">{dateTime(sub.expiresAt)}</td>
                      <td className="py-2 pr-3"><Status row={sub} /></td>
                      <td className="py-2 pr-3">{lastUsed(sub.lastUsedAt)}</td>
                      <td className="py-2 text-right tabular-nums">{sub.requests.toLocaleString("id-ID")} req · {formatTokens(sub.tokens)}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </Card>
      ))}
    </div>
  );
}
