import { Info } from "lucide-react";
import type { CSSProperties, ReactNode } from "react";
import { Card } from "../../../components/ui/card";
import { Switch } from "../../../components/ui/switch";
import { formatMemoryMb, formatUptime } from "../../../lib/format";

export interface SystemHealth {
  memoryUsedMb: number;
  memoryTotalMb: number;
  cpuPercent: number;
  heapUsedMb: number;
  heapTotalMb: number;
  externalMb: number;
  arrayBuffersMb: number;
  coreCount: number;
  cpuModel: string;
  pid: number;
  uptimeSeconds: number;
  bunVersion: string;
  wireguardClientMemoryMb: number | null;
}

export interface ProxyCounts {
  total: number;
  active: number;
  socks5: number;
  http: number;
  wireguard: number;
  flightCapacity: number;
}

interface Segment {
  label: string;
  value: number;
  color: string;
}

/** One hue in steps, so a meter reads as parts of a whole. */
const TONES = [
  "var(--accent)",
  "color-mix(in srgb, var(--accent) 48%, var(--text-1))",
  "color-mix(in srgb, var(--text-1) 78%, transparent)",
  "color-mix(in srgb, var(--text-1) 40%, transparent)",
] as const;

const finite = (value: number | null | undefined): number => (typeof value === "number" && Number.isFinite(value) ? value : 0);

/** A row of ticks filled segment by segment; `max` is the full length of the meter. */
function Ticks({ label, segments, max }: { label: string; segments: readonly Segment[]; max: number }) {
  const share = (value: number): number => (max > 0 ? Math.min(100, Math.max(0, (value / max) * 100)) : 0);
  const filled = segments.reduce((sum, segment) => sum + segment.value, 0);
  return (
    <div className="ticks mt-6" role="progressbar" aria-label={label} aria-valuemin={0} aria-valuemax={100} aria-valuenow={Math.round(share(filled))}>
      {segments.map((segment) => (
        <span key={segment.label} title={segment.label} style={{ width: `${share(segment.value)}%`, "--fill": segment.color } as CSSProperties} />
      ))}
    </div>
  );
}

function Stat({ label, color, children }: { label: string; color?: string; children: ReactNode }) {
  return (
    <div className="min-w-0">
      <dt>
        {color && <span className="h-3 w-[3px] rounded-full" style={{ background: color }} aria-hidden="true" />}
        {label}
      </dt>
      <dd className="truncate">{children}</dd>
    </div>
  );
}

function Figure({ value, unit }: { value: string; unit: string }) {
  return (
    <div className="mt-3 flex items-baseline gap-2">
      <span className="figure-lg">{value}</span>
      <span className="text-[13px] text-[var(--text-2)]">{unit}</span>
    </div>
  );
}

