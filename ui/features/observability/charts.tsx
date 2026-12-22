// SVG charts for the Observability dashboard.
//
// Deliberately hand-rolled + minimal — Matrix has no chart library
// dep and these are simple enough (bar / stacked-bar / spark) that a
// full chart lib would be overkill. Each chart uses the design
// system's status colors so they read consistently in light and
// dark themes.
//
// All charts are pure — they take data in, render SVG out. No
// tooltips (yet) — we lean on the surrounding table for detail.

import type { Severity, AvailabilityState, MetricSeries } from "../../lib/api/observability";
import type { RgSummary, HourBucket, BarItem } from "./rg-agg";

// Shared palette — reads the CSS variables defined in ui/index.css
// so light/dark theme swaps carry through without extra work.
const SEVERITY_COLOR: Record<Severity, string> = {
  Sev0: "var(--color-status-fail)",
  Sev1: "var(--color-status-fail)",
  Sev2: "var(--color-status-warning)",
  Sev3: "var(--color-status-info)",
  Sev4: "var(--color-muted-foreground)",
};

const AVAILABILITY_COLOR: Record<AvailabilityState, string> = {
  Available: "var(--color-status-pass)",
  Degraded: "var(--color-status-warning)",
  Unavailable: "var(--color-status-fail)",
  Unknown: "var(--color-muted-foreground)",
};

// ── Alerts-by-severity — horizontal bars ────────────────────────

export function AlertsSeverityChart({
  counts,
}: {
  counts: Partial<Record<Severity, number>>;
}) {
  const rows: Severity[] = ["Sev0", "Sev1", "Sev2", "Sev3", "Sev4"];
  const max = Math.max(1, ...rows.map((s) => counts[s] ?? 0));
  return (
    <div className="flex flex-col gap-1.5">
      {rows.map((s) => {
        const n = counts[s] ?? 0;
        const pct = (n / max) * 100;
        return (
          <div key={s} className="flex items-center gap-2 text-[11px]">
            <span className="w-9 shrink-0 text-muted-foreground uppercase tracking-wider text-[9.5px]">{s}</span>
            <div className="flex-1 h-3 rounded-sm bg-secondary/40 overflow-hidden relative">
              <div
                className="h-full rounded-sm"
                style={{ width: `${pct}%`, background: SEVERITY_COLOR[s] }}
              />
            </div>
            <span className="tabular-nums font-semibold w-6 text-right">{n}</span>
          </div>
        );
      })}
    </div>
  );
}

// ── Health-mix per RG — stacked horizontal bars ─────────────────

export function HealthByRgChart({ rgs, limit = 8 }: { rgs: RgSummary[]; limit?: number }) {
  const top = rgs.slice(0, limit);
  if (top.length === 0) {
    return <div className="text-xs text-muted-foreground italic">No resource groups yet.</div>;
  }
  return (
    <div className="flex flex-col gap-1.5">
      {top.map((rg) => {
        const total = rg.resource_count || 1;
        const states: AvailabilityState[] = ["Available", "Degraded", "Unavailable", "Unknown"];
        return (
          <div key={rg.name} className="flex items-center gap-2 text-[11px]">
            <span className="w-24 shrink-0 truncate font-mono text-[10.5px]" title={rg.name}>{rg.name}</span>
            <div className="flex-1 h-3 rounded-sm bg-secondary/40 overflow-hidden flex">
              {states.map((s) => {
                const n = rg.health_counts[s] ?? 0;
                const pct = (n / total) * 100;
                if (pct === 0) return null;
                return (
                  <div
                    key={s}
                    style={{ width: `${pct}%`, background: AVAILABILITY_COLOR[s] }}
                    title={`${s}: ${n}`}
                  />
                );
              })}
            </div>
            <span className="tabular-nums text-muted-foreground w-8 text-right">{total}</span>
          </div>
        );
      })}
    </div>
  );
}

// ── Alerts per hour — 24-bucket bar chart ───────────────────────

