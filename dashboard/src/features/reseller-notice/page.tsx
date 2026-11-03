import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useEffect, useState } from "react";
import { Plus, ShieldCheck, X } from "lucide-react";

import { Button } from "../../components/ui/button";
import { Card, CardHeader } from "../../components/ui/card";
import { Input, Label } from "../../components/ui/input";
import { api, apiGet } from "../../lib/api";
import { getErrorMessage } from "../../lib/helpers.js";
import { toast } from "../../lib/toast";

interface NoticeConfig {
  enabled: boolean;
  min: number;
  max: number;
  texts: string[];
}

interface CustomerRow {
  readonly id: string;
  readonly firstName: string;
  readonly keyPrefix: string;
  readonly noticeExempt: boolean;
  readonly noticeCount: number;
  readonly noticeNextAt: number | null;
  readonly noticeShown: number;
}

/** Configures the notice appended to customer responses at random intervals. */
export function ResellerNoticePage() {
  const queryClient = useQueryClient();
  const { data } = useQuery({ queryKey: ["reseller-notice"], queryFn: () => apiGet<NoticeConfig>("/reseller-notice") });
  const live = useQuery({ queryKey: ["customers"], queryFn: () => apiGet<{ items: CustomerRow[] }>("/customers"), refetchInterval: 10_000 });
  const [draft, setDraft] = useState<NoticeConfig | null>(null);
  useEffect(() => {
    if (data !== undefined) setDraft(data);
  }, [data]);

  const save = useMutation({
    mutationFn: (config: NoticeConfig) => api<NoticeConfig>("/reseller-notice", { method: "PUT", headers: { "content-type": "application/json" }, body: JSON.stringify(config) }),
    onSuccess: () => {
      toast.success("Notice saved");
      void queryClient.invalidateQueries({ queryKey: ["reseller-notice"] });
    },
    onError: (error) => toast.error(getErrorMessage(error)),
  });

  if (draft === null) return <p className="p-6 text-sm text-[var(--text-2)]">Loading notice settings…</p>;
  const setText = (index: number, value: string): void => setDraft({ ...draft, texts: draft.texts.map((text, i) => (i === index ? value : text)) });

  return (
    <form className="space-y-4" onSubmit={(event) => { event.preventDefault(); save.mutate({ ...draft, texts: draft.texts.filter((text) => text.trim() !== "") }); }}>
      <Card>
        <CardHeader title="Anti-Reseller Notice" sub="Appends your notice to AI responses at random intervals, counted per API key." icon={ShieldCheck} />
        <div className="space-y-4 px-4 pb-4">
          <label className="flex items-start gap-3 text-sm">
            <input type="checkbox" className="mt-1" checked={draft.enabled} onChange={(event) => setDraft({ ...draft, enabled: event.target.checked })} />
            <span>
              <span className="font-semibold">Enable notice</span>
              <span className="block text-xs text-[var(--text-2)]">When off, no notice is added to any response.</span>
            </span>
          </label>
          <div>
            <p className="text-sm font-semibold">Random interval</p>
            <p className="mt-0.5 text-xs text-[var(--text-2)]">The notice appears after a random number of successful responses in this range, so it never lands on a fixed request.</p>
            <div className="mt-3 grid max-w-sm grid-cols-2 gap-3">
              <div><Label htmlFor="notice-min">Minimum</Label><Input id="notice-min" type="number" min={1} required value={draft.min} onChange={(event) => setDraft({ ...draft, min: Number(event.target.value) })} /></div>
              <div><Label htmlFor="notice-max">Maximum</Label><Input id="notice-max" type="number" min={1} required value={draft.max} onChange={(event) => setDraft({ ...draft, max: Number(event.target.value) })} /></div>
            </div>
          </div>
          <p className="rounded-xl border border-[var(--inner-border)] p-3 text-xs text-[var(--text-2)]">
            Skipped automatically for tool calls and JSON responses, so client apps do not break. Streaming and non-streaming responses are covered. Raw passthrough routes are not.
          </p>
        </div>
      </Card>

      <Card>
        <CardHeader title="Text variations" sub="One is picked at random each time. More variations are harder to filter by keyword." icon={ShieldCheck} />
        <div className="space-y-2 px-4 pb-4">
          {draft.texts.map((text, index) => (
            <div key={index} className="flex items-start gap-2">
              <textarea aria-label={`Notice text ${index + 1}`} maxLength={500} rows={2} className="min-h-[56px] flex-1 rounded-xl border border-[var(--inner-border)] bg-[var(--bg-1)] p-3 text-sm" value={text} onChange={(event) => setText(index, event.target.value)} />
              <Button type="button" variant="ghost" size="sm" aria-label={`Remove notice text ${index + 1}`} onClick={() => setDraft({ ...draft, texts: draft.texts.filter((_, i) => i !== index) })}><X size={14} /></Button>
            </div>
          ))}
          <div className="flex justify-between gap-2 pt-1">
            <Button type="button" variant="secondary" size="sm" onClick={() => setDraft({ ...draft, texts: [...draft.texts, ""] })}><Plus size={12} /> Add text</Button>
            <Button type="submit" disabled={save.isPending}>{save.isPending ? "Saving…" : "Save settings"}</Button>
          </div>
        </div>
      </Card>

      <Card>
        <CardHeader title="Live status per key" sub="Counts reset when the server restarts." icon={ShieldCheck} />
        {(live.data?.items.length ?? 0) === 0 ? (
          <p className="px-4 pb-6 text-sm text-[var(--text-2)]">No customer keys yet.</p>
        ) : (
          <ul className="divide-y divide-white/5">
            {live.data?.items.map((row) => (
              <li key={row.id} className="flex flex-wrap items-center justify-between gap-2 px-4 py-2.5 text-sm">
                <span><span className="font-mono">{row.keyPrefix}…</span> <span className="text-[var(--text-3)]">{row.firstName}</span></span>
                <span className="text-xs text-[var(--text-2)]">{row.noticeExempt ? "Excluded" : row.noticeNextAt === null ? "No responses yet" : `${row.noticeCount}/${row.noticeNextAt} until next · shown ${row.noticeShown}x`}</span>
              </li>
            ))}
          </ul>
        )}
      </Card>
    </form>
  );
}
