import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useEffect, useState } from "react";
import { Ban, Coins, Gauge, History, RefreshCw, ShieldAlert, SlidersHorizontal, Unlock } from "lucide-react";

import { Badge } from "../../components/ui/badge";
import { Button } from "../../components/ui/button";
import { Card, CardHeader } from "../../components/ui/card";
import { Input, Label } from "../../components/ui/input";
import { api, apiGet, apiPost } from "../../lib/api";
import { formatTokens } from "../../lib/format";
import { getErrorMessage } from "../../lib/helpers.js";
import { toast } from "../../lib/toast";

interface Policy {
  readonly autoSuspend: boolean;
  readonly cachedWeight: number;
  readonly warnAt: number;
  readonly hammerRejects: number;
  readonly sharingRejects: number;
  readonly windowMs: number;
  readonly selfUnbanMax: number;
}

interface SuspendedKey {
  readonly apiKeyId: string;
  readonly keyPrefix: string;
  readonly name: string;
  readonly telegramId: number | null;
  readonly username: string | null;
  readonly firstName: string | null;
  readonly reason: string | null;
  readonly detail: string | null;
  readonly suspendedAt: string;
  readonly selfUnbanCount: number;
}

interface UsageRow {
  readonly apiKeyId: string;
  readonly keyPrefix: string;
  readonly name: string;
  readonly telegramId: number | null;
  readonly username: string | null;
  readonly budget: number | null;
  readonly weightedTokens: number;
  readonly inputTokens: number;
  readonly outputTokens: number;
  readonly cachedTokens: number;
  readonly requests: number;
  readonly rejected: number;
  readonly suspended: boolean;
}

interface SuspensionEvent {
  readonly id: number;
  readonly apiKeyId: string;
  readonly keyPrefix: string | null;
  readonly action: "SUSPEND" | "UNBAN";
  readonly actor: string;
  readonly reason: string | null;
  readonly createdAt: string;
}

interface Overview {
  readonly policy: Policy;
  readonly today: string;
  readonly suspended: readonly SuspendedKey[];
  readonly events: readonly SuspensionEvent[];
  readonly abnormal: readonly UsageRow[];
  readonly topUsage: readonly UsageRow[];
}

interface PolicyDraft {
  autoSuspend: boolean;
  cachedWeightPct: string;
  warnAtPct: string;
  hammerRejects: string;
  sharingRejects: string;
  windowMinutes: string;
  selfUnbanMax: string;
}

const QUERY_KEY = ["abuse"];
const TOKENS_KEY = ["abuse-tokens"];

interface TokenKey {
  readonly apiKeyId: string;
  readonly keyPrefix: string;
  readonly telegramId: number | null;
  readonly username: string | null;
  readonly packageName: string | null;
  readonly tokenQuota: number;
  readonly tokenUsed: number;
  readonly expiresAt: string | null;
}

interface TokenEvent {
  readonly id: number;
  readonly apiKeyId: string;
  readonly keyPrefix: string | null;
  readonly delta: number;
  readonly quotaAfter: number | null;
  readonly reason: string;
  readonly actor: string;
  readonly createdAt: string;
}

