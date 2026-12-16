import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useMemo, useState } from "react";
import { KeyRound, Pencil, RefreshCw, Search, Users } from "lucide-react";

import { ClipboardButton } from "../../components/patterns/clipboard-button";
import { Badge } from "../../components/ui/badge";
import { Button } from "../../components/ui/button";
import { Card, CardHeader } from "../../components/ui/card";
import { Dialog } from "../../components/ui/dialog";
import { Input, Label } from "../../components/ui/input";
import { apiGet, apiPatch, apiPost } from "../../lib/api";
import { formatTokens } from "../../lib/format";
import { getErrorMessage } from "../../lib/helpers.js";
import { toast } from "../../lib/toast";
import { BulkCustomersDialog } from "./bulk-dialog";

interface Plan {
  readonly id: string;
  readonly name: string;
  readonly activeDays: number;
  readonly maxConcurrent: number;
  readonly rateLimitRpm: number | null;
  readonly maxIps: number | null;
}

interface Customer {
  readonly id: string;
  readonly telegramId: number;
  readonly username: string | null;
  readonly firstName: string;
  readonly plan: string;
  readonly label: string | null;
  readonly keyPrefix: string;
  readonly active: boolean;
  readonly expired: boolean;
  readonly expiresAt: string;
  readonly lastUsedAt: string | null;
  readonly rateLimitRpm: number | null;
  readonly maxConcurrent: number | null;
  readonly maxIps: number | null;
  readonly activeIps: readonly string[];
  readonly noticeExempt: boolean;
  readonly totalTokens: number;
  readonly totalRequests: number;
}

interface Draft {
  planId: string;
  rateLimitRpm: string;
  maxConcurrent: string;
  maxIps: string;
  expiresAt: string;
  label: string;
  noticeExempt: boolean;
}

const QUERY_KEY = ["customers"];

const toLocalInput = (iso: string): string => {
  const date = new Date(iso);
  return new Date(date.getTime() - date.getTimezoneOffset() * 60_000).toISOString().slice(0, 16);
};

const statusOf = (customer: Customer): { label: string; tone: "ok" | "warn" | "err" } => {
  if (customer.expired || Date.parse(customer.expiresAt) <= Date.now()) return { label: "Expired", tone: "err" };
  return customer.active ? { label: "Active", tone: "ok" } : { label: "Paused", tone: "warn" };
};

const limitText = (value: number | null): string => (value === null ? "No limit" : String(value));

