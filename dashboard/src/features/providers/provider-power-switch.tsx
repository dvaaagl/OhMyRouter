import { useMutation, useQueryClient } from "@tanstack/react-query";
import { apiPut } from "../../lib/api";
import { qk } from "../../lib/query-keys";
import { toast } from "../../lib/toast";
import { Switch } from "../../components/ui/switch";

interface ProviderSwitchResult {
  readonly providerId: string;
  readonly enabled: boolean;
  readonly disabled: readonly string[];
}

/**
 * On/off switch for one provider. Off stops new requests only; requests already upstream finish.
 *
 * @param providerId Built-in provider id or custom provider slug.
 * @param name Display name, for the label and toasts.
 * @param enabled Current state.
 */
export function ProviderPowerSwitch({ providerId, name, enabled }: { readonly providerId: string; readonly name: string; readonly enabled: boolean }) {
  const qc = useQueryClient();
  const mutation = useMutation({
    mutationFn: (next: boolean) => apiPut<ProviderSwitchResult>("/provider-switch", { providerId, enabled: next }),
    onSuccess: (result) => {
      void qc.invalidateQueries({ queryKey: qk.providers.all });
      toast.success(result.enabled ? `${name} is on` : `${name} is off. Running requests will finish; new requests skip it.`);
    },
    onError: (error: Error) => toast.error(error.message),
  });
  const shown = mutation.isPending && mutation.variables !== undefined ? mutation.variables : enabled;
  return (
    <div className="flex items-center gap-2">
      <span className={shown ? "text-[11px] font-medium text-[var(--text-2)]" : "text-[11px] font-semibold text-[var(--orange)]"}>{shown ? "On" : "Off"}</span>
      <Switch checked={shown} disabled={mutation.isPending} onChange={(next) => mutation.mutate(next)} label={`${shown ? "Turn off" : "Turn on"} ${name}`} />
    </div>
  );
}