/** Token-metered keys with balance controls — the same actions as the bot's 🎟 Token menu. */
function TokenBalances() {
  const queryClient = useQueryClient();
  const { data } = useQuery({ queryKey: TOKENS_KEY, queryFn: () => apiGet<{ keys: TokenKey[]; events: TokenEvent[] }>("/abuse/tokens"), refetchInterval: 15_000 });
  const refresh = (): void => void queryClient.invalidateQueries({ queryKey: TOKENS_KEY });
  const add = useMutation({
    mutationFn: ({ apiKeyId, delta }: { apiKeyId: string; delta: number }) => apiPost(`/abuse/keys/${encodeURIComponent(apiKeyId)}/tokens`, { delta }),
    onSuccess: () => { toast.success("Balance updated"); refresh(); },
    onError: (error) => { toast.error(getErrorMessage(error)); },
  });
  const unlimited = useMutation({
    mutationFn: (apiKeyId: string) => apiPost(`/abuse/keys/${encodeURIComponent(apiKeyId)}/unlimited`, {}),
    onSuccess: () => { toast.success("Key is unlimited now"); refresh(); },
    onError: (error) => { toast.error(getErrorMessage(error)); },
  });
  const ask = (row: TokenKey): void => {
    const answer = window.prompt(`Tokens to add to ${row.keyPrefix}… (negative removes)`, "10000000");
    if (answer === null) return;
    const delta = Number(answer.replace(/[._\s,]/g, ""));
    if (!Number.isSafeInteger(delta) || delta === 0) { toast.error("Enter a whole number"); return; }
    add.mutate({ apiKeyId: row.apiKeyId, delta });
  };
  const keys = data?.keys ?? [];
  return (
    <Card>
      <CardHeader title="Token balances" sub="Per-token keys, lowest balance first. A used-up key is refused (429) until topped up; it is not banned." icon={Coins} />
      {keys.length === 0 ? <p className="px-4 pb-6 text-sm text-[var(--text-2)]">No per-token keys yet.</p> : (
        <ul className="divide-y divide-white/5">
          {keys.map((row) => {
            const left = Math.max(0, row.tokenQuota - row.tokenUsed);
            const ratio = row.tokenQuota <= 0 ? 0 : left / row.tokenQuota;
            return (
              <li key={row.apiKeyId} className="flex flex-wrap items-center gap-3 px-4 py-3">
                <div className="min-w-[240px] flex-1">
                  <div className="flex flex-wrap items-center gap-2">
                    <span className="font-mono text-sm">{row.keyPrefix}…</span>
                    <span className="text-xs text-[var(--text-3)]">{row.username !== null ? `@${row.username}` : row.telegramId ?? "no owner"}{row.packageName === null ? "" : ` · ${row.packageName}`}</span>
                    <Badge tone={left <= 0 ? "err" : ratio < 0.1 ? "warn" : "ok"}>{left <= 0 ? "Used up" : `${Math.round(ratio * 100)}% left`}</Badge>
                  </div>
                  <p className="mt-1 text-xs text-[var(--text-2)]">{formatTokens(left)} left of {formatTokens(row.tokenQuota)}{row.expiresAt === null ? "" : ` · valid until ${new Date(row.expiresAt).toLocaleDateString()}`}</p>
                  <div className="mt-2 h-1.5 w-full max-w-md overflow-hidden rounded-full bg-white/10"><div className={`h-full ${left <= 0 ? "bg-[var(--red)]" : "bg-[var(--green,#22c55e)]"}`} style={{ width: `${Math.min(100, ratio * 100)}%` }} /></div>
                </div>
                <div className="flex flex-wrap gap-2">
                  {[10_000_000, 100_000_000].map((delta) => <Button key={delta} variant="secondary" size="sm" disabled={add.isPending} onClick={() => add.mutate({ apiKeyId: row.apiKeyId, delta })}>+{formatTokens(delta)}</Button>)}
                  <Button variant="secondary" size="sm" onClick={() => ask(row)}>Custom</Button>
                  <Button variant="ghost" size="sm" disabled={unlimited.isPending} onClick={() => { if (window.confirm("Make this key unlimited?")) unlimited.mutate(row.apiKeyId); }}>Unlimited</Button>
                </div>
              </li>
            );
          })}
        </ul>
      )}
      {(data?.events.length ?? 0) > 0 && (
        <div className="border-t border-white/5 px-4 py-3 text-xs text-[var(--text-2)]">
          <p className="mb-1 font-semibold text-[var(--text-1)]">Recent balance changes</p>
          {data?.events.slice(0, 8).map((event) => (
            <p key={event.id}>{event.reason === "unlimited" ? "→ unlimited" : `${event.delta >= 0 ? "+" : ""}${formatTokens(event.delta)}`} · <span className="font-mono">{event.keyPrefix ?? event.apiKeyId}…</span> · {event.reason} · {event.actor} · {new Date(event.createdAt).toLocaleString()}</p>
          ))}
        </div>
      )}
    </Card>
  );
}

const REASONS: Record<string, string> = {
  fair_use: "Over the plan's daily fair use",
  hammering: "Hammering past the plan's RPM / parallel limit",
  key_sharing: "Key used from too many IPs",
  reseller: "Shared or resold (many networks)",
  trial_abuse: "Second trial from the same IP",
  admin: "Suspended by an admin",
};

const reasonText = (reason: string | null): string => (reason === null ? "-" : REASONS[reason] ?? reason);
const owner = (row: { readonly username: string | null; readonly telegramId: number | null; readonly firstName?: string | null }): string =>
  row.username !== null ? `@${row.username}` : row.firstName ? row.firstName : row.telegramId !== null ? String(row.telegramId) : "no owner";
