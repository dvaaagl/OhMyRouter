import { useQuery } from "@tanstack/react-query";
import { Activity, Map as MapIcon, List, RefreshCw } from "lucide-react";
import { useEffect, useMemo, useState } from "react";

import { Card } from "../../components/ui/card";
import { Tabs } from "../../components/ui/tabs";
import { Input } from "../../components/ui/input";
import { useInFlightSnapshot } from "../../hooks/use-inflight-stream";
import { apiGet } from "../../lib/api";
import { cn } from "../../lib/cn";
import "./traffic-map.css";

interface BreakdownRow { readonly name: string; readonly requests: number; readonly input: number; readonly output: number; readonly cached: number; readonly total: number; readonly errors: number }
interface Summary { readonly requests: number; readonly errors: number; readonly inputTokens: number; readonly outputTokens: number; readonly cachedTokens: number; readonly totalTokens: number }
interface RequestRow { readonly id: string; readonly provider: string | null; readonly model: string | null; readonly status: number | null; readonly errorKind: string | null; readonly createdAt: string; readonly inputTokens: number | null; readonly outputTokens: number | null; readonly apiKeyId: string | null; readonly apiKeyPrefix: string | null }
interface ProviderInfo { readonly id: string; readonly name?: string; readonly displayName?: string; readonly source?: string; readonly configured?: boolean; readonly connections?: number }
export interface KeyOwner { readonly label: string }

const WINDOWS = [{ id: "1h", label: "1h" }, { id: "24h", label: "24h" }, { id: "7d", label: "7d" }, { id: "30d", label: "30d" }];
const DIMENSIONS = [{ id: "model", label: "Model" }, { id: "provider", label: "Provider" }, { id: "key", label: "API Key" }];
const MAX_NODES = 14;
const RECENT_MS = 60_000;
const compact = new Intl.NumberFormat("en", { notation: "compact", maximumFractionDigits: 1 });
const whole = new Intl.NumberFormat("en");

type NodeState = "live" | "recent" | "error" | "idle";
interface MapNode { readonly id: string; readonly name: string; readonly requests: number; readonly share: number; readonly live: number; readonly state: NodeState; readonly x: number; readonly y: number }

/** Telemetry stores SQLite-style UTC timestamps without a zone; read them as UTC. */
function parseTime(value: string): number {
  const iso = /[zZ]|[+-]\d\d:?\d\d$/.test(value) ? value : `${value.replace(" ", "T")}Z`;
  return Date.parse(iso);
}

function ago(ms: number): string {
  const seconds = Math.max(0, Math.round(ms / 1000));
  if (seconds < 60) return `${seconds}s ago`;
  if (seconds < 3600) return `${Math.floor(seconds / 60)}m ago`;
  if (seconds < 86_400) return `${Math.floor(seconds / 3600)}h ago`;
  return `${Math.floor(seconds / 86_400)}d ago`;
}

function initials(name: string): string {
  const words = name.replace(/[^\p{L}\p{N} ]/gu, " ").trim().split(/\s+/).filter(Boolean);
  if (words.length === 0) return "?";
  return (words.length === 1 ? words[0]!.slice(0, 2) : `${words[0]![0]}${words[1]![0]}`).toUpperCase();
}

/** Curved edge from the hub to a node, bowed slightly clockwise so neighbours do not overlap. */
function edgePath(x: number, y: number): string {
  const cx = 500;
  const cy = 300;
  const mx = (cx + x) / 2;
  const my = (cy + y) / 2;
  const dx = x - cx;
  const dy = y - cy;
  return `M ${cx} ${cy} Q ${mx - dy * 0.12} ${my + dx * 0.12} ${x} ${y}`;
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
  const [narrow, setNarrow] = useState(() => typeof window !== "undefined" && window.matchMedia("(max-width: 720px)").matches);
  useEffect(() => {
    const media = window.matchMedia("(max-width: 720px)");
    const update = () => setNarrow(media.matches);
    media.addEventListener("change", update);
    return () => media.removeEventListener("change", update);
  }, []);
  return narrow;
}

