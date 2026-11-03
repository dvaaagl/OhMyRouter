import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useEffect, useState } from "react";
import { Network } from "lucide-react";

import { Badge } from "../../components/ui/badge";
import { Button } from "../../components/ui/button";
import { Card, CardHeader } from "../../components/ui/card";
import { api, apiGet } from "../../lib/api";
import { toast } from "../../lib/toast";

type Mode = "off" | "rotate" | "selected";
type Rotation = "per-key" | "per-request";

/** One key's current connection. */
export interface KeyAssignment {
  readonly accountId: string;
  readonly name: string;
  readonly source: "key" | "provider";
  readonly proxyId: string | null;
  readonly proxyName: string | null;
  readonly status: "direct" | "proxy" | "unavailable";
  readonly shared: boolean;
}

/** A provider's Apply Proxy state. */
export interface ProviderProxyState {
  readonly mode: Mode;
  readonly proxyIds: readonly string[];
  readonly rotation: Rotation;
  readonly directOnly: boolean;
  readonly proxies: ReadonlyArray<{ readonly id: string; readonly name: string; readonly active: boolean }>;
  readonly assignments: readonly KeyAssignment[];
}

/** Query key for a provider's Apply Proxy state. */
export const providerProxyKey = (providerId: string): readonly unknown[] => ["provider-proxy", providerId];

/**
 * Reads a provider's Apply Proxy state.
 *
 * @param providerId Provider id.
 * @returns The query.
 */
export function useProviderProxy(providerId: string) {
  return useQuery({ queryKey: providerProxyKey(providerId), queryFn: () => apiGet<ProviderProxyState>(`/providers/${providerId}/proxy`), enabled: providerId !== "" });
}

const MODES: ReadonlyArray<{ readonly value: Mode; readonly label: string; readonly hint: string }> = [
  { value: "rotate", label: "All proxies", hint: "Use every active proxy." },
  { value: "selected", label: "Chosen proxies", hint: "Use only the proxies you tick." },
  { value: "off", label: "Off", hint: "Connect from this server's IP." },
];

/**
 * Shows how a provider connects and which IP each of its keys uses.
 *
 * @param props.providerId Provider id.
 * @returns The Apply Proxy card.
 */
