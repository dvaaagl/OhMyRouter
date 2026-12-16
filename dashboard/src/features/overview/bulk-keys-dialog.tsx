import { useMutation, useQueryClient } from "@tanstack/react-query";
import { useState } from "react";

import { ClipboardButton } from "../../components/patterns/clipboard-button";
import { Button } from "../../components/ui/button";
import { Dialog } from "../../components/ui/dialog";
import { Input, Label } from "../../components/ui/input";
import { apiPost } from "../../lib/api";
import { downloadBlob } from "../../lib/files";
import { getErrorMessage } from "../../lib/helpers.js";
import { qk } from "../../lib/query-keys";
import { toast } from "../../lib/toast";

interface NewKey {
  readonly id: string;
  readonly name: string;
  readonly key: string;
}

/**
 * Formats rows as CSV. Cells that a spreadsheet would run as a formula are neutralized.
 *
 * @param rows Header row first.
 * @returns CSV text.
 */
export function toCsv(rows: readonly (readonly string[])[]): string {
  return rows.map((row) => row.map((cell) => `"${(/^[=+\-@\t\r]/.test(cell) ? `'${cell}` : cell).replaceAll('"', '""')}"`).join(",")).join("\r\n");
}

/** Creates many API keys at once and offers them as a CSV file. */
export function BulkKeysDialog({ onClose }: { onClose: () => void }) {
  const queryClient = useQueryClient();
  const [name, setName] = useState("");
  const [count, setCount] = useState("10");
  const [rpm, setRpm] = useState("");
  const [parallel, setParallel] = useState("");
  const [daily, setDaily] = useState("");
  const [keys, setKeys] = useState<readonly NewKey[] | null>(null);
  const create = useMutation({
    mutationFn: () => {
      const limit = (value: string): number | null => (value.trim() === "" ? null : Number(value));
      return apiPost<{ items: NewKey[] }>("/keys/bulk", { name: name.trim(), count: Number(count), rateLimitRpm: limit(rpm), maxConcurrentRequests: limit(parallel), dailyTokenLimit: limit(daily) });
    },
    onSuccess: ({ items }) => {
      setKeys(items);
      void queryClient.invalidateQueries({ queryKey: qk.apiKeys.all });
    },
    onError: (error) => toast.error(getErrorMessage(error)),
  });

  if (keys !== null) {
    return (
      <Dialog open onClose={onClose} title={`${keys.length} API keys created`}>
        <div className="space-y-3">
          <p className="text-sm text-[var(--text-2)]">Save these now. Anyone with a key can use it.</p>
          <textarea readOnly aria-label="New API keys" rows={8} className="w-full rounded-xl border border-[var(--inner-border)] bg-[var(--bg-1)] p-3 font-mono text-xs" value={keys.map((row) => row.key).join("\n")} />
          <div className="flex justify-end gap-2">
            <ClipboardButton value={keys.map((row) => row.key).join("\n")} label="Copy all keys" />
            <Button size="sm" onClick={() => downloadBlob(`api-keys-${new Date().toISOString().slice(0, 10)}.csv`, toCsv([["name", "key"], ...keys.map((row) => [row.name, row.key])]), "text/csv;charset=utf-8")}>Download CSV</Button>
          </div>
        </div>
      </Dialog>
    );
  }
  return (
    <Dialog open onClose={onClose} title="Create many API keys">
      <form className="space-y-3" onSubmit={(event) => { event.preventDefault(); create.mutate(); }}>
        <div className="grid gap-3 sm:grid-cols-2">
          <div><Label htmlFor="bulk-name">Name</Label><Input id="bulk-name" required maxLength={60} placeholder="reseller" value={name} onChange={(event) => setName(event.target.value)} /></div>
          <div><Label htmlFor="bulk-count">How many</Label><Input id="bulk-count" type="number" required min={1} max={200} value={count} onChange={(event) => setCount(event.target.value)} /></div>
          <div><Label htmlFor="bulk-rpm">Requests per minute</Label><Input id="bulk-rpm" type="number" min={1} placeholder="No limit" value={rpm} onChange={(event) => setRpm(event.target.value)} /></div>
          <div><Label htmlFor="bulk-parallel">Parallel requests</Label><Input id="bulk-parallel" type="number" min={1} placeholder="No limit" value={parallel} onChange={(event) => setParallel(event.target.value)} /></div>
          <div><Label htmlFor="bulk-daily">Daily tokens</Label><Input id="bulk-daily" type="number" min={1} placeholder="No limit" value={daily} onChange={(event) => setDaily(event.target.value)} /></div>
        </div>
        <p className="text-xs text-[var(--text-3)]">Keys are numbered after the name and do not expire. Customers with an expiry date come from the Telegram bot.</p>
        <div className="flex justify-end gap-2"><Button type="button" variant="ghost" onClick={onClose}>Cancel</Button><Button type="submit" disabled={create.isPending}>{create.isPending ? "Creating…" : "Create keys"}</Button></div>
      </form>
    </Dialog>
  );
}