/** Manages customers who bought keys through the Telegram store. */
export function CustomersPage() {
  const queryClient = useQueryClient();
  const [search, setSearch] = useState("");
  const [editing, setEditing] = useState<Customer | null>(null);
  const [draft, setDraft] = useState<Draft | null>(null);
  const [selected, setSelected] = useState<ReadonlySet<string>>(new Set());
  const [bulkOpen, setBulkOpen] = useState(false);
  const [newSecret, setNewSecret] = useState<string | null>(null);
  const { data, isLoading, isError, refetch } = useQuery({
    queryKey: QUERY_KEY,
    queryFn: () => apiGet<{ items: Customer[]; plans: Plan[] }>("/customers"),
    refetchInterval: 15_000,
  });
  const refresh = (): void => void queryClient.invalidateQueries({ queryKey: QUERY_KEY });

  const save = useMutation({
    mutationFn: () => {
      if (editing === null || draft === null) throw new Error("Nothing to save");
      const number = (value: string): number | null => (value.trim() === "" ? null : Number(value));
      return apiPatch(`/customers/${editing.id}`, {
        ...(draft.planId === "" ? {} : { planId: draft.planId }),
        rateLimitRpm: number(draft.rateLimitRpm),
        maxConcurrent: number(draft.maxConcurrent),
        maxIps: number(draft.maxIps),
        expiresAt: new Date(draft.expiresAt).toISOString(),
        label: draft.label,
        noticeExempt: draft.noticeExempt,
      });
    },
    onSuccess: () => {
      toast.success("Customer updated");
      setEditing(null);
      refresh();
    },
    onError: (error) => toast.error(getErrorMessage(error)),
  });
  const toggle = useMutation({
    mutationFn: (customer: Customer) => apiPatch(`/customers/${customer.id}`, { active: !customer.active }),
    onSuccess: refresh,
    onError: (error) => toast.error(getErrorMessage(error)),
  });
  const rotate = useMutation({
    mutationFn: (customer: Customer) => apiPost<{ key: string }>(`/customers/${customer.id}/rotate`, {}),
    onSuccess: (result) => {
      setNewSecret(result.key);
      refresh();
    },
    onError: (error) => toast.error(getErrorMessage(error)),
  });
  const revoke = useMutation({
    mutationFn: (customer: Customer) => apiPost(`/customers/${customer.id}/revoke`, {}),
    onSuccess: () => {
      toast.success("Key revoked");
      setEditing(null);
      refresh();
    },
    onError: (error) => toast.error(getErrorMessage(error)),
  });
  const resetIps = useMutation({
    mutationFn: (customer: Customer) => apiPost(`/customers/${customer.id}/reset-ips`, {}),
    onSuccess: () => {
      toast.success("Active IPs cleared");
      refresh();
    },
    onError: (error) => toast.error(getErrorMessage(error)),
  });

  const removeIp = useMutation({
    mutationFn: ({ customer, ip }: { customer: Customer; ip: string }) => apiPost(`/customers/${customer.id}/remove-ip`, { ip }),
    onSuccess: (_result, { ip }) => {
      toast.success(`${ip} removed`);
      setEditing((current) => (current === null ? current : { ...current, activeIps: current.activeIps.filter((active) => active !== ip) }));
      refresh();
    },
    onError: (error) => toast.error(getErrorMessage(error)),
  });

  const items = useMemo(() => {
    const needle = search.trim().toLowerCase().replace(/^@/, "");
    const all = data?.items ?? [];
    if (needle === "") return all;
    return all.filter((row) => `${row.firstName} ${row.username ?? ""} ${row.telegramId} ${row.keyPrefix} ${row.plan} ${row.label ?? ""}`.toLowerCase().includes(needle));
  }, [data, search]);

  // Only rows on screen count, so a search never changes customers you cannot see.
  const chosen = items.filter((row) => selected.has(row.id)).map((row) => row.id);

  const open = (customer: Customer): void => {
    setEditing(customer);
    setDraft({
      planId: "",
      rateLimitRpm: customer.rateLimitRpm?.toString() ?? "",
      maxConcurrent: customer.maxConcurrent?.toString() ?? "",
      maxIps: customer.maxIps?.toString() ?? "",
      expiresAt: toLocalInput(customer.expiresAt),
      label: customer.label ?? "",
      noticeExempt: customer.noticeExempt,
    });
  };

  const choosePlan = (planId: string): void => {
    const plan = data?.plans.find((row) => row.id === planId);
    setDraft((current) => (current === null ? current : plan === undefined ? { ...current, planId: "" } : {
      ...current,
      planId,
      rateLimitRpm: plan.rateLimitRpm?.toString() ?? "",
      maxConcurrent: plan.maxConcurrent.toString(),
      maxIps: plan.maxIps?.toString() ?? "",
    }));
  };

  return (
    <div className="space-y-4">
      <Card>
        <CardHeader title="Customers" sub="Keys sold through the Telegram bot. Changes apply to the next request." icon={Users} />
        <div className="flex flex-wrap items-center gap-2 px-4 pb-4">
          <div className="relative min-w-[220px] flex-1">
            <Search size={14} className="absolute left-3 top-1/2 -translate-y-1/2 text-[var(--text-3)]" aria-hidden="true" />
            <Input aria-label="Search customers" className="pl-8" placeholder="Search name, @username, ID, or key" value={search} onChange={(event) => setSearch(event.target.value)} />
          </div>
          <Button variant="secondary" size="sm" onClick={() => void refetch()}><RefreshCw size={12} /> Refresh</Button>
          {items.length > 0 && <Button variant="secondary" size="sm" onClick={() => setSelected(chosen.length === items.length ? new Set() : new Set(items.map((row) => row.id)))}>{chosen.length === items.length ? "Clear selection" : "Select all"}</Button>}
          {chosen.length > 0 && <Button size="sm" onClick={() => setBulkOpen(true)}>Edit {chosen.length} selected</Button>}
        </div>
      </Card>

      {newSecret !== null && (
        <Card>
          <CardHeader title="New API key" sub="Send this to the customer. The old key has stopped working." icon={KeyRound} />
          <div className="flex items-center gap-2 px-4 pb-4 text-sm">
            <span className="min-w-0 flex-1 break-all font-mono">{newSecret}</span>
            <ClipboardButton value={newSecret} label="Copy API key" />
            <Button variant="secondary" size="sm" onClick={() => setNewSecret(null)}>Done</Button>
          </div>
        </Card>
      )}

      <Card>
        {isLoading && <p className="px-4 py-8 text-center text-sm text-[var(--text-2)]">Loading customers…</p>}
        {isError && <p className="px-4 py-8 text-center text-sm text-[var(--red)]">Customers could not be loaded.</p>}
        {!isLoading && !isError && items.length === 0 && (
          <p className="px-4 py-8 text-center text-sm text-[var(--text-2)]">{search === "" ? "No customers yet. Keys sold through the bot appear here." : "No customers match this search."}</p>
        )}
        {items.length > 0 && (
          <ul className="divide-y divide-white/5">
            {items.map((customer) => {
              const status = statusOf(customer);
              return (
                <li key={customer.id} className="flex flex-wrap items-center gap-3 px-4 py-3">
                  <input type="checkbox" aria-label={`Select ${customer.firstName || customer.keyPrefix}`} checked={selected.has(customer.id)} onChange={(event) => { const on = event.target.checked; setSelected((current) => { const next = new Set(current); if (on) next.add(customer.id); else next.delete(customer.id); return next; }); }} />
                  <div className="min-w-[240px] flex-1">
                    <div className="flex flex-wrap items-center gap-2">
                      <span className="text-sm font-semibold">{customer.firstName || "No name"}</span>
                      {customer.username !== null && <span className="text-xs text-[var(--text-3)]">@{customer.username}</span>}
                      <Badge tone={status.tone}>{status.label}</Badge>
                      <Badge tone="default">{customer.plan}</Badge>
                    </div>
                    <p className="mt-1 text-xs text-[var(--text-2)]">
                      <span className="font-mono">{customer.keyPrefix}…</span> · ID {customer.telegramId} · until {new Date(customer.expiresAt).toLocaleString()}
                    </p>
                    <p className="mt-1 text-xs text-[var(--text-3)]">
                      RPM {limitText(customer.rateLimitRpm)} · Parallel {limitText(customer.maxConcurrent)} · IPs {customer.activeIps.length}/{limitText(customer.maxIps)} · {formatTokens(customer.totalTokens)} tokens · {customer.totalRequests} requests{customer.noticeExempt ? " · no notice" : ""}
                    </p>
                  </div>
                  <div className="flex flex-wrap gap-2">
                    {!customer.expired && <Button variant="secondary" size="sm" disabled={toggle.isPending} onClick={() => toggle.mutate(customer)}>{customer.active ? "Pause" : "Resume"}</Button>}
                    {!customer.expired && <Button variant="secondary" size="sm" disabled={rotate.isPending} onClick={() => { if (window.confirm("Replace this key? The old key stops working immediately.")) rotate.mutate(customer); }}>Rotate</Button>}
                    <Button variant="secondary" size="sm" onClick={() => open(customer)}><Pencil size={12} /> Edit</Button>
                  </div>
                </li>
              );
            })}
          </ul>
        )}
      </Card>

      {bulkOpen && <BulkCustomersDialog ids={chosen} onClose={() => setBulkOpen(false)} onDone={() => { setBulkOpen(false); setSelected(new Set()); refresh(); }} />}
      {editing !== null && draft !== null && (
        <Dialog open onClose={() => setEditing(null)} title={`Edit ${editing.firstName || editing.keyPrefix}`}>
          <form className="space-y-3" onSubmit={(event) => { event.preventDefault(); save.mutate(); }}>
            <div>
              <Label htmlFor="customer-plan">Change plan</Label>
              <select id="customer-plan" className="h-10 w-full rounded-xl border border-[var(--inner-border)] bg-[var(--bg-1)] px-3 text-sm" value={draft.planId} onChange={(event) => choosePlan(event.target.value)}>
                <option value="">Keep {editing.plan}</option>
                {data?.plans.map((plan) => <option key={plan.id} value={plan.id}>{plan.name}</option>)}
              </select>
              <p className="mt-1 text-xs text-[var(--text-3)]">Picking a plan fills its limits below. Expiry only changes if you edit it.</p>
            </div>
            <div className="grid gap-3 sm:grid-cols-3">
              <div><Label htmlFor="customer-rpm">RPM</Label><Input id="customer-rpm" type="number" min={1} placeholder="No limit" value={draft.rateLimitRpm} onChange={(event) => setDraft({ ...draft, rateLimitRpm: event.target.value })} /></div>
              <div><Label htmlFor="customer-parallel">Parallel requests</Label><Input id="customer-parallel" type="number" min={1} placeholder="No limit" value={draft.maxConcurrent} onChange={(event) => setDraft({ ...draft, maxConcurrent: event.target.value })} /></div>
              <div><Label htmlFor="customer-ips">Max IPs</Label><Input id="customer-ips" type="number" min={1} placeholder="No limit" value={draft.maxIps} onChange={(event) => setDraft({ ...draft, maxIps: event.target.value })} /></div>
            </div>
            <div className="grid gap-3 sm:grid-cols-2">
              <div><Label htmlFor="customer-expiry">Active until</Label><Input id="customer-expiry" type="datetime-local" required value={draft.expiresAt} onChange={(event) => setDraft({ ...draft, expiresAt: event.target.value })} /></div>
              <div><Label htmlFor="customer-label">Label</Label><Input id="customer-label" maxLength={32} value={draft.label} onChange={(event) => setDraft({ ...draft, label: event.target.value })} /></div>
            </div>
            <label className="flex items-center gap-2 text-sm">
              <input type="checkbox" checked={draft.noticeExempt} onChange={(event) => setDraft({ ...draft, noticeExempt: event.target.checked })} />
              Exclude this key from the anti-reseller notice
            </label>
            <div className="rounded-xl border border-[var(--inner-border)] p-3 text-xs text-[var(--text-2)]">
              <div className="flex items-center justify-between gap-2">
                <span>Active IPs in the last hour: {editing.activeIps.length === 0 ? "none" : editing.activeIps.length}</span>
                {editing.activeIps.length > 0 && <Button type="button" variant="ghost" size="sm" onClick={() => resetIps.mutate(editing)}>Clear all</Button>}
              </div>
              {editing.activeIps.map((ip) => (
                <div key={ip} className="flex items-center justify-between gap-2"><span className="break-all font-mono">{ip}</span><Button type="button" variant="ghost" size="sm" aria-label={`Remove ${ip}`} disabled={removeIp.isPending} onClick={() => removeIp.mutate({ customer: editing, ip })}>Remove</Button></div>
              ))}
            </div>
            <div className="flex flex-wrap justify-between gap-2 pt-1">
              <Button type="button" variant="ghost" className="text-[var(--red)]" disabled={revoke.isPending} onClick={() => { if (window.confirm("Revoke this key permanently?")) revoke.mutate(editing); }}>Revoke key</Button>
              <div className="flex gap-2">
                <Button type="button" variant="ghost" onClick={() => setEditing(null)}>Cancel</Button>
                <Button type="submit" disabled={save.isPending}>{save.isPending ? "Saving…" : "Save changes"}</Button>
              </div>
            </div>
          </form>
        </Dialog>
      )}
    </div>
  );
}
