import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useState } from "react";
import { Gift, HeartHandshake, TrendingUp, UserPlus } from "lucide-react";

import { Button } from "../../components/ui/button";
import { Card, CardHeader } from "../../components/ui/card";
import { Input, Label, Textarea } from "../../components/ui/input";
import { StatePanel } from "../../components/ui/state";
import { Switch } from "../../components/ui/switch";
import { Tabs } from "../../components/ui/tabs";
import { apiGet, apiPost, apiPut } from "../../lib/api";
import { formatTokens } from "../../lib/format";
import { getErrorMessage } from "../../lib/helpers.js";
import { toast } from "../../lib/toast";

interface Trial { readonly enabled: boolean; readonly hours: number; readonly parallel: number; readonly rpm: number; readonly maxIps: number; readonly maxInputTokens: number; readonly models: readonly string[] }
interface Referral { readonly enabled: boolean; readonly days: number; readonly tokens: number }
interface Funnel { readonly users: number; readonly joined: number; readonly viewed: number; readonly trial: number; readonly ordered: number; readonly paid: number; readonly trialPaid: number }
interface Growth {
  readonly funnel: Funnel;
  readonly trial: Trial;
  readonly trialStats: { readonly claimed: number; readonly running: number };
  readonly referral: Referral;
  readonly topReferrers: ReadonlyArray<{ readonly telegramId: number; readonly name: string; readonly username: string | null; readonly invited: number; readonly paid: number }>;
  readonly audience: { readonly keys: number; readonly buyers: number; readonly tokenKeys: number };
  readonly compensations: ReadonlyArray<{ readonly id: string; readonly days: number; readonly tokens: number; readonly message: string; readonly keys: number; readonly createdAt: string }>;
}

const KEY = ["shop-growth"];
const percent = (value: number, of: number): string => (of === 0 ? "–" : `${Math.round((value / of) * 100)}%`);

function FunnelCard({ funnel, window, onWindow }: { readonly funnel: Funnel; readonly window: string; readonly onWindow: (value: string) => void }) {
  const steps: Array<[string, number]> = [["Opened the bot", funnel.users], ["Joined the channel", funnel.joined], ["Looked at packages", funnel.viewed], ["Placed an order", funnel.ordered], ["Paid", funnel.paid]];
  return (
    <Card>
      <CardHeader title="Buyer funnel" sub="How far people who first opened the bot in this period got. Admins are left out." icon={TrendingUp}>
        <Tabs tabs={[{ id: "7", label: "7 days" }, { id: "30", label: "30 days" }, { id: "all", label: "All time" }]} value={window} onChange={onWindow} ariaLabel="Funnel period" />
      </CardHeader>
      <ol className="space-y-3">
        {steps.map(([label, value]) => (
          <li key={label}>
            <div className="flex justify-between gap-3 text-sm"><span>{label}</span><span className="tabular-nums"><b>{value}</b> <span className="text-[var(--text-2)]">{percent(value, funnel.users)}</span></span></div>
            <div className="mt-1 h-2 overflow-hidden rounded-full bg-[var(--track)]" aria-hidden="true"><div className="h-full rounded-full bg-[var(--accent)]" style={{ width: `${funnel.users === 0 ? 0 : (value / funnel.users) * 100}%` }} /></div>
          </li>
        ))}
      </ol>
      <p className="mt-4 text-sm text-[var(--text-2)]">{funnel.trial} used the free trial, {funnel.trialPaid} of them then bought a package ({percent(funnel.trialPaid, funnel.trial)}).</p>
    </Card>
  );
}

function NumberField({ id, label, value, min, onChange }: { readonly id: string; readonly label: string; readonly value: string; readonly min: number; readonly onChange: (value: string) => void }) {
  return <div><Label htmlFor={id}>{label}</Label><Input id={id} type="number" required min={min} value={value} onChange={(event) => onChange(event.target.value)} /></div>;
}

