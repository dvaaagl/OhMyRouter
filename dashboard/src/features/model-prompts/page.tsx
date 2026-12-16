import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useEffect, useState } from "react";
import { MessageSquareText, Plus, Trash2 } from "lucide-react";

import { Button } from "../../components/ui/button";
import { Card, CardHeader } from "../../components/ui/card";
import { Input, Label } from "../../components/ui/input";
import { StatePanel } from "../../components/ui/state";
import { api, apiGet } from "../../lib/api";
import { getErrorMessage } from "../../lib/helpers.js";
import { toast } from "../../lib/toast";

interface PromptEntry {
  model: string;
  label: string;
  prompt: string;
  enabled: boolean;
}

const QUERY_KEY = ["model-prompts"];

/** Edits the system prompt sent with every request for a model. */
export function ModelPromptsPage() {
  const queryClient = useQueryClient();
  const query = useQuery({ queryKey: QUERY_KEY, queryFn: () => apiGet<{ entries: PromptEntry[] }>("/model-prompts"), refetchOnWindowFocus: false });
  const catalog = useQuery({ queryKey: ["model-prompt-ids"], queryFn: () => apiGet<{ entries: { id: string }[]; catalog: { id: string }[] }>("/rebranding") });
  const [draft, setDraft] = useState<PromptEntry[] | null>(null);
  useEffect(() => {
    if (query.data !== undefined) setDraft(query.data.entries);
  }, [query.data]);

  const save = useMutation({
    mutationFn: (entries: PromptEntry[]) => api<{ entries: PromptEntry[] }>("/model-prompts", { method: "PUT", body: JSON.stringify({ entries }) }),
    onSuccess: (saved) => {
      toast.success("Prompts saved");
      queryClient.setQueryData(QUERY_KEY, saved);
    },
    onError: (error) => toast.error(getErrorMessage(error)),
  });

  if (query.isError) return <StatePanel kind="error" title="Prompts could not be loaded" description={getErrorMessage(query.error)} action={<Button variant="secondary" onClick={() => void query.refetch()}>Retry</Button>} />;
  if (draft === null) return <StatePanel kind="loading" title="Loading prompts" />;

  const set = (index: number, patch: Partial<PromptEntry>): void => setDraft(draft.map((entry, i) => (i === index ? { ...entry, ...patch } : entry)));
  const ids = [...new Set([...(catalog.data?.entries ?? []), ...(catalog.data?.catalog ?? [])].map((model) => model.id))];
  const dirty = JSON.stringify(draft) !== JSON.stringify(query.data?.entries ?? []);

  return (
    <form className="space-y-4" onSubmit={(event) => { event.preventDefault(); save.mutate(draft); }}>
      <Card>
        <CardHeader title="Model Prompts" sub="A system prompt added to every chat request for one model. Applies from the next request." icon={MessageSquareText}>
          <Button type="button" variant="secondary" size="sm" onClick={() => setDraft([{ model: "", label: "", prompt: "", enabled: true }, ...draft])}><Plus size={12} /> Add prompt</Button>
          <Button type="submit" size="sm" disabled={!dirty || save.isPending}>{save.isPending ? "Saving…" : "Save prompts"}</Button>
        </CardHeader>
        <p className="px-4 pb-4 text-xs text-[var(--text-2)]">The customer's own system message is kept and follows yours. The prompt's tokens count toward upstream usage on every request.</p>
      </Card>
      <datalist id="model-prompt-ids">{ids.map((id) => <option key={id} value={id} />)}</datalist>
      {draft.length === 0 && <StatePanel kind="empty" title="No model prompts" description="Add one to give a model its own system prompt." />}
      {draft.map((entry, index) => (
        <Card key={index}>
          <div className="space-y-3 p-4">
            <div className="grid gap-3 sm:grid-cols-2">
              <div><Label htmlFor={`prompt-model-${index}`}>Model id</Label><Input id={`prompt-model-${index}`} list="model-prompt-ids" required maxLength={200} value={entry.model} onChange={(event) => set(index, { model: event.target.value })} /></div>
              <div><Label htmlFor={`prompt-label-${index}`}>Label</Label><Input id={`prompt-label-${index}`} maxLength={80} placeholder="Optional" value={entry.label} onChange={(event) => set(index, { label: event.target.value })} /></div>
            </div>
            <div>
              <Label htmlFor={`prompt-text-${index}`}>System prompt</Label>
              <textarea id={`prompt-text-${index}`} rows={6} maxLength={32_000} required={entry.enabled} className="w-full rounded-xl border border-[var(--inner-border)] bg-[var(--bg-1)] p-3 text-sm" value={entry.prompt} onChange={(event) => set(index, { prompt: event.target.value })} />
            </div>
            <div className="flex items-center justify-between gap-2">
              <label className="flex items-center gap-2 text-sm"><input type="checkbox" checked={entry.enabled} onChange={(event) => set(index, { enabled: event.target.checked })} /> Use on live requests</label>
              <Button type="button" variant="ghost" size="sm" className="text-[var(--red)]" onClick={() => setDraft(draft.filter((_, i) => i !== index))}><Trash2 size={13} /> Remove</Button>
            </div>
          </div>
        </Card>
      ))}
    </form>
  );
}
