import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useEffect, useState } from "react";
import { Plus, Receipt, TicketPercent } from "lucide-react";

import { Badge } from "../../components/ui/badge";
import { Button } from "../../components/ui/button";
import { Card, CardHeader } from "../../components/ui/card";
import { Dialog } from "../../components/ui/dialog";
import { Input, Label } from "../../components/ui/input";
import { StatePanel } from "../../components/ui/state";
import { Tabs } from "../../components/ui/tabs";
import { apiDownload, apiGet, apiPatch, apiPost } from "../../lib/api";
import { getErrorMessage } from "../../lib/helpers.js";
import { toast } from "../../lib/toast";

type Status = "awaiting_payment" | "awaiting_review" | "fulfilling" | "paid" | "rejected" | "cancelled" | "expired";

interface Order {
  readonly id: string;
  readonly telegramId: number;
  readonly name: string;
  readonly username: string | null;
  readonly packageName: string;
  readonly amountIdr: number;
  readonly discountIdr: number;
  readonly promoCode: string | null;
  readonly renewal: boolean;
  readonly automatic: boolean;
  readonly hasProof: boolean;
  readonly status: Status;
  readonly createdAt: string;
  readonly paidAt: string | null;
}

interface Promo {
  readonly code: string;
  readonly percent: number;
  readonly maxUses: number | null;
  readonly used: number;
  readonly expiresAt: string | null;
  readonly active: boolean;
  readonly isPublic: boolean;
  /** Plans the code works on; null means every plan. */
  readonly packageIds: readonly string[] | null;
}

interface PromoPlan {
  readonly id: string;
  readonly name: string;
  readonly priceIdr: number;
  readonly active: boolean;
}

const STATUS: Record<Status, { readonly label: string; readonly tone: "ok" | "err" | "warn" | "info" | "default" }> = {
  awaiting_review: { label: "Needs review", tone: "warn" },
  fulfilling: { label: "Stuck, retry", tone: "err" },
  awaiting_payment: { label: "Waiting for payment", tone: "info" },
  paid: { label: "Paid", tone: "ok" },
  rejected: { label: "Rejected", tone: "err" },
  cancelled: { label: "Cancelled", tone: "default" },
  expired: { label: "Expired", tone: "default" },
};
const REASONS = ["Nominal tidak sesuai", "Bukti tidak jelas", "Pembayaran belum masuk"];
const ORDERS_KEY = ["shop-orders"];
const PROMOS_KEY = ["shop-promos"];
const idr = (value: number): string => `Rp${value.toLocaleString("id-ID")}`;
const when = (iso: string): string => new Date(iso).toLocaleString();
const reviewable = (order: Order): boolean => order.status === "awaiting_review" || order.status === "fulfilling";

function Proof({ orderId }: { readonly orderId: string }) {
  const [url, setUrl] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  useEffect(() => {
    let objectUrl: string | null = null;
    let current = true;
    apiDownload(`/shop/orders/${encodeURIComponent(orderId)}/proof`).then(({ blob }) => {
      if (!current) return;
      objectUrl = URL.createObjectURL(blob);
      setUrl(objectUrl);
    }, (reason: unknown) => { if (current) setError(getErrorMessage(reason)); });
    return () => { current = false; if (objectUrl !== null) URL.revokeObjectURL(objectUrl); };
  }, [orderId]);
  if (error !== null) return <p className="text-sm text-[var(--red)]">Payment proof could not be loaded: {error}</p>;
  if (url === null) return <p className="text-sm text-[var(--text-2)]">Loading payment proof…</p>;
  return <a href={url} target="_blank" rel="noreferrer"><img src={url} alt={`Payment proof for order ${orderId}`} className="mx-auto max-h-[55dvh] rounded-xl border border-[var(--inner-border)]" /></a>;
}

