import { useQuery } from "@tanstack/react-query";
import { Activity, AlertTriangle, Coins, DatabaseZap, List, Pause, RefreshCw, Send, Waves, X, type LucideIcon } from "lucide-react";
import { type CSSProperties, useEffect, useMemo, useRef, useState } from "react";

import { Card } from "../../components/ui/card";
import { Input } from "../../components/ui/input";
import { Tabs } from "../../components/ui/tabs";
import { useInFlightSnapshot } from "../../hooks/use-inflight-stream";
import { apiGet } from "../../lib/api";
import { cn } from "../../lib/cn";
import "./traffic-map.css";

interface BreakdownRow { readonly name: string; readonly requests: number; readonly input: number; readonly output: number; readonly cached: number; readonly total: number; readonly errors: number }
interface Summary { readonly requests: number; readonly errors: number; readonly inputTokens: number; readonly outputTokens: number; readonly cachedTokens: number; readonly totalTokens: number }
interface RequestRow { readonly id: string; readonly provider: string | null; readonly model: string | null; readonly status: number | null; readonly errorKind: string | null; readonly createdAt: string; readonly inputTokens: number | null; readonly outputTokens: number | null; readonly apiKeyId: string | null; readonly apiKeyPrefix: string | null }
interface ProviderInfo { readonly id: string; readonly name?: string; readonly displayName?: string; readonly source?: string; readonly configured?: boolean; readonly connections?: number }
interface ChartBucket { readonly t: string; readonly requests: number; readonly input: number; readonly output: number }

/** How a key is labelled in the flow and the feed. */
export interface KeyOwner { readonly label: string }

const WINDOWS = [{ id: "1h", label: "1h" }, { id: "24h", label: "24h" }, { id: "7d", label: "7d" }, { id: "30d", label: "30d" }];
const WINDOW_MS: Record<string, number> = { "1h": 3_600_000, "24h": 86_400_000, "7d": 604_800_000, "30d": 2_592_000_000 };
const DIMENSIONS = [{ id: "model", label: "Model" }, { id: "provider", label: "Provider" }, { id: "key", label: "API Key" }];
const RECENT_MS = 60_000;
const SIDE_MAX = 6;
/** Timeline slots per window, matched to the telemetry hour buckets so no slot sits empty between two full ones. */
const BINS_BY_WINDOW: Record<string, number> = { "1h": 30, "24h": 24, "7d": 42, "30d": 30 };
const compact = new Intl.NumberFormat("en", { notation: "compact", maximumFractionDigits: 1 });
const whole = new Intl.NumberFormat("en");

/* Flow geometry, in CSS pixels. Keys and providers are real rows in two columns; the
   connectors between them and the router core are drawn from the same row arithmetic. */
const ROW_H = 50;
const ROW_GAP = 8;
const STAGE_PAD = 12;
const CORE_H = 176;
/** Categorical node colors: the theme accent first, then fixed hues that read on dark and light grounds. Red is kept for errors. */
const PALETTE = ["var(--accent)", "#5b9cf5", "#2fbfa5", "#c08cf0", "#e0a04a", "#8a94ab"];

type FlowState = "live" | "active" | "error" | "idle";
type Side = "key" | "provider";
interface FlowItem { readonly id: string; readonly name: string; readonly requests: number; readonly input: number; readonly output: number; readonly errors: number; readonly share: number; readonly live: number; readonly state: FlowState; readonly members: readonly string[] }
/** A flow row with its display color. */
interface Band extends FlowItem { readonly color: string }
interface Focus { readonly side: Side; readonly id: string; readonly members: readonly string[] }

/** Telemetry stores SQLite-style UTC timestamps without a zone; read them as UTC. */
function parseTime(value: string): number {
  const iso = /[zZ]|[+-]\d\d:?\d\d$/.test(value) ? value : `${value.replace(" ", "T")}Z`;
  return Date.parse(iso);
}

function ago(ms: number): string {
  const seconds = Math.max(0, Math.round(ms / 1000));
  if (seconds < 60) return `${seconds}s`;
  if (seconds < 3600) return `${Math.floor(seconds / 60)}m`;
  if (seconds < 86_400) return `${Math.floor(seconds / 3600)}h`;
  return `${Math.floor(seconds / 86_400)}d`;
}

function useNow(intervalMs: number): number {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    const id = window.setInterval(() => setNow(Date.now()), intervalMs);
    return () => window.clearInterval(id);
  }, [intervalMs]);
  return now;
}