/** Router memory, split by who holds it. */
export function MemoryTile({ health, lowStress, onLowStress }: { health: SystemHealth | undefined; lowStress: boolean; onLowStress: (next: boolean) => void }) {
  const heap = finite(health?.heapUsedMb);
  const external = finite(health?.externalMb);
  const buffers = finite(health?.arrayBuffersMb);
  const measured = finite(health?.memoryUsedMb);
  const native = Math.max(0, measured - finite(health?.heapTotalMb) - external - buffers);
  const runtime = lowStress ? Math.min(20, native) : native;
  const total = lowStress ? heap + runtime + external + buffers : measured;
  const segments: Segment[] = [
    { label: "JS heap", value: heap, color: TONES[0] },
    { label: "External", value: external, color: TONES[1] },
    { label: "Array buffers", value: buffers, color: TONES[2] },
    { label: "Bun runtime", value: runtime, color: TONES[3] },
  ];
  return (
    <Card role="group" aria-label="Memory" className="overview-memory !p-6">
      <div className="flex items-center justify-between gap-3">
        <h2 className="text-[13px] text-[var(--text-2)]">Router memory</h2>
        <div className="flex items-center gap-2.5">
          <span className="group relative inline-flex cursor-help items-center gap-1.5 text-[13px] text-[var(--text-2)]" tabIndex={0} aria-label="Low stress info">
            Low stress
            <Info size={13} aria-hidden="true" />
            <span className="glass-2 pointer-events-none absolute right-0 top-full z-10 mt-2 hidden w-56 rounded-xl p-2.5 text-xs leading-snug text-[var(--text-1)] group-hover:block group-focus-visible:block">Caps Bun engine at 20 MB — JS heap is your app, other metrics stay real.</span>
          </span>
          <Switch checked={lowStress} onChange={onLowStress} label="Low stress mode" />
        </div>
      </div>
      <Figure value={health ? formatMemoryMb(total) : "—"} unit={health ? `of ${formatMemoryMb(health.memoryTotalMb)} on this host` : "RSS"} />
      <Ticks label="Memory by owner" segments={segments} max={Math.max(total, segments.reduce((sum, segment) => sum + segment.value, 0))} />
      <dl className="stat-line mt-5">
        {segments.map((segment) => <Stat key={segment.label} label={segment.label} color={segment.color}>{health ? formatMemoryMb(segment.value) : "—"}</Stat>)}
        {health?.wireguardClientMemoryMb != null && <Stat label="WireGuard client">{formatMemoryMb(health.wireguardClientMemoryMb)}</Stat>}
      </dl>
    </Card>
  );
}

/** Outbound proxies, split by protocol. */
export function ProxyTile({ proxies }: { proxies: ProxyCounts }) {
  const segments: Segment[] = [
    { label: "HTTP/S", value: proxies.http, color: TONES[0] },
    { label: "Socks5", value: proxies.socks5, color: TONES[1] },
    { label: "WireGuard", value: proxies.wireguard, color: TONES[2] },
  ];
  return (
    <Card role="group" aria-label="Proxy pool" className="overview-proxy !p-6">
      <h2 className="flex min-h-6 items-center text-[13px] text-[var(--text-2)]">Proxy pool</h2>
      <Figure value={proxies.active.toLocaleString("en")} unit={`of ${proxies.total.toLocaleString("en")} active`} />
      <Ticks label="Proxies by protocol" segments={segments} max={Math.max(proxies.total, segments.reduce((sum, segment) => sum + segment.value, 0))} />
      <dl className="stat-line mt-5">
        {segments.map((segment) => <Stat key={segment.label} label={segment.label} color={segment.color}>{segment.value.toLocaleString("en")}</Stat>)}
        <Stat label="Max in flight">{proxies.flightCapacity.toLocaleString("en")}</Stat>
      </dl>
    </Card>
  );
}

/** Uptime, processor load and the runtime underneath. */
export function HostTile({ health }: { health: SystemHealth | undefined }) {
  const cpu = Math.min(100, Math.max(0, finite(health?.cpuPercent)));
  return (
    <Card role="group" aria-label="Uptime" className="overview-side !p-6">
      <h2 className="text-[13px] text-[var(--text-2)]">Uptime</h2>
      <Figure value={health ? formatUptime(health.uptimeSeconds) : "—"} unit={health ? `Bun ${health.bunVersion}, PID ${health.pid}` : ""} />
      <Ticks label="CPU usage" segments={[{ label: "CPU usage", value: cpu, color: cpu >= 85 ? "var(--status-danger)" : TONES[0] }]} max={100} />
      <div className="mt-4 flex items-baseline justify-between gap-3 text-[13px]">
        <span className="shrink-0"><span className="font-medium">{health ? `${cpu.toFixed(1)}%` : "—"}</span> <span className="text-[var(--text-2)]">CPU, {health?.coreCount ?? "—"} cores</span></span>
        <span className="min-w-0 truncate text-[var(--text-2)]" title={health?.cpuModel}>{health?.cpuModel}</span>
      </div>
    </Card>
  );
}