function ReviewDialog({ order, onClose }: { readonly order: Order; readonly onClose: () => void }) {
  const queryClient = useQueryClient();
  const [rejecting, setRejecting] = useState(false);
  const [reason, setReason] = useState(REASONS[0] ?? "");
  const done = (): void => { void queryClient.invalidateQueries({ queryKey: ORDERS_KEY }); onClose(); };
  const onError = (error: unknown): void => { toast.error(getErrorMessage(error)); void queryClient.invalidateQueries({ queryKey: ORDERS_KEY }); };
  const approve = useMutation({
    mutationFn: () => apiPost<{ delivered: boolean }>(`/shop/orders/${encodeURIComponent(order.id)}/approve`, {}),
    onSuccess: ({ delivered }) => {
      if (delivered) toast.success("Approved. The key was sent on Telegram");
      else toast.error("Approved and active, but the buyer could not be messaged. They can open it under Key saya");
      done();
    },
    onError,
  });
  const reject = useMutation({
    mutationFn: () => apiPost(`/shop/orders/${encodeURIComponent(order.id)}/reject`, { reason }),
    onSuccess: () => { toast.success("Rejected. The buyer was told why"); done(); },
    onError,
  });
  const busy = approve.isPending || reject.isPending;
  return (
    <Dialog open wide onClose={onClose} title={`Order ${order.id}`} footer={rejecting ? <>
      <Button variant="ghost" onClick={() => setRejecting(false)}>Back</Button>
      <Button variant="danger" disabled={busy || reason.trim() === ""} onClick={() => reject.mutate()}>{reject.isPending ? "Rejecting…" : "Reject order"}</Button>
    </> : <>
      <Button variant="secondary" disabled={busy} onClick={() => setRejecting(true)}>Reject</Button>
      {reviewable(order) && <Button disabled={busy} onClick={() => approve.mutate()}>{approve.isPending ? "Sending key…" : "Approve & send key"}</Button>}
    </>}>
      <div className="space-y-4">
        <dl className="grid grid-cols-2 gap-3 text-sm">
          <div><dt className="text-xs text-[var(--text-2)]">Buyer</dt><dd className="break-words font-semibold">{order.name || "No name"}{order.username === null ? "" : ` @${order.username}`}</dd></div>
          <div><dt className="text-xs text-[var(--text-2)]">To pay</dt><dd className="font-semibold tabular-nums">{idr(order.amountIdr)}</dd></div>
          <div><dt className="text-xs text-[var(--text-2)]">Package</dt><dd className="break-words">{order.packageName}{order.renewal ? " (renewal)" : ""}</dd></div>
          <div><dt className="text-xs text-[var(--text-2)]">Ordered</dt><dd>{when(order.createdAt)}</dd></div>
        </dl>
        {order.hasProof ? <Proof orderId={order.id} /> : <p className="text-sm text-[var(--text-2)]">{order.status === "awaiting_payment" ? "The buyer has not sent a payment proof yet." : "This order has no payment proof."}</p>}
        {rejecting && (
          <div>
            <Label htmlFor="reject-reason">Reason, sent to the buyer</Label>
            <Input id="reject-reason" maxLength={300} value={reason} onChange={(event) => setReason(event.target.value)} />
            <div className="mt-2 flex flex-wrap gap-2">{REASONS.map((text) => <Button key={text} type="button" size="sm" variant="secondary" onClick={() => setReason(text)}>{text}</Button>)}</div>
          </div>
        )}
      </div>
    </Dialog>
  );
}

function Orders() {
  const [status, setStatus] = useState("all");
  const [search, setSearch] = useState("");
  const [term, setTerm] = useState("");
  const [selected, setSelected] = useState<Order | null>(null);
  useEffect(() => { const timer = setTimeout(() => setTerm(search.trim()), 300); return () => clearTimeout(timer); }, [search]);
  const query = useQuery({
    queryKey: [...ORDERS_KEY, status, term],
    queryFn: () => apiGet<{ items: Order[]; counts: Partial<Record<Status, number>> }>(`/shop/orders?status=${status}&search=${encodeURIComponent(term)}`),
    refetchInterval: 15_000,
    placeholderData: (previous) => previous,
  });
  const counts = query.data?.counts ?? {};
  const tabs = [{ id: "all", label: "All" }, ...(Object.keys(STATUS) as Status[]).filter((id) => (counts[id] ?? 0) > 0 || id === "awaiting_review" || id === status).map((id) => ({ id, label: `${STATUS[id].label} (${counts[id] ?? 0})` }))];
  return (
    <>
      <Card>
        <CardHeader title="Orders" sub="The same orders as the Telegram bot. Approving here sends the key to the buyer's chat." icon={Receipt} />
        <div className="space-y-3">
          <Tabs tabs={tabs} value={status} onChange={setStatus} ariaLabel="Order status" />
          <Input aria-label="Search orders" placeholder="Search by buyer, Telegram ID or order ID" value={search} onChange={(event) => setSearch(event.target.value)} />
        </div>
      </Card>
      {query.isError ? <StatePanel kind="error" title="Orders could not be loaded" description={getErrorMessage(query.error)} action={<Button variant="secondary" onClick={() => void query.refetch()}>Retry</Button>} />
        : query.data === undefined ? <StatePanel kind="loading" title="Loading orders" />
          : query.data.items.length === 0 ? <StatePanel kind="empty" title="No orders here" description={term === "" ? "Orders appear as soon as a buyer picks a package in the bot." : "Try a different search."} />
            : (
              <Card>
                <ul className="divide-y divide-white/5">
                  {query.data.items.map((order) => (
                    <li key={order.id} className="flex flex-wrap items-center justify-between gap-3 py-3 first:pt-0 last:pb-0">
                      <div className="min-w-0 flex-1">
                        <div className="flex flex-wrap items-center gap-2">
                          <span className="break-words text-sm font-semibold">{order.name || "No name"}{order.username === null ? "" : ` @${order.username}`}</span>
                          <Badge tone={STATUS[order.status].tone}>{STATUS[order.status].label}</Badge>
                        </div>
                        <p className="mt-1 text-xs text-[var(--text-2)]">{order.packageName}{order.renewal ? " (renewal)" : ""} · {when(order.createdAt)}</p>
                        <p className="mt-0.5 text-xs text-[var(--text-3)]">{order.id} · {order.telegramId}{order.promoCode === null ? "" : ` · ${order.promoCode} −${idr(order.discountIdr)}`}{order.automatic ? " · automatic QRIS" : ""}</p>
                      </div>
                      <span className="text-sm font-semibold tabular-nums">{order.amountIdr === 0 ? "Free" : idr(order.amountIdr)}</span>
                      {(reviewable(order) || order.status === "awaiting_payment") && <Button size="sm" variant={reviewable(order) ? "default" : "secondary"} onClick={() => setSelected(order)}>{reviewable(order) ? "Review" : "Open"}</Button>}
                    </li>
                  ))}
                </ul>
              </Card>
            )}
      {selected !== null && <ReviewDialog order={selected} onClose={() => setSelected(null)} />}
    </>
  );
}

