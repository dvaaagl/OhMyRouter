/** Custom provider detail page (REQ-8) — console-registered OpenAI/Anthropic-compatible endpoint. */

import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { ArrowLeft, Activity, Bot, Copy, Eye, FlaskConical, Link2, ListChecks, Loader2, Pencil, Plus, RefreshCw, Ruler, Trash2, X } from "lucide-react";
import { useEffect, useMemo, useState, type ReactNode } from "react";
import { Link, useNavigate, useParams } from "react-router-dom";
import { toast } from "../../lib/toast";
import { apiGet, apiPatch, apiDelete, apiPost, PROBE_TIMEOUT_MS } from "../../lib/api";
import { AccountProxySelect } from "./account-proxy-select";
import { ProviderProxyCard } from "./provider-proxy-card";
import { ContextLimitsCard } from "./context-limits-card";
import { formatTokens, formatDuration } from "../../lib/format";
import { createAccountsInBatches, type AccountBatchItem } from "../../lib/account-batch";
import { qk } from "../../lib/query-keys";
import { useWindowedList } from "../../hooks/use-windowed-list";
import { Badge } from "../../components/ui/badge";
import { Button } from "../../components/ui/button";
import { Card, CardHeader } from "../../components/ui/card";
import { Input, Label } from "../../components/ui/input";
import { Switch } from "../../components/ui/switch";
import { ConfirmDialog } from "../../components/shared";
import { HeaderPairsEditor, headersToPairs, pairsToHeaders, type HeaderPair } from "../../components/header-pairs-editor";
import { accountIdentity } from "./formatters";
import { CONTEXT_CEILINGS, type ContextJob } from "./context-detect";
import { filterModels, ModelSearchBar } from "./model-search";

const sleep = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));

interface CustomProviderModel {
  id: string;
  reasoning?: boolean;
  vision?: boolean;
  contextWindow?: number;
  maxOutputTokens?: number;
  pricing?: { inputPerMillion?: number | null; outputPerMillion?: number | null };
}

interface CustomProviderDetail {
  id: string;
  slug: string;
  name: string;
  kind: "openai" | "anthropic" | "openai-compatible" | "anthropic-compatible";
  baseUrl: string;
  credentialHint: string;
  timeoutSeconds: number;
  autoFetchModels: boolean;
  customHeaders: Record<string, string>;
  compatibilityProfile?: Record<string, unknown>;
  anthropicProfile?: Record<string, unknown>;
  createdAt: string;
  updatedAt: string;
  models: CustomProviderModel[];
}

interface ProviderDetailResponse {
  id: string;
  name: string;
  models: Array<{ modelId: string; enabled: boolean; metadata?: { context?: { inputTokens?: number | null; outputTokens?: number | null }; categories?: string[]; pricing?: { inputPerMillion?: number | null; outputPerMillion?: number | null } } }>;
  accounts?: Array<{ id: string; name: string; credentialHint: string; active: boolean; credentialKind: string; proxyId?: string | null }>;
  routing?: { strategy: "priority" | "round-robin"; stickyLimit: number; useStickyLimit: boolean };
  customProvider: (Omit<CustomProviderDetail, "models"> & { models?: Array<CustomProviderModel | string> }) | null;
}

interface CustomAccount {
  id: string;
  name: string;
  credentialHint: string;
  active: boolean;
  credentialKind: string;
}

interface ModelTestResult {
  resolveOk: boolean;
  ok: boolean;
  latencyMs: number;
  sample?: string;
  error?: string;
  returnedModel?: string;
  aliased?: boolean;
}

// Reasoning is assumed for every model here; vision is the one flag that
// actually varies, so it's the only badge worth surfacing (mirrors the
// built-in provider grid).

function formatCustomPricing(pricing: CustomProviderModel["pricing"]): string {
  const input = pricing?.inputPerMillion;
  const output = pricing?.outputPerMillion;
  if (input === 0 && output === 0) return "Free";
  if (typeof input === "number" && typeof output === "number") return `$${input} / $${output} per 1M`;
  return "Pricing unknown";
}

function parseProfileJson(value: string, label: string): Record<string, unknown> {
  let parsed: unknown;
  try {
    parsed = JSON.parse(value);
  } catch {
    throw new Error(`${label} must be valid JSON.`);
  }
  if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) {
    throw new Error(`${label} must be a JSON object.`);
  }
  return parsed as Record<string, unknown>;
}

async function copyToClipboard(text: string) {
  try {
    await navigator.clipboard.writeText(text);
    toast.success("Copied");
  } catch {
    toast.error("Clipboard access denied");
  }
}

