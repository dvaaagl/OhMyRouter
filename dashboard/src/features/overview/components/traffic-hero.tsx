import { useQuery } from "@tanstack/react-query";
import { useId, useMemo, useRef, useState, type PointerEvent } from "react";
import { Card } from "../../../components/ui/card";
import { apiGet } from "../../../lib/api";
import { formatDuration } from "../../../lib/format";

interface Bucket {
  readonly t: string;
  readonly requests: number;
}

interface TrafficTotals {
  readonly requests: number;
  readonly errors: number;
  readonly avgDurationMs: number;
  readonly p95DurationMs: number;
}

const WIDTH = 1000;
const HEIGHT = 240;
const TOP = 16;

/** Telemetry buckets are UTC, with or without a zone suffix. */
function bucketTime(value: string): Date {
  const iso = /[zZ]|[+-]\d\d:?\d\d$/.test(value) ? value : `${value.replace(" ", "T")}Z`;
  return new Date(iso);
}

/** A monotone cubic through the points: round where traffic is round, never past a real value. */
function smoothPath(points: ReadonlyArray<readonly [number, number]>): string {
  const first = points[0];
  if (!first) return "";
  const slopes = points.slice(1).map(([x, y], index) => {
    const [px, py] = points[index] ?? first;
    return (y - py) / (x - px || 1);
  });
  const tangents = points.map((_, index) => {
    const before = slopes[index - 1] ?? slopes[index] ?? 0;
    const after = slopes[index] ?? before;
    return before * after <= 0 ? 0 : (2 * before * after) / (before + after);
  });
  return points.slice(1).reduce((path, [x, y], index) => {
    const [px, py] = points[index] ?? first;
    const third = (x - px) / 3;
    return `${path}C${px + third},${py + (tangents[index] ?? 0) * third} ${x - third},${y - (tangents[index + 1] ?? 0) * third} ${x},${y}`;
  }, `M${first[0]},${first[1]}`);
}

/** The last 24 hours of traffic. Moving across the curve reads out each point in the headline number. */
export function TrafficHero({ totals }: { totals: TrafficTotals }) {
  const gradientId = useId();
  const plotRef = useRef<HTMLDivElement>(null);
  const [hovered, setHovered] = useState<number | null>(null);
  const chart = useQuery({
    queryKey: ["overview", "traffic", "24h"],
    queryFn: () => apiGet<{ buckets: Bucket[] }>("/usage/chart?period=24h"),
    refetchInterval: 30_000,
    placeholderData: (previous) => previous,
  });
  const buckets = useMemo(() => (Array.isArray(chart.data?.buckets) ? chart.data.buckets : []), [chart.data]);
  const points = useMemo(() => {
    const peak = Math.max(1, ...buckets.map((bucket) => bucket.requests));
    return buckets.map((bucket, index): readonly [number, number] => [
      buckets.length > 1 ? (index / (buckets.length - 1)) * WIDTH : 0,
      TOP + (1 - bucket.requests / peak) * (HEIGHT - TOP - 6),
    ]);
  }, [buckets]);
  const line = smoothPath(points);
  const active = hovered === null ? undefined : buckets[hovered];
  const point = hovered === null ? undefined : points[hovered];
  const errorRate = totals.requests > 0 ? (totals.errors / totals.requests) * 100 : 0;

  const track = (event: PointerEvent<HTMLDivElement>): void => {
    const box = plotRef.current?.getBoundingClientRect();
    if (!box || buckets.length < 2) return;
    const share = (event.clientX - box.left) / box.width;
    setHovered(Math.max(0, Math.min(buckets.length - 1, Math.round(share * (buckets.length - 1)))));
  };

  return (
    <Card className="overview-hero flex flex-col !p-0" role="group" aria-label="Requests in the last 24 hours">
      <div className="flex flex-wrap items-start justify-between gap-x-8 gap-y-5 p-6 pb-2">
        <div>
          <h2 className="text-[13px] text-[var(--text-2)]">
            {active ? `Requests around ${bucketTime(active.t).toLocaleTimeString("en-GB", { hour: "2-digit", minute: "2-digit" })}` : "Requests, last 24 hours"}
          </h2>
          <div className="figure-xl mt-3">{(active?.requests ?? totals.requests).toLocaleString("en")}</div>
        </div>
        <dl className="stat-line">
          <div><dt>p95 latency</dt><dd>{formatDuration(totals.p95DurationMs)}</dd></div>
          <div><dt>Average</dt><dd>{formatDuration(totals.avgDurationMs)}</dd></div>
          <div><dt>Tail gap</dt><dd>{formatDuration(Math.max(0, totals.p95DurationMs - totals.avgDurationMs))}</dd></div>
          <div><dt>Errors</dt><dd>{totals.errors.toLocaleString("en")} <span className="text-[var(--text-2)]">({errorRate.toFixed(1)}%)</span></dd></div>
        </dl>
      </div>
      <div ref={plotRef} className="traffic-plot mt-auto" onPointerMove={track} onPointerDown={track} onPointerLeave={() => setHovered(null)}>
        {points.length > 1 ? (
          <svg viewBox={`0 0 ${WIDTH} ${HEIGHT}`} preserveAspectRatio="none" className="traffic-reveal" aria-hidden="true">
            <defs>
              <linearGradient id={gradientId} x1="0" y1="0" x2="0" y2="1">
                <stop offset="0" stopColor="var(--accent)" stopOpacity="0.3" />
                <stop offset="1" stopColor="var(--accent)" stopOpacity="0" />
              </linearGradient>
            </defs>
            <path d={`${line}L${WIDTH},${HEIGHT}L0,${HEIGHT}Z`} fill={`url(#${gradientId})`} />
            <path d={line} className="traffic-line" />
          </svg>
        ) : (
          <p className="absolute inset-x-6 bottom-6 text-[13px] text-[var(--text-2)]">{chart.isLoading ? "Loading traffic…" : chart.isError ? "Traffic could not be loaded. It retries every 30 seconds." : "Traffic appears here once requests come in."}</p>
        )}
        <div
          className="traffic-cursor"
          style={point ? { opacity: 1, transform: `translateX(${(point[0] / WIDTH) * (plotRef.current?.clientWidth ?? 0)}px)`, ["--dot" as string]: `${(point[1] / HEIGHT) * 100}%` } : undefined}
          aria-hidden="true"
        />
      </div>
    </Card>
  );
}