/**
 * Live traffic analytics: provider topology with flowing edges, recent requests, and a
 * model / provider / key breakdown. All data comes from existing console endpoints.
 */
export function TrafficMap({ owners }: { readonly owners: ReadonlyMap<string, KeyOwner> }) {
  const [window_, setWindow] = useState("24h");
  const [dimension, setDimension] = useState("model");
  const [filter, setFilter] = useState("");
  const narrow = useNarrow();
  const [view, setView] = useState<"map" | "list" | null>(null);
  const shownView = view ?? (narrow ? "list" : "map");
  const now = useNow(1000);
  const live = useInFlightSnapshot();

  const summary = useQuery({ queryKey: ["traffic", "summary", window_], queryFn: () => apiGet<{ totals: Summary }>(`/usage/summary?period=${window_}`), refetchInterval: 15_000 });
  const byProvider = useQuery({ queryKey: ["traffic", "provider", window_], queryFn: () => apiGet<{ rows: BreakdownRow[] }>(`/usage/by-provider?period=${window_}`), refetchInterval: 15_000 });
  const breakdown = useQuery({
    queryKey: ["traffic", dimension, window_],
    queryFn: () => apiGet<{ rows: BreakdownRow[] }>(`/usage/by-${dimension === "key" ? "key" : dimension}?period=${window_}`),
    refetchInterval: 30_000,
  });
  const recent = useQuery({ queryKey: ["traffic", "recent"], queryFn: () => apiGet<{ items: RequestRow[] }>("/usage/requests?limit=40&period=24h"), refetchInterval: 3_000 });
  const providers = useQuery({ queryKey: ["traffic", "providers"], queryFn: () => apiGet<{ items: ProviderInfo[] }>("/providers"), staleTime: 300_000 });

  const nameOf = useMemo(() => {
    const names = new Map<string, string>();
    for (const provider of providers.data?.items ?? []) names.set(provider.id, provider.displayName ?? provider.name ?? provider.id);
    return (id: string | null): string => (id === null ? "unknown" : names.get(id) ?? id);
  }, [providers.data]);

  const recentRows = recent.data?.items ?? [];
  const nodes = useMemo((): MapNode[] => {
    const rows = byProvider.data?.rows ?? [];
    const totalRequests = rows.reduce((sum, row) => sum + row.requests, 0);
    const liveBy = new Map(live.byProvider.map((entry) => [entry.providerId, entry.active]));
    const recentBy = new Set(recentRows.filter((row) => row.provider !== null && now - parseTime(row.createdAt) < RECENT_MS).map((row) => row.provider as string));
    const ids: string[] = rows.filter((row) => row.requests > 0).sort((a, b) => b.requests - a.requests).map((row) => row.name);
    for (const id of liveBy.keys()) if (!ids.includes(id)) ids.push(id);
    // Configured providers without traffic still appear, so the map shows the whole routing surface.
    for (const provider of providers.data?.items ?? []) {
      if (ids.length >= MAX_NODES) break;
      const configured = provider.source === "custom" || provider.configured === true || (provider.connections ?? 0) > 0;
      if (configured && !ids.includes(provider.id)) ids.push(provider.id);
    }
    const shown = ids.slice(0, MAX_NODES);
    return shown.map((id, index) => {
      const row = rows.find((entry) => entry.name === id);
      const requests = row?.requests ?? 0;
      const errorRate = row !== undefined && row.requests >= 5 ? row.errors / row.requests : 0;
      const active = liveBy.get(id) ?? 0;
      const state: NodeState = active > 0 ? "live" : errorRate > 0.2 ? "error" : recentBy.has(id) || requests > 0 ? "recent" : "idle";
      // Busiest provider sits at the top; the rest follow clockwise.
      const angle = -Math.PI / 2 + (index / Math.max(shown.length, 1)) * Math.PI * 2;
      return {
        id,
        name: nameOf(id),
        requests,
        share: totalRequests > 0 ? requests / totalRequests : 0,
        live: active,
        state,
        x: 500 + Math.cos(angle) * 400,
        y: 300 + Math.sin(angle) * 235,
      };
    });
  }, [byProvider.data, live.byProvider, recentRows, providers.data, nameOf, now]);

  const totals = summary.data?.totals;
  const errorRate = totals !== undefined && totals.requests > 0 ? (totals.errors / totals.requests) * 100 : 0;
  const withTraffic = nodes.filter((node) => node.requests > 0 || node.live > 0).length;
  const refresh = () => {
    void summary.refetch();
    void byProvider.refetch();
    void breakdown.refetch();
    void recent.refetch();
  };

  const table = useMemo(() => {
    const rows = breakdown.data?.rows ?? [];
    const total = rows.reduce((sum, row) => sum + row.requests, 0);
    const label = (name: string): string => (dimension === "provider" ? nameOf(name) : dimension === "key" ? owners.get(name)?.label ?? name : name);
    const needle = filter.trim().toLowerCase();
    return rows
      .map((row) => ({ ...row, label: label(row.name), share: total > 0 ? row.requests / total : 0 }))
      .filter((row) => needle === "" || row.label.toLowerCase().includes(needle) || row.name.toLowerCase().includes(needle))
      .sort((a, b) => b.requests - a.requests)
      .slice(0, 50);
  }, [breakdown.data, dimension, filter, nameOf, owners]);

  return (
    <div className="space-y-4">
      <div className="tm-stats">
        {[
          { label: "Requests", value: totals === undefined ? "…" : whole.format(totals.requests) },
          { label: "Tokens", value: totals === undefined ? "…" : compact.format(totals.totalTokens), sub: totals === undefined ? "" : `${compact.format(totals.inputTokens)} in · ${compact.format(totals.outputTokens)} out` },
          { label: "Cached", value: totals === undefined ? "…" : compact.format(totals.cachedTokens), sub: totals !== undefined && totals.inputTokens > 0 ? `${((totals.cachedTokens / totals.inputTokens) * 100).toFixed(1)}% of input` : "" },
          { label: "Error rate", value: totals === undefined ? "…" : `${errorRate.toFixed(1)}%`, sub: totals === undefined ? "" : `${whole.format(totals.errors)} failed`, tone: errorRate > 10 ? "bad" : undefined },
          { label: "Live now", value: whole.format(live.inFlight), sub: live.connectionStatus === "connected" ? "streaming" : live.connectionStatus, tone: live.inFlight > 0 ? "live" : undefined },
        ].map((stat) => (
          <Card key={stat.label} className="tm-stat">
            <span className="tm-stat-label">{stat.label}</span>
            <span className={cn("tm-stat-value", stat.tone === "bad" && "tm-bad", stat.tone === "live" && "tm-live-text")}>{stat.value}</span>
            {stat.sub ? <span className="tm-stat-sub">{stat.sub}</span> : null}
          </Card>
        ))}
      </div>

      <div className="tm-grid">
        <Card className="tm-map-card">
          <div className="tm-head">
            <div className="flex min-w-0 items-start gap-2.5">
              <span className="tm-head-icon"><Activity size={15} aria-hidden={true} /></span>
              <div className="min-w-0">
                <div className="truncate text-sm font-bold">Provider topology</div>
                <div className="mt-0.5 truncate text-[11.5px] text-[var(--text-2)]">
                  {nodes.length} providers · {withTraffic} with traffic · {totals === undefined ? "…" : whole.format(totals.requests)} requests in {window_}
                </div>
              </div>
            </div>
            <div className="tm-tools">
              <div className="tm-seg" role="group" aria-label="View">
                <button type="button" aria-pressed={shownView === "map"} onClick={() => setView("map")}><MapIcon size={13} aria-hidden={true} />Map</button>
                <button type="button" aria-pressed={shownView === "list"} onClick={() => setView("list")}><List size={13} aria-hidden={true} />List</button>
              </div>
              <Tabs tabs={WINDOWS} value={window_} onChange={setWindow} ariaLabel="Time window" />
              <span className={cn("tm-live-pill", live.inFlight > 0 && "is-on")}><i />{live.inFlight} live</span>
              <button type="button" className="tm-icon-btn" aria-label="Refresh" onClick={refresh}><RefreshCw size={14} aria-hidden={true} /></button>
            </div>
          </div>

          {shownView === "map" ? (
            <div className="tm-stage">
              <svg className="tm-svg" viewBox="0 0 1000 600" preserveAspectRatio="none" aria-hidden={true}>
                <defs>
                  <radialGradient id="tm-hub-glow">
                    <stop offset="0%" stopColor="var(--accent)" stopOpacity="0.35" />
                    <stop offset="100%" stopColor="var(--accent)" stopOpacity="0" />
                  </radialGradient>
                </defs>
                <ellipse cx="500" cy="300" rx="400" ry="235" className="tm-orbit" />
                <ellipse cx="500" cy="300" rx="250" ry="148" className="tm-orbit tm-orbit-inner" />
                <circle cx="500" cy="300" r="120" fill="url(#tm-hub-glow)" />
                {nodes.map((node) => {
                  const d = edgePath(node.x, node.y);
                  const width = 1 + Math.min(3, node.share * 6);
                  const particles = node.state === "live" ? Math.min(3, Math.max(1, node.live)) : node.state === "recent" && node.requests > 0 ? 1 : 0;
                  const speed = node.state === "live" ? 1.5 : 2.8;
                  return (
                    <g key={node.id} className={cn("tm-edge", `is-${node.state}`)}>
                      <path d={d} className="tm-edge-base" style={{ strokeWidth: width }} />
                      {node.state !== "idle" && <path d={d} className="tm-edge-flow" style={{ strokeWidth: width, animationDuration: `${speed}s` }} />}
                      {Array.from({ length: particles }, (_, i) => (
                        <g key={i} className="tm-particles">
                          {/* Request travelling out to the provider… */}
                          <circle r={2.6} className="tm-particle">
                            <animateMotion dur={`${speed}s`} begin={`${(i * speed) / particles}s`} repeatCount="indefinite" path={d} />
                          </circle>
                          {/* …and the response being pulled back to the hub. */}
                          <circle r={2} className="tm-particle tm-particle-back">
                            <animateMotion dur={`${speed * 1.2}s`} begin={`${(i * speed) / particles + speed / 2}s`} repeatCount="indefinite" path={d} keyPoints="1;0" keyTimes="0;1" calcMode="linear" />
                          </circle>
                        </g>
                      ))}
                    </g>
                  );
                })}
              </svg>

              <div className={cn("tm-hub", live.inFlight > 0 && "is-on")} style={{ left: "50%", top: "50%" }}>
                <span className="tm-hub-ring" aria-hidden={true} />
                <strong>OMOP</strong>
                <span>{totals === undefined ? "…" : compact.format(totals.requests)} req</span>
              </div>

              {nodes.map((node) => (
                <div key={node.id} className={cn("tm-node", `is-${node.state}`)} style={{ left: `${node.x / 10}%`, top: `${node.y / 6}%` }} title={`${node.name} · ${whole.format(node.requests)} requests`}>
                  <span className="tm-node-badge">{initials(node.name)}</span>
                  <span className="min-w-0">
                    <span className="tm-node-name">{node.name}</span>
                    <span className="tm-node-meta">
                      {node.state === "live" ? <b className="tm-live-text">{node.live} live{node.requests > 0 ? " · " : ""}</b> : null}
                      {node.requests > 0 ? `${compact.format(node.requests)}${node.live > 0 ? "" : " req"} · ${(node.share * 100).toFixed(node.share < 0.1 ? 1 : 0)}%` : node.live > 0 ? "" : "No traffic yet"}
                    </span>
                    <span className="tm-node-bar"><i style={{ width: `${Math.max(node.requests > 0 ? 3 : 0, node.share * 100)}%` }} /></span>
                  </span>
                  {node.state !== "idle" && <span className="tm-node-dot" aria-hidden={true} />}
                </div>
              ))}

              <div className="tm-legend">
                <span><i className="is-live" />Live</span>
                <span><i className="is-recent" />Recent</span>
                <span><i className="is-error" />Errors &gt; 20%</span>
                <span><i className="is-idle" />Idle</span>
              </div>
            </div>
          ) : (
            <ul className="tm-list">
              {nodes.length === 0 && <li className="tm-empty">No provider traffic in this window.</li>}
              {nodes.map((node) => (
                <li key={node.id} className={cn("tm-list-row", `is-${node.state}`)}>
                  <span className="tm-node-badge">{initials(node.name)}</span>
                  <span className="min-w-0 flex-1">
                    <span className="flex items-center justify-between gap-2">
                      <span className="tm-node-name">{node.name}</span>
                      <span className="shrink-0 text-xs tabular-nums text-[var(--text-2)]">
                        {node.live > 0 ? <b className="tm-live-text">{node.live} live · </b> : null}
                        {node.requests > 0 ? `${compact.format(node.requests)} req · ${(node.share * 100).toFixed(1)}%` : "No traffic yet"}
                      </span>
                    </span>
                    <span className="tm-node-bar mt-1.5"><i style={{ width: `${Math.max(node.requests > 0 ? 2 : 0, node.share * 100)}%` }} /></span>
                  </span>
                </li>
              ))}
            </ul>
          )}
        </Card>

        <Card className="tm-feed-card">
          <div className="tm-head">
            <div className="min-w-0">
              <div className="truncate text-sm font-bold">Recent requests</div>
              <div className="mt-0.5 truncate text-[11.5px] text-[var(--text-2)]">Newest first · updates every 3 s</div>
            </div>
            <span className="tm-count">{recentRows.length}</span>
          </div>
          <ol className="tm-feed">
            {recentRows.length === 0 && <li className="tm-empty">{recent.isLoading ? "Loading…" : "No requests in the last 24 hours."}</li>}
            {recentRows.map((row) => {
              const failed = (row.status !== null && row.status >= 400) || row.errorKind !== null;
              const owner = row.apiKeyId !== null ? owners.get(row.apiKeyId)?.label : undefined;
              return (
                <li key={row.id} className={cn("tm-feed-row", failed && "is-failed", now - parseTime(row.createdAt) < 4000 && "is-new")}>
                  <span className="tm-feed-dot" aria-hidden={true} />
                  <span className="min-w-0 flex-1">
                    <span className="tm-feed-model">{row.model ?? "unknown model"}</span>
                    <span className="tm-feed-sub">{nameOf(row.provider)}{owner !== undefined ? ` · ${owner}` : row.apiKeyPrefix !== null ? ` · ${row.apiKeyPrefix}…` : ""}{failed ? ` · ${row.errorKind ?? row.status}` : ""}</span>
                  </span>
                  <span className="shrink-0 text-right">
                    <span className="tm-feed-tokens"><span className="tm-in">{whole.format(row.inputTokens ?? 0)}↑</span> {whole.format(row.outputTokens ?? 0)}↓</span>
                    <span className="tm-feed-sub">{ago(now - parseTime(row.createdAt))}</span>
                  </span>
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
                  <td><span className="tm-share"><span className="tm-node-bar"><i style={{ width: `${Math.max(2, row.share * 100)}%` }} /></span><span className="tabular-nums">{(row.share * 100).toFixed(1)}%</span></span></td>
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
