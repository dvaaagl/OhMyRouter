import { useMutation, useQueryClient } from "@tanstack/react-query";

import { apiPatch } from "../../lib/api";
import { toast } from "../../lib/toast";
import { providerProxyKey, useProviderProxy } from "./provider-proxy-card";

const DIRECT = "direct";

/**
 * Overrides one API key's connection: follow the provider, go direct, or use one proxy.
 *
 * @param props.providerId Provider id.
 * @param props.accountId Key to change.
 * @param props.value The key's own setting.
 * @param props.label Accessible name.
 * @param props.invalidateKey Query to refresh after saving.
 * @returns A select control, or nothing when the provider cannot use a proxy.
 */
export function AccountProxySelect({ providerId, accountId, value, label, invalidateKey }: { readonly providerId: string; readonly accountId: string; readonly value: string | null; readonly label: string; readonly invalidateKey: readonly unknown[] }) {
  const queryClient = useQueryClient();
  const { data } = useProviderProxy(providerId);
  const save = useMutation({
    mutationFn: (proxyId: string | null) => apiPatch(`/accounts/${accountId}`, { proxyId }),
    onSuccess: () => {
      toast.success("Connection updated");
      void queryClient.invalidateQueries({ queryKey: invalidateKey });
      void queryClient.invalidateQueries({ queryKey: providerProxyKey(providerId) });
    },
    onError: (error) => toast.error(error instanceof Error ? error.message : "Could not update the connection"),
  });
  if (data?.directOnly === true) return null;
  const proxies = data?.proxies ?? [];
  const missing = value !== null && value !== DIRECT && !proxies.some((proxy) => proxy.id === value);
  return (
    <select
      aria-label={label}
      title={label}
      disabled={save.isPending}
      className="h-8 max-w-44 rounded-lg border border-[var(--inner-border)] bg-[var(--bg-1)] px-2 text-[11px]"
      value={value ?? "auto"}
      onChange={(event) => save.mutate(event.target.value === "auto" ? null : event.target.value)}
    >
      <option value="auto">Auto</option>
      <option value={DIRECT}>Direct</option>
      {missing && <option value={value}>Unknown proxy</option>}
      {proxies.map((proxy) => <option key={proxy.id} value={proxy.id}>{proxy.name}{proxy.active ? "" : " (off)"}</option>)}
    </select>
  );
}