export function AlertsPerHourChart({ buckets }: { buckets: HourBucket[] }) {
  const max = Math.max(1, ...buckets.map((b) => b.count));
  const barW = 100 / buckets.length;
  return (
    <div className="w-full">
      <svg viewBox={`0 0 100 30`} preserveAspectRatio="none" className="w-full h-16">
        {buckets.map((b, i) => {
          const h = (b.count / max) * 28;
          const y = 30 - h;
          const x = i * barW;
          // Colour by dominant severity in the bucket.
          const dominant: Severity = (["Sev0", "Sev1", "Sev2", "Sev3", "Sev4"] as Severity[])
            .find((s) => (b.by_severity[s] ?? 0) > 0) ?? "Sev4";
          return (
            <rect
              key={i}
              x={x + 0.3}
              y={y}
              width={Math.max(0.4, barW - 0.6)}
              height={h}
              fill={b.count > 0 ? SEVERITY_COLOR[dominant] : "var(--color-border)"}
              opacity={b.count > 0 ? 0.85 : 0.35}
            >
              <title>{b.hour} · {b.count} alert{b.count === 1 ? "" : "s"}</title>
            </rect>
          );
        })}
      </svg>
      <div className="flex justify-between text-[9.5px] text-muted-foreground mt-1 font-mono">
        <span>{buckets[0]?.hour}</span>
        <span>-12h</span>
        <span>-6h</span>
        <span>now</span>
      </div>
    </div>
  );
}

// ── Metric spark-line — one per resource in the metrics grid ────

export function MetricSpark({
  series, height = 24, tone, showValue = true,
}: {
  series: MetricSeries;
  height?: number;
  tone?: string;
  /** When false, renders the sparkline stretched to full width with no
   *  latest-value text next to it. Used when the caller already printed
   *  the value elsewhere (e.g. MetricHeadline in the metrics grid). */
  showValue?: boolean;
}) {
  const pts = series.points ?? [];
  if (pts.length < 2) {
    return <div className="text-[10px] text-muted-foreground italic">no data</div>;
  }
  const values = pts.map((p) => p.value);
  const min = Math.min(...values);
  const max = Math.max(...values, min + 1);
  const w = 100;
  const h = height;
  const path = pts
    .map((p, i) => {
      const x = (i / (pts.length - 1)) * w;
      const y = h - ((p.value - min) / (max - min)) * (h - 2) - 1;
      return `${i === 0 ? "M" : "L"} ${x.toFixed(2)} ${y.toFixed(2)}`;
    })
    .join(" ");
  const last = values[values.length - 1] ?? 0;
  const strokeColor = tone ?? "var(--color-status-info)";
  return (
    <div className="flex items-center gap-2">
      <svg
        viewBox={`0 0 ${w} ${h}`}
        preserveAspectRatio="none"
        className={showValue ? "w-24 shrink-0" : "flex-1"}
        style={{ height }}
      >
        <path d={path} fill="none" stroke={strokeColor} strokeWidth={1.2} strokeLinecap="round" strokeLinejoin="round" />
      </svg>
      {showValue && (
        <span className="text-[11px] tabular-nums font-mono">
          {_fmtValue(last, series.unit)}
        </span>
      )}
    </div>
  );
}

function _fmtValue(v: number, unit: string): string {
  const u = (unit || "").toLowerCase();
  if (u === "percent") return `${v.toFixed(1)}%`;
  if (u === "bytes") return `${(v / 1024 / 1024).toFixed(1)} MB`;
  if (u === "bytespersecond") return `${(v / 1024 / 1024).toFixed(1)} MB/s`;
  if (u === "count") return v >= 1000 ? `${(v / 1000).toFixed(1)}k` : `${Math.round(v)}`;
  if (u === "milliseconds") return `${Math.round(v)} ms`;
  return v >= 1000 ? `${(v / 1000).toFixed(1)}k` : v.toFixed(1);
}

/** Latest datapoint value + formatted string, or null when the series
 *  is empty. Kept as a named export so the card + drawer share one
 *  source of "what's the current reading for this metric?". */
export function latestValue(series: MetricSeries): { raw: number; formatted: string } | null {
  const pts = series.points ?? [];
  if (pts.length === 0) return null;
  const raw = pts[pts.length - 1]?.value ?? 0;
  return { raw, formatted: _fmtValue(raw, series.unit) };
}

/** Match a metric name to a CPU-shaped signal. */
export function isCpuMetric(name: string): boolean {
  const n = name.toLowerCase();
  return n.includes("cpu") || n.includes("processor");
}

/** Match a metric name to a memory-shaped signal. */
export function isMemoryMetric(name: string): boolean {
  const n = name.toLowerCase();
  return n.includes("memory") || n.includes("mem");
}

// ── Tone helper for metric name → colour ────────────────────────

/** Pick a stroke colour for a spark-line based on metric name so
 *  CPU / memory / network don't all render as the same blue. */
