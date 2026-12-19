import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useEffect, useState } from "react";
import { DownloadCloud, Plus, RefreshCw, Tags, X } from "lucide-react";

import { Badge } from "../../components/ui/badge";
import { Button } from "../../components/ui/button";
import { Card, CardHeader } from "../../components/ui/card";
import { Input, Label } from "../../components/ui/input";
import { api, apiGet } from "../../lib/api";
import { getErrorMessage } from "../../lib/helpers.js";
import { toast } from "../../lib/toast";
import { groupByProvider, modelsToLoad, suggestedName, type CatalogModel } from "./catalog";

interface Entry {
  id: string;
  target: string;
  name: string;
  contextLength: number;
  maxOutput: number;
  vision: boolean;
  /** Real models tried in order when every key of `target` fails. */
  fallbacks?: string[];
}

interface Config {
  enabled: boolean;
  brand: string;
  entries: Entry[];
}

interface RebrandingResponse extends Config {
  readonly hidden: readonly string[];
  readonly catalog: readonly CatalogModel[];
}

/** Splits "a/b, c/d" into a clean list of up to four models. */
const parseFallbackList = (text: string): string[] => [...new Set(text.split(/[\s,]+/).map((item) => item.trim()).filter((item) => item.length > 0))].slice(0, 4);

const blank = (): Entry => ({ id: "", target: "", name: "", contextLength: 0, maxOutput: 0, vision: false });