const actorText = (actor: string): string => (actor === "auto" ? "automatic" : actor.startsWith("self:") ? "buyer (self-unban)" : actor.startsWith("admin:") ? `admin ${actor.slice(6)}` : actor);

const toDraft = (policy: Policy): PolicyDraft => ({
  autoSuspend: policy.autoSuspend,
  cachedWeightPct: String(Math.round(policy.cachedWeight * 100)),
  warnAtPct: String(Math.round(policy.warnAt * 100)),
  hammerRejects: String(policy.hammerRejects),
  sharingRejects: String(policy.sharingRejects),
  windowMinutes: String(Math.round(policy.windowMs / 60_000)),
  selfUnbanMax: String(policy.selfUnbanMax),
});

function UsageTable({ rows, onSuspend, onBudget, busy }: { rows: readonly UsageRow[]; onSuspend: (row: UsageRow) => void; onBudget: (row: UsageRow) => void; busy: boolean }) {
  if (rows.length === 0) return <p className="px-4 py-6 text-center text-sm text-[var(--text-2)]">No usage recorded today.</p>;
  return (
    <ul className="divide-y divide-white/5">
      {rows.map((row) => {
        const ratio = row.budget === null || row.budget <= 0 ? null : row.weightedTokens / row.budget;
        const tone = row.suspended ? "err" : ratio !== null && ratio >= 1 ? "err" : ratio !== null && ratio >= 0.8 ? "warn" : "ok";
        return (
          <li key={row.apiKeyId} className="flex flex-wrap items-center gap-3 px-4 py-3">
            <div className="min-w-[240px] flex-1">
              <div className="flex flex-wrap items-center gap-2">
                <span className="font-mono text-sm">{row.keyPrefix}…</span>
                <span className="text-xs text-[var(--text-3)]">{owner(row)}</span>
                <Badge tone={tone}>{row.suspended ? "Suspended" : ratio === null ? "No budget" : `${Math.round(ratio * 100)}%`}</Badge>
              </div>
              <p className="mt-1 text-xs text-[var(--text-2)]">
                {formatTokens(row.weightedTokens)} weighted{row.budget === null ? "" : ` / ${formatTokens(row.budget)}`} · in {formatTokens(row.inputTokens)} (cached {formatTokens(row.cachedTokens)}) · out {formatTokens(row.outputTokens)} · {row.requests} req{row.rejected > 0 ? ` · ${row.rejected} rejected` : ""}
              </p>
              {ratio !== null && (
                <div className="mt-2 h-1.5 w-full max-w-md overflow-hidden rounded-full bg-white/10">
                  <div className={`h-full ${ratio >= 1 ? "bg-[var(--red)]" : ratio >= 0.8 ? "bg-[var(--amber,#f59e0b)]" : "bg-[var(--green,#22c55e)]"}`} style={{ width: `${Math.min(100, ratio * 100)}%` }} />
                </div>
              )}
            </div>
            <div className="flex gap-2">
              <Button variant="secondary" size="sm" onClick={() => onBudget(row)}>Budget</Button>
              {!row.suspended && <Button variant="ghost" size="sm" className="text-[var(--red)]" disabled={busy} onClick={() => onSuspend(row)}><Ban size={12} /> Suspend</Button>}
            </div>
          </li>
        );
      })}
    </ul>
  );
}

