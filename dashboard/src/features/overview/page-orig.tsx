import { useQuery } from "@tanstack/react-query";
import { useEffect, useMemo, useState } from "react";
import { isRecord } from "../../lib/helpers.js";

import { Gauge } from "lucide-react";
import { apiGet } from "../../lib/api";
import { qk } from "../../lib/query-keys";
import { ClipboardButton } from "../../components/patterns/clipboard-button";
import { Button } from "../../components/ui/button";
import { Card, CardHeader } from "../../components/ui/card";
import { StatePanel } from "../../components/ui/state";
import { TrafficHero } from "./components/traffic-hero";
import { HostTile, MemoryTile, ProxyTile, type ProxyCounts, type SystemHealth } from "./components/system-tiles";
import { ApiKeysPanel } from "./api-keys-panel";

interface ProviderOverview {
  id: string;
  prefix: string;
  status: "ok" | "warn";
  requestsToday: number;
  input: number;
  cached: number;
  output: number;
  errors: number;
  lastError: string | null;
}

interface OverviewData {
  totals: {
    requests: number;
    inputTokens: number;
    cachedTokens: number;
    outputTokens: number;
    errors: number;
    avgDurationMs: number;
    p95DurationMs: number;
    estimatedCostUsd: number;
  };
  providers: ProviderOverview[];
  registered: string[];
}

function isFiniteNumber(value: unknown): value is number {
  return typeof value === "number" && Number.isFinite(value);
}

/** Validates and normalizes the current console overview response shape. */
export function parseOverviewData(value: unknown): OverviewData | null {
  if (!isRecord(value) || !Array.isArray(value.registered) || !value.registered.every((item) => typeof item === "string") || !Array.isArray(value.providers) || !isRecord(value.totals)) return null;
  const totals = value.totals;
  const totalKeys: (keyof OverviewData["totals"])[] = ["requests", "inputTokens", "cachedTokens", "outputTokens", "errors"];
  if (!totalKeys.every((key) => isFiniteNumber(totals[key]))) return null;
  const requests = totals.requests;
  const inputTokens = totals.inputTokens;
  const cachedTokens = totals.cachedTokens;
  const outputTokens = totals.outputTokens;
  const errors = totals.errors;
  const avgDurationMs = isFiniteNumber(totals.avgDurationMs) ? totals.avgDurationMs : 0;
  const p95DurationMs = isFiniteNumber(totals.p95DurationMs) ? totals.p95DurationMs : 0;
  const estimatedCostUsd = isFiniteNumber(totals.estimatedCostUsd) ? totals.estimatedCostUsd : 0;
  if (!isFiniteNumber(requests) || !isFiniteNumber(inputTokens) || !isFiniteNumber(cachedTokens) || !isFiniteNumber(outputTokens) || !isFiniteNumber(errors)) return null;
  const providers: ProviderOverview[] = [];
  for (const item of value.providers) {
    if (!isRecord(item) || typeof item.providerId !== "string" || !isFiniteNumber(item.requests) || !isFiniteNumber(item.inputTokens) || !isFiniteNumber(item.cachedTokens) || !isFiniteNumber(item.outputTokens) || !isFiniteNumber(item.errors)) return null;
    providers.push({ id: item.providerId, prefix: item.providerId, status: item.errors > 0 ? "warn" : "ok", requestsToday: item.requests, input: item.inputTokens, cached: item.cachedTokens, output: item.outputTokens, errors: item.errors, lastError: null });
  }
  return {
    totals: {
      requests,
      inputTokens,
      cachedTokens,
      outputTokens,
      errors,
      avgDurationMs,
      p95DurationMs,
      estimatedCostUsd,
    },
    providers,
    registered: value.registered,
  };
}


/** The address clients paste, with one obvious action. */
function EndpointCard({ url }: { url: string }) {
  return (
    <Card className="overview-side flex flex-col justify-between gap-5 !p-6">
      <h2 className="text-[13px] text-[var(--text-2)]">API endpoint, for OpenAI and Anthropic clients</h2>
      <div className="flex items-center gap-3">
        <code className="scrollbar-none min-w-0 flex-1 overflow-x-auto whitespace-nowrap font-mono text-[15px]" title={url}>{url}</code>
        <ClipboardButton value={url} size="md" className="shrink-0" />
      </div>
    </Card>
  );
}