const EMPTY_PROMO: { code: string; percent: string; maxUses: string; days: string; isPublic: boolean; packageIds: string[] } = { code: "", percent: "20", maxUses: "", days: "", isPublic: true, packageIds: [] };

function Promos() {
  const queryClient = useQueryClient();
  const [draft, setDraft] = useState<typeof EMPTY_PROMO | null>(null);
  const query = useQuery({ queryKey: PROMOS_KEY, queryFn: () => apiGet<{ items: Promo[]; plans: PromoPlan[] }>("/shop/promos") });
  const plans = query.data?.plans ?? [];
  const planNames = (ids: readonly string[] | null): string => (ids === null ? "All plans" : ids.map((id) => plans.find((plan) => plan.id === id)?.name ?? id).join(", "));
  const togglePlan = (id: string): void => {
    if (draft === null) return;
    setDraft({ ...draft, packageIds: draft.packageIds.includes(id) ? draft.packageIds.filter((known) => known !== id) : [...draft.packageIds, id] });
  };
  const refresh = (): void => void queryClient.invalidateQueries({ queryKey: PROMOS_KEY });
  const onError = (error: unknown): void => { toast.error(getErrorMessage(error)); };
  const create = useMutation({
    mutationFn: (value: typeof EMPTY_PROMO) => apiPost("/shop/promos", { ...value, percent: Number(value.percent) }),
    onSuccess: () => { toast.success("Promo created"); setDraft(null); refresh(); },
    onError,
  });
  const toggle = useMutation({ mutationFn: (promo: Promo) => apiPatch(`/shop/promos/${encodeURIComponent(promo.code)}`, { active: !promo.active }), onSuccess: refresh, onError });
  const ended = (promo: Promo): string | null => {
    if (promo.expiresAt !== null && Date.parse(promo.expiresAt) <= Date.now()) return "Expired";
    if (promo.maxUses !== null && promo.used >= promo.maxUses) return "Used up";
    return null;
  };
  return (
    <>
      <Card>
        <CardHeader title="Promos" sub="Discount codes buyers enter in the bot. Each buyer can use a code once. A 100% code delivers the key at once, with no payment." icon={TicketPercent}>
          <Button size="sm" onClick={() => setDraft(EMPTY_PROMO)}><Plus size={12} /> New promo</Button>
        </CardHeader>
        {query.isError && <p className="text-sm text-[var(--red)]">{getErrorMessage(query.error)}</p>}
        {query.data?.items.length === 0 && <p className="text-sm text-[var(--text-2)]">No promos yet.</p>}
        {query.data !== undefined && query.data.items.length > 0 && (
          <ul className="divide-y divide-white/5">
            {query.data.items.map((promo) => (
              <li key={promo.code} className="flex flex-wrap items-center justify-between gap-3 py-3 last:pb-0">
                <div className="min-w-0">
                  <div className="flex flex-wrap items-center gap-2"><span className="font-mono text-sm font-semibold">{promo.code}</span><span className="text-sm">{promo.percent >= 100 ? "Free (100%)" : `${promo.percent}% off`}</span><Badge tone={!promo.active ? "default" : ended(promo) === null ? "ok" : "warn"}>{promo.active ? ended(promo) ?? "Active" : "Off"}</Badge>{!promo.isPublic && <Badge>Secret</Badge>}</div>
                  <p className="mt-1 text-xs text-[var(--text-2)]">{planNames(promo.packageIds)} · Used {promo.used}{promo.maxUses === null ? "" : ` of ${promo.maxUses}`}{promo.expiresAt === null ? " · no end date" : ` · until ${when(promo.expiresAt)}`}</p>
                </div>
                <Button size="sm" variant="secondary" disabled={toggle.isPending} onClick={() => toggle.mutate(promo)}>{promo.active ? "Turn off" : "Turn on"}</Button>
              </li>
            ))}
          </ul>
        )}
      </Card>
      {draft !== null && (
        <Dialog open onClose={() => setDraft(null)} title="New promo">
          <form className="space-y-3" onSubmit={(event) => { event.preventDefault(); create.mutate(draft); }}>
            <div><Label htmlFor="promo-code">Code</Label><Input id="promo-code" required minLength={2} maxLength={16} pattern="[A-Za-z0-9_\-]+" placeholder="HEMAT20" value={draft.code} onChange={(event) => setDraft({ ...draft, code: event.target.value.toUpperCase() })} /></div>
            <div className="grid gap-3 sm:grid-cols-3">
              <div><Label htmlFor="promo-percent">Discount (%)</Label><Input id="promo-percent" required type="number" min={1} max={100} value={draft.percent} onChange={(event) => setDraft({ ...draft, percent: event.target.value })} />{draft.percent === "100" && <p className="mt-1 text-xs text-[var(--green)]">Free: the key is sent at once.</p>}</div>
              <div><Label htmlFor="promo-uses">Max uses</Label><Input id="promo-uses" type="number" min={1} placeholder="No limit" value={draft.maxUses} onChange={(event) => setDraft({ ...draft, maxUses: event.target.value })} /></div>
              <div><Label htmlFor="promo-days">Days</Label><Input id="promo-days" type="number" min={1} placeholder="No end" value={draft.days} onChange={(event) => setDraft({ ...draft, days: event.target.value })} /></div>
            </div>
            <fieldset className="space-y-2">
              <legend className="text-sm font-medium">Plans</legend>
              <p className="text-xs text-[var(--text-2)]">{draft.packageIds.length === 0 ? "Works on every plan. Tick plans to limit the code to them." : `Works only on ${draft.packageIds.length} selected plan${draft.packageIds.length === 1 ? "" : "s"}.`}</p>
              <div className="grid max-h-48 gap-1.5 overflow-y-auto sm:grid-cols-2">
                {plans.map((plan) => (
                  <label key={plan.id} className="flex items-center gap-2 rounded-lg border border-[var(--inner-border)] px-2.5 py-1.5 text-sm">
                    <input type="checkbox" checked={draft.packageIds.includes(plan.id)} onChange={() => togglePlan(plan.id)} />
                    <span className="min-w-0 flex-1 truncate">{plan.name}</span>
                    <span className="text-xs text-[var(--text-3)]">{idr(plan.priceIdr)}{plan.active ? "" : " · hidden"}</span>
                  </label>
                ))}
              </div>
            </fieldset>
            <label className="flex items-center gap-2 text-sm"><input type="checkbox" checked={draft.isPublic} onChange={(event) => setDraft({ ...draft, isPublic: event.target.checked })} /> Show in the bot's Promo menu</label>
            <div className="flex justify-end gap-2"><Button type="button" variant="ghost" onClick={() => setDraft(null)}>Cancel</Button><Button type="submit" disabled={create.isPending}>Create promo</Button></div>
          </form>
        </Dialog>
      )}
    </>
  );
}

/** Reviews bot orders and manages promo codes. */
export function OrdersPage() {
  const [tab, setTab] = useState("orders");
  return (
    <div className="space-y-4">
      <Tabs tabs={[{ id: "orders", label: "Orders" }, { id: "promos", label: "Promos" }]} value={tab} onChange={setTab} ariaLabel="Orders and promos" />
      {tab === "orders" ? <Orders /> : <Promos />}
    </div>
  );
}
