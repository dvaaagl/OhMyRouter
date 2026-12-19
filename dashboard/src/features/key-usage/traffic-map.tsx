import { useQuery } from "@tanstack/react-query";
import { List, Pause, RefreshCw, Waves, X } from "lucide-react";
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

/* Flow geometry, in SVG user units. The stage keeps the same aspect ratio, so HTML labels
   placed in percent line up with the nodes. Three columns: keys, the router, providers. */
const W = 1000;
const H = 420;
const CX = 500;
const CY = H / 2;
const PAD_Y = 30;
const NODE_GAP = 14;
const NODE_W = 10;
const ROUTER_W = 18;
const LX = 262;
const RX = 728;
/** Label rows never sit closer than this, so small neighbouring nodes keep readable names. */
const LABEL_GAP = 34;
/** Categorical node colors: the theme accent first, then fixed hues that read on dark and light grounds. Red is kept for errors. */
const PALETTE = ["var(--accent)", "#5b9cf5", "#2fbfa5", "#c08cf0", "#e0a04a", "#8a94ab"];

type FlowState = "live" | "active" | "error" | "idle";
type Side = "key" | "provider";
interface FlowItem { readonly id: string; readonly name: string; readonly requests: number; readonly input: number; readonly output: number; readonly errors: number; readonly share: number; readonly live: number; readonly state: FlowState; readonly members: readonly string[] }
/** A laid-out node: its extent on its column, its band width and where the band meets the router. */
interface Band extends FlowItem { readonly y: number; readonly labelY: number; readonly y0: number; readonly height: number; readonly width: number; readonly routerY: number; readonly color: string }
interface RouterBox { readonly y0: number; readonly height: number }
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

/** Spreads label rows so each keeps LABEL_GAP from the next, staying as close to its node as it can. */
function relax(centers: readonly number[]): number[] {
  const ys = [...centers];
  for (let i = 1; i < ys.length; i++) ys[i] = Math.max(ys[i] ?? 0, (ys[i - 1] ?? 0) + LABEL_GAP);
  const overflow = (ys[ys.length - 1] ?? 0) - (H - PAD_Y / 2);
  if (overflow > 0) for (let i = ys.length - 1; i >= 0; i--) ys[i] = Math.min((ys[i] ?? 0) - (i === ys.length - 1 ? overflow : 0), (ys[i + 1] ?? Infinity) - LABEL_GAP);
  return ys;
}

/** Node heights for one column at a value scale; nodes without traffic keep a thin stub. */
function heights(items: readonly FlowItem[], scale: number): number[] {
  return items.map((item) => (item.requests > 0 ? Math.max(4, item.requests * scale) : item.live > 0 ? 6 : 3));
}

/**
 * Sankey layout across the three columns: both sides share one value scale, nodes stack
 * centred with a fixed gap, and each band enters the router at its own slice of the pillar.
 */
function layoutFlow(left: readonly FlowItem[], right: readonly FlowItem[]): { readonly keys: Band[]; readonly sinks: Band[]; readonly router: RouterBox } {
  const avail = H - PAD_Y * 2;
  const fit = (items: readonly FlowItem[]): number => {
    const total = items.reduce((sum, item) => sum + item.requests, 0);
    const room = avail - NODE_GAP * Math.max(0, items.length - 1) - items.length * 4;
    return total > 0 ? Math.max(0, room) / total : 0;
  };
  const scale = Math.min(fit(left), fit(right)) || 0;
  const column = (items: readonly FlowItem[]) => {
    const hs = heights(items, scale);
    const stack = hs.reduce((sum, h) => sum + h, 0) + NODE_GAP * Math.max(0, items.length - 1);
    let cursor = CY - stack / 2;
    return items.map((item, index) => {
      const height = hs[index] ?? 0;
      const y0 = cursor;
      cursor += height + NODE_GAP;
      return { item, index, y0, height, width: item.requests > 0 ? height : 0 };
    });
  };
  const l = column(left);
  const r = column(right);
  const inL = l.reduce((sum, n) => sum + n.width, 0);
  const inR = r.reduce((sum, n) => sum + n.width, 0);
  const routerHeight = Math.max(48, inL, inR);
  const router: RouterBox = { y0: CY - routerHeight / 2, height: routerHeight };
  const bands = (nodes: typeof l, inTotal: number): Band[] => {
    let slot = CY - inTotal / 2;
    const labels = relax(nodes.map((n) => n.y0 + n.height / 2));
    return nodes.map((n, index) => {
      const routerY = slot + n.width / 2;
      slot += n.width;
      return { ...n.item, y: n.y0 + n.height / 2, labelY: labels[index] ?? n.y0 + n.height / 2, y0: n.y0, height: n.height, width: n.width, routerY, color: colorOf(n.item, n.index) };
    });
  };
  return { keys: bands(l, inL), sinks: bands(r, inR), router };
}