/** Manages the model names customers see and the real models behind them. */
export function RebrandingPage() {
  const queryClient = useQueryClient();
  const { data, isLoading, isError, isFetching, refetch } = useQuery({ queryKey: ["rebranding"], queryFn: () => apiGet<RebrandingResponse>("/rebranding"), refetchOnWindowFocus: false });
  const [draft, setDraft] = useState<Config | null>(null);
  useEffect(() => {
    if (data !== undefined) setDraft({ enabled: data.enabled, brand: data.brand, entries: data.entries });
  }, [data]);

  const save = useMutation({
    mutationFn: (config: Config) => api<RebrandingResponse>("/rebranding", { method: "PUT", headers: { "content-type": "application/json" }, body: JSON.stringify(config) }),
    onSuccess: () => {
      toast.success("Rebranding saved");
      void queryClient.invalidateQueries({ queryKey: ["rebranding"] });
    },
    onError: (error) => toast.error(getErrorMessage(error)),
  });

  if (isError) return <p className="p-6 text-sm text-[var(--red)]">Rebranding settings could not be loaded.</p>;
  if (isLoading || draft === null) return <p className="p-6 text-sm text-[var(--text-2)]">Loading rebranding settings…</p>;
  const update = (index: number, patch: Partial<Entry>): void => setDraft({ ...draft, entries: draft.entries.map((entry, i) => (i === index ? { ...entry, ...patch } : entry)) });
  const hidden = new Set(data?.hidden ?? []);
  const catalog = data?.catalog ?? [];
  const groups = groupByProvider(catalog);
  const activeTargets = new Set(catalog.map((model) => model.id));
  const pickTarget = (index: number, target: string): void => {
    const current = draft.entries[index];
    // A name the admin typed is kept; an empty one starts from the model's own name.
    update(index, { target, ...(current?.id === "" ? { id: suggestedName(target) } : {}) });
  };
  const loadAll = (): void => {
    const added = modelsToLoad(catalog, draft.entries.filter((entry) => entry.id !== "" || entry.target !== ""));
    if (added.length === 0) {
      toast.success("All active models are already in the list");
      return;
    }
    setDraft({ ...draft, entries: [...draft.entries.filter((entry) => entry.id !== "" || entry.target !== ""), ...added.map((row) => ({ ...blank(), ...row }))] });
    toast.success(`${added.length} model${added.length === 1 ? "" : "s"} added. Review the names, then save.`);
  };

  return (
    <form className="space-y-4" onSubmit={(event) => { event.preventDefault(); save.mutate(draft); }}>
      <Card>
        <CardHeader title="Model Rebranding" sub="Customers see your model names. Real providers and models stay hidden." icon={Tags} />
        <div className="space-y-3 px-4 pb-4">
          <label className="flex items-start gap-3 text-sm">
            <input type="checkbox" className="mt-1" checked={draft.enabled} onChange={(event) => setDraft({ ...draft, enabled: event.target.checked })} />
            <span>
              <span className="font-semibold">Enable rebranding</span>
              <span className="block text-xs text-[var(--text-2)]">When on, API keys can only call models in this list, on the API, website, and bot. Real model names return 404.</span>
            </span>
          </label>
          <div className="max-w-sm"><Label htmlFor="rebrand-brand">Brand</Label><Input id="rebrand-brand" maxLength={60} placeholder="omop" value={draft.brand} onChange={(event) => setDraft({ ...draft, brand: event.target.value })} /></div>
        </div>
      </Card>

      <Card>
        <CardHeader title="Models" sub="Changing a target takes effect on the next request, so the customer's model name never changes." icon={Tags} />
        <div className="space-y-3 px-4 pb-4">
          <div className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-[var(--inner-border)] p-3">
            <p className="text-xs text-[var(--text-2)]">{catalog.length === 0 ? "No active providers yet. Add an API key and fetch models in Providers." : `${catalog.length} model${catalog.length === 1 ? "" : "s"} available from ${groups.length} active provider${groups.length === 1 ? "" : "s"}.`}</p>
            <div className="flex gap-2">
              <Button type="button" variant="ghost" size="sm" disabled={isFetching} onClick={() => void refetch()}><RefreshCw size={12} /> Refresh</Button>
              <Button type="button" variant="secondary" size="sm" disabled={catalog.length === 0} onClick={loadAll}><DownloadCloud size={12} /> Load all active models</Button>
            </div>
          </div>
          {draft.entries.length === 0 && <p className="py-4 text-center text-sm text-[var(--text-2)]">No models yet. Load the active models or add one.</p>}
          {draft.entries.map((entry, index) => (
            <div key={index} className="rounded-xl border border-[var(--inner-border)] p-3">
              <div className="grid gap-3 md:grid-cols-2">
                <div><Label htmlFor={`rebrand-id-${index}`}>Customer model name</Label><Input id={`rebrand-id-${index}`} required value={entry.id} onChange={(event) => update(index, { id: event.target.value })} /></div>
                <div><Label htmlFor={`rebrand-target-${index}`}>Real model</Label>
                  <select id={`rebrand-target-${index}`} required className="h-10 w-full rounded-xl border border-[var(--inner-border)] bg-[var(--bg-1)] px-3 text-sm" value={entry.target} onChange={(event) => pickTarget(index, event.target.value)}>
                    <option value="" disabled>Choose a model</option>
                    {entry.target !== "" && !activeTargets.has(entry.target) && <option value={entry.target}>{entry.target} (not active)</option>}
                    {groups.map((group) => (
                      <optgroup key={group.provider} label={group.provider}>
                        {group.models.map((model) => <option key={model.id} value={model.id}>{model.id}</option>)}
                      </optgroup>
                    ))}
                  </select>
                </div>
              </div>
              <div className="mt-3 flex flex-wrap items-end gap-3">
                <div className="w-36"><Label htmlFor={`rebrand-context-${index}`}>Context</Label><Input id={`rebrand-context-${index}`} type="number" min={0} placeholder="Auto" value={entry.contextLength || ""} onChange={(event) => update(index, { contextLength: Number(event.target.value) })} /></div>
                <div className="w-36"><Label htmlFor={`rebrand-output-${index}`}>Max output</Label><Input id={`rebrand-output-${index}`} type="number" min={0} placeholder="Auto" value={entry.maxOutput || ""} onChange={(event) => update(index, { maxOutput: Number(event.target.value) })} /></div>
                <label className="flex h-10 items-center gap-2 text-sm"><input type="checkbox" checked={entry.vision} onChange={(event) => update(index, { vision: event.target.checked })} /> Vision</label>
                <div className="min-w-[16rem] flex-1">
                  <Label htmlFor={`rebrand-fallbacks-${index}`}>Fallback models</Label>
                  <Input
                    id={`rebrand-fallbacks-${index}`}
                    key={`${index}:${(entry.fallbacks ?? []).join(",")}`}
                    list="rebrand-active-models"
                    placeholder="provider/model, provider/model"
                    defaultValue={(entry.fallbacks ?? []).join(", ")}
                    onBlur={(event) => update(index, { fallbacks: parseFallbackList(event.target.value).filter((item) => item !== entry.target) })}
                  />
                </div>
                {hidden.has(entry.id) && <Badge tone="warn">Hidden: no active key or model is off</Badge>}
                <Button type="button" variant="ghost" size="sm" className="ml-auto" aria-label={`Remove ${entry.id || `row ${index + 1}`}`} onClick={() => setDraft({ ...draft, entries: draft.entries.filter((_, i) => i !== index) })}><X size={14} /> Remove</Button>
              </div>
            </div>
          ))}
          <div className="flex justify-between gap-2">
            <Button type="button" variant="secondary" size="sm" onClick={() => setDraft({ ...draft, entries: [...draft.entries, blank()] })}><Plus size={12} /> Add model</Button>
            <Button type="submit" disabled={save.isPending}>{save.isPending ? "Saving…" : "Save settings"}</Button>
          </div>
          <datalist id="rebrand-active-models">{catalog.map((model) => <option key={model.id} value={model.id} />)}</datalist>
          <p className="text-xs text-[var(--text-3)]">Context and max output are shown in /v1/models and enforced: a bigger request gets a context-length error before the upstream is called. Empty = the real model's value. You can also edit these on the provider's page. Fallback models (up to 4) are tried in order when every key of the real model fails.</p>
        </div>
      </Card>
    </form>
  );
}
