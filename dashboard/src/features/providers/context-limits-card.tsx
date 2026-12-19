import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useEffect, useMemo, useState } from "react";
import { Gauge, Save } from "lucide-react";

import { Button } from "../../components/ui/button";
import { Card, CardHeader } from "../../components/ui/card";
import { Input } from "../../components/ui/input";
import { apiGet, apiPut } from "../../lib/api";
import { formatTokens } from "../../lib/format";
import { getErrorMessage } from "../../lib/helpers.js";
import { toast } from "../../lib/toast";

interface LimitRow {
  readonly provider: string;
  readonly modelId: string;
  readonly contextTokens: number | null;
  readonly maxOutputTokens: number | null;
}

const DEFAULT = "*";
const QUERY_KEY = ["context-limits"];
const digits = (value: string): string => value.replace(/[._\s,]/g, "");
const numberOrNull = (value: string): number | null => (digits(value) === "" ? null : Number(digits(value)));

/** One editable row: the provider default or a single model. */
function LimitEditor({ provider, modelId, row, fallback }: { readonly provider: string; readonly modelId: string; readonly row: LimitRow | undefined; readonly fallback: LimitRow | undefined }) {
  const queryClient = useQueryClient();
  const [context, setContext] = useState(row?.contextTokens?.toString() ?? "");
  const [output, setOutput] = useState(row?.maxOutputTokens?.toString() ?? "");
  useEffect(() => {
    setContext(row?.contextTokens?.toString() ?? "");
    setOutput(row?.maxOutputTokens?.toString() ?? "");
  }, [row?.contextTokens, row?.maxOutputTokens]);
  const dirty = context !== (row?.contextTokens?.toString() ?? "") || output !== (row?.maxOutputTokens?.toString() ?? "");
  const save = useMutation({
    mutationFn: () => apiPut("/context-limits", { provider, model: modelId, contextTokens: numberOrNull(context), maxOutputTokens: numberOrNull(output) }),
    onSuccess: () => {
      toast.success(`${modelId === DEFAULT ? "Provider default" : modelId} saved — clients see it in /v1/models now`);
      void queryClient.invalidateQueries({ queryKey: QUERY_KEY });
    },
    onError: (error: unknown) => { toast.error(getErrorMessage(error)); },
  });
  const inherit = (value: number | null | undefined): string => (value === null || value === undefined ? "Auto" : `Default ${formatTokens(value)}`);
  return (
    <form className="grid items-center gap-2 py-2 sm:grid-cols-[minmax(0,1fr)_150px_150px_auto]" onSubmit={(event) => { event.preventDefault(); save.mutate(); }}>
      <span className={`truncate text-xs ${modelId === DEFAULT ? "font-semibold" : ""}`} title={modelId}>{modelId === DEFAULT ? "All models (provider default)" : modelId}</span>
      <Input aria-label={`Context for ${modelId}`} inputMode="numeric" placeholder={modelId === DEFAULT ? "Auto" : inherit(fallback?.contextTokens)} value={context} onChange={(event) => setContext(event.target.value)} />
      <Input aria-label={`Max output for ${modelId}`} inputMode="numeric" placeholder={modelId === DEFAULT ? "Auto" : inherit(fallback?.maxOutputTokens)} value={output} onChange={(event) => setOutput(event.target.value)} />
      <Button type="submit" size="sm" variant={dirty ? "default" : "secondary"} disabled={!dirty || save.isPending}><Save size={12} /> Save</Button>
    </form>
  );
}

interface RebrandEntry {
  readonly id: string;
  readonly target: string;
  readonly contextLength: number;
  readonly maxOutput: number;
  readonly [field: string]: unknown;
}

interface RebrandConfig {
  readonly enabled: boolean;
  readonly brand: string;
  readonly entries: readonly RebrandEntry[];
}

const REBRAND_KEY = ["rebranding"];
const wholeOrZero = (value: string): number => (digits(value) === "" ? 0 : Number(digits(value)));

