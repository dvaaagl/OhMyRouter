/** Context-window detection shared by the provider pages: background jobs that find a model's max context and output. */

import { useState } from "react";
import { apiGet, apiPost } from "../../lib/api";
import { formatTokens } from "../../lib/format";
import { toast } from "../../lib/toast";

export interface ContextJob {
  id: string;
  status: "running" | "done" | "error";
  steps: Array<{ at: string; text: string }>;
  error: string | null;
  result: {
    contextTokens: number | null;
    rejectedAtTokens: number | null;
    exact: boolean;
    method: string;
    maxOutputTokens: number | null;
    billedPromptTokens: number;
    saved: boolean;
  } | null;
}

export const CONTEXT_CEILINGS = [
  { value: 262_144, label: "256K" },
  { value: 1_048_576, label: "1M" },
  { value: 2_097_152, label: "2M" },
  { value: 4_194_304, label: "4M" },
] as const;

const sleep = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));

/** The context a finished job found, as a short label. */
export function contextLabel(result: NonNullable<ContextJob["result"]>): string {
  if (result.contextTokens === null) return "unknown";
  if (result.exact) return formatTokens(result.contextTokens);
  return result.rejectedAtTokens !== null ? `${formatTokens(result.contextTokens)}–${formatTokens(result.rejectedAtTokens)}` : `≥ ${formatTokens(result.contextTokens)}`;
}

/** One line describing a job's progress or outcome, for a model card. */
export function contextJobLine(job: ContextJob): string {
  if (job.status === "running") return job.steps.at(-1)?.text ?? "Starting…";
  if (job.status === "error") return `Context check failed: ${job.error ?? "unknown error"}`;
  if (job.result === null) return "Context check finished.";
  if (job.result.contextTokens === null) return "Context: upstream did not reveal it";
  const output = job.result.maxOutputTokens ? ` · max out ${formatTokens(job.result.maxOutputTokens)}` : "";
  return `Context ${contextLabel(job.result)}${output} · ${job.result.exact ? "stated by upstream" : "measured"}`;
}

/**
 * Runs context detection for one provider's models, one job per model, polling each until done.
 *
 * @param provider Provider id or slug, as the probe API expects.
 * @param onSaved Called when a job stored a new context, to refresh the page.
 */
export function useContextDetect(provider: string, onSaved: () => void) {
  const [jobs, setJobs] = useState<Record<string, ContextJob>>({});
  const [ceiling, setCeiling] = useState<number>(1_048_576);
  const [allProgress, setAllProgress] = useState<{ done: number; total: number } | null>(null);

  async function detect(modelId: string, silent = false): Promise<ContextJob | null> {
    try {
      const started = await apiPost<{ jobId: string }>("/probe/context", { provider, model: modelId, ceiling });
      for (;;) {
        const job = await apiGet<ContextJob>(`/probe/context/${started.jobId}`);
        setJobs((prev) => ({ ...prev, [modelId]: job }));
        if (job.status !== "running") {
          if (job.status === "done" && job.result) {
            if (job.result.saved) onSaved();
            if (!silent) toast.success(`${modelId} · context ${contextLabel(job.result)}`, { description: `${job.result.maxOutputTokens ? `Max output ${formatTokens(job.result.maxOutputTokens)} · ` : ""}${job.result.exact ? "stated by upstream" : "measured"} · ~${formatTokens(job.result.billedPromptTokens)} prompt tokens billed` });
          } else if (!silent) {
            toast.error(`${modelId} · context detection failed`, { description: job.error ?? "Unknown error." });
          }
          return job;
        }
        await sleep(2000);
      }
    } catch (error) {
      const message = error instanceof Error ? error.message : "Context detection failed";
      setJobs((prev) => ({ ...prev, [modelId]: { id: "", status: "error", steps: [], error: message, result: null } }));
      if (!silent) toast.error(`${modelId} · context detection failed`, { description: message });
      return null;
    }
  }

  async function detectAll(modelIds: readonly string[]): Promise<void> {
    if (allProgress !== null || modelIds.length === 0) return;
    let done = 0;
    let found = 0;
    const failed: string[] = [];
    setAllProgress({ done, total: modelIds.length });
    // One at a time: each probe can send a very large prompt.
    for (const modelId of modelIds) {
      const job = await detect(modelId, true);
      if (job?.status === "done" && job.result?.contextTokens) found += 1;
      else failed.push(modelId);
      done += 1;
      setAllProgress({ done, total: modelIds.length });
    }
    setAllProgress(null);
    if (failed.length === 0) toast.success(`Context detected for all ${modelIds.length} models`);
    else toast.error(`Context detected for ${found}/${modelIds.length} models`, { description: `No result: ${failed.join(", ")}` });
  }

  return {
    jobs,
    ceiling,
    setCeiling,
    allProgress,
    detect,
    detectAll,
    isDetecting: (modelId: string) => jobs[modelId]?.status === "running",
  };
}
