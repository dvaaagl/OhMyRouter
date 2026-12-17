import { useQuery } from "@tanstack/react-query";
import { List, RefreshCw, Waves } from "lucide-react";
import { useEffect, useMemo, useState } from "react";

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

/** How a key is labelled in the flow and the feed. */
export interface KeyOwner { readonly label: string }

const WINDOWS = [{ id: "1h", label: "1h" }, { id: "24h", label: "24h" }, { id: "7d", label: "7d" }, { id: "30d", label: "30d" }];
const DIMENSIONS = [{ id: "model", label: "Model" }, { id: "provider", label: "Provider" }, { id: "key", label: "API Key" }];
const RECENT_MS = 60_000;
const SIDE_MAX = 6;
const compact = new Intl.NumberFormat("en", { notation: "compact", maximumFractionDigits: 1 });
const whole = new Intl.NumberFormat("en");

/* Flow geometry, in SVG user units. The stage keeps the same aspect ratio, so HTML labels
   placed in percent line up with the bands. */
const W = 1000;
const H = 420;
const CX = 500;
const CY = 210;
const R = 88;
const LX = 230;
const RX = 770;
const BAND_BUDGET = 128;
/** Bands end inside the orb, where its chord is taller than the full stack, so no edge shows. */
const TUCK = R * 0.25;

type FlowState = "live" | "active" | "error" | "idle";
interface FlowItem { readonly id: string; readonly name: string; readonly requests: number; readonly share: number; readonly live: number; readonly state: FlowState }
interface Band extends FlowItem { readonly y: number; readonly width: number; readonly orbY: number }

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

/** Lays items out down one side and stacks their bands where they meet the orb. */
function layout(items: readonly FlowItem[]): Band[] {
  const widths = items.map((item) => (item.requests > 0 || item.live > 0 ? Math.max(3, item.share * BAND_BUDGET) : 0));
  const stack = widths.reduce((sum, width) => sum + width, 0);
  let cursor = CY - stack / 2;
  const pad = 46;
  const step = (H - pad * 2) / Math.max(items.length, 1);
  return items.map((item, index) => {
    const width = widths[index] ?? 0;
    const orbY = cursor + width / 2;
    cursor += width;
    return { ...item, y: pad + step * (index + 0.5), width, orbY };
  });
}

/** A filled band between two x positions, with cubic ease so it reads as liquid, not wire. */
function bandPath(x0: number, y0: number, x1: number, y1: number, width: number): string {
  const half = width / 2;
  const mx = (x0 + x1) / 2;
  return `M ${x0} ${y0 - half} C ${mx} ${y0 - half} ${mx} ${y1 - half} ${x1} ${y1 - half} L ${x1} ${y1 + half} C ${mx} ${y1 + half} ${mx} ${y0 + half} ${x0} ${y0 + half} Z`;
}

function centerPath(x0: number, y0: number, x1: number, y1: number): string {
  const mx = (x0 + x1) / 2;
  return `M ${x0} ${y0} C ${mx} ${y0} ${mx} ${y1} ${x1} ${y1}`;
}

/** A periodic wave across the orb; translating it by one wavelength loops seamlessly. */
function wavePath(amplitude: number, wavelength: number, phase: number): string {
  const start = -R * 2;
  const end = R * 2 + wavelength;
  let d = `M ${start} ${R + 40} L ${start} 0`;
  for (let x = start; x <= end; x += 8) d += ` L ${x} ${(Math.sin(((x + phase) / wavelength) * Math.PI * 2) * amplitude).toFixed(2)}`;
  return `${d} L ${end} ${R + 40} Z`;
}

const WAVE_FRONT = wavePath(6, 120, 0);
const WAVE_BACK = wavePath(8, 150, 60);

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
    return { id, name: nameOf(id), requests, share: total > 0 ? requests / total : 0, live: active, state };
  };
  const items = head.map(item);
  if (ids.length > head.length) {
    const rest = ids.slice(head.length).map(item);
    const requests = rest.reduce((sum, entry) => sum + entry.requests, 0);
    const active = rest.reduce((sum, entry) => sum + entry.live, 0);
    items.push({ id: "__rest", name: `${rest.length} more`, requests, share: total > 0 ? requests / total : 0, live: active, state: active > 0 ? "live" : requests > 0 ? "active" : "idle" });
  }
  return items;
}

/**
 * Live traffic analytics for the Key Usage page: keys flow into the router orb and out to
 * providers as bands sized by share, with a live request feed and a breakdown table.
 * All data comes from existing console endpoints and the in-flight stream.
 */