/** One rebranded name that points at a model of this provider; saved into the rebranding settings. */
function RebrandEditor({ entry, config }: { readonly entry: RebrandEntry; readonly config: RebrandConfig }) {
  const queryClient = useQueryClient();
  const [context, setContext] = useState(entry.contextLength > 0 ? String(entry.contextLength) : "");
  const [output, setOutput] = useState(entry.maxOutput > 0 ? String(entry.maxOutput) : "");
  useEffect(() => {
    setContext(entry.contextLength > 0 ? String(entry.contextLength) : "");
    setOutput(entry.maxOutput > 0 ? String(entry.maxOutput) : "");
  }, [entry.contextLength, entry.maxOutput]);
  const dirty = wholeOrZero(context) !== entry.contextLength || wholeOrZero(output) !== entry.maxOutput;
  const save = useMutation({
    mutationFn: () => apiPut("/rebranding", {
      enabled: config.enabled,
      brand: config.brand,
      entries: config.entries.map((row) => (row.id === entry.id ? { ...row, contextLength: wholeOrZero(context), maxOutput: wholeOrZero(output) } : row)),
    }),
    onSuccess: () => {
      toast.success(`${entry.id} saved — clients see it in /v1/models now`);
      void queryClient.invalidateQueries({ queryKey: REBRAND_KEY });
    },
    onError: (error: unknown) => { toast.error(getErrorMessage(error)); },
  });
  return (
    <form className="grid items-center gap-2 py-2 sm:grid-cols-[minmax(0,1fr)_150px_150px_auto]" onSubmit={(event) => { event.preventDefault(); save.mutate(); }}>
      <span className="min-w-0 text-xs" title={`${entry.id} → ${entry.target}`}>
        <span className="block truncate font-semibold">{entry.id}</span>
        <span className="block truncate text-[11px] text-[var(--text-3)]">→ {entry.target}</span>
      </span>
      <Input aria-label={`Context for ${entry.id}`} inputMode="numeric" placeholder="Same as real model" value={context} onChange={(event) => setContext(event.target.value)} />
      <Input aria-label={`Max output for ${entry.id}`} inputMode="numeric" placeholder="Same as real model" value={output} onChange={(event) => setOutput(event.target.value)} />
      <Button type="submit" size="sm" variant={dirty ? "default" : "secondary"} disabled={!dirty || save.isPending}><Save size={12} /> Save</Button>
    </form>
  );
}

/**
 * Context window and max output per model of one provider, plus a default for all its models.
 * Values set here are advertised in /v1/models and enforced: bigger requests are refused before
 * they reach the upstream. Empty means Auto (detected or catalog value, not enforced).
 */
export function ContextLimitsCard({ provider, models }: { readonly provider: string; readonly models: readonly string[] }) {
  const { data } = useQuery({ queryKey: QUERY_KEY, queryFn: () => apiGet<{ items: LimitRow[] }>("/context-limits") });
  const [filter, setFilter] = useState("");
  const rows = useMemo(() => new Map((data?.items ?? []).filter((row) => row.provider === provider).map((row) => [row.modelId, row])), [data, provider]);
  const fallback = rows.get(DEFAULT);
  const needle = filter.trim().toLowerCase();
  const shown = [...new Set(models)].filter((model) => needle === "" || model.toLowerCase().includes(needle));
  const custom = [...rows.keys()].filter((model) => model !== DEFAULT && !models.includes(model));
  const rebrand = useQuery({ queryKey: REBRAND_KEY, queryFn: () => apiGet<RebrandConfig>("/rebranding"), refetchOnWindowFocus: false });
  const ownPrefix = `${provider.toLowerCase()}/`;
  const lowerModels = new Set(models.map((model) => model.toLowerCase()));
  const aliases = (rebrand.data?.entries ?? []).filter((entry) => {
    const target = entry.target.toLowerCase();
    return entry.id !== "" && (target.startsWith(ownPrefix) || lowerModels.has(target));
  });
  return (
    <Card>
      <CardHeader
        title="Context & max output"
        sub="Set any numbers you want. Clients see them in /v1/models, and the router refuses a request whose prompt plus requested output is bigger, before it reaches the upstream. Empty = Auto (detected or catalog value, not enforced). A model's own value beats the provider default."
        icon={Gauge}
      />
      <div className="px-4 pb-4">
        <div className="hidden gap-2 pb-1 text-[11px] text-[var(--text-3)] sm:grid sm:grid-cols-[minmax(0,1fr)_150px_150px_auto]">
          <span>Model</span><span>Context (tokens)</span><span>Max output (tokens)</span><span />
        </div>
        <LimitEditor provider={provider} modelId={DEFAULT} row={fallback} fallback={undefined} />
        {models.length > 8 && <Input className="my-2 max-w-xs" placeholder="Filter models" value={filter} onChange={(event) => setFilter(event.target.value)} aria-label="Filter models" />}
        <div className="divide-y divide-white/5">
          {[...shown, ...custom].map((model) => <LimitEditor key={model} provider={provider} modelId={model} row={rows.get(model)} fallback={fallback} />)}
        </div>
        {aliases.length > 0 && rebrand.data !== undefined && (
          <div className="mt-4">
            <div className="text-xs font-semibold">Rebranded names</div>
            <p className="mb-1 text-[11px] text-[var(--text-3)]">Names customers call that run on this provider. Their own value wins over the real model's{rebrand.data.enabled ? "" : " (rebranding is off, so these apply once it is on)"}.</p>
            <div className="divide-y divide-white/5">
              {aliases.map((entry) => <RebrandEditor key={entry.id} entry={entry} config={rebrand.data} />)}
            </div>
          </div>
        )}
        {models.length === 0 && <p className="pt-2 text-xs text-[var(--text-3)]">No models listed yet; the provider default still applies to every model routed here.</p>}
      </div>
    </Card>
  );
}