/** Edits one settings group; `fields` are its numbers, in display order. */
function SettingsForm<T extends { readonly enabled: boolean }>({ name, saved, fields, switchLabel }: { readonly name: "trial" | "referral"; readonly saved: T; readonly fields: ReadonlyArray<{ readonly key: keyof T & string; readonly label: string; readonly min: number }>; readonly switchLabel: string }) {
  const queryClient = useQueryClient();
  const [draft, setDraft] = useState<Record<string, string>>(() => Object.fromEntries(fields.map(({ key }) => [key, String(saved[key])])));
  const save = useMutation({
    mutationFn: (value: Record<string, unknown>) => apiPut("/shop/growth/settings", { [name]: value }),
    onSuccess: () => { toast.success("Saved. The bot uses it now"); void queryClient.invalidateQueries({ queryKey: KEY }); },
    onError: (error) => { toast.error(getErrorMessage(error)); },
  });
  return (
    <form className="space-y-3" onSubmit={(event) => { event.preventDefault(); save.mutate(Object.fromEntries(fields.map(({ key }) => [key, Number(draft[key])]))); }}>
      <div className="flex items-center justify-between gap-3 text-sm"><span>{switchLabel}</span><Switch label={switchLabel} checked={saved.enabled} disabled={save.isPending} onChange={(enabled) => save.mutate({ enabled })} /></div>
      <div className="grid grid-cols-2 gap-3">{fields.map(({ key, label, min }) => <NumberField key={key} id={`${name}-${key}`} label={label} min={min} value={draft[key] ?? ""} onChange={(value) => setDraft({ ...draft, [key]: value })} />)}</div>
      <div className="flex justify-end"><Button type="submit" size="sm" disabled={save.isPending || fields.every(({ key }) => draft[key] === String(saved[key]))}>Save</Button></div>
    </form>
  );
}

/** Which models a trial key may use; empty means every model for sale. */
function TrialModelsForm({ saved }: { readonly saved: readonly string[] }) {
  const queryClient = useQueryClient();
  const savedText = saved.join(", ");
  const [draft, setDraft] = useState(savedText);
  const save = useMutation({
    mutationFn: (models: string[]) => apiPut("/shop/growth/settings", { trial: { models } }),
    onSuccess: () => { toast.success("Saved. New trial keys use it"); void queryClient.invalidateQueries({ queryKey: KEY }); },
    onError: (error) => { toast.error(getErrorMessage(error)); },
  });
  const models = [...new Set(draft.split(/[,\n]/).map((name) => name.trim()).filter((name) => name !== ""))];
  return (
    <form className="mt-3 space-y-2 border-t border-[var(--inner-border)] pt-3" onSubmit={(event) => { event.preventDefault(); save.mutate(models); }}>
      <Label htmlFor="trial-models">Allowed models</Label>
      <Input id="trial-models" placeholder="Empty = every model for sale" value={draft} onChange={(event) => setDraft(event.target.value)} />
      <p className="text-[11px] text-[var(--text-3)]">Comma separated, as buyers see them in /v1/models. Applies to trials started after saving.</p>
      <div className="flex justify-end"><Button type="submit" size="sm" disabled={save.isPending || models.join(", ") === savedText}>Save models</Button></div>
    </form>
  );
}

const newDraft = () => ({ id: crypto.randomUUID(), days: "1", tokens: "", message: "" });

function CompensationCard({ data }: { readonly data: Growth }) {
  const queryClient = useQueryClient();
  const [draft, setDraft] = useState(newDraft);
  const [confirming, setConfirming] = useState(false);
  const days = Number(draft.days || 0);
  const tokens = Number(draft.tokens.replace(/[._\s,]/g, "") || 0);
  const gift = [days > 0 ? `${days} day${days === 1 ? "" : "s"}` : null, tokens > 0 ? `${formatTokens(tokens)} tokens` : null].filter((part) => part !== null).join(" and ");
  const apply = useMutation({
    // The id stays the same until it succeeds, so a retry after a timeout cannot add the days twice.
    mutationFn: () => apiPost<{ keys: number; buyers: number }>("/shop/compensation", { id: draft.id, days, tokens, message: draft.message }),
    onSuccess: ({ keys, buyers }) => { toast.success(`Added ${gift} to ${keys} keys. ${buyers} buyers are being told`); setDraft(newDraft()); setConfirming(false); void queryClient.invalidateQueries({ queryKey: KEY }); },
    onError: (error) => { toast.error(getErrorMessage(error)); void queryClient.invalidateQueries({ queryKey: KEY }); },
  });
  return (
    <Card>
      <CardHeader title="Compensation" sub="Give every buyer with a running package extra time, for example after an outage." icon={HeartHandshake} />
      <form className="space-y-3" onSubmit={(event) => { event.preventDefault(); if (confirming) apply.mutate(); else setConfirming(true); }}>
        <fieldset disabled={confirming} className="space-y-3">
          <div className="grid grid-cols-2 gap-3">
            <NumberField id="comp-days" label="Extra days" min={0} value={draft.days} onChange={(value) => setDraft({ ...draft, days: value })} />
            <div><Label htmlFor="comp-tokens">Extra tokens (optional)</Label><Input id="comp-tokens" inputMode="numeric" placeholder={`For ${data.audience.tokenKeys} per-token keys`} value={draft.tokens} onChange={(event) => setDraft({ ...draft, tokens: event.target.value })} /></div>
          </div>
          <div><Label htmlFor="comp-message">Message to buyers</Label><Textarea id="comp-message" required maxLength={1000} placeholder="Maaf atas gangguan tadi malam. Sebagai gantinya, masa aktif kamu kami tambah." value={draft.message} onChange={(event) => setDraft({ ...draft, message: event.target.value })} /></div>
        </fieldset>
        {confirming && <p className="rounded-xl border border-[var(--inner-border)] bg-[var(--hover)] p-3 text-sm">Add <b>{gift}</b> to {days > 0 ? `${data.audience.keys} keys of ${data.audience.buyers} buyers` : `${data.audience.tokenKeys} per-token keys`} and message them? This cannot be undone in one step.</p>}
        <div className="flex justify-end gap-2">
          {confirming && <Button type="button" variant="ghost" onClick={() => setConfirming(false)}>Back</Button>}
          <Button type="submit" disabled={apply.isPending || gift === "" || draft.message.trim() === "" || data.audience.keys === 0}>{apply.isPending ? "Applying…" : confirming ? "Yes, apply now" : "Review"}</Button>
        </div>
      </form>
      {data.audience.keys === 0 && <p className="mt-2 text-xs text-[var(--text-2)]">No buyer has a running package yet.</p>}
      {data.compensations.length > 0 && (
        <ul className="mt-4 space-y-1 border-t border-[var(--inner-border)] pt-3 text-xs text-[var(--text-2)]">
          {data.compensations.map((row) => <li key={row.id} className="break-words">{new Date(row.createdAt).toLocaleString()} · {row.days > 0 ? `+${row.days} days ` : ""}{row.tokens > 0 ? `+${formatTokens(row.tokens)} tokens ` : ""}· {row.keys} keys · {row.message}</li>)}
        </ul>
      )}
    </Card>
  );
}

