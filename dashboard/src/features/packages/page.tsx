import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useState } from "react";
import { Package, Pencil, Plus, RefreshCw } from "lucide-react";

import { Badge } from "../../components/ui/badge";
import { Button } from "../../components/ui/button";
import { Card, CardHeader } from "../../components/ui/card";
import { Dialog } from "../../components/ui/dialog";
import { Input, Label } from "../../components/ui/input";
import { apiGet, apiPatch, apiPost } from "../../lib/api";
import { formatTokens } from "../../lib/format";
import { getErrorMessage } from "../../lib/helpers.js";
import { toast } from "../../lib/toast";

type Kind = "unlimited" | "token";
/** What the editor offers: a reseller plan is an unlimited package with sub-key slots. */
type Type = Kind | "reseller";

interface StorePackage {
  readonly id: string;
  readonly name: string;
  readonly priceIdr: number;
  readonly activeDays: number;
  readonly maxConcurrent: number;
  readonly rateLimitRpm: number | null;
  readonly maxIps: number | null;
  readonly fairUseDailyTokens: number | null;
  readonly kind: Kind;
  readonly tokenQuota: number | null;
  readonly maxInputTokens: number | null;
  readonly models: readonly string[] | null;
  readonly active: boolean;
  readonly recommended: boolean;
  /** Set on reseller plans; older servers omit it. */
  readonly resellerSlots?: number | null;
}

interface Draft {
  name: string;
  priceIdr: string;
  activeDays: string;
  maxConcurrent: string;
  rateLimitRpm: string;
  maxIps: string;
  kind: Type;
  resellerSlots: string;
  tokenQuota: string;
  fairUseDailyTokens: string;
  maxInputTokens: string;
  models: string;
}

const QUERY_KEY = ["packages"];
const EMPTY: Draft = { name: "", priceIdr: "", activeDays: "30", maxConcurrent: "3", rateLimitRpm: "", maxIps: "", kind: "unlimited", resellerSlots: "", tokenQuota: "", fairUseDailyTokens: "", maxInputTokens: "", models: "" };

const idr = (value: number): string => `Rp${value.toLocaleString("id-ID")}`;
const digits = (value: string): string => value.replace(/[._\s,]/g, "");
const numberOrNull = (value: string): number | null => (digits(value) === "" ? null : Number(digits(value)));

const toDraft = (pkg: StorePackage): Draft => ({
  name: pkg.name,
  priceIdr: String(pkg.priceIdr),
  activeDays: String(pkg.activeDays),
  maxConcurrent: String(pkg.maxConcurrent),
  rateLimitRpm: pkg.rateLimitRpm?.toString() ?? "",
  maxIps: pkg.maxIps?.toString() ?? "",
  kind: typeof pkg.resellerSlots === "number" ? "reseller" : pkg.kind,
  resellerSlots: pkg.resellerSlots?.toString() ?? "",
  tokenQuota: pkg.tokenQuota?.toString() ?? "",
  fairUseDailyTokens: pkg.fairUseDailyTokens?.toString() ?? "",
  maxInputTokens: pkg.maxInputTokens?.toString() ?? "",
  models: (pkg.models ?? []).join(", "),
});

/** Splits a comma or newline separated model list; empty means every model. */
const modelList = (value: string): string[] | null => {
  const names = [...new Set(value.split(/[,\n]/).map((name) => name.trim()).filter((name) => name !== ""))];
  return names.length === 0 ? null : names;
};

const termsOf = (pkg: StorePackage): string => {
  if (typeof pkg.resellerSlots === "number") return `Reseller · ${pkg.resellerSlots} sub-keys · unlimited · no anti-reseller notice`;
  if (pkg.kind === "token" && pkg.tokenQuota !== null) return `${formatTokens(pkg.tokenQuota)} tokens`;
  return pkg.fairUseDailyTokens === null ? "Unlimited" : `Unlimited · fair use ${formatTokens(pkg.fairUseDailyTokens)}/day`;
};

