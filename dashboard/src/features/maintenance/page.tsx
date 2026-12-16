import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useState } from "react";
import { Wrench } from "lucide-react";

import { Badge } from "../../components/ui/badge";
import { Button } from "../../components/ui/button";
import { Card, CardHeader } from "../../components/ui/card";
import { Label, Textarea } from "../../components/ui/input";
import { StatePanel } from "../../components/ui/state";
import { apiGet, apiPut } from "../../lib/api";
import { getErrorMessage } from "../../lib/helpers.js";
import { toast } from "../../lib/toast";

interface Maintenance {
  readonly enabled: boolean;
  readonly message: string;
  readonly since: string | null;
  readonly allowKeyIds: readonly string[];
  readonly keys: ReadonlyArray<{ readonly id: string; readonly name: string; readonly keyPrefix: string; readonly allowed: boolean }>;
  readonly botReady: boolean;
  readonly recipients?: number;
  readonly changed?: boolean;
}

const KEY = ["shop-maintenance"];

/** Pauses every customer key while admin keys keep working, and tells buyers on Telegram. */
export function MaintenancePage() {
  const queryClient = useQueryClient();
  const query = useQuery({ queryKey: KEY, queryFn: () => apiGet<Maintenance>("/shop/maintenance"), refetchInterval: 15_000 });
  const [message, setMessage] = useState<string | null>(null);
  const [confirming, setConfirming] = useState(false);
  const save = useMutation({
    mutationFn: (body: { enabled: boolean; message?: string; allowKeyIds?: readonly string[] }) => apiPut<Maintenance>("/shop/maintenance", body),
    onSuccess: (data) => {
      queryClient.setQueryData(KEY, data);
      setConfirming(false);
      setMessage(null);
      if (data.changed === true) toast.success(`${data.enabled ? "Maintenance started" : "Maintenance finished"}. ${data.recipients ?? 0} users are being told on Telegram`);
      else toast.success("Saved");
    },
    onError: (error) => { toast.error(getErrorMessage(error)); },
  });
  if (query.isError) return <StatePanel kind="error" title="Maintenance could not be loaded" description={getErrorMessage(query.error)} action={<Button variant="secondary" onClick={() => void query.refetch()}>Retry</Button>} />;
  if (query.data === undefined) return <StatePanel kind="loading" title="Loading maintenance" />;
  const data = query.data;
  const text = message ?? data.message;
  const allowed = data.keys.filter((key) => key.allowed).map((key) => key.id);
  const toggleKey = (id: string): void => save.mutate({ enabled: data.enabled, allowKeyIds: allowed.includes(id) ? allowed.filter((value) => value !== id) : [...allowed, id] });

  return (
    <div className="space-y-4">
      <Card>
        <CardHeader title="Maintenance" sub="Stops every customer API key at once. The admin keys below keep working." icon={Wrench} iconColor={data.enabled ? "var(--orange)" : undefined}>
          <Badge tone={data.enabled ? "warn" : "ok"}>{data.enabled ? "On" : "Off"}</Badge>
        </CardHeader>
        <div className="space-y-3">
          {data.enabled
            ? <p className="text-sm">Running since <b>{data.since === null ? "–" : new Date(data.since).toLocaleString()}</b>. Customers get <code>503</code> with a maintenance message.</p>
            : <p className="text-sm text-[var(--text-2)]">The router serves everyone normally.</p>}
          {!data.botReady && <p className="text-sm text-[var(--orange)]">The Telegram bot is not configured, so buyers will not be told.</p>}
          <div>
            <Label htmlFor="maintenance-message">Note for buyers (optional, added to the announcement)</Label>
            <Textarea id="maintenance-message" maxLength={1000} placeholder="Contoh: perpindahan server, perkiraan selesai pukul 22.00 WIB." value={text} onChange={(event) => setMessage(event.target.value)} />
          </div>
          {confirming && (
            <p className="rounded-xl border border-[var(--inner-border)] bg-[var(--hover)] p-3 text-sm">
              {data.enabled ? "Finish maintenance? Every customer key works again and all users are told on Telegram." : "Start maintenance? Every customer key stops right away and all users are told on Telegram."}
            </p>
          )}
          <div className="flex flex-wrap justify-end gap-2">
            {message !== null && message !== data.message && !confirming && <Button variant="secondary" disabled={save.isPending} onClick={() => save.mutate({ enabled: data.enabled, message: text })}>Save note</Button>}
            {confirming && <Button variant="ghost" onClick={() => setConfirming(false)}>Back</Button>}
            <Button variant={data.enabled ? "default" : "danger"} disabled={save.isPending} onClick={() => (confirming ? save.mutate({ enabled: !data.enabled, message: text }) : setConfirming(true))}>
              {save.isPending ? "Working…" : confirming ? (data.enabled ? "Yes, finish now" : "Yes, start now") : data.enabled ? "Finish maintenance" : "Start maintenance"}
            </Button>
          </div>
        </div>
      </Card>
      <Card>
        <CardHeader title="Keys that keep working" sub="Keys made in this console, not sold through the bot. Tick the ones that must keep answering." />
        {data.keys.length === 0 ? <p className="text-sm text-[var(--text-2)]">No admin keys. Create one under Overview.</p> : (
          <ul className="divide-y divide-white/5">
            {data.keys.map((key) => (
              <li key={key.id}>
                <label className="flex cursor-pointer items-center gap-3 py-2.5 text-sm">
                  <input type="checkbox" checked={key.allowed} disabled={save.isPending} onChange={() => toggleKey(key.id)} />
                  <span className="min-w-0 flex-1 break-words"><b>{key.name}</b> <span className="text-xs text-[var(--text-2)]">{key.keyPrefix}…</span></span>
                  {key.allowed && <Badge tone="ok">Keeps working</Badge>}
                </label>
              </li>
            ))}
          </ul>
        )}
        {data.enabled && allowed.length === 0 && <p className="mt-2 text-sm text-[var(--orange)]">No key is ticked, so nothing answers during maintenance.</p>}
      </Card>
    </div>
  );
}