/** A filled band between two x positions, with cubic ease so it reads as a flow, not a wire. */
function bandPath(x0: number, y0: number, x1: number, y1: number, width: number): string {
  const half = width / 2;
  const mx = (x0 + x1) / 2;
  return `M ${x0} ${y0 - half} C ${mx} ${y0 - half} ${mx} ${y1 - half} ${x1} ${y1 - half} L ${x1} ${y1 + half} C ${mx} ${y1 + half} ${mx} ${y0 + half} ${x0} ${y0 + half} Z`;
}

function centerPath(x0: number, y0: number, x1: number, y1: number): string {
  const mx = (x0 + x1) / 2;
  return `M ${x0} ${y0} C ${mx} ${y0} ${mx} ${y1} ${x1} ${y1}`;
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
  const recent = useQuery({ queryKey: ["traffic", "recent"], queryFn: () => apiGet<{ items: RequestRow[] }>("/usage/requests?limit=60&period=24h"), refetchInterval: 3_000 });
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

  const { keys, sinks, router, routes } = useMemo(() => {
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
    const flow = layoutFlow(
      toItems(byKey.data?.rows ?? [], liveKeys, recentKeys, (id) => owners.get(id)?.label ?? id, []),
      toItems(byProvider.data?.rows ?? [], liveProviders, recentProviders, providerName, configured),
    );
    return { ...flow, routes: pairs };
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

  const speed = (state: FlowState): number => (state === "live" ? 1.4 : 3.2);
  const tip = hovered === null ? null : (hovered.side === "key" ? keys : sinks).find((band) => band.id === hovered.id) ?? null;

  const labelFor = (side: Side, band: Band) => {
    const isLeft = side === "key";
    const pinnedHere = pinned !== null && pinned.side === side && pinned.id === band.id;
    return (
      <button
        key={`${side}-${band.id}`}
        type="button"
        className={cn("tm-label", isLeft ? "tm-label-left" : "tm-label-right", `is-${band.state}`, !lit(side, band) && "is-dim", pinnedHere && "is-pinned")}
        style={isLeft ? { right: `${100 - ((LX - 10) / W) * 100}%`, top: `${(band.labelY / H) * 100}%`, "--node": band.color } as CSSProperties : { left: `${((RX + NODE_W + 10) / W) * 100}%`, top: `${(band.labelY / H) * 100}%`, "--node": band.color } as CSSProperties}
        onMouseEnter={() => setHovered(focusOf(side, band))}
        onMouseLeave={() => setHovered(null)}
        onFocus={() => setHovered(focusOf(side, band))}
        onBlur={() => setHovered(null)}
        onClick={() => togglePin(side, band)}
        aria-pressed={pinnedHere}
      >
        <span className="tm-label-name">{band.name}</span>
        <span className="tm-label-meta">
          {band.live > 0 && <b className="tm-live-text">{`${band.live} live · `}</b>}
          {band.requests > 0 ? `${compact.format(band.requests)} · ${(band.share * 100).toFixed(band.share < 0.1 ? 1 : 0)}%` : band.live > 0 ? "" : isLeft ? "idle" : "no traffic"}
          {band.requests >= 5 && band.errors / band.requests >= 0.05 && <b className="tm-bad">{` · ${Math.round((band.errors / band.requests) * 100)}% err`}</b>}
        </span>
      </button>
    );
  };

  return (
    <div className="space-y-4">
      <Card className="tm-strip">
        {[
          { label: "Requests", value: tRequests === undefined ? "…" : whole.format(Math.round(tRequests)), sub: `in ${window_}` },
          { label: "Tokens", value: tTokens === undefined ? "…" : compact.format(tTokens), sub: totals === undefined ? "" : `${compact.format(totals.inputTokens)} in · ${compact.format(totals.outputTokens)} out` },
          { label: "Cache hit", value: totals !== undefined && totals.inputTokens > 0 ? `${((totals.cachedTokens / totals.inputTokens) * 100).toFixed(1)}%` : "—", sub: totals === undefined ? "" : `${compact.format(totals.cachedTokens)} cached` },
          { label: "Errors", value: totals === undefined ? "…" : `${errorRate.toFixed(1)}%`, sub: totals === undefined ? "" : `${whole.format(totals.errors)} failed`, tone: errorRate > 10 ? "bad" : undefined },
          { label: "In flight", value: whole.format(Math.round(tLive ?? 0)), sub: live.connectionStatus === "connected" ? "live stream" : live.connectionStatus, tone: live.inFlight > 0 ? "live" : undefined },
        ].map((stat) => (
          <div key={stat.label} className="tm-strip-cell">
            <span className="tm-strip-label">{stat.label}</span>
            <span className={cn("tm-strip-value", stat.tone === "bad" && "tm-bad", stat.tone === "live" && "tm-live-text")}>{stat.value}</span>
            <span className="tm-strip-sub">{stat.sub}</span>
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
            <div className={cn("tm-stage", focus !== null && "has-focus")} onClick={(event) => { if (event.target === event.currentTarget) setPinned(null); }}>
              <svg className="tm-svg" viewBox={`0 0 ${W} ${H}`} aria-hidden={true}>
                <defs>
                  {keys.map((band, i) => (
                    <linearGradient key={`gk-${band.id}`} id={`tm-gk-${i}`} gradientUnits="userSpaceOnUse" x1={LX + NODE_W} y1="0" x2={CX - ROUTER_W / 2} y2="0">
                      <stop offset="0%" stopColor={band.color} stopOpacity="0.62" />
                      <stop offset="100%" stopColor="var(--accent)" stopOpacity="0.30" />
                    </linearGradient>
                  ))}
                  {sinks.map((band, i) => (
                    <linearGradient key={`gp-${band.id}`} id={`tm-gp-${i}`} gradientUnits="userSpaceOnUse" x1={CX + ROUTER_W / 2} y1="0" x2={RX} y2="0">
                      <stop offset="0%" stopColor="var(--accent)" stopOpacity="0.30" />
                      <stop offset="100%" stopColor={band.color} stopOpacity="0.62" />
                    </linearGradient>
                  ))}
                  <filter id="tm-soft" x="-50%" y="-20%" width="200%" height="140%"><feGaussianBlur stdDeviation="10" /></filter>
                </defs>

                <g className="tm-grid-lines">
                  <line x1={LX + NODE_W / 2} x2={LX + NODE_W / 2} y1={PAD_Y / 2} y2={H - PAD_Y / 2} />
                  <line x1={RX + NODE_W / 2} x2={RX + NODE_W / 2} y1={PAD_Y / 2} y2={H - PAD_Y / 2} />
                </g>

                {([["key", keys], ["provider", sinks]] as const).map(([side, bands]) => bands.map((band, i) => {
                  if (band.width <= 0) return null;
                  const isKey = side === "key";
                  const x0 = isKey ? LX + NODE_W : CX + ROUTER_W / 2;
                  const x1 = isKey ? CX - ROUTER_W / 2 : RX;
                  const y0 = isKey ? band.y : band.routerY;
                  const y1 = isKey ? band.routerY : band.y;
                  const errWidth = band.requests > 0 ? band.width * Math.min(1, band.errors / band.requests) : 0;
                  const errOffset = band.width / 2 - errWidth / 2;
                  return (
                    <g key={`${side}-${band.id}`} className={cn("tm-band", `is-${band.state}`, !lit(side, band) && "is-dim", focus !== null && lit(side, band) && "is-lit")}>
                      <path d={bandPath(x0, y0, x1, y1, band.width)} fill={`url(#tm-g${isKey ? "k" : "p"}-${i})`} className="tm-band-fill" />
                      {errWidth >= 0.8 && <path d={bandPath(x0, y0 + errOffset, x1, y1 + errOffset, errWidth)} className="tm-band-err" />}
                      {band.state !== "idle" && <path d={centerPath(x0, y0, x1, y1)} className="tm-band-flow" style={{ animationDuration: `${speed(band.state)}s`, strokeWidth: Math.min(2.5, Math.max(1, band.width * 0.14)) }} />}
                      {band.state === "live" && Array.from({ length: Math.min(3, Math.max(1, band.live)) }, (_, k) => (
                        <circle key={k} r={3} className="tm-drop" style={{ fill: `color-mix(in srgb, white 55%, ${band.color})` }}>
                          <animateMotion dur={`${speed(band.state)}s`} begin={`${(k * speed(band.state)) / 3}s`} repeatCount="indefinite" path={centerPath(x0, y0, x1, y1)} />
                        </circle>
                      ))}
                    </g>
                  );
                }))}

                {([["key", keys, LX], ["provider", sinks, RX]] as const).map(([side, bands, x]) => bands.map((band) => (
                  <rect key={`n-${side}-${band.id}`} x={x} y={band.y0} width={NODE_W} height={Math.max(2, band.height)} rx={Math.min(4, band.height / 2)}
                    className={cn("tm-node", `is-${band.state}`, !lit(side, band) && "is-dim")} style={{ fill: band.requests > 0 || band.live > 0 ? band.color : undefined }} />
                )))}

                <rect x={CX - ROUTER_W / 2 - 6} y={router.y0 - 6} width={ROUTER_W + 12} height={router.height + 12} rx={12} className={cn("tm-router-glow", live.inFlight > 0 && "is-on")} filter="url(#tm-soft)" />
                {ripples.length > 0 && <rect key={ripples[ripples.length - 1]} x={CX - ROUTER_W / 2} y={router.y0} width={ROUTER_W} height={router.height} rx={7} className="tm-router-pulse" />}
                <rect x={CX - ROUTER_W / 2} y={router.y0} width={ROUTER_W} height={router.height} rx={7} className="tm-router" />
              </svg>

              <div className="tm-router-label" style={{ left: `${(CX / W) * 100}%`, top: `${((router.y0 - 10) / H) * 100}%` }}>Router</div>
              <div className={cn("tm-router-chip", live.inFlight > 0 && "is-on")} style={{ left: `${(CX / W) * 100}%`, top: `${((router.y0 + router.height + 12) / H) * 100}%` }}>
                <i aria-hidden={true} />
                <strong>{whole.format(Math.round(tLive ?? 0))}</strong> in flight
                <span>· {tRequests === undefined ? "…" : compact.format(tRequests)} req</span>
              </div>

              <span className="tm-col-title" style={{ left: "2%" }}>API keys</span>
              <span className="tm-col-title tm-col-title-end" style={{ right: "2%" }}>Providers</span>
              {keys.length === 0 && <span className="tm-side-empty" style={{ left: "2%", top: "50%" }}>No key traffic in {window_}</span>}
              {keys.map((band) => labelFor("key", band))}
              {sinks.map((band) => labelFor("provider", band))}

              {tip !== null && (
                <div className={cn("tm-tip", hovered?.side === "key" ? "tm-tip-left" : "tm-tip-right")} style={hovered?.side === "key" ? { left: `${(LX / W) * 100 + 1.5}%`, top: `${(keys.find((b) => b.id === tip.id)?.labelY ?? CY) / H * 100}%` } : { right: `${100 - (RX / W) * 100 + 1.5}%`, top: `${(sinks.find((b) => b.id === tip.id)?.labelY ?? CY) / H * 100}%` }}>
                  <strong>{tip.name}</strong>
                  <dl>
                    <dt>Requests</dt><dd>{whole.format(tip.requests)}</dd>
                    <dt>Input</dt><dd>{compact.format(tip.input)}</dd>
                    <dt>Output</dt><dd>{compact.format(tip.output)}</dd>
                    <dt>Errors</dt><dd className={tip.errors > 0 && tip.errors / Math.max(1, tip.requests) > 0.2 ? "tm-bad" : undefined}>{whole.format(tip.errors)}{tip.requests > 0 ? ` · ${((tip.errors / tip.requests) * 100).toFixed(1)}%` : ""}</dd>
                    {tip.live > 0 && <><dt>Live</dt><dd className="tm-live-text">{tip.live}</dd></>}
                  </dl>
                </div>
              )}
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
              return (
                <li key={row.id} className={cn("tm-feed-row", failed && "is-failed", age < 4000 && "is-new")}>
                  <div className="tm-feed-top">
                    <span className="tm-feed-model">{row.model ?? "unknown model"}</span>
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
