import { useMutation } from "@tanstack/react-query";
import { useState } from "react";

import { Button } from "../../components/ui/button";
import { Dialog } from "../../components/ui/dialog";
import { Input, Label } from "../../components/ui/input";
import { apiPost } from "../../lib/api";
import { getErrorMessage } from "../../lib/helpers.js";
import { toast } from "../../lib/toast";

/** Changes limits, expiry, or status for the chosen customers. Empty fields stay as they are. */
export function BulkCustomersDialog({ ids, onClose, onDone }: { ids: readonly string[]; onClose: () => void; onDone: () => void }) {
  const [days, setDays] = useState("");
  const [rpm, setRpm] = useState("");
  const [parallel, setParallel] = useState("");
  const [maxIps, setMaxIps] = useState("");
  const [status, setStatus] = useState("");
  const apply = useMutation({
    mutationFn: () => apiPost<{ updated: number; failed: { id: string; message: string }[] }>("/customers/bulk", {
      ids,
      ...(days === "" ? {} : { extendDays: Number(days) }),
      ...(rpm === "" ? {} : { rateLimitRpm: Number(rpm) }),
      ...(parallel === "" ? {} : { maxConcurrent: Number(parallel) }),
      ...(maxIps === "" ? {} : { maxIps: Number(maxIps) }),
      ...(status === "" ? {} : { active: status === "active" }),
    }),
    onSuccess: ({ updated, failed }) => {
      if (failed.length > 0) toast.error(`${updated} updated, ${failed.length} failed: ${failed[0]?.message ?? ""}`);
      else toast.success(`${updated} customers updated`);
      onDone();
    },
    onError: (error) => toast.error(getErrorMessage(error)),
  });
  const empty = [days, rpm, parallel, maxIps, status].every((value) => value === "");
  return (
    <Dialog open onClose={onClose} title={`Edit ${ids.length} customers`}>
      <form className="space-y-3" onSubmit={(event) => { event.preventDefault(); apply.mutate(); }}>
        <p className="text-xs text-[var(--text-2)]">Empty fields stay as they are. Enter 0 for no limit.</p>
        <div className="grid gap-3 sm:grid-cols-2">
          <div><Label htmlFor="bulk-days">Add days</Label><Input id="bulk-days" type="number" min={1} max={3650} value={days} onChange={(event) => setDays(event.target.value)} /></div>
          <div><Label htmlFor="bulk-customer-rpm">RPM</Label><Input id="bulk-customer-rpm" type="number" min={0} value={rpm} onChange={(event) => setRpm(event.target.value)} /></div>
          <div><Label htmlFor="bulk-customer-parallel">Parallel requests</Label><Input id="bulk-customer-parallel" type="number" min={0} value={parallel} onChange={(event) => setParallel(event.target.value)} /></div>
          <div><Label htmlFor="bulk-customer-ips">Max IPs</Label><Input id="bulk-customer-ips" type="number" min={0} value={maxIps} onChange={(event) => setMaxIps(event.target.value)} /></div>
          <div>
            <Label htmlFor="bulk-customer-status">Status</Label>
            <select id="bulk-customer-status" className="h-10 w-full rounded-xl border border-[var(--inner-border)] bg-[var(--bg-1)] px-3 text-sm" value={status} onChange={(event) => setStatus(event.target.value)}>
              <option value="">Keep</option><option value="active">Resume</option><option value="paused">Pause</option>
            </select>
          </div>
        </div>
        <div className="flex justify-end gap-2"><Button type="button" variant="ghost" onClick={onClose}>Cancel</Button><Button type="submit" disabled={empty || apply.isPending}>{apply.isPending ? "Applying…" : "Apply changes"}</Button></div>
      </form>
    </Dialog>
  );
}