export function ProviderProxyCard({ providerId }: { readonly providerId: string }) {
  const queryClient = useQueryClient();
  const { data, isLoading, isError } = useProviderProxy(providerId);
  const [mode, setMode] = useState<Mode>("rotate");
  const [rotation, setRotation] = useState<Rotation>("per-key");
  const [proxyIds, setProxyIds] = useState<readonly string[]>([]);
  useEffect(() => {
    if (data === undefined) return;
    setMode(data.mode);
    setRotation(data.rotation);
    setProxyIds(data.proxyIds);
  }, [data]);
  const save = useMutation({
    mutationFn: () => api<ProviderProxyState>(`/providers/${providerId}/proxy`, { method: "PUT", headers: { "content-type": "application/json" }, body: JSON.stringify({ mode, rotation, proxyIds }) }),
    onSuccess: (next) => {
      toast.success("Proxy settings applied");
      queryClient.setQueryData(providerProxyKey(providerId), next);
    },
    onError: (error) => toast.error(error instanceof Error ? error.message : "Could not apply the proxy settings"),
  });

  if (isError) return <Card><p className="p-4 text-sm text-[var(--red)]">Proxy settings could not be loaded.</p></Card>;
  if (isLoading || data === undefined) return <Card><p className="p-4 text-sm text-[var(--text-2)]">Loading proxy settings…</p></Card>;
  if (data.directOnly) {
    return (
      <Card>
        <CardHeader title="Apply Proxy" icon={Network} sub="This provider's connection cannot go through a proxy, so it always uses this server's IP." />
      </Card>
    );
  }
  const sharedCount = data.assignments.filter((row) => row.shared).length;
  return (
    <Card>
      <CardHeader title="Apply Proxy" icon={Network} sub="Give each API key its own IP, so several keys never appear from one address." />
      <div className="space-y-4 px-4 pb-4">
        <div className="grid gap-2 sm:grid-cols-3" role="radiogroup" aria-label="Proxy mode">
          {MODES.map((option) => (
            <label key={option.value} className={`cursor-pointer rounded-xl border p-3 text-sm ${mode === option.value ? "border-[var(--accent)] bg-[var(--hover)]" : "border-[var(--inner-border)]"}`}>
              <span className="flex items-center gap-2 font-semibold"><input type="radio" name={`proxy-mode-${providerId}`} checked={mode === option.value} onChange={() => setMode(option.value)} /> {option.label}</span>
              <span className="mt-1 block text-xs text-[var(--text-2)]">{option.hint}</span>
            </label>
          ))}
        </div>
        {mode === "selected" && (
          <fieldset className="rounded-xl border border-[var(--inner-border)] p-3">
            <legend className="px-1 text-xs font-semibold">Proxies</legend>
            {data.proxies.length === 0 && <p className="text-xs text-[var(--text-2)]">No proxies yet. Add them in Proxy & Requests.</p>}
            <div className="grid gap-1 sm:grid-cols-2">
              {data.proxies.map((proxy) => (
                <label key={proxy.id} className="flex items-center gap-2 text-sm">
                  <input type="checkbox" checked={proxyIds.includes(proxy.id)} onChange={(event) => setProxyIds(event.target.checked ? [...proxyIds, proxy.id] : proxyIds.filter((id) => id !== proxy.id))} />
                  {proxy.name}{proxy.active ? "" : " (off)"}
                </label>
              ))}
            </div>
          </fieldset>
        )}
        {mode !== "off" && (
          <div>
            <label className="text-xs font-semibold" htmlFor={`proxy-rotation-${providerId}`}>IP rotation</label>
            <select id={`proxy-rotation-${providerId}`} className="mt-1 block h-10 w-full max-w-md rounded-xl border border-[var(--inner-border)] bg-[var(--bg-1)] px-3 text-sm" value={rotation} onChange={(event) => setRotation(event.target.value as Rotation)}>
              <option value="per-key">One fixed IP per key (safest)</option>
              <option value="per-request">New IP on every request</option>
            </select>
            {rotation === "per-request" && <p className="mt-1 text-xs text-[var(--text-2)]">A key that changes IP within seconds is easier for a provider to flag.</p>}
          </div>
        )}
        <div className="flex justify-end"><Button disabled={save.isPending} onClick={() => save.mutate()}>{save.isPending ? "Applying…" : "Apply"}</Button></div>
        {data.assignments.length > 0 && (
          <div className="rounded-xl border border-[var(--inner-border)] p-3">
            <p className="text-xs font-semibold">Current IP per key</p>
            {sharedCount > 0 && <p className="mt-1 text-xs text-[var(--text-2)]">{sharedCount} keys share an IP because there are fewer proxies than keys. Add more proxies to separate them.</p>}
            <ul className="mt-2 space-y-1">
              {data.assignments.map((row) => (
                <li key={row.accountId} className="flex flex-wrap items-center justify-between gap-2 text-xs">
                  <span className="min-w-0 truncate font-medium">{row.name}</span>
                  <span className="flex items-center gap-1.5">
                    {row.status === "direct" && <Badge tone="default">This server's IP</Badge>}
                    {row.status === "unavailable" && <Badge tone="warn">No proxy available</Badge>}
                    {row.status === "proxy" && <Badge tone="ok">{data.rotation === "per-request" && row.source === "provider" ? "Rotating" : row.proxyName}</Badge>}
                    {row.shared && <Badge tone="warn">Shared</Badge>}
                    {row.source === "key" && <Badge tone="info">Set on key</Badge>}
                  </span>
                </li>
              ))}
            </ul>
          </div>
        )}
      </div>
    </Card>
  );
}