function useNarrow(): boolean {
  const [narrow, setNarrow] = useState(() => typeof window !== "undefined" && window.matchMedia("(max-width: 760px)").matches);
  useEffect(() => {
    const media = window.matchMedia("(max-width: 760px)");
    const update = () => setNarrow(media.matches);
    media.addEventListener("change", update);
    return () => media.removeEventListener("change", update);
  }, []);
  return narrow;
}

/** Eases a number toward its target so totals glide instead of jumping. */
function useTween(target: number | undefined, durationMs = 700): number | undefined {
  const [value, setValue] = useState(target);
  const fromRef = useRef(target ?? 0);
  useEffect(() => {
    if (target === undefined) return;
    if (window.matchMedia("(prefers-reduced-motion: reduce)").matches) {
      fromRef.current = target;
      setValue(target);
      return;
    }
    const from = fromRef.current;
    const started = performance.now();
    let frame = 0;
    const step = (time: number) => {
      const progress = Math.min(1, (time - started) / durationMs);
      const eased = 1 - (1 - progress) ** 4;
      const next = from + (target - from) * eased;
      fromRef.current = next;
      setValue(next);
      if (progress < 1) frame = requestAnimationFrame(step);
    };
    frame = requestAnimationFrame(step);
    return () => cancelAnimationFrame(frame);
  }, [target, durationMs]);
  return value;
}

function colorOf(item: FlowItem, index: number): string {
  if (item.name === "unknown") return "var(--text-3)";
  if (item.state === "error") return "var(--red)";
  return PALETTE[index % PALETTE.length] ?? "var(--accent)";
}

function withColors(items: readonly FlowItem[]): Band[] {
  return items.map((item, index) => ({ ...item, color: colorOf(item, index) }));
}

/** Vertical centre of row `index` in a column of `count` rows, on a stage `height` tall. */
function rowY(index: number, count: number, height: number): number {
  const stack = count * (ROW_H + ROW_GAP) - ROW_GAP;
  return (height - stack) / 2 + index * (ROW_H + ROW_GAP) + ROW_H / 2;
}

/** Where connector `index` of `count` meets the router core, spread over its middle. */
function portY(index: number, count: number, height: number): number {
  const top = (height - CORE_H) / 2;
  return top + CORE_H * 0.2 + CORE_H * 0.6 * (count <= 1 ? 0.5 : index / (count - 1));
}

function curve(y0: number, y1: number): string {
  return `M 0 ${y0} C 55 ${y0} 45 ${y1} 100 ${y1}`;
}

function toItems(rows: readonly BreakdownRow[], live: ReadonlyMap<string, number>, recent: ReadonlySet<string>, nameOf: (id: string) => string, extra: readonly string[]): FlowItem[] {
  const total = rows.reduce((sum, row) => sum + row.requests, 0);
  const sorted = [...rows].filter((row) => row.requests > 0).sort((a, b) => b.requests - a.requests);
  const ids = sorted.map((row) => row.name);
  for (const id of live.keys()) if (!ids.includes(id)) ids.push(id);
  for (const id of extra) if (ids.length < SIDE_MAX && !ids.includes(id)) ids.push(id);
  const head = ids.slice(0, SIDE_MAX - (ids.length > SIDE_MAX ? 1 : 0));
  const item = (id: string): FlowItem => {
    const row = rows.find((entry) => entry.name === id);
    const requests = row?.requests ?? 0;
    const active = live.get(id) ?? 0;
    const errorRate = row !== undefined && row.requests >= 5 ? row.errors / row.requests : 0;
    const state: FlowState = active > 0 ? "live" : errorRate > 0.2 ? "error" : requests > 0 || recent.has(id) ? "active" : "idle";
    return { id, name: nameOf(id), requests, input: row?.input ?? 0, output: row?.output ?? 0, errors: row?.errors ?? 0, share: total > 0 ? requests / total : 0, live: active, state, members: [id] };
  };
  const items = head.map(item);
  if (ids.length > head.length) {
    const rest = ids.slice(head.length).map(item);
    const sum = (pick: (entry: FlowItem) => number) => rest.reduce((acc, entry) => acc + pick(entry), 0);
    const requests = sum((entry) => entry.requests);
    const active = sum((entry) => entry.live);
    items.push({
      id: "__rest",
      name: `${rest.length} more`,
      requests,
      input: sum((entry) => entry.input),
      output: sum((entry) => entry.output),
      errors: sum((entry) => entry.errors),
      share: total > 0 ? requests / total : 0,
      live: active,
      state: active > 0 ? "live" : requests > 0 ? "active" : "idle",
      members: rest.map((entry) => entry.id),
    });
  }
  return items;
}