/** Free trial, referrals, compensation and the buyer funnel. */
export function GrowthPage() {
  const [window, setWindow] = useState("30");
  const query = useQuery({ queryKey: [...KEY, window], queryFn: () => apiGet<Growth>(`/shop/growth?days=${window}`), refetchInterval: 60_000, placeholderData: (previous) => previous });
  if (query.isError) return <StatePanel kind="error" title="Growth data could not be loaded" description={getErrorMessage(query.error)} action={<Button variant="secondary" onClick={() => void query.refetch()}>Retry</Button>} />;
  if (query.data === undefined) return <StatePanel kind="loading" title="Loading growth data" />;
  const { data } = query;
  return (
    <div className="space-y-4">
      <FunnelCard funnel={data.funnel} window={window} onWindow={setWindow} />
      <div className="grid items-start gap-4 lg:grid-cols-2">
        <Card>
          <CardHeader title="Free trial" sub="Unlimited tokens until time runs out. One claim per Telegram ID, ever." icon={Gift} />
          <p className="mb-3 text-sm text-[var(--text-2)]"><b className="text-[var(--text-1)]">{data.trialStats.claimed}</b> claimed · <b className="text-[var(--text-1)]">{data.trialStats.running}</b> running now</p>
          <SettingsForm name="trial" saved={data.trial} switchLabel="Offer the free trial" fields={[{ key: "hours", label: "Hours", min: 1 }, { key: "parallel", label: "Parallel requests", min: 1 }, { key: "rpm", label: "Requests per minute", min: 1 }, { key: "maxIps", label: "Max IPs", min: 1 }, { key: "maxInputTokens", label: "Max input tokens / request (0 = no cap)", min: 0 }]} />
          <TrialModelsForm saved={data.trial.models} />
        </Card>
        <Card>
          <CardHeader title="Referrals" sub="The inviter earns this when a new friend pays for the first time." icon={UserPlus} />
          <SettingsForm name="referral" saved={data.referral} switchLabel="Reward inviters" fields={[{ key: "days", label: "Bonus days", min: 1 }, { key: "tokens", label: "Bonus tokens (per-token keys)", min: 0 }]} />
          {data.topReferrers.length > 0 && <ol className="mt-4 space-y-1 border-t border-[var(--inner-border)] pt-3 text-sm">{data.topReferrers.map((row) => <li key={row.telegramId} className="flex justify-between gap-3"><span className="min-w-0 truncate">{row.name || row.telegramId}{row.username === null ? "" : ` @${row.username}`}</span><span className="shrink-0 text-[var(--text-2)]">{row.invited} invited · {row.paid} paid</span></li>)}</ol>}
        </Card>
      </div>
      <CompensationCard data={data} />
    </div>
  );
}