export function OverviewPage() {
  const baseUrl = useMemo(() => `${window.location.origin}/v1`, []);
  const [pageVisible, setPageVisible] = useState(() => typeof document === "undefined" || !document.hidden);

  useEffect(() => {
    const handleVisibilityChange = () => setPageVisible(!document.hidden);
    document.addEventListener("visibilitychange", handleVisibilityChange);
    return () => document.removeEventListener("visibilitychange", handleVisibilityChange);
  }, []);

  const { data, isLoading, isError, isFetching, refetch } = useQuery({
    queryKey: qk.overview.all,
    queryFn: async () => {
      const response = await apiGet<unknown>("/overview");
      const parsed = parseOverviewData(response);
      if (parsed === null) throw new Error("Invalid overview response");
      return parsed;
    },
    placeholderData: (prev) => prev,
    staleTime: 10_000,
    gcTime: 120_000,
    refetchInterval: 10_000,
    refetchOnWindowFocus: false,
    retry: 2,
  });


  const healthQuery = useQuery({
    queryKey: qk.health.metrics,
    queryFn: async () => {
      const data = await apiGet<SystemHealth>("/health/metrics");
      if (data && typeof data.memoryUsedMb === "number" && Number.isFinite(data.memoryUsedMb)) return data;
      throw new Error("Health metrics unavailable");
    },
    refetchInterval: pageVisible ? 3_000 : false,
    placeholderData: (prev) => prev,
    staleTime: 10_000,
    gcTime: 120_000,
    refetchOnWindowFocus: false,
    refetchIntervalInBackground: false,
    retry: 1,
  });

  const [lowStress, setLowStress] = useState(() => {
    if (typeof window === "undefined") return true;
    return localStorage.getItem("cartethyia:lowStress") !== "false";
  });
  useEffect(() => {
    localStorage.setItem("cartethyia:lowStress", String(lowStress));
  }, [lowStress]);

  const proxiesQuery = useQuery({
    queryKey: qk.proxies.all,
    queryFn: () => apiGet<{ items: Array<{ protocol: string; host: string; port: number; active: boolean }> }>("/proxies?limit=100"),
    staleTime: 10_000,
    gcTime: 120_000,
    refetchInterval: 15_000,
    refetchOnWindowFocus: false,
    retry: 1,
  });

  const proxies = useMemo(() => (proxiesQuery.data as unknown as { items: Array<{ protocol: string; host: string; port: number; active: boolean; maxConcurrency?: number; weight?: number }> } | undefined)?.items ?? [], [proxiesQuery.data]);
  const counts = useMemo<ProxyCounts>(() => ({
    total: proxies.length,
    active: proxies.filter((p) => p.active).length,
    socks5: proxies.filter((p) => p.protocol === "socks5").length,
    http: proxies.filter((p) => p.protocol === "http" || p.protocol === "https").length,
    wireguard: proxies.filter((p) => p.host === "127.0.0.1" && String(p.port).startsWith("11")).length,
    flightCapacity: proxies.filter((p) => p.active).reduce((sum, p) => sum + (typeof p.maxConcurrency === "number" ? p.maxConcurrency : 8), 0),
  }), [proxies]);

  const isInitialLoading = isLoading && !data;
  const isInitialError = isError && !data;

  if (isInitialLoading) {
    return (
      <div className="dashboard-page space-y-4">
        <div className="overview-grid" role="status" aria-label="Loading overview">
          <Card className="overview-hero h-[420px] animate-pulse" />
          <EndpointCard url={baseUrl} />
          <Card className="overview-side h-[240px] animate-pulse" />
        </div>
        <ApiKeysPanel />
      </div>
    );
  }
  if (isInitialError) {
    return (
      <div className="dashboard-page space-y-4">
        <Card surface="base" className="health-card">
          <CardHeader title="Overview" icon={Gauge} sub="Last 24 hours" />
          <div className="p-4">
            <StatePanel kind="error" title="Failed to load overview" description="The overview response was unavailable or invalid. Retrying with cached data…" action={<Button variant="secondary" onClick={() => refetch()}>Retry</Button>} />
            {isFetching && <p className="mt-2 text-center text-xs text-[var(--text-3)]">Retrying…</p>}
          </div>
        </Card>
        <ApiKeysPanel />
      </div>
    );
  }
  const totals = data?.totals ?? { requests: 0, errors: 0, avgDurationMs: 0, p95DurationMs: 0 };
  const health = healthQuery.data;

  return (
    <div className="dashboard-page space-y-4">
      <section className="overview-grid" aria-label="System status">
        <TrafficHero totals={totals} />
        <EndpointCard url={baseUrl} />
        <HostTile health={health} />
        <MemoryTile health={health} lowStress={lowStress} onLowStress={setLowStress} />
        <ProxyTile proxies={counts} />
      </section>
      <ApiKeysPanel />
    </div>
  );
}