/** Fair use, automatic suspension and unbans — the same data and actions as the Telegram admin bot. */
export function AbusePage() {
  const queryClient = useQueryClient();
  const [tab, setTab] = useState<"abnormal" | "usage">("abnormal");
  const [draft, setDraft] = useState<PolicyDraft | null>(null);
  const { data, isLoading, isError, refetch } = useQuery({
    queryKey: QUERY_KEY,
    queryFn: () => apiGet<Overview>("/abuse"),
    refetchInterval: 10_000,
  });
  useEffect(() => {
    if (data !== undefined && draft === null) setDraft(toDraft(data.policy));
  }, [data, draft]);
  const refresh = (): void => void queryClient.invalidateQueries({ queryKey: QUERY_KEY });
  const onError = (error: unknown): void => { toast.error(getErrorMessage(error)); };

  const unban = useMutation({
    mutationFn: (apiKeyId: string) => apiPost(`/abuse/keys/${encodeURIComponent(apiKeyId)}/unban`, {}),
    onSuccess: () => { toast.success("Key unbanned"); refresh(); },
    onError,
  });
  const suspend = useMutation({
    mutationFn: (row: UsageRow) => apiPost(`/abuse/keys/${encodeURIComponent(row.apiKeyId)}/suspend`, { detail: "Suspended by an admin for unusual usage" }),
    onSuccess: () => { toast.success("Key suspended"); refresh(); },
    onError,
  });
  const budget = useMutation({
    mutationFn: ({ apiKeyId, tokens }: { apiKeyId: string; tokens: number | null }) => apiPost(`/abuse/keys/${encodeURIComponent(apiKeyId)}/budget`, { tokens }),
    onSuccess: () => { toast.success("Budget saved"); refresh(); },
    onError,
  });
  const resetUnbans = useMutation({
    mutationFn: (apiKeyId: string) => apiPost(`/abuse/keys/${encodeURIComponent(apiKeyId)}/reset-unbans`, {}),
    onSuccess: () => { toast.success("Self-unban counter reset"); refresh(); },
    onError,
  });
  const savePolicy = useMutation({
    mutationFn: (value: PolicyDraft) => api("/abuse/policy", {
      method: "PUT",
      body: JSON.stringify({
        autoSuspend: value.autoSuspend,
        cachedWeight: Number(value.cachedWeightPct) / 100,
        warnAt: Number(value.warnAtPct) / 100,
        hammerRejects: Number(value.hammerRejects),
        sharingRejects: Number(value.sharingRejects),
        windowMinutes: Number(value.windowMinutes),
        selfUnbanMax: Number(value.selfUnbanMax),
      }),
    }),
    onSuccess: () => { toast.success("Policy saved — the Telegram bot uses it too"); setDraft(null); refresh(); },
    onError,
  });

  const askBudget = (row: UsageRow): void => {
    const answer = window.prompt(`Daily fair-use budget for ${row.keyPrefix}… in weighted tokens (0 = no budget)`, row.budget === null ? "0" : String(row.budget));
    if (answer === null) return;
    const value = Number(answer.replace(/[._\s]/g, ""));
    if (!Number.isFinite(value) || value < 0) { toast.error("Enter a whole number"); return; }
    budget.mutate({ apiKeyId: row.apiKeyId, tokens: value === 0 ? null : value });
  };

  if (isLoading) return <p className="px-4 py-8 text-center text-sm text-[var(--text-2)]">Loading…</p>;
  if (isError || data === undefined) return <p className="px-4 py-8 text-center text-sm text-[var(--red)]">Abuse data could not be loaded.</p>;

  const field = (id: keyof PolicyDraft, label: string, hint: string) => draft === null ? null : (
    <div>
      <Label htmlFor={`policy-${id}`}>{label}</Label>
      <Input id={`policy-${id}`} type="number" min={0} value={String(draft[id])} onChange={(event) => setDraft({ ...draft, [id]: event.target.value })} />
      <p className="mt-1 text-[11px] text-[var(--text-3)]">{hint}</p>
    </div>
  );

  return (
    <div className="space-y-4">
      <Card>
        <CardHeader title="Abuse & Fair Use" sub={`Today ${data.today} (WIB). Same data and actions as the Telegram admin bot.`} icon={ShieldAlert} />
        <div className="flex flex-wrap items-center gap-2 px-4 pb-4 text-sm">
          <Badge tone={data.policy.autoSuspend ? "ok" : "warn"}>Auto-ban {data.policy.autoSuspend ? "ON" : "OFF"}</Badge>
          <Badge tone={data.suspended.length > 0 ? "err" : "default"}>{data.suspended.length} suspended</Badge>
          <Badge tone={data.abnormal.length > 0 ? "warn" : "default"}>{data.abnormal.length} abnormal today</Badge>
          <div className="flex-1" />
          <Button variant="secondary" size="sm" onClick={() => void refetch()}><RefreshCw size={12} /> Refresh</Button>
        </div>
      </Card>

      <Card>
        <CardHeader title="Suspended keys" sub={`Buyers can self-unban up to ${data.policy.selfUnbanMax}× per active period; after that only an admin can.`} icon={Ban} />
        {data.suspended.length === 0 ? <p className="px-4 pb-6 text-sm text-[var(--text-2)]">No suspended keys.</p> : (
          <ul className="divide-y divide-white/5">
            {data.suspended.map((row) => (
              <li key={row.apiKeyId} className="flex flex-wrap items-center gap-3 px-4 py-3">
                <div className="min-w-[240px] flex-1">
                  <div className="flex flex-wrap items-center gap-2">
                    <span className="font-mono text-sm">{row.keyPrefix}…</span>
                    <span className="text-xs text-[var(--text-3)]">{owner(row)}</span>
                    <Badge tone="err">{reasonText(row.reason)}</Badge>
                  </div>
                  <p className="mt-1 text-xs text-[var(--text-2)]">{row.detail ?? ""}</p>
                  <p className="mt-1 text-xs text-[var(--text-3)]">Since {new Date(row.suspendedAt).toLocaleString()} · self-unbans {row.selfUnbanCount}/{data.policy.selfUnbanMax}</p>
                </div>
                <div className="flex gap-2">
                  <Button variant="secondary" size="sm" disabled={resetUnbans.isPending} onClick={() => resetUnbans.mutate(row.apiKeyId)}>Reset self-unbans</Button>
                  <Button size="sm" disabled={unban.isPending} onClick={() => unban.mutate(row.apiKeyId)}><Unlock size={12} /> Unban</Button>
                </div>
              </li>
            ))}
          </ul>
        )}
      </Card>

      <Card>
        <CardHeader title="Usage today" sub="Weighted tokens: cache reads count at the configured weight; reasoning counts fully. Failed upstream requests are never charged." icon={Gauge} />
        <div className="flex gap-2 px-4 pb-2">
          <Button size="sm" variant={tab === "abnormal" ? "default" : "secondary"} onClick={() => setTab("abnormal")}>Abnormal ({data.abnormal.length})</Button>
          <Button size="sm" variant={tab === "usage" ? "default" : "secondary"} onClick={() => setTab("usage")}>Top usage</Button>
        </div>
        <UsageTable rows={tab === "abnormal" ? data.abnormal : data.topUsage} onSuspend={(row) => { if (window.confirm(`Suspend ${row.keyPrefix}…? It is refused at once and the buyer is told.`)) suspend.mutate(row); }} onBudget={askBudget} busy={suspend.isPending} />
      </Card>

      <TokenBalances />

      {draft !== null && (
        <Card>
          <CardHeader title="Auto-ban policy" sub="Applies at once to admission, the Telegram bot and this console." icon={SlidersHorizontal} />
          <form className="space-y-3 px-4 pb-4" onSubmit={(event) => { event.preventDefault(); savePolicy.mutate(draft); }}>
            <label className="flex items-center gap-2 text-sm">
              <input type="checkbox" checked={draft.autoSuspend} onChange={(event) => setDraft({ ...draft, autoSuspend: event.target.checked })} />
              Suspend automatically (off = budgets still answer 429, nobody is banned)
            </label>
            <div className="grid gap-3 sm:grid-cols-3">
              {field("warnAtPct", "Warn at (%)", "One Telegram warning per key per day.")}
              {field("selfUnbanMax", "Self-unbans per period", "Resets when the key is renewed.")}
              {field("cachedWeightPct", "Cache-read weight (%)", "10 = cached tokens count 10%.")}
              {field("hammerRejects", "Hammering threshold", "RPM + parallel rejections in the window.")}
              {field("sharingRejects", "Key-sharing threshold", "IP-limit rejections in the window.")}
              {field("windowMinutes", "Window (minutes)", "Sliding window for both thresholds.")}
            </div>
            <div className="flex justify-end gap-2">
              <Button type="button" variant="ghost" onClick={() => setDraft(toDraft(data.policy))}>Reset</Button>
              <Button type="submit" disabled={savePolicy.isPending}>{savePolicy.isPending ? "Saving…" : "Save policy"}</Button>
            </div>
          </form>
        </Card>
      )}

      <Card>
        <CardHeader title="History" sub="Every suspension and unban, with who did it." icon={History} />
        {data.events.length === 0 ? <p className="px-4 pb-6 text-sm text-[var(--text-2)]">Nothing yet.</p> : (
          <ul className="divide-y divide-white/5">
            {data.events.map((event) => (
              <li key={event.id} className="flex flex-wrap items-center gap-2 px-4 py-2 text-xs">
                <Badge tone={event.action === "SUSPEND" ? "err" : "ok"}>{event.action === "SUSPEND" ? "Suspended" : "Unbanned"}</Badge>
                <span className="font-mono">{event.keyPrefix ?? event.apiKeyId}…</span>
                <span className="text-[var(--text-2)]">{event.action === "SUSPEND" ? reasonText(event.reason) : "lifted"} · {actorText(event.actor)}</span>
                <span className="ml-auto text-[var(--text-3)]">{new Date(event.createdAt).toLocaleString()}</span>
              </li>
            ))}
          </ul>
        )}
      </Card>
    </div>
  );
}