/** Store packages: unlimited (use freely until expiry) or per token (prepaid balance). Same rows as the bot's admin menu. */
export function PackagesPage() {
  const queryClient = useQueryClient();
  const [editing, setEditing] = useState<StorePackage | "new" | null>(null);
  const [draft, setDraft] = useState<Draft>(EMPTY);
  const { data, isLoading, isError, refetch } = useQuery({ queryKey: QUERY_KEY, queryFn: () => apiGet<{ items: StorePackage[] }>("/packages") });
  const refresh = (): void => void queryClient.invalidateQueries({ queryKey: QUERY_KEY });
  const onError = (error: unknown): void => { toast.error(getErrorMessage(error)); };

  const save = useMutation({
    mutationFn: async () => {
      const body = {
        name: draft.name.trim(),
        priceIdr: numberOrNull(draft.priceIdr),
        activeDays: numberOrNull(draft.activeDays),
        maxConcurrent: numberOrNull(draft.maxConcurrent),
        kind: draft.kind === "token" ? "token" : "unlimited",
        tokenQuota: draft.kind === "token" ? numberOrNull(draft.tokenQuota) : null,
        // Empty clears the slots, turning a reseller plan back into an ordinary one.
        resellerSlots: draft.kind === "reseller" ? numberOrNull(draft.resellerSlots) : null,
        rateLimitRpm: numberOrNull(draft.rateLimitRpm),
        maxIps: numberOrNull(draft.maxIps),
        fairUseDailyTokens: draft.kind === "unlimited" ? numberOrNull(draft.fairUseDailyTokens) : null,
      };
      // Request limits are set after creation through the same edit path, so both screens share one validation.
      const limits = { maxInputTokens: numberOrNull(draft.maxInputTokens), models: modelList(draft.models) };
      if (editing === "new") {
        const created = await apiPost<StorePackage>("/packages", body);
        return apiPatch(`/packages/${encodeURIComponent(created.id)}`, limits);
      }
      if (editing === null) throw new Error("Nothing to save");
      return apiPatch(`/packages/${encodeURIComponent(editing.id)}`, { ...body, ...limits });
    },
    onSuccess: () => { toast.success("Package saved — the bot and website show it now"); setEditing(null); refresh(); },
    onError,
  });
  const toggle = useMutation({
    mutationFn: ({ pkg, field }: { pkg: StorePackage; field: "active" | "recommended" }) => apiPatch(`/packages/${encodeURIComponent(pkg.id)}`, { [field]: !pkg[field] }),
    onSuccess: refresh,
    onError,
  });

  const all = data?.items ?? [];
  const groups = [
    { title: "Regular packages", sub: "Sold under Buy a plan in the bot and on the website.", items: all.filter((pkg) => typeof pkg.resellerSlots !== "number") },
    { title: "Reseller packages", sub: "Sold under Reseller in the bot and in the website's reseller block. See who bought them on the Resellers page.", items: all.filter((pkg) => typeof pkg.resellerSlots === "number") },
  ];

  const open = (pkg: StorePackage | "new"): void => {
    setEditing(pkg);
    setDraft(pkg === "new" ? EMPTY : toDraft(pkg));
  };

  return (
    <div className="space-y-4">
      <Card>
        <CardHeader title="Packages" sub="Unlimited: use freely until expiry. Per token: a prepaid balance that stops when used up; renewals add to it. Reseller: an unlimited key that mints sub-keys for the buyer's own customers, without the anti-reseller notice." icon={Package} />
        <div className="flex flex-wrap gap-2 px-4 pb-4">
          <Button size="sm" onClick={() => open("new")}><Plus size={12} /> New package</Button>
          <Button variant="secondary" size="sm" onClick={() => void refetch()}><RefreshCw size={12} /> Refresh</Button>
        </div>
      </Card>

      {isLoading && <Card><p className="px-4 py-8 text-center text-sm text-[var(--text-2)]">Loading packages…</p></Card>}
      {isError && <Card><p className="px-4 py-8 text-center text-sm text-[var(--red)]">Packages could not be loaded.</p></Card>}
      {data !== undefined && groups.map(({ title, sub, items }) => (
        <Card key={title}>
          <CardHeader title={title} sub={sub} icon={Package} />
          {items.length === 0 ? (
            <p className="px-4 pb-6 text-center text-sm text-[var(--text-2)]">None yet.</p>
          ) : (
          <ul className="divide-y divide-white/5">
            {items.map((pkg) => (
              <li key={pkg.id} className="flex flex-wrap items-center gap-3 px-4 py-3">
                <div className="min-w-[240px] flex-1">
                  <div className="flex flex-wrap items-center gap-2">
                    <span className="text-sm font-semibold">{pkg.name}</span>
                    <Badge tone={typeof pkg.resellerSlots === "number" ? "warn" : pkg.kind === "token" ? "info" : "accent"}>{typeof pkg.resellerSlots === "number" ? "Reseller" : pkg.kind === "token" ? "Per token" : "Unlimited"}</Badge>
                    <Badge tone={pkg.active ? "ok" : "default"}>{pkg.active ? "On sale" : "Hidden"}</Badge>
                    {pkg.recommended && <Badge tone="warn">Recommended</Badge>}
                  </div>
                  <p className="mt-1 text-xs text-[var(--text-2)]">{idr(pkg.priceIdr)} · {termsOf(pkg)} · {pkg.activeDays} days</p>
                  <p className="mt-1 text-xs text-[var(--text-3)]">Parallel {pkg.maxConcurrent} · RPM {pkg.rateLimitRpm ?? (typeof pkg.resellerSlots === "number" ? "no limit" : "default")} · IPs {pkg.maxIps ?? "no limit"}{typeof pkg.resellerSlots === "number" ? " per sub-key" : ""} · Input/request {pkg.maxInputTokens === null ? "no cap" : formatTokens(pkg.maxInputTokens)} · Models {pkg.models === null ? "all" : pkg.models.join(", ")}</p>
                </div>
                <div className="flex flex-wrap gap-2">
                  <Button variant="secondary" size="sm" disabled={toggle.isPending} onClick={() => toggle.mutate({ pkg, field: "active" })}>{pkg.active ? "Hide" : "Sell"}</Button>
                  <Button variant="secondary" size="sm" disabled={toggle.isPending} onClick={() => toggle.mutate({ pkg, field: "recommended" })}>{pkg.recommended ? "Unstar" : "Star"}</Button>
                  <Button variant="secondary" size="sm" onClick={() => open(pkg)}><Pencil size={12} /> Edit</Button>
                </div>
              </li>
            ))}
          </ul>
          )}
        </Card>
      ))}

      {editing !== null && (
        <Dialog open onClose={() => setEditing(null)} title={editing === "new" ? "New package" : `Edit ${editing.name}`}>
          <form className="space-y-3" onSubmit={(event) => { event.preventDefault(); save.mutate(); }}>
            <div className="grid gap-2 sm:grid-cols-3">
              {(["unlimited", "token", "reseller"] as const).map((kind) => (
                <button key={kind} type="button" onClick={() => setDraft({ ...draft, kind, ...(kind === "reseller" && draft.maxIps === "" ? { maxIps: "5" } : {}) })} className={`rounded-xl border p-3 text-left text-sm ${draft.kind === kind ? "border-[var(--accent-fill)] bg-[var(--hover)]" : "border-[var(--inner-border)]"}`}>
                  <span className="font-semibold">{kind === "unlimited" ? "♾ Unlimited" : kind === "token" ? "🎟 Per token" : "🤝 Reseller"}</span>
                  <span className="mt-1 block text-xs text-[var(--text-3)]">{kind === "unlimited" ? "Use freely until the package expires." : kind === "token" ? "A token balance; requests stop when it runs out." : "Unlimited key that mints sub-keys for customers, no notice."}</span>
                </button>
              ))}
            </div>
            <div><Label htmlFor="pkg-name">Name</Label><Input id="pkg-name" required maxLength={40} value={draft.name} onChange={(event) => setDraft({ ...draft, name: event.target.value })} /></div>
            <div className="grid gap-3 sm:grid-cols-3">
              <div><Label htmlFor="pkg-price">Price (Rp)</Label><Input id="pkg-price" required inputMode="numeric" value={draft.priceIdr} onChange={(event) => setDraft({ ...draft, priceIdr: event.target.value })} /></div>
              <div><Label htmlFor="pkg-days">{draft.kind === "token" ? "Valid for (days)" : "Active days"}</Label><Input id="pkg-days" required type="number" min={1} value={draft.activeDays} onChange={(event) => setDraft({ ...draft, activeDays: event.target.value })} /></div>
              <div><Label htmlFor="pkg-parallel">Parallel requests</Label><Input id="pkg-parallel" required type="number" min={1} value={draft.maxConcurrent} onChange={(event) => setDraft({ ...draft, maxConcurrent: event.target.value })} /></div>
            </div>
            {draft.kind === "token" ? (
              <div>
                <Label htmlFor="pkg-tokens">Tokens included</Label>
                <Input id="pkg-tokens" required inputMode="numeric" placeholder="10000000" value={draft.tokenQuota} onChange={(event) => setDraft({ ...draft, tokenQuota: event.target.value })} />
                <p className="mt-1 text-[11px] text-[var(--text-3)]">{numberOrNull(draft.tokenQuota) === null ? "Weighted tokens: cache reads count at the abuse policy's cache weight." : `${formatTokens(numberOrNull(draft.tokenQuota) ?? 0)} tokens. A renewal adds this to the key's balance; leftover tokens carry over.`}</p>
              </div>
            ) : draft.kind === "reseller" ? (
              <div>
                <Label htmlFor="pkg-slots">Sub-key slots</Label>
                <Input id="pkg-slots" required type="number" min={1} max={1000} placeholder="10" value={draft.resellerSlots} onChange={(event) => setDraft({ ...draft, resellerSlots: event.target.value })} />
                <p className="mt-1 text-[11px] text-[var(--text-3)]">How many sub-keys the buyer can hold at once. Each sub-key copies this package's parallel, RPM, IP, input and model limits, and carries no anti-reseller notice. Sharing detection still runs per sub-key.</p>
              </div>
            ) : (
              <div>
                <Label htmlFor="pkg-fairuse">Daily fair use (optional)</Label>
                <Input id="pkg-fairuse" inputMode="numeric" placeholder="Empty = truly unlimited" value={draft.fairUseDailyTokens} onChange={(event) => setDraft({ ...draft, fairUseDailyTokens: event.target.value })} />
                <p className="mt-1 text-[11px] text-[var(--text-3)]">Past this many weighted tokens in a day (WIB) the key is suspended automatically.</p>
              </div>
            )}
            <div className="grid gap-3 sm:grid-cols-2">
              <div>
                <Label htmlFor="pkg-rpm">RPM (requests per minute)</Label>
                <Input id="pkg-rpm" type="number" min={1} max={100000} placeholder={draft.kind === "reseller" ? "Empty = no limit" : "Empty = store default"} value={draft.rateLimitRpm} onChange={(event) => setDraft({ ...draft, rateLimitRpm: event.target.value })} />
                <p className="mt-1 text-[11px] text-[var(--text-3)]">{draft.kind === "reseller" ? "Per sub-key. Empty means no limit; reseller plans ignore the store default." : "Per key. Empty uses the store's default RPM, or no limit if none is set."}</p>
              </div>
              <div>
                <Label htmlFor="pkg-ips">Max IPs</Label>
                <Input id="pkg-ips" type="number" min={1} max={100000} placeholder="Empty = no limit" value={draft.maxIps} onChange={(event) => setDraft({ ...draft, maxIps: event.target.value })} />
                <p className="mt-1 text-[11px] text-[var(--text-3)]">{draft.kind === "reseller" ? "Active IPs per sub-key in the last hour (5 is the usual reseller limit)." : "Active IPs per key in the last hour."}</p>
              </div>
            </div>
            <div className="grid gap-3 sm:grid-cols-2">
              <div>
                <Label htmlFor="pkg-maxin">Max input tokens per request</Label>
                <Input id="pkg-maxin" inputMode="numeric" placeholder="Empty = no cap" value={draft.maxInputTokens} onChange={(event) => setDraft({ ...draft, maxInputTokens: event.target.value })} />
                <p className="mt-1 text-[11px] text-[var(--text-3)]">Bigger requests are refused with a clear message (1,000 to 10,000,000), so one buyer cannot drain a shared upstream account.</p>
              </div>
              <div>
                <Label htmlFor="pkg-models">Allowed models</Label>
                <Input id="pkg-models" placeholder="Empty = every model for sale" value={draft.models} onChange={(event) => setDraft({ ...draft, models: event.target.value })} />
                <p className="mt-1 text-[11px] text-[var(--text-3)]">Comma separated, exactly as buyers see them in /v1/models (for example subq-savant-latest).</p>
              </div>
            </div>
            <p className="text-xs text-[var(--text-3)]">Changes apply to the next order. Keys already sold keep their terms until renewed (edit a single key's RPM in Customers).</p>
            <div className="flex justify-end gap-2">
              <Button type="button" variant="ghost" onClick={() => setEditing(null)}>Cancel</Button>
              <Button type="submit" disabled={save.isPending}>{save.isPending ? "Saving…" : "Save package"}</Button>
            </div>
          </form>
        </Dialog>
      )}
    </div>
  );
}