function renderInlineMarkdown(text: string): ReactNode[] {
  return text.split(/(\*\*[^*]+\*\*|`[^`]+`)/g).filter(Boolean).map((part, index) => {
    if (part.startsWith("**") && part.endsWith("**")) return <strong key={index}>{part.slice(2, -2)}</strong>;
    if (part.startsWith("`") && part.endsWith("`")) return <code key={index} className="rounded bg-[var(--kbd-bg)] px-1 py-0.5 font-mono text-[11px]">{part.slice(1, -1)}</code>;
    return part;
  });
}

export function CustomProviderDetailPage() {
  const { id } = useParams<{ id: string }>();
  const navigate = useNavigate();
  const queryClient = useQueryClient();

  const { data, isLoading, isError } = useQuery({
    queryKey: qk.providers.detail(id),
    queryFn: async () => {
      const response = await apiGet<ProviderDetailResponse>(`/providers/${id}`);
      if (!response.customProvider) throw new Error("custom provider not found");
      const catalogModels = response.models.length > 0
        ? response.models.map((model): CustomProviderModel => ({
            id: model.modelId,
            reasoning: model.metadata?.categories?.includes("reasoning"),
            vision: model.metadata?.categories?.includes("vision"),
            contextWindow: model.metadata?.context?.inputTokens ?? undefined,
            maxOutputTokens: model.metadata?.context?.outputTokens ?? undefined,
            pricing: model.metadata?.pricing,
          }))
        : (response.customProvider.models ?? []).flatMap((model): CustomProviderModel[] => {
            if (typeof model === "string") return [{ id: model }];
            return [{ id: model.id, reasoning: model.reasoning, vision: model.vision, contextWindow: model.contextWindow, maxOutputTokens: model.maxOutputTokens, pricing: model.pricing }];
          });
      return {
        ...response.customProvider,
        models: catalogModels,
        accounts: response.accounts ?? [],
        routing: response.routing ?? { strategy: "priority", stickyLimit: 1, useStickyLimit: false },
      };

    },
    enabled: Boolean(id),
  });

  const [editing, setEditing] = useState(false);

  // Virtualize the accounts list — renders only visible rows even with thousands of accounts.
  const accountWindow = useWindowedList(data?.accounts ?? [], 48);
  const [name, setName] = useState("");
  const [baseUrl, setBaseUrl] = useState("");
  const [timeoutSeconds, setTimeoutSeconds] = useState(30);
  const [headerPairs, setHeaderPairs] = useState<HeaderPair[]>([]);
  const [compatibilityProfileJson, setCompatibilityProfileJson] = useState("{}");
  const [anthropicProfileJson, setAnthropicProfileJson] = useState("{}");
  const [deleteOpen, setDeleteOpen] = useState(false);
  const [accountOpen, setAccountOpen] = useState(false);
  const [accountName, setAccountName] = useState("");
  const [accountCredentials, setAccountCredentials] = useState("");
  const [selectedAccounts, setSelectedAccounts] = useState<Set<string>>(new Set());
  const [editAccount, setEditAccount] = useState<CustomAccount | null>(null);
  const [editAccountName, setEditAccountName] = useState("");
  const [editAccountCredential, setEditAccountCredential] = useState("");
  const [deleteAccount, setDeleteAccount] = useState<CustomAccount | null>(null);
  const [bulkDeleteOpen, setBulkDeleteOpen] = useState(false);
  const [manualModelId, setManualModelId] = useState("");
  const [modelQuery, setModelQuery] = useState("");
  const [pendingModels, setPendingModels] = useState<ReadonlySet<string>>(new Set());
  const markPending = (modelId: string, on: boolean) => setPendingModels((prev) => {
    const next = new Set(prev);
    if (on) next.add(modelId); else next.delete(modelId);
    return next;
  });
  const [testAllProgress, setTestAllProgress] = useState<{ done: number; total: number; passed: number } | null>(null);
  const [contextJobs, setContextJobs] = useState<Record<string, ContextJob>>({});
  const [contextCeiling, setContextCeiling] = useState<number>(1_048_576);
  const [detectAllOpen, setDetectAllOpen] = useState(false);
  const [detectAllProgress, setDetectAllProgress] = useState<{ done: number; total: number } | null>(null);
  const [modelTestStatus, setModelTestStatus] = useState<Record<string, ModelTestResult>>({});

  // Form fields track the loaded record; re-sync whenever the query refetches
  // (e.g. after a save) so the fields never drift from what is persisted.
  useEffect(() => {
    if (!data) return;
    setName(data.name);
    setBaseUrl(data.baseUrl);
    setTimeoutSeconds(data.timeoutSeconds);
    setHeaderPairs(headersToPairs(data.customHeaders));
    setCompatibilityProfileJson(JSON.stringify(data.compatibilityProfile ?? {}, null, 2));
    setAnthropicProfileJson(JSON.stringify(data.anthropicProfile ?? {}, null, 2));
  }, [data]);

  const invalidate = () => queryClient.invalidateQueries({ queryKey: qk.providers.detail(id) });

  const saveMutation = useMutation({
    mutationFn: () =>
      apiPatch<CustomProviderDetail>(`/providers/${id}`, {
        name: name.trim(),
        baseUrl: baseUrl.trim(),
        timeoutSeconds,
        customHeaders: pairsToHeaders(headerPairs),
        compatibilityProfile: parseProfileJson(compatibilityProfileJson, "Compatibility profile"),
        anthropicProfile: parseProfileJson(anthropicProfileJson, "Anthropic profile"),
      }),
    onSuccess: () => {
      toast.success("Saved");
      setEditing(false);
      invalidate();
      void queryClient.invalidateQueries({ queryKey: qk.providers.customAll });
    },
    onError: (err) => toast.error(err instanceof Error ? err.message : "Save failed"),
  });

  const deleteMutation = useMutation({
    mutationFn: () => apiDelete<{ ok: boolean }>(`/providers/${id}`),
    onSuccess: () => {
      toast.success("Custom provider deleted");
      void queryClient.invalidateQueries({ queryKey: qk.providers.customAll });
      navigate("/providers");
    },
    onError: (err) => toast.error(err instanceof Error ? err.message : "Delete failed"),
  });

  const accountMutation = useMutation({
    mutationFn: async (): Promise<{ readonly created: number; readonly skipped: number }> => {
      if (!id) throw new Error("custom provider id is required");
      const values = accountCredentials.split(/\r?\n/).map((value) => value.trim()).filter(Boolean);
      if (!accountName.trim() || values.length === 0) throw new Error("Enter an account name and at least one API key.");
      const items: AccountBatchItem[] = values.map((credential, index) => ({
        name: values.length === 1 ? accountName.trim() : `${accountName.trim()}-${index + 1}`,
        credentialKind: "api_key",
        credential,
      }));
      return createAccountsInBatches(id, items);
    },
    onSuccess: ({ created, skipped }) => {
      toast.success(`API key account${created === 1 ? "" : "s"} added${skipped > 0 ? `, ${skipped} skipped` : ""}`);
      setAccountOpen(false);
      setAccountName("");
      setAccountCredentials("");
      void queryClient.invalidateQueries({ queryKey: qk.providers.detail(id) });
    },
    onError: (error) => toast.error(error instanceof Error ? error.message : "Failed to add account"),
  });

  const updateAccountMutation = useMutation({
    mutationFn: async () => {
      if (!editAccount || !editAccountName.trim()) throw new Error("Account name is required.");
      return apiPatch(`/accounts/${editAccount.id}`, {
        provider: id,
        name: editAccountName.trim(),
        ...(editAccountCredential.trim() ? { credential: editAccountCredential.trim(), credentialKind: "api_key" } : {}),
      });
    },
    onSuccess: () => {
      toast.success("Account updated");
      setEditAccount(null);
      setEditAccountCredential("");
      void queryClient.invalidateQueries({ queryKey: qk.providers.detail(id) });
    },
    onError: (error) => toast.error(error instanceof Error ? error.message : "Failed to update account"),
  });

  const deleteAccountMutation = useMutation({
    mutationFn: (accountId: string) => apiDelete(`/accounts/${accountId}`),
    onSuccess: () => {
      toast.success("Account deleted");
      setDeleteAccount(null);
      setSelectedAccounts((previous) => {
        const next = new Set(previous);
        if (deleteAccount) next.delete(deleteAccount.id);
        return next;
      });
      void queryClient.invalidateQueries({ queryKey: qk.providers.detail(id) });
      void queryClient.invalidateQueries({ queryKey: qk.providers.all });
    },
    onError: (error) => toast.error(error instanceof Error ? error.message : "Failed to delete account"),
  });

  const bulkActiveMutation = useMutation({
    mutationFn: (input: { ids: string[]; active: boolean }) => apiPatch(`/accounts/batch`, { provider: id, ...input }),
    onSuccess: () => {
      toast.success("Account status updated");
      setSelectedAccounts(new Set());
      void queryClient.invalidateQueries({ queryKey: qk.providers.detail(id) });
    },
    onError: (error) => toast.error(error instanceof Error ? error.message : "Failed to update accounts"),
  });

  const bulkDeleteMutation = useMutation({
    mutationFn: (ids: string[]) => apiPost(`/accounts/batch-delete`, { provider: id, ids }),
    onSuccess: () => {
      toast.success("Accounts deleted");
      setSelectedAccounts(new Set());
      setBulkDeleteOpen(false);
      void queryClient.invalidateQueries({ queryKey: qk.providers.detail(id) });
      void queryClient.invalidateQueries({ queryKey: qk.providers.all });
    },
    onError: (error) => toast.error(error instanceof Error ? error.message : "Failed to delete accounts"),
  });

  const fetchMutation = useMutation({
    mutationFn: () => apiPost(`/providers/${id}/models/fetch`, {}),
    onSuccess: () => { toast.success("Model catalog fetched"); void queryClient.invalidateQueries({ queryKey: qk.providers.detail(id) }); },
    onError: (error) => toast.error(error instanceof Error ? error.message : "Model discovery failed"),
  });

  const healthCheckMutation = useMutation({
    mutationFn: () => apiPost<{ ok: boolean; latencyMs: number; error?: string }>(`/providers/${id}/health`, {}),
    onSuccess: (result) => {
      if (result.ok) {
        toast.success(`Health check OK · ${result.latencyMs}ms`);
      } else {
        toast.error(`Health check failed`, { description: result.error ?? `HTTP ${result.latencyMs}ms` });
      }
    },
    onError: (error) => toast.error(error instanceof Error ? error.message : "Health check failed"),
  });

  const addModelMutation = useMutation({
    mutationFn: (modelId: string) => apiPost(`/providers/${id}/models`, { modelId }),
    onSuccess: () => {
      toast.success("Custom model added");
      setManualModelId("");
      void queryClient.invalidateQueries({ queryKey: qk.providers.detail(id) });
      void queryClient.invalidateQueries({ queryKey: qk.providers.all });
    },
    onError: (error) => toast.error(error instanceof Error ? error.message : "Could not add model"),
  });

  const deleteModelMutation = useMutation({
    mutationFn: (modelId: string) => apiDelete(`/providers/${id}/models/${encodeURIComponent(modelId)}`),
    onSuccess: () => { toast.success("Fetched model deleted"); void queryClient.invalidateQueries({ queryKey: qk.providers.detail(id) }); },
    onError: (error) => toast.error(error instanceof Error ? error.message : "Could not delete model"),
  });


  async function runTest(modelId: string, silent = false): Promise<boolean> {
    markPending(modelId, true);
    let outcome = false;
    setModelTestStatus((prev) => ({ ...prev, [modelId]: { resolveOk: true, ok: false, latencyMs: 0 } }));
    try {
      const probe = await apiPost<{ ok: boolean; latencyMs: number; sample?: string; error?: { message?: string }; returnedModel?: string }>("/probe", {
        provider: data?.slug ?? id,
        model: modelId,
        credentialMode: "auto",
      }, { timeoutMs: PROBE_TIMEOUT_MS });
      const returned = probe.returnedModel?.trim();
      const returnedLast = returned?.split("/").pop()?.toLowerCase();
      const requestedLast = modelId.split("/").pop()?.toLowerCase();
      const result: ModelTestResult = {
        resolveOk: true,
        ok: probe.ok,
        latencyMs: probe.latencyMs,
        sample: probe.sample,
        error: probe.error?.message,
        returnedModel: returned,
        aliased: returned ? returnedLast !== requestedLast : undefined,
      };
      setModelTestStatus((prev) => ({ ...prev, [modelId]: result }));
      outcome = result.ok;
      if (silent) {
        // Test all reports one summary at the end.
      } else if (!result.ok) {
        toast.error(`${modelId} failed`, { description: result.error ?? "Unknown error." });
      } else {
        const modelLine = returned
          ? result.aliased
            ? `Likely aliased \`${returned}\``
            : `Real model \`${returned}\``
          : null;
        toast.success(`${modelId} · END ${formatDuration(result.latencyMs)}`, {
          description: (
            <div className="max-w-sm space-y-0.5">
              {modelLine && <p className="text-[10px] text-[var(--text-3)]">{renderInlineMarkdown(modelLine)}</p>}
              {result.sample && (
                <p className="whitespace-pre-wrap text-[11px] leading-5 text-[var(--text-2)]">{renderInlineMarkdown(result.sample)}</p>
              )}
              {!result.sample && <p className="text-[10px] text-[var(--text-3)]">No sample text in the response.</p>}
            </div>
          ),
        });
      }
    } catch (err) {
      const message = err instanceof Error ? err.message : "Test failed";
      setModelTestStatus((prev) => ({ ...prev, [modelId]: { resolveOk: false, ok: false, latencyMs: 1, error: message } }));
      if (!silent) toast.error(`${modelId} failed`, { description: message });
      return false;
    } finally {
      markPending(modelId, false);
    }
    return outcome;
  }

  async function testAllModels() {
    if (!data || testAllProgress !== null) return;
    const ids = data.models.map((model) => model.id);
    let done = 0;
    let passed = 0;
    setTestAllProgress({ done, total: ids.length, passed });
    const queue = [...ids];
    const failed: string[] = [];
    // Three at a time: fast, without hammering one upstream account.
    const worker = async () => {
      for (let modelId = queue.shift(); modelId !== undefined; modelId = queue.shift()) {
        const ok = await runTest(modelId, true);
        done += 1;
        if (ok) passed += 1; else failed.push(modelId);
        setTestAllProgress({ done, total: ids.length, passed });
      }
    };
    await Promise.all([worker(), worker(), worker()]);
    setTestAllProgress(null);
    if (failed.length === 0) toast.success(`All ${ids.length} models passed`);
    else toast.error(`${passed}/${ids.length} models passed`, { description: `Failed: ${failed.join(", ")}` });
  }

  /** Starts a background context detection and follows it until it finishes. */
  async function detectContext(modelId: string, silent = false): Promise<ContextJob | null> {
    if (!data) return null;
    try {
      const started = await apiPost<{ jobId: string }>("/probe/context", { provider: data.slug, model: modelId, ceiling: contextCeiling });
      for (;;) {
        const job = await apiGet<ContextJob>(`/probe/context/${started.jobId}`);
        setContextJobs((prev) => ({ ...prev, [modelId]: job }));
        if (job.status !== "running") {
          if (job.status === "done" && job.result) {
            void queryClient.invalidateQueries({ queryKey: qk.providers.detail(id) });
            const result = job.result;
            const context = result.contextTokens === null ? "unknown" : result.exact ? formatTokens(result.contextTokens) : result.rejectedAtTokens !== null ? `${formatTokens(result.contextTokens)}–${formatTokens(result.rejectedAtTokens)}` : `≥ ${formatTokens(result.contextTokens)}`;
            if (!silent) toast.success(`${modelId} · context ${context}`, { description: `${result.maxOutputTokens ? `Max output ${formatTokens(result.maxOutputTokens)} · ` : ""}${result.exact ? "stated by upstream" : "measured"} · ~${formatTokens(result.billedPromptTokens)} prompt tokens billed` });
          } else if (!silent) {
            toast.error(`${modelId} · context detection failed`, { description: job.error ?? "Unknown error." });
          }
          return job;
        }
        await sleep(2000);
      }
    } catch (error) {
      const message = error instanceof Error ? error.message : "Context detection failed";
      setContextJobs((prev) => ({ ...prev, [modelId]: { id: "", status: "error", steps: [], error: message, result: null } }));
      if (!silent) toast.error(`${modelId} · context detection failed`, { description: message });
      return null;
    }
  }

  async function detectAllContexts() {
    if (!data || detectAllProgress !== null) return;
    const ids = data.models.map((model) => model.id);
    let done = 0;
    let found = 0;
    setDetectAllProgress({ done, total: ids.length });
    // One at a time: each probe can send a very large prompt.
    for (const modelId of ids) {
      const job = await detectContext(modelId, true);
      if (job?.status === "done" && job.result?.contextTokens) found += 1;
      done += 1;
      setDetectAllProgress({ done, total: ids.length });
    }
    setDetectAllProgress(null);
    toast.success(`Context detected for ${found}/${ids.length} models`);
  }

  const cancelEdit = useMemo(
    () => () => {
      if (!data) return;
      setName(data.name);
      setBaseUrl(data.baseUrl);
      setTimeoutSeconds(data.timeoutSeconds);
      setHeaderPairs(headersToPairs(data.customHeaders));
      setCompatibilityProfileJson(JSON.stringify(data.compatibilityProfile ?? {}, null, 2));
      setAnthropicProfileJson(JSON.stringify(data.anthropicProfile ?? {}, null, 2));
      setEditing(false);
    },
    [data]
  );

  if (isLoading) {
    return <div className="py-12 text-center text-sm text-[var(--text-3)]">Loading…</div>;
  }
  if (isError || !data) {
    return (
      <div className="space-y-3 py-12 text-center">
        <p className="text-sm text-[var(--text-3)]">This custom provider no longer exists.</p>
        <Link to="/providers" className="text-[12.5px] font-medium text-[var(--accent)] hover:underline">
          Back to Providers
        </Link>
      </div>
    );
  }
  const shownModels = filterModels(data.models, modelQuery, (model) => `${data.slug}/${model.id}`);

  const isAnthropic = data.kind === "anthropic";
  const headerCount = Object.keys(data.customHeaders).length;
  const allAccountsSelected = data.accounts.length > 0 && selectedAccounts.size === data.accounts.length;
  const pasteCredential = async (setValue: (value: string) => void) => {
    try {
      setValue(await navigator.clipboard.readText());
    } catch {
      toast.error("Clipboard access denied");
    }
  };

  return (
    <div className="dashboard-page space-y-4">
      <div>
        <Link
          to="/providers"
          className="inline-flex items-center gap-1.5 text-[11.5px] font-medium text-[var(--text-2)] transition-colors hover:text-[var(--text-1)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--accent)]"
        >
          <ArrowLeft size={13} /> Back to Providers
        </Link>

        <div className="mt-3 flex items-center gap-3.5">
          <div
            className="flex size-11 shrink-0 items-center justify-center rounded-xl text-sm font-bold"
            style={{ backgroundColor: isAnthropic ? "#D9775722" : "#10A37F22", color: isAnthropic ? "#D97757" : "#10A37F" }}
          >
            {isAnthropic ? "AC" : "OC"}
          </div>
          <div className="min-w-0">
            <div className="flex flex-wrap items-center gap-2.5">
              <h1 className="text-xl font-bold tracking-tight sm:text-2xl">{data.name}</h1>
              <code className="rounded bg-[var(--accent-soft)] px-1.5 py-0.5 font-mono text-[11px] font-semibold text-[var(--accent)]">
                {data.slug}/
              </code>
              <Badge tone="default">{isAnthropic ? "Anthropic Compatible" : "OpenAI Compatible"}</Badge>
            </div>
            <div className="mt-1 flex items-center gap-2 text-[11.5px] text-[var(--text-2)]">
              <span>{data.models.length} model{data.models.length === 1 ? "" : "s"} discovered</span>
            </div>
          </div>
        </div>
      </div>

      <Card>
        <CardHeader title="Connection" icon={Link2} sub="Base URL, custom headers, and per-request timeout for this endpoint.">
          <div className="flex w-full items-center gap-1.5 sm:w-auto">
            {!editing ? (
              <Button variant="secondary" size="sm" className="flex-1 justify-center sm:flex-none" onClick={() => setEditing(true)}>
                <Pencil size={13} /> Edit
              </Button>
            ) : (
              <Button variant="ghost" size="sm" className="flex-1 justify-center sm:flex-none" onClick={cancelEdit}>
                <X size={13} /> Cancel
              </Button>
            )}
            <Button variant="secondary" size="sm" className="flex-1 justify-center text-[var(--red)] sm:flex-none" onClick={() => setDeleteOpen(true)}>
              <Trash2 size={13} /> Delete
            </Button>
          </div>
        </CardHeader>

        {!editing ? (
          <div className="space-y-2 text-[12.5px]">
            <div className="flex items-center gap-2">
              <span className="w-24 shrink-0 text-[var(--text-3)]">Base URL</span>
              <code className="truncate font-mono text-[var(--text-1)]">{data.baseUrl}</code>
            </div>
            <div className="flex items-center gap-2">
              <span className="w-24 shrink-0 text-[var(--text-3)]">Timeout</span>
              <span className="text-[var(--text-1)]">{data.timeoutSeconds}s</span>
            </div>
            <div className="flex items-center gap-2">
              <span className="w-24 shrink-0 text-[var(--text-3)]">Headers</span>
              {headerCount === 0 ? (
                <span className="text-[var(--text-3)]">none</span>
              ) : (
                <div className="flex flex-wrap gap-1">
                  {Object.keys(data.customHeaders).map((key) => (
                    <code key={key} className="rounded bg-[var(--kbd-bg)] px-1.5 py-0.5 font-mono text-[10.5px] text-[var(--text-2)]">{key}</code>
                  ))}
                </div>
              )}
            </div>
          </div>
        ) : (
          <div className="space-y-3">
            <div>
              <Label>Name</Label>
              <Input value={name} onChange={(e) => setName(e.target.value)} />
            </div>
            <div>
              <Label>Base URL</Label>
              <Input value={baseUrl} onChange={(e) => setBaseUrl(e.target.value)} />
            </div>
            <div className="max-w-[160px]">
              <Label>Timeout (seconds)</Label>
              <Input
                type="number"
                min={1}
                max={300}
                value={timeoutSeconds}
                onChange={(e) => setTimeoutSeconds(Math.min(300, Math.max(1, Number(e.target.value) || 30)))}
              />
            </div>
            <HeaderPairsEditor pairs={headerPairs} onChange={setHeaderPairs} />
            <div>
              <Label>Compatibility profile (JSON)</Label>
              <textarea
                className="mt-1 min-h-28 w-full rounded-lg border border-[var(--inner-border)] bg-[var(--surface)] p-2 font-mono text-xs text-[var(--text-1)]"
                value={compatibilityProfileJson}
                onChange={(event) => setCompatibilityProfileJson(event.target.value)}
                spellCheck={false}
              />
              <p className="mt-1 text-[11px] text-[var(--text-3)]">Safe query/header, stream usage, structured-output, and declarative request-rule profile.</p>
            </div>
            {data.kind === "anthropic" || data.kind === "anthropic-compatible" ? (
              <div>
                <Label>Anthropic profile (JSON)</Label>
                <textarea
                  className="mt-1 min-h-28 w-full rounded-lg border border-[var(--inner-border)] bg-[var(--surface)] p-2 font-mono text-xs text-[var(--text-1)]"
                  value={anthropicProfileJson}
                  onChange={(event) => setAnthropicProfileJson(event.target.value)}
                  spellCheck={false}
                />
                <p className="mt-1 text-[11px] text-[var(--text-3)]">Allowed beta headers, user-profile forwarding, speed, and inference geography.</p>
              </div>
            ) : null}
            <div className="flex justify-end gap-2">
              <Button variant="ghost" onClick={cancelEdit}>Cancel</Button>
              <Button disabled={!name.trim() || !baseUrl.trim() || saveMutation.isPending} onClick={() => saveMutation.mutate()}>
                {saveMutation.isPending ? "Saving…" : "Save"}
              </Button>
            </div>
          </div>
        )}
      </Card>
      <ProviderProxyCard providerId={id ?? ""} />
      <ContextLimitsCard provider={data.slug} models={data.models.map((model) => model.id)} />

      <Card>
        <CardHeader title="Accounts" icon={Link2} sub={`${data.accounts.length} API key account${data.accounts.length === 1 ? "" : "s"} · keys participate in provider routing`}>
          <div className="flex w-full justify-end sm:w-auto">
            <Button size="sm" className="w-full justify-center sm:w-auto" onClick={() => setAccountOpen(true)}><Plus size={13} /> Add keys</Button>
          </div>
        </CardHeader>
        {data.accounts.length === 0 ? (
          <div className="rounded-xl border border-dashed border-[var(--inner-border)] py-6 text-center text-sm text-[var(--text-3)]">No API key accounts yet.</div>
        ) : (
          <>
            <div className="flex flex-wrap items-center justify-between gap-2 border-b border-[var(--inner-border)] px-3 py-2 text-[11px]">
              <label className="flex items-center gap-2 font-medium text-[var(--text-2)]">
                <input
                  type="checkbox"
                  className="h-3.5 w-3.5 accent-[var(--accent)]"
                  checked={allAccountsSelected}
                  onChange={(event) => setSelectedAccounts(event.target.checked ? new Set(data.accounts.map((account) => account.id)) : new Set())}
                  aria-label="Select all accounts"
                />
                {selectedAccounts.size > 0 ? `${selectedAccounts.size} selected` : "Select accounts"}
              </label>
              {selectedAccounts.size > 0 && (
                <div className="flex gap-1.5">
                  <Button variant="secondary" size="sm" onClick={() => bulkActiveMutation.mutate({ ids: [...selectedAccounts], active: true })} disabled={bulkActiveMutation.isPending}>Enable</Button>
                  <Button variant="secondary" size="sm" onClick={() => bulkActiveMutation.mutate({ ids: [...selectedAccounts], active: false })} disabled={bulkActiveMutation.isPending}>Disable</Button>
                  <Button variant="ghost" size="sm" className="text-[var(--red)]" onClick={() => setBulkDeleteOpen(true)} disabled={bulkDeleteMutation.isPending}><Trash2 size={12} /> Delete</Button>
                  <Button variant="ghost" size="sm" onClick={() => setSelectedAccounts(new Set())}>Clear</Button>
                </div>
              )}
            </div>
            <div ref={accountWindow.containerRef} onScroll={accountWindow.onScroll} className="max-h-[400px] overflow-y-auto scrollbar-fade">
              <div style={{ height: accountWindow.topPadding }} />
              <div className="space-y-1.5 p-3">
                {accountWindow.visibleItems.map((account: CustomAccount) => {
                  const identity = accountIdentity(account.credentialHint, account.name);
                  return (
                  <div key={account.id} className="rounded-xl border border-[var(--inner-border)] bg-[var(--hover)] px-3 py-2.5">
                    {editAccount?.id === account.id ? (
                      <div className="space-y-2">
                        <div className="flex flex-wrap items-center gap-2">
                          <Input className="h-8 min-w-40 flex-1" value={editAccountName} onChange={(event) => setEditAccountName(event.target.value)} aria-label={`Edit ${account.name} name`} />
                          <Badge tone={account.active ? "ok" : "default"}>{account.active ? "Active" : "Disabled"}</Badge>
                        </div>
                        <div className="flex flex-col gap-2 sm:flex-row">
                          <Input className="h-8 min-w-0 flex-1 font-mono text-[11px]" type="password" value={editAccountCredential} onChange={(event) => setEditAccountCredential(event.target.value)} placeholder="Replace API key (optional)" aria-label={`Replace ${account.name} API key`} />
                          <Button variant="secondary" size="sm" onClick={() => void pasteCredential(setEditAccountCredential)}><Copy size={12} /> Paste</Button>
                        </div>
                        <div className="flex justify-end gap-2">
                          <Button variant="ghost" size="sm" onClick={() => setEditAccount(null)}>Cancel</Button>
                          <Button size="sm" disabled={updateAccountMutation.isPending || editAccountName.trim().length === 0} onClick={() => updateAccountMutation.mutate()}>{updateAccountMutation.isPending ? "Saving…" : "Save changes"}</Button>
                        </div>
                      </div>
                    ) : (
                      <div className="flex items-center justify-between gap-3">
                        <div className="flex min-w-0 items-center gap-2">
                          <input
                            type="checkbox"
                            className="h-3.5 w-3.5 shrink-0 accent-[var(--accent)]"
                            checked={selectedAccounts.has(account.id)}
                            onChange={(event) => setSelectedAccounts((previous) => {
                              const next = new Set(previous);
                              if (event.target.checked) next.add(account.id);
                              else next.delete(account.id);
                              return next;
                            })}
                            aria-label={`Select ${account.name}`}
                          />
                          <div className="min-w-0"><div className="truncate text-xs font-semibold">{identity.primary}</div>{identity.secondary !== null && <div className="truncate text-[10px] text-[var(--text-2)]">{identity.secondary}</div>}</div>
                        </div>
                        <div className="flex shrink-0 items-center gap-1">
                          <AccountProxySelect providerId={id ?? ""} accountId={account.id} value={(account as { proxyId?: string | null }).proxyId ?? null} label={`Connection for ${account.name}`} invalidateKey={qk.providers.detail(id)} />
                          <Badge tone={account.active ? "ok" : "default"}>{account.active ? "Active" : "Disabled"}</Badge>
                          <Switch checked={account.active} onChange={(active) => bulkActiveMutation.mutate({ ids: [account.id], active })} label={`${account.active ? "Disable" : "Enable"} ${account.name}`} />
                          <Button variant="ghost" size="icon" className="size-7" title="Edit account" aria-label={`Edit ${account.name}`} onClick={() => { setEditAccount(account); setEditAccountName(account.name); setEditAccountCredential(""); }}><Pencil size={13} /></Button>
                          <Button variant="ghost" size="icon" className="size-7 text-[var(--red)]" title="Delete account" aria-label={`Delete ${account.name}`} onClick={() => setDeleteAccount(account)}><Trash2 size={13} /></Button>
                        </div>
                      </div>
                    )}
                  </div>
                  ); })}
              </div>
              <div style={{ height: accountWindow.bottomPadding }} />
            </div>
          </>
        )}
        {accountOpen && (
          <div className="mt-3 space-y-3 rounded-xl border border-[var(--inner-border)] bg-[var(--hover)] p-3">
            <Label>Account name<Input value={accountName} onChange={(event) => setAccountName(event.target.value)} placeholder="key-1" /></Label>
            <div>
              <Label>API keys</Label>
              <div className="flex flex-col gap-2 sm:flex-row">
                <textarea value={accountCredentials} onChange={(event) => setAccountCredentials(event.target.value)} className="min-h-24 min-w-0 flex-1 rounded-xl border border-[var(--inner-border)] bg-[var(--input-bg)] p-3 font-mono text-xs text-[var(--text-1)] outline-none placeholder:text-[var(--text-3)]" placeholder="One API key per line" spellCheck={false} />
                <Button variant="secondary" size="sm" className="self-start" onClick={() => void pasteCredential(setAccountCredentials)}><Copy size={12} /> Paste</Button>
              </div>
            </div>
            <div className="flex justify-end gap-2"><Button variant="ghost" onClick={() => setAccountOpen(false)}>Cancel</Button><Button disabled={accountMutation.isPending} onClick={() => accountMutation.mutate()}>{accountMutation.isPending ? "Adding…" : "Add accounts"}</Button></div>
          </div>
        )}
      </Card>

      <Card>
        <CardHeader title="Available Models" icon={ListChecks} iconColor="#30d158" sub="Models are provided by the active provider catalog; routing accepts any model id regardless of this list.">
          <div className="flex flex-wrap items-center justify-end gap-1.5 text-right text-[10px] text-[var(--text-3)]">
            <div className="flex min-w-52 gap-1.5">
              <Input
                className="h-7 min-w-0 font-mono text-[10px]"
                placeholder="Add model ID…"
                value={manualModelId}
                onChange={(event) => setManualModelId(event.target.value)}
                onKeyDown={(event) => { if (event.key === "Enter" && manualModelId.trim().length > 0) addModelMutation.mutate(manualModelId.trim()); }}
              />
              <Button variant="secondary" size="sm" disabled={addModelMutation.isPending || manualModelId.trim().length === 0} onClick={() => addModelMutation.mutate(manualModelId.trim())}>
                <Plus size={12} /> Add
              </Button>
            </div>
            <Button variant="secondary" size="sm" disabled={fetchMutation.isPending} onClick={() => fetchMutation.mutate()}><RefreshCw size={12} className={fetchMutation.isPending ? "animate-spin" : ""} /> Fetch</Button>
            <Button variant="secondary" size="sm" disabled={healthCheckMutation.isPending} onClick={() => healthCheckMutation.mutate()}><Activity size={12} className={healthCheckMutation.isPending ? "animate-spin" : ""} /> Health</Button>
            <Button variant="secondary" size="sm" disabled={data.models.length === 0 || testAllProgress !== null} onClick={() => void testAllModels()}>
              {testAllProgress !== null ? <Loader2 size={12} className="animate-spin" /> : <FlaskConical size={12} />}
              {testAllProgress !== null ? ` Testing ${testAllProgress.done}/${testAllProgress.total}` : " Test all"}
            </Button>
            <select
              aria-label="Context probe ceiling"
              title="Largest prompt the context probe may send"
              className="h-7 rounded-lg border border-[var(--inner-border)] bg-[var(--input-bg)] px-1.5 text-[10px] text-[var(--text-1)]"
              value={contextCeiling}
              onChange={(event) => setContextCeiling(Number(event.target.value))}
            >
              {CONTEXT_CEILINGS.map((ceiling) => <option key={ceiling.value} value={ceiling.value}>probe ≤ {ceiling.label}</option>)}
            </select>
            <Button variant="secondary" size="sm" disabled={data.models.length === 0 || detectAllProgress !== null} onClick={() => setDetectAllOpen(true)}>
              {detectAllProgress !== null ? <Loader2 size={12} className="animate-spin" /> : <Ruler size={12} />}
              {detectAllProgress !== null ? ` Context ${detectAllProgress.done}/${detectAllProgress.total}` : " Detect context all"}
            </Button>
          </div>
        </CardHeader>
        {data.models.length === 0 ? (
          <div className="flex min-h-32 items-center justify-center rounded-xl border border-dashed border-[var(--inner-border)] px-4 py-8 text-center text-sm text-[var(--text-2)]">
            <p className="max-w-xl">No models are available in the active provider catalog. Fetch the provider catalog or enter a model id to probe it directly.</p>
          </div>
        ) : (
          <>
          <ModelSearchBar value={modelQuery} onChange={setModelQuery} shown={shownModels.length} total={data.models.length} />
          {shownModels.length === 0 && <p className="py-6 text-center text-xs text-[var(--text-3)]">No model matches “{modelQuery}”.</p>}
          <div className="grid grid-cols-2 gap-2 sm:grid-cols-3 lg:grid-cols-4">
            {shownModels.map((model) => {
              const qualified = `${data.slug}/${model.id}`;
              const testStatus = modelTestStatus[model.id];
              const contextJob = contextJobs[model.id];
              const detecting = contextJob?.status === "running";
              return (
                  <Card className="flex h-full flex-col gap-1.5 p-2.5">
                    <div className="flex items-start gap-1.5">
                      <Bot size={13} className="mt-0.5 shrink-0 text-[var(--text-3)]" />
                      <div className="min-w-0">
                        <div className="break-all font-mono text-[11px] font-semibold text-[var(--text-1)]">{qualified}</div>
                        <div className="mt-0.5 break-all text-[10px] text-[var(--text-3)]">{model.id}</div>
                      </div>
                    </div>
                    <div className="flex items-center gap-1">
                      {model.reasoning && <Badge tone="default">Reasoning</Badge>}
                      {model.vision && <Badge tone="default"><Eye size={11} aria-hidden="true" /> Vision</Badge>}
                      {testStatus?.ok && <Badge tone="ok">passed · {formatDuration(testStatus.latencyMs)}</Badge>}
                      {testStatus && !testStatus.ok && testStatus.latencyMs > 0 && <Badge tone="err" title={testStatus.error}>failed</Badge>}
                    </div>
                    <div className="text-[9px] text-[var(--text-2)]">
                      {model.contextWindow ? `${formatTokens(model.contextWindow)} context` : "Context unknown"}
                      {model.contextWindow && model.maxOutputTokens ? " · " : null}
                      {model.maxOutputTokens ? `${formatTokens(model.maxOutputTokens)} max output` : " · max output unknown"}
                    </div>
                    <div className="text-[9px] text-[var(--text-2)]">
                      {formatCustomPricing(model.pricing)}
                    </div>
                    {contextJob && (
                      <div className={`text-[9px] ${contextJob.status === "error" ? "text-[var(--err,#ff453a)]" : "text-[var(--text-3)]"}`} aria-live="polite">
                        {contextJob.status === "running" && <Loader2 size={9} className="mr-1 inline animate-spin" aria-hidden="true" />}
                        {contextJob.status === "error"
                          ? contextJob.error
                          : contextJob.status === "done" && contextJob.result
                            ? contextJob.result.contextTokens === null
                              ? "Context: upstream did not reveal it"
                              : `Context ${contextJob.result.exact ? formatTokens(contextJob.result.contextTokens) : contextJob.result.rejectedAtTokens !== null ? `${formatTokens(contextJob.result.contextTokens)}–${formatTokens(contextJob.result.rejectedAtTokens)}` : `≥ ${formatTokens(contextJob.result.contextTokens)}`} · ${contextJob.result.exact ? "stated by upstream" : "measured"}`
                            : contextJob.steps.at(-1)?.text ?? "Starting…"}
                      </div>
                    )}
                    <div className="mt-auto flex gap-1 pt-0.5">
                      <Button variant="secondary" size="sm" className="flex-1" disabled={pendingModels.has(model.id)} onClick={() => void runTest(model.id)}>
                        <FlaskConical size={12} /> {pendingModels.has(model.id) ? "Testing…" : "Test"}
                      </Button>
                      <Button variant="ghost" size="sm" aria-label={`Detect max context of ${model.id}`} title="Detect max context and max output" disabled={detecting} onClick={() => void detectContext(model.id)}>
                        {detecting ? <Loader2 size={12} className="animate-spin" /> : <Ruler size={12} />}
                      </Button>
                      <Button variant="ghost" size="sm" aria-label={`Copy ${qualified}`} onClick={() => void copyToClipboard(qualified)}>
                        <Copy size={12} />
                      </Button>
                      <Button variant="ghost" size="sm" aria-label={`Delete fetched ${model.id}`} onClick={() => deleteModelMutation.mutate(model.id)} disabled={deleteModelMutation.isPending}>
                        <Trash2 size={12} />
                      </Button>
                    </div>
                  </Card>
              );
            })}
          </div>
          </>
        )}
      </Card>

      <ConfirmDialog
        open={detectAllOpen}
        onClose={() => setDetectAllOpen(false)}
        onConfirm={() => { setDetectAllOpen(false); void detectAllContexts(); }}
        title="Detect context for every model?"
        message={`Each model gets one oversized prompt (up to ${CONTEXT_CEILINGS.find((ceiling) => ceiling.value === contextCeiling)?.label ?? ""} tokens). Most upstreams reject it and state their limit, which costs nothing. A model that accepts it is billed for those prompt tokens, and one that rejects without a number is measured with a few smaller prompts. Models run one at a time.`}
        confirmLabel="Detect all"
      />
      <ConfirmDialog
        open={deleteAccount !== null}
        onClose={() => setDeleteAccount(null)}
        onConfirm={() => { if (deleteAccount) deleteAccountMutation.mutate(deleteAccount.id); }}
        title="Delete account?"
        message={deleteAccount ? `Delete account "${deleteAccount.name}"? This cannot be undone.` : ""}
        confirmLabel="Delete"
        danger
      />
      <ConfirmDialog
        open={bulkDeleteOpen}
        onClose={() => setBulkDeleteOpen(false)}
        onConfirm={() => bulkDeleteMutation.mutate([...selectedAccounts])}
        title="Delete selected accounts?"
        message={`Delete ${selectedAccounts.size} selected account${selectedAccounts.size === 1 ? "" : "s"}? This cannot be undone.`}
        confirmLabel="Delete"
        danger
      />
      <ConfirmDialog
        open={deleteOpen}
        onClose={() => setDeleteOpen(false)}
        onConfirm={() => deleteMutation.mutate()}
        title="Delete custom provider?"
        message={`Remove provider "${data.name}" (${data.slug})? Requests to ${data.slug}/... will no longer route.`}
        confirmLabel="Delete"
        danger
      />
    </div>
  );
}