export function toneForMetric(metric: string): string {
  const m = metric.toLowerCase();
  if (m.includes("cpu")) return "var(--color-status-warning)";
  if (m.includes("memory") || m.includes("mem")) return "var(--color-status-info)";
  if (m.includes("network") || m.includes("net")) return "var(--color-status-pass)";
  if (m.includes("http") || m.includes("failed")) return "var(--color-status-fail)";
  return "var(--color-status-purple)";
}

// ── Generic horizontal bar chart (used by the 4 secondary charts) ──

/** Simple horizontal bars, one row per item. `barColor` sets the fill;
 *  `labelWidth` reserves space for the row label so bars align across
 *  charts stacked in a grid (visually crucial — mismatched label
 *  widths make the whole row look uneven). `truncate` shortens long
 *  labels so the chart doesn't reflow the surrounding grid. */
export function HorizontalBarChart({
  items, barColor = "var(--color-status-purple)",
  labelWidth = 32, truncate = 40, emptyLabel = "no data yet",
}: {
  items: BarItem[];
  barColor?: string;
  labelWidth?: number;    // in characters (max-w-{labelWidth}ch)
  truncate?: number;      // chars before ellipsis
  emptyLabel?: string;
}) {
  if (items.length === 0) {
    return <div className="text-[11px] text-muted-foreground italic">{emptyLabel}</div>;
  }
  const max = Math.max(1, ...items.map((i) => i.value));
  return (
    <div className="flex flex-col gap-1">
      {items.map((i) => {
        const pct = (i.value / max) * 100;
        const label = i.label.length > truncate ? `${i.label.slice(0, truncate - 1)}…` : i.label;
        return (
          <div key={i.label} className="flex items-center gap-2 text-[11px]" title={i.meta || i.label}>
            <span
              className="shrink-0 truncate font-mono text-[10.5px] text-foreground/90"
              style={{ width: `${labelWidth}ch`, maxWidth: `${labelWidth}ch` }}
              title={i.label}
            >
              {label}
            </span>
            <div className="flex-1 h-2.5 rounded-sm bg-secondary/40 overflow-hidden">
              <div
                className="h-full rounded-sm"
                style={{ width: `${pct}%`, background: barColor }}
              />
            </div>
            <span className="tabular-nums font-semibold w-8 text-right">{i.value}</span>
          </div>
        );
      })}
    </div>
  );
}

// ── Four secondary charts (composed from HorizontalBarChart) ─────

/** Distribution of resource types across the current scope. */
export function ResourceTypeChart({ items }: { items: BarItem[] }) {
  return (
    <HorizontalBarChart
      items={items}
      barColor="var(--color-status-info)"
      labelWidth={34}
      truncate={38}
      emptyLabel="No resources in scope."
    />
  );
}

/** Rules by kind — metric / activity / scheduled_query.
 *  Coloured by kind so the operator eyeballs the mix. */
export function RulesByKindChart({ items }: { items: BarItem[] }) {
  const kindColor: Record<string, string> = {
    metric: "var(--color-status-warning)",
    activity: "var(--color-status-info)",
    scheduled_query: "var(--color-status-purple)",
  };
  if (items.length === 0) {
    return <div className="text-[11px] text-muted-foreground italic">No rules configured.</div>;
  }
  return (
    <div className="flex flex-col gap-1">
      {items.map((i) => (
        <HorizontalBarChart
          key={i.label}
          items={[i]}
          barColor={kindColor[i.label] ?? "var(--color-status-purple)"}
          labelWidth={16}
          truncate={16}
        />
      ))}
    </div>
  );
}

/** Top noisy rules. Red-orange because these are the rules causing
 *  alert fatigue — they're the ones the operator should retune. */
export function NoisyRulesChart({ items }: { items: BarItem[] }) {
  return (
    <HorizontalBarChart
      items={items}
      barColor="var(--color-status-warning)"
      labelWidth={26}
      truncate={30}
      emptyLabel="No rule has fired ≥1 time in the last 24h."
    />
  );
}

/** Top callers driving failed operations. Red because these are the
 *  failure sources — usually a runaway CI job or over-broad SP. */
export function FailingCallersChart({ items }: { items: BarItem[] }) {
  return (
    <HorizontalBarChart
      items={items}
      barColor="var(--color-status-fail)"
      labelWidth={26}
      truncate={30}
      emptyLabel="No failed operations from human callers in scope."
    />
  );
}