/** Re-bins hourly or per-event buckets into fixed slots across the window. */
function binBuckets(buckets: readonly ChartBucket[], windowMs: number, now: number, count: number): number[] {
  const bins = new Array<number>(count).fill(0);
  const start = now - windowMs;
  for (const bucket of buckets) {
    const time = parseTime(bucket.t);
    if (!Number.isFinite(time) || time < start - 3_600_000) continue;
    const index = Math.min(count - 1, Math.max(0, Math.floor(((time - start) / windowMs) * count)));
    bins[index] = (bins[index] ?? 0) + bucket.requests;
  }
  return bins;
}

/**
 * Live traffic analytics for the Key Usage page: keys flow into the router orb and out to
 * providers as bands sized by share, with a throughput timeline, a live request feed and a
 * breakdown table. All data comes from existing console endpoints and the in-flight stream.
 */
export function TrafficMap({ owners }: { readonly owners: ReadonlyMap<string, KeyOwner> }) {
  const [window_, setWindow] = useState("24h");
  const [dimension, setDimension] = useState("model");
  const [filter, setFilter] = useState("");
  const narrow = useNarrow();
  const [view, setView] = useState<"flow" | "list" | null>(null);
  const shownView = view ?? (narrow ? "list" : "flow");
  const [pinned, setPinned] = useState<Focus | null>(null);
  const [hovered, setHovered] = useState<Focus | null>(null);
  const focus = hovered ?? pinned;
  const [frozen, setFrozen] = useState<RequestRow[] | null>(null);
  const [ripples, setRipples] = useState<number[]>([]);
  const seenRef = useRef<Set<string> | null>(null);
  const now = useNow(1000);
  const live = useInFlightSnapshot();

  const summary = useQuery({ queryKey: ["traffic", "summary", window_], queryFn: () => apiGet<{ totals: Summary }>(`/usage/summary?period=${window_}`), refetchInterval: 15_000 });
  const chart = useQuery({ queryKey: ["traffic", "chart", window_], queryFn: () => apiGet<{ buckets: ChartBucket[] }>(`/usage/chart?period=${window_}`), refetchInterval: 30_000 });
  const byProvider = useQuery({ queryKey: ["traffic", "provider", window_], queryFn: () => apiGet<{ rows: BreakdownRow[] }>(`/usage/by-provider?period=${window_}`), refetchInterval: 15_000 });
  const byKey = useQuery({ queryKey: ["traffic", "key", window_], queryFn: () => apiGet<{ rows: BreakdownRow[] }>(`/usage/by-key?period=${window_}`), refetchInterval: 15_000 });
  const breakdown = useQuery({ queryKey: ["traffic", "table", dimension, window_], queryFn: () => apiGet<{ rows: BreakdownRow[] }>(`/usage/by-${dimension}?period=${window_}`), refetchInterval: 30_000 });
  const recent = useQuery({ queryKey: ["traffic", "recent"], queryFn: () => apiGet<{ items: RequestRow[] }>("/usage/requests?limit=100&period=24h"), refetchInterval: 3_000 });
  const providers = useQuery({ queryKey: ["traffic", "providers"], queryFn: () => apiGet<{ items: ProviderInfo[] }>("/providers"), staleTime: 300_000 });

  const providerName = useMemo(() => {
    const names = new Map<string, string>();
    for (const provider of providers.data?.items ?? []) names.set(provider.id, provider.displayName ?? provider.name ?? provider.id);
    return (id: string | null): string => (id === null ? "unknown" : names.get(id) ?? id);
  }, [providers.data]);

  const recentRows = recent.data?.items ?? [];

  // Every request that was not there on the last poll drops into the orb as a ripple.
  useEffect(() => {
    if (recent.data === undefined) return;
    const ids = recent.data.items.map((row) => row.id);
    const seen = seenRef.current;
    seenRef.current = new Set(ids);
    if (seen === null) return;
    const fresh = ids.filter((id) => !seen.has(id)).length;
    if (fresh === 0) return;
    const stamp = Date.now();
    setRipples((current) => [...current.slice(-3), ...Array.from({ length: Math.min(3, fresh) }, (_, i) => stamp + i)]);
  }, [recent.data]);
  useEffect(() => {
    if (ripples.length === 0) return;
    const id = window.setTimeout(() => setRipples((current) => current.filter((stamp) => Date.now() - stamp < 1600)), 1700);
    return () => window.clearTimeout(id);
  }, [ripples]);

  const { keys, sinks, routes } = useMemo(() => {
    const fresh = recentRows.filter((row) => now - parseTime(row.createdAt) < RECENT_MS);
    const liveProviders = new Map(live.byProvider.map((entry) => [entry.providerId, entry.active]));
    const recentProviders = new Set(fresh.flatMap((row) => (row.provider === null ? [] : [row.provider])));
    const recentKeys = new Set(fresh.flatMap((row) => (row.apiKeyId === null ? [] : [row.apiKeyId])));
    // A key counts as live while one of its requests landed in the last few seconds.
    const liveKeys = new Map<string, number>();
    for (const row of recentRows) if (row.apiKeyId !== null && now - parseTime(row.createdAt) < 6_000) liveKeys.set(row.apiKeyId, (liveKeys.get(row.apiKeyId) ?? 0) + 1);
    // Which providers each key reached, and the reverse, from the recent sample.
    const pairs = new Set(recentRows.flatMap((row) => (row.apiKeyId === null || row.provider === null ? [] : [`${row.apiKeyId}\u0000${row.provider}`])));
    const configured = (providers.data?.items ?? []).filter((p) => p.source === "custom" || p.configured === true || (p.connections ?? 0) > 0).map((p) => p.id);
    return {
      keys: withColors(toItems(byKey.data?.rows ?? [], liveKeys, recentKeys, (id) => owners.get(id)?.label ?? id, [])),
      sinks: withColors(toItems(byProvider.data?.rows ?? [], liveProviders, recentProviders, providerName, configured)),
      routes: pairs,
    };
  }, [recentRows, now, live.byProvider, providers.data, byKey.data, byProvider.data, providerName, owners]);

  /** Whether a band takes part in the focused route; everything does when nothing is focused. */
  const lit = (side: Side, band: Band): boolean => {
    if (focus === null) return true;
    if (focus.side === side) return band.members.some((id) => focus.members.includes(id));
    return band.members.some((id) => focus.members.some((other) => routes.has(side === "provider" ? `${other}\u0000${id}` : `${id}\u0000${other}`)));
  };
  const focusOf = (side: Side, band: Band): Focus => ({ side, id: band.id, members: band.members });
  const togglePin = (side: Side, band: Band) => setPinned((current) => (current !== null && current.side === side && current.id === band.id ? null : focusOf(side, band)));

  const totals = summary.data?.totals;
  const tRequests = useTween(totals?.requests);
  const tTokens = useTween(totals?.totalTokens);
  const tLive = useTween(live.inFlight, 400);
  const errorRate = totals !== undefined && totals.requests > 0 ? (totals.errors / totals.requests) * 100 : 0;
  const refresh = () => {
    void summary.refetch();
    void chart.refetch();
    void byProvider.refetch();
    void byKey.refetch();
    void breakdown.refetch();
    void recent.refetch();
  };

  const windowMs = WINDOW_MS[window_] ?? 86_400_000;
  const binCount = BINS_BY_WINDOW[window_] ?? 24;
  const minute = Math.floor(now / 60_000);
  const bins = useMemo(() => binBuckets(chart.data?.buckets ?? [], windowMs, minute * 60_000, binCount), [chart.data, windowMs, minute, binCount]);
  const peak = Math.max(1, ...bins);
  const [hoverBin, setHoverBin] = useState<number | null>(null);

  const feedSource = frozen ?? recentRows;
  const feed = pinned === null ? feedSource : feedSource.filter((row) => (pinned.side === "key" ? row.apiKeyId !== null && pinned.members.includes(row.apiKeyId) : row.provider !== null && pinned.members.includes(row.provider)));
  const maxInput = Math.max(1, ...feed.map((row) => row.inputTokens ?? 0));
  const pinnedName = pinned === null ? null : (pinned.side === "key" ? keys : sinks).find((band) => band.id === pinned.id)?.name ?? pinned.id;

  const table = useMemo(() => {
    const rows = breakdown.data?.rows ?? [];
    const total = rows.reduce((sum, row) => sum + row.requests, 0);
    const label = (name: string): string => (dimension === "provider" ? providerName(name) : dimension === "key" ? owners.get(name)?.label ?? name : name);
    const needle = filter.trim().toLowerCase();
    return rows
      .map((row) => ({ ...row, label: label(row.name), share: total > 0 ? row.requests / total : 0 }))
      .filter((row) => needle === "" || row.label.toLowerCase().includes(needle) || row.name.toLowerCase().includes(needle))
      .sort((a, b) => b.requests - a.requests)
      .slice(0, 50);
  }, [breakdown.data, dimension, filter, providerName, owners]);

  const speed = (state: FlowState): number => (state === "live" ? 1.1 : 2.6);
  const okRate = totals !== undefined && totals.requests > 0 ? 100 - errorRate : null;
  const stageH = Math.max(keys.length, sinks.length, 3) * (ROW_H + ROW_GAP) - ROW_GAP + STAGE_PAD * 2;

  const nodeRow = (side: Side, band: Band) => {
    const pinnedHere = pinned !== null && pinned.side === side && pinned.id === band.id;
    const errRate = band.requests > 0 ? band.errors / band.requests : 0;
    return (
      <button
        key={`${side}-${band.id}`}
        type="button"
        className={cn("tm-node-row", side === "provider" && "is-right", `is-${band.state}`, !lit(side, band) && "is-dim", pinnedHere && "is-pinned")}
        style={{ "--node": band.color } as CSSProperties}
        onMouseEnter={() => setHovered(focusOf(side, band))}
        onMouseLeave={() => setHovered(null)}
        onFocus={() => setHovered(focusOf(side, band))}
        onBlur={() => setHovered(null)}
        onClick={() => togglePin(side, band)}
        aria-pressed={pinnedHere}
        title={`${band.name}: ${whole.format(band.requests)} requests, ${compact.format(band.input)} in, ${compact.format(band.output)} out, ${whole.format(band.errors)} errors`}
      >
        <span className="tm-node-top">
          <span className="tm-node-name">{band.name}</span>
          {band.live > 0 ? <span className="tm-node-live"><i />{band.live}</span> : band.requests >= 5 && errRate >= 0.05 ? <span className="tm-node-err">{Math.round(errRate * 100)}% err</span> : null}
        </span>
        <span className="tm-node-meta">
          {band.requests > 0 ? <><b>{compact.format(band.requests)}</b> req<span className="tm-node-share">{(band.share * 100).toFixed(band.share < 0.1 ? 1 : 0)}%</span></> : <span className="tm-dim">{side === "key" ? "idle" : "no traffic"}</span>}
        </span>
        <span className="tm-node-bar" aria-hidden={true}><i style={{ width: `${Math.max(band.requests > 0 ? 2 : 0, band.share * 100)}%` }} /></span>
      </button>
    );
  };

  const wires = (side: Side, bands: readonly Band[]) => (
    <svg className="tm-wires" viewBox={`0 0 100 ${stageH}`} preserveAspectRatio="none" style={{ height: stageH }} aria-hidden={true}>
      <defs>
        {bands.map((band) => {
          const failing = band.requests > 0 && band.errors / band.requests >= 0.2;
          const outer = failing ? "var(--red)" : band.color;
          return (
            <linearGradient key={band.id} id={`tm-grad-${side}-${band.id}`} gradientUnits="userSpaceOnUse" x1="0" y1="0" x2="100" y2="0">
              <stop offset="0%" style={{ stopColor: side === "key" ? outer : "var(--accent)" }} />
              <stop offset="100%" style={{ stopColor: side === "key" ? "var(--accent)" : outer }} />
            </linearGradient>
          );
        })}
      </defs>
      {bands.map((band, index) => {
        const rowAt = rowY(index, bands.length, stageH);
        const portAt = portY(index, bands.length, stageH);
        const d = side === "key" ? curve(rowAt, portAt) : curve(portAt, rowAt);
        const errRate = band.requests > 0 ? band.errors / band.requests : 0;
        const width = band.requests > 0 ? 2 + band.share * 16 : 1;
        return (
          <g key={band.id} className={cn("tm-wire", `is-${band.state}`, errRate >= 0.2 && "is-failing", !lit(side, band) && "is-dim", focus !== null && lit(side, band) && "is-lit")} style={{ "--node": errRate >= 0.2 ? "var(--red)" : band.color, "--grad": `url(#tm-grad-${side}-${band.id})` } as CSSProperties}>
            {band.state === "live" && <path d={d} className="tm-wire-glow" style={{ strokeWidth: width + 8 }} />}
            <path d={d} className="tm-wire-base" style={{ strokeWidth: width }} />
            {band.state !== "idle" && band.requests > 0 && <path d={d} pathLength={100} className="tm-wire-packet" style={{ strokeWidth: Math.max(2, width), animationDuration: `${speed(band.state)}s`, animationDirection: "normal" }} />}
          </g>
        );
      })}
    </svg>
  );

  return (
    <div className="space-y-4">
      <Card className="tm-strip">
        {([
          { label: "Requests", icon: Send, value: tRequests === undefined ? "…" : whole.format(Math.round(tRequests)), sub: `in ${window_}`, spark: true },
          { label: "Tokens", icon: Coins, value: tTokens === undefined ? "…" : compact.format(tTokens), sub: totals === undefined ? "" : `${compact.format(totals.inputTokens)} in · ${compact.format(totals.outputTokens)} out`, ratio: totals !== undefined && totals.totalTokens > 0 ? totals.inputTokens / totals.totalTokens : undefined },
          { label: "Cache hit", icon: DatabaseZap, value: totals !== undefined && totals.inputTokens > 0 ? `${((totals.cachedTokens / totals.inputTokens) * 100).toFixed(1)}%` : "—", sub: totals === undefined ? "" : `${compact.format(totals.cachedTokens)} cached`, ratio: totals !== undefined && totals.inputTokens > 0 ? totals.cachedTokens / totals.inputTokens : undefined },
          { label: "Errors", icon: AlertTriangle, value: totals === undefined ? "…" : `${errorRate.toFixed(1)}%`, sub: totals === undefined ? "" : `${whole.format(totals.errors)} failed`, tone: errorRate > 10 ? "bad" : errorRate > 3 ? "warn" : "ok", ratio: totals === undefined ? undefined : Math.min(1, errorRate / 100) },
          { label: "In flight", icon: Activity, value: whole.format(Math.round(tLive ?? 0)), sub: live.connectionStatus === "connected" ? "live stream" : live.connectionStatus === "connecting" ? "connecting…" : "last known · reconnecting", tone: live.inFlight > 0 ? "live" : undefined },
        ] satisfies ReadonlyArray<{ label: string; icon: LucideIcon; value: string; sub: string; tone?: string; spark?: boolean; ratio?: number }>).map((stat) => (
          <div key={stat.label} className={cn("tm-strip-cell", stat.tone !== undefined && `is-${stat.tone}`)}>
            <span className="tm-strip-label"><span className="tm-strip-icon"><stat.icon size={12} aria-hidden={true} /></span>{stat.label}</span>
            <span className={cn("tm-strip-value", stat.tone === "bad" && "tm-bad", stat.tone === "live" && "tm-live-text")}>{stat.value}</span>
            <span className="tm-strip-sub">{stat.sub}</span>
            {stat.spark === true ? (
              <svg className="tm-strip-spark" viewBox={`0 0 ${Math.max(1, bins.length - 1)} 20`} preserveAspectRatio="none" aria-hidden={true}>
                <path d={bins.map((value, index) => `${index === 0 ? "M" : "L"} ${index} ${20 - (value / peak) * 18}`).join(" ")} />
              </svg>
            ) : stat.ratio !== undefined ? (
              <span className="tm-strip-ratio" aria-hidden={true}><i style={{ width: `${Math.max(1, stat.ratio * 100)}%` }} /></span>
            ) : null}
          </div>
        ))}
      </Card>

      <div className="tm-grid">
        <Card className="tm-flow-card">
          <div className="tm-head">
            <div className="min-w-0">
              <div className="text-sm font-bold">Traffic flow</div>
              <div className="mt-0.5 truncate text-[11.5px] text-[var(--text-2)]">Keys pour into the router, the router feeds providers. Hover to trace a route, click to pin it.</div>
            </div>
            <div className="tm-tools">
              <div className="tm-seg" role="group" aria-label="View">
                <button type="button" aria-pressed={shownView === "flow"} onClick={() => setView("flow")}><Waves size={13} aria-hidden={true} />Flow</button>
                <button type="button" aria-pressed={shownView === "list"} onClick={() => setView("list")}><List size={13} aria-hidden={true} />List</button>
              </div>
              <Tabs tabs={WINDOWS} value={window_} onChange={setWindow} ariaLabel="Time window" />
              <button type="button" className="tm-icon-btn" aria-label="Refresh" onClick={refresh}><RefreshCw size={14} aria-hidden={true} /></button>
            </div>
          </div>

          {shownView === "flow" ? (
            <div className={cn("tm-flow", focus !== null && "has-focus")} onClick={(event) => { if (event.target === event.currentTarget) setPinned(null); }}>
              <span className="tm-flow-title">API keys</span>
              <span />
              <span className="tm-flow-title is-center">Router</span>
              <span />
              <span className="tm-flow-title is-end">Providers</span>

              <div className="tm-col" style={{ height: stageH }}>
                {keys.length === 0 ? <span className="tm-side-empty">No key traffic in {window_}</span> : keys.map((band) => nodeRow("key", band))}
              </div>
              {wires("key", keys)}
              <div className="tm-col" style={{ height: stageH }}>
                <div className={cn("tm-core", live.inFlight > 0 && "is-on")} style={{ height: CORE_H }}>
                  {ripples.map((stamp) => <span key={stamp} className="tm-core-ripple" aria-hidden={true} />)}
                  <svg className="tm-core-ring" viewBox="0 0 120 120" aria-hidden={true}>
                    <circle cx="60" cy="60" r="52" className="tm-core-track" />
                    <circle cx="60" cy="60" r="52" className="tm-core-ok" pathLength={100} style={{ strokeDasharray: `${okRate ?? 0} 100` }} />
                    <circle cx="60" cy="60" r="52" className="tm-core-orbit" />
                  </svg>
                  <div className="tm-core-body">
                    <strong>{whole.format(Math.round(tLive ?? 0))}</strong>
                    <span>in flight</span>
                  </div>
                  <div className="tm-core-foot">
                    <span><b>{tRequests === undefined ? "…" : compact.format(tRequests)}</b> req</span>
                    <span className={cn(okRate !== null && okRate < 90 && "tm-bad")}><b>{okRate === null ? "—" : `${okRate.toFixed(1)}%`}</b> ok</span>
                  </div>
                </div>
              </div>
              {wires("provider", sinks)}
              <div className="tm-col" style={{ height: stageH }}>
                {sinks.map((band) => nodeRow("provider", band))}
              </div>
            </div>
          ) : (
            <div className="tm-lists">
              {([["Providers", "provider", sinks], ["API keys", "key", keys]] as const).map(([title, side, bands]) => (
                <section key={title}>
                  <h3 className="tm-list-title">{title}</h3>
                  <ul className="tm-list">
                    {bands.length === 0 && <li className="tm-empty">No traffic in {window_}.</li>}
                    {bands.map((band) => {
                      const pinnedHere = pinned !== null && pinned.side === side && pinned.id === band.id;
                      return (
                        <li key={band.id}>
                          <button type="button" className={cn("tm-list-row", `is-${band.state}`, pinnedHere && "is-pinned")} aria-pressed={pinnedHere} onClick={() => togglePin(side, band)}>
                            <span className="flex items-baseline justify-between gap-2">
                              <span className="tm-label-name">{band.name}</span>
                              <span className="shrink-0 text-xs tabular-nums text-[var(--text-2)]">
                                {band.live > 0 && <b className="tm-live-text">{band.live} live · </b>}
                                {band.requests > 0 ? `${compact.format(band.requests)} · ${(band.share * 100).toFixed(1)}%` : band.live > 0 ? "" : "no traffic"}
                              </span>
                            </span>
                            <span className={cn("tm-meter", band.state === "live" && "is-live")}><i style={{ width: `${Math.max(band.requests > 0 ? 2 : 0, band.share * 100)}%` }} /></span>
                          </button>
                        </li>
                      );
                    })}
                  </ul>
                </section>
              ))}
            </div>
          )}

          <div className="tm-timeline" onMouseLeave={() => setHoverBin(null)}>
            <div className="tm-timeline-head">
              <span>Throughput</span>
              <span className="tabular-nums">
                {hoverBin === null
                  ? `peak ${compact.format(peak === 1 && bins.every((v) => v === 0) ? 0 : peak)} / slot`
                  : `${whole.format(bins[hoverBin] ?? 0)} req · ${new Date(now - windowMs + ((hoverBin + 0.5) * windowMs) / binCount).toLocaleString("en", window_ === "1h" || window_ === "24h" ? { hour: "2-digit", minute: "2-digit" } : { month: "short", day: "numeric", hour: "2-digit" })}`}
              </span>
            </div>
            <div className="tm-bars" role="img" aria-label={`Requests over the last ${window_}`}>
              <span className="tm-bars-grid" aria-hidden={true}><i /><i /><i /></span>
              {bins.map((value, index) => (
                <span key={index} className={cn("tm-bar", index === binCount - 1 && "is-now", hoverBin === index && "is-hover", value === peak && value > 0 && "is-peak")} onMouseEnter={() => setHoverBin(index)}>
                  <i style={{ height: `${value === 0 ? 0 : Math.max(5, (value / peak) * 100)}%` }} />
                </span>
              ))}
            </div>
            <div className="tm-axis" aria-hidden={true}>
              <span>{window_ === "1h" ? "60m ago" : window_ === "24h" ? "24h ago" : window_ === "7d" ? "7d ago" : "30d ago"}</span>
              <span>{window_ === "1h" ? "30m" : window_ === "24h" ? "12h" : window_ === "7d" ? "3.5d" : "15d"}</span>
              <span>now</span>
            </div>
          </div>
        </Card>

        <Card className="tm-feed-card">
          <div className="tm-head">
            <div className="min-w-0">
              <div className="text-sm font-bold">Live requests</div>
              <div className="mt-0.5 truncate text-[11.5px] text-[var(--text-2)]">{frozen !== null ? "Paused while you read" : "Newest first · refreshes every 3 s"}</div>
            </div>
            {frozen !== null ? <span className="tm-pulse"><Pause size={11} aria-hidden={true} />paused</span> : <span className={cn("tm-pulse", live.inFlight > 0 && "is-on")} aria-label={`${live.inFlight} in flight`}><i />{live.inFlight}</span>}
          </div>
          {pinnedName !== null && (
            <div className="tm-pin">
              <span className="min-w-0 truncate">Only <b>{pinnedName}</b></span>
              <button type="button" aria-label="Show all requests" onClick={() => setPinned(null)}><X size={12} aria-hidden={true} /></button>
            </div>
          )}
          <ol className="tm-feed" onPointerEnter={(event) => { if (event.pointerType === "mouse") setFrozen(recentRows); }} onPointerLeave={() => setFrozen(null)}>
            {feed.length === 0 && <li className="tm-empty">{recent.isLoading ? "Loading…" : pinned !== null ? "No recent requests for this selection." : "No requests in the last 24 hours."}</li>}
            {feed.map((row) => {
              const failed = (row.status !== null && row.status >= 400) || row.errorKind !== null;
              const owner = row.apiKeyId !== null ? owners.get(row.apiKeyId)?.label : undefined;
              const input = row.inputTokens ?? 0;
              const age = now - parseTime(row.createdAt);
              const keyColor = keys.find((band) => row.apiKeyId !== null && band.members.includes(row.apiKeyId))?.color ?? "var(--text-3)";
              return (
                <li key={row.id} className={cn("tm-feed-row", failed && "is-failed", age < 4000 && "is-new")} style={{ "--node": keyColor } as CSSProperties}>
                  <div className="tm-feed-top">
                    <span className="tm-feed-model"><span className={cn("tm-feed-status", failed && "is-failed")}>{failed ? (row.status ?? "ERR") : row.status === null || row.status === 0 ? "…" : row.status}</span>{row.model ?? "unknown model"}</span>
                    <span className="tm-feed-age">{ago(age)}</span>
                  </div>
                  <div className="tm-feed-top">
                    <span className="tm-feed-sub">{providerName(row.provider)}{owner !== undefined ? ` · ${owner}` : row.apiKeyPrefix !== null ? ` · ${row.apiKeyPrefix}…` : ""}{failed ? ` · ${row.errorKind ?? row.status}` : ""}</span>
                    <span className="tm-feed-tokens">{compact.format(input)} <span className="tm-dim">in</span> · {compact.format(row.outputTokens ?? 0)} <span className="tm-dim">out</span></span>
                  </div>
                  <span className="tm-feed-meter" aria-hidden={true}><i style={{ width: `${Math.max(1.5, (Math.log10(input + 1) / Math.log10(maxInput + 1)) * 100)}%` }} /></span>
                </li>
              );
            })}
          </ol>
        </Card>
      </div>

      <Card>
        <div className="tm-head">
          <Tabs tabs={DIMENSIONS} value={dimension} onChange={setDimension} ariaLabel="Breakdown" />
          <div className="w-full sm:w-56"><Input aria-label="Filter breakdown" placeholder={`Filter ${dimension === "key" ? "keys" : `${dimension}s`}…`} value={filter} onChange={(event) => setFilter(event.target.value)} /></div>
        </div>
        <div className="tm-table-wrap">
          <table className="tm-table">
            <thead>
              <tr><th>{DIMENSIONS.find((d) => d.id === dimension)?.label}</th><th className="text-right">Requests</th><th>Share</th><th className="text-right">Input</th><th className="text-right">Output</th><th className="text-right">Cached</th><th className="text-right">Errors</th></tr>
            </thead>
            <tbody>
              {table.length === 0 && <tr><td colSpan={7} className="tm-empty">{breakdown.isLoading ? "Loading…" : "Nothing in this window."}</td></tr>}
              {table.map((row) => (
                <tr key={row.name}>
                  <td><span className={cn("tm-cell-name", dimension === "model" && "font-mono")}>{row.label}</span></td>
                  <td className="text-right tabular-nums">{whole.format(row.requests)}</td>
                  <td><span className="tm-share"><span className="tm-meter"><i style={{ width: `${Math.max(2, row.share * 100)}%` }} /></span><span className="tabular-nums">{(row.share * 100).toFixed(1)}%</span></span></td>
                  <td className="text-right tabular-nums">{compact.format(row.input)}</td>
                  <td className="text-right tabular-nums">{compact.format(row.output)}</td>
                  <td className="text-right tabular-nums">{compact.format(row.cached)}</td>
                  <td className={cn("text-right tabular-nums", row.errors > 0 && row.errors / Math.max(1, row.requests) > 0.2 && "tm-bad")}>{whole.format(row.errors)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </Card>
    </div>
  );
}