export function TrafficMap({ owners }: { readonly owners: ReadonlyMap<string, KeyOwner> }) {
  const [window_, setWindow] = useState("24h");
  const [dimension, setDimension] = useState("model");
  const [filter, setFilter] = useState("");
  const narrow = useNarrow();
  const [view, setView] = useState<"flow" | "list" | null>(null);
  const shownView = view ?? (narrow ? "list" : "flow");
  const now = useNow(1000);
  const live = useInFlightSnapshot();

  const summary = useQuery({ queryKey: ["traffic", "summary", window_], queryFn: () => apiGet<{ totals: Summary }>(`/usage/summary?period=${window_}`), refetchInterval: 15_000 });
  const byProvider = useQuery({ queryKey: ["traffic", "provider", window_], queryFn: () => apiGet<{ rows: BreakdownRow[] }>(`/usage/by-provider?period=${window_}`), refetchInterval: 15_000 });
  const byKey = useQuery({ queryKey: ["traffic", "key", window_], queryFn: () => apiGet<{ rows: BreakdownRow[] }>(`/usage/by-key?period=${window_}`), refetchInterval: 15_000 });
  const breakdown = useQuery({ queryKey: ["traffic", "table", dimension, window_], queryFn: () => apiGet<{ rows: BreakdownRow[] }>(`/usage/by-${dimension}?period=${window_}`), refetchInterval: 30_000 });
  const recent = useQuery({ queryKey: ["traffic", "recent"], queryFn: () => apiGet<{ items: RequestRow[] }>("/usage/requests?limit=40&period=24h"), refetchInterval: 3_000 });
  const providers = useQuery({ queryKey: ["traffic", "providers"], queryFn: () => apiGet<{ items: ProviderInfo[] }>("/providers"), staleTime: 300_000 });

  const providerName = useMemo(() => {
    const names = new Map<string, string>();
    for (const provider of providers.data?.items ?? []) names.set(provider.id, provider.displayName ?? provider.name ?? provider.id);
    return (id: string | null): string => (id === null ? "unknown" : names.get(id) ?? id);
  }, [providers.data]);
  const keyName = (id: string): string => owners.get(id)?.label ?? id;

  const recentRows = recent.data?.items ?? [];
  const { keys, sinks } = useMemo(() => {
    const fresh = recentRows.filter((row) => now - parseTime(row.createdAt) < RECENT_MS);
    const liveProviders = new Map(live.byProvider.map((entry) => [entry.providerId, entry.active]));
    const recentProviders = new Set(fresh.flatMap((row) => (row.provider === null ? [] : [row.provider])));
    const recentKeys = new Set(fresh.flatMap((row) => (row.apiKeyId === null ? [] : [row.apiKeyId])));
    // A key counts as live while one of its requests landed in the last few seconds.
    const liveKeys = new Map<string, number>();
    for (const row of recentRows) if (row.apiKeyId !== null && now - parseTime(row.createdAt) < 6_000) liveKeys.set(row.apiKeyId, (liveKeys.get(row.apiKeyId) ?? 0) + 1);
    const configured = (providers.data?.items ?? []).filter((p) => p.source === "custom" || p.configured === true || (p.connections ?? 0) > 0).map((p) => p.id);
    return {
      keys: layout(toItems(byKey.data?.rows ?? [], liveKeys, recentKeys, keyName, [])),
      sinks: layout(toItems(byProvider.data?.rows ?? [], liveProviders, recentProviders, providerName, configured)),
    };
    // keyName reads owners; listing owners keeps the memo honest.
  }, [recentRows, now, live.byProvider, providers.data, byKey.data, byProvider.data, providerName, owners]);

  const totals = summary.data?.totals;
  const errorRate = totals !== undefined && totals.requests > 0 ? (totals.errors / totals.requests) * 100 : 0;
  const level = live.inFlight > 0 ? Math.min(0.86, 0.34 + live.inFlight * 0.05) : 0.2;
  const surfaceY = R - 2 * R * level;
  const refresh = () => {
    void summary.refetch();
    void byProvider.refetch();
    void byKey.refetch();
    void breakdown.refetch();
    void recent.refetch();
  };

  const maxInput = Math.max(1, ...recentRows.map((row) => row.inputTokens ?? 0));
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

  return (
    <div className="space-y-4">
      <Card className="tm-strip">
        {[
          { label: "Requests", value: totals === undefined ? "…" : whole.format(totals.requests), sub: `in ${window_}` },
          { label: "Tokens", value: totals === undefined ? "…" : compact.format(totals.totalTokens), sub: totals === undefined ? "" : `${compact.format(totals.inputTokens)} in · ${compact.format(totals.outputTokens)} out` },
          { label: "Cache hit", value: totals !== undefined && totals.inputTokens > 0 ? `${((totals.cachedTokens / totals.inputTokens) * 100).toFixed(1)}%` : "—", sub: totals === undefined ? "" : `${compact.format(totals.cachedTokens)} cached` },
          { label: "Errors", value: totals === undefined ? "…" : `${errorRate.toFixed(1)}%`, sub: totals === undefined ? "" : `${whole.format(totals.errors)} failed`, tone: errorRate > 10 ? "bad" : undefined },
          { label: "In flight", value: whole.format(live.inFlight), sub: live.connectionStatus === "connected" ? "live stream" : live.connectionStatus, tone: live.inFlight > 0 ? "live" : undefined },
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
              <div className="mt-0.5 truncate text-[11.5px] text-[var(--text-2)]">Keys pour into the router, the router feeds providers. Band width is share of requests.</div>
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
            <div className="tm-stage">
              <svg className="tm-svg" viewBox={`0 0 ${W} ${H}`} aria-hidden={true}>
                <defs>
                  <linearGradient id="tm-in" gradientUnits="userSpaceOnUse" x1={LX} y1="0" x2={CX} y2="0">
                    <stop offset="0%" stopColor="var(--text-1)" stopOpacity="0.10" />
                    <stop offset="100%" stopColor="var(--accent)" stopOpacity="0.55" />
                  </linearGradient>
                  <linearGradient id="tm-out" gradientUnits="userSpaceOnUse" x1={CX} y1="0" x2={RX} y2="0">
                    <stop offset="0%" stopColor="var(--accent)" stopOpacity="0.55" />
                    <stop offset="100%" stopColor="var(--accent-2, var(--accent))" stopOpacity="0.18" />
                  </linearGradient>
                  <radialGradient id="tm-orb-glow">
                    <stop offset="55%" stopColor="var(--accent)" stopOpacity="0.28" />
                    <stop offset="100%" stopColor="var(--accent)" stopOpacity="0" />
                  </radialGradient>
                  <radialGradient id="tm-orb-body" cx="38%" cy="30%" r="80%">
                    <stop offset="0%" stopColor="var(--text-1)" stopOpacity="0.10" />
                    <stop offset="100%" stopColor="var(--text-1)" stopOpacity="0.02" />
                  </radialGradient>
                  <clipPath id="tm-orb-clip"><circle cx="0" cy="0" r={R - 2} /></clipPath>
                </defs>

                {keys.map((band) => band.width > 0 && (
                  <g key={`k-${band.id}`} className={cn("tm-band", `is-${band.state}`)}>
                    <path d={bandPath(LX, band.y, CX - TUCK, band.orbY, band.width)} fill="url(#tm-in)" className="tm-band-fill" />
                    {band.state !== "idle" && <path d={centerPath(LX, band.y, CX - TUCK, band.orbY)} className="tm-band-flow" style={{ animationDuration: `${speed(band.state)}s`, strokeWidth: Math.min(3, Math.max(1.2, band.width * 0.18)) }} />}
                    {band.state === "live" && (
                      <circle r={3} className="tm-drop">
                        <animateMotion dur={`${speed(band.state)}s`} repeatCount="indefinite" path={centerPath(LX, band.y, CX - TUCK, band.orbY)} />
                      </circle>
                    )}
                  </g>
                ))}
                {sinks.map((band) => (
                  <g key={`p-${band.id}`} className={cn("tm-band", `is-${band.state}`)}>
                    {band.width > 0 ? (
                      <>
                        <path d={bandPath(CX + TUCK, band.orbY, RX, band.y, band.width)} fill="url(#tm-out)" className="tm-band-fill" />
                        <path d={centerPath(CX + TUCK, band.orbY, RX, band.y)} className="tm-band-flow" style={{ animationDuration: `${speed(band.state)}s`, strokeWidth: Math.min(3, Math.max(1.2, band.width * 0.18)) }} />
                        {band.state === "live" && Array.from({ length: Math.min(3, band.live) }, (_, i) => (
                          <g key={i}>
                            <circle r={3} className="tm-drop">
                              <animateMotion dur={`${speed(band.state)}s`} begin={`${(i * speed(band.state)) / 3}s`} repeatCount="indefinite" path={centerPath(CX + TUCK, band.orbY, RX, band.y)} />
                            </circle>
                            <circle r={2.2} className="tm-drop tm-drop-back">
                              <animateMotion dur={`${speed(band.state) * 1.3}s`} begin={`${(i * speed(band.state)) / 3 + 0.5}s`} repeatCount="indefinite" path={centerPath(CX + TUCK, band.orbY, RX, band.y)} keyPoints="1;0" keyTimes="0;1" calcMode="linear" />
                            </circle>
                          </g>
                        ))}
                      </>
                    ) : (
                      <path d={centerPath(CX + R, CY, RX, band.y)} className="tm-band-idle" />
                    )}
                  </g>
                ))}

                <circle cx={CX} cy={CY} r={R * 1.75} fill="url(#tm-orb-glow)" className={cn("tm-orb-glow", live.inFlight > 0 && "is-on")} />
                <g transform={`translate(${CX} ${CY})`}>
                  <circle r={R} className="tm-orb-shell" />
                  <circle r={R - 2} fill="url(#tm-orb-body)" />
                  <g clipPath="url(#tm-orb-clip)">
                    <g className="tm-liquid" style={{ transform: `translateY(${surfaceY}px)` }}>
                      <path d={WAVE_BACK} className="tm-wave tm-wave-back" />
                      <path d={WAVE_FRONT} className="tm-wave tm-wave-front" />
                    </g>
                  </g>
                  <ellipse cx={-R * 0.32} cy={-R * 0.52} rx={R * 0.42} ry={R * 0.17} transform="rotate(-24)" className="tm-orb-spec" />
                  <circle r={R} className="tm-orb-rim" />
                </g>
              </svg>

              <div className="tm-orb-label" style={{ left: `${(CX / W) * 100}%`, top: `${(CY / H) * 100}%` }}>
                <strong>{whole.format(live.inFlight)}</strong>
                <span>in flight</span>
                <em>{totals === undefined ? "…" : compact.format(totals.requests)} req</em>
              </div>

              <span className="tm-col-title" style={{ left: "2%" }}>API keys</span>
              <span className="tm-col-title tm-col-title-end" style={{ right: "2%" }}>Providers</span>
              {keys.length === 0 && <span className="tm-side-empty" style={{ left: "2%", top: "50%" }}>No key traffic in {window_}</span>}
              {keys.map((band) => (
                <div key={`kl-${band.id}`} className={cn("tm-label tm-label-left", `is-${band.state}`)} style={{ right: `${100 - (LX / W) * 100 + 1.2}%`, top: `${(band.y / H) * 100}%` }}>
                  <span className="tm-label-name">{band.name}</span>
                  <span className="tm-label-meta">
                    {band.live > 0 && <b className="tm-live-text">● </b>}
                    {band.requests > 0 ? `${compact.format(band.requests)} · ${(band.share * 100).toFixed(band.share < 0.1 ? 1 : 0)}%` : "idle"}
                  </span>
                </div>
              ))}
              {sinks.map((band) => (
                <div key={`pl-${band.id}`} className={cn("tm-label tm-label-right", `is-${band.state}`)} style={{ left: `${(RX / W) * 100 + 1.2}%`, top: `${(band.y / H) * 100}%` }}>
                  <span className="tm-label-name">{band.name}</span>
                  <span className="tm-label-meta">
                    {band.live > 0 && <b className="tm-live-text">{band.live} live · </b>}
                    {band.requests > 0 ? `${compact.format(band.requests)} · ${(band.share * 100).toFixed(band.share < 0.1 ? 1 : 0)}%` : band.live > 0 ? "" : "no traffic"}
                  </span>
                </div>
              ))}
            </div>
          ) : (
            <div className="tm-lists">
              {([["Providers", sinks], ["API keys", keys]] as const).map(([title, bands]) => (
                <section key={title}>
                  <h3 className="tm-list-title">{title}</h3>
                  <ul className="tm-list">
                    {bands.length === 0 && <li className="tm-empty">No traffic in {window_}.</li>}
                    {bands.map((band) => (
                      <li key={band.id} className={cn("tm-list-row", `is-${band.state}`)}>
                        <span className="flex items-baseline justify-between gap-2">
                          <span className="tm-label-name">{band.name}</span>
                          <span className="shrink-0 text-xs tabular-nums text-[var(--text-2)]">
                            {band.live > 0 && <b className="tm-live-text">{band.live} live · </b>}
                            {band.requests > 0 ? `${compact.format(band.requests)} · ${(band.share * 100).toFixed(1)}%` : band.live > 0 ? "" : "no traffic"}
                          </span>
                        </span>
                        <span className={cn("tm-meter", band.state === "live" && "is-live")}><i style={{ width: `${Math.max(band.requests > 0 ? 2 : 0, band.share * 100)}%` }} /></span>
                      </li>
                    ))}
                  </ul>
                </section>
              ))}
            </div>
          )}
        </Card>

        <Card className="tm-feed-card">
          <div className="tm-head">
            <div className="min-w-0">
              <div className="text-sm font-bold">Live requests</div>
              <div className="mt-0.5 truncate text-[11.5px] text-[var(--text-2)]">Newest first · refreshes every 3 s</div>
            </div>
            <span className={cn("tm-pulse", live.inFlight > 0 && "is-on")} aria-label={`${live.inFlight} in flight`}><i />{live.inFlight}</span>
          </div>
          <ol className="tm-feed">
            {recentRows.length === 0 && <li className="tm-empty">{recent.isLoading ? "Loading…" : "No requests in the last 24 hours."}</li>}
            {recentRows.map((row) => {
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
