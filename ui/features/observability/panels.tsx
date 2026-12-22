// Observability panel components. Each panel is self-contained —
// takes report + callbacks in, renders one Card. Kept out of the
// main Observability.tsx orchestrator so state + data flow stays
// easy to read in one file.

import { useEffect, useMemo, useState } from "react";
import { Link } from "react-router-dom";
import {
  Activity, AlertTriangle, ArrowRight, ArrowUp, ArrowDown, Boxes, ChevronRight,
  CheckCircle2, HelpCircle, Loader2, Radio, RefreshCw, Sparkles, Plug, PlugZap,
  TrendingDown, Users, XCircle, Zap, Filter, LineChart, BarChart3,
  Check, X as XIcon, ListChecks,
} from "lucide-react";
import { Card, CardContent } from "../../components/ui/card";
import { Badge } from "../../components/ui/badge";
import { Button } from "../../components/ui/button";
import {
  applyInsight, getMetrics, analyzeResource,
  type HealthReport, type AlertsReport, type RulesReport, type ActivityReport,
  type InsightsReport, type ObservabilityInsight, type InsightKind, type InsightSeverity,
  type AvailabilityState, type Severity, type ActiveAlert, type ResourceHealth,
  type MetricSeries, type ApplyMode, type HealthSource, type MetricsResponse,
} from "../../lib/api/observability";
import type { ConnectionInfo } from "../cloud-assessment/cloud-assessment-types";
import type { RgSummary } from "./rg-agg";
import {
  AlertsSeverityChart, HealthByRgChart, AlertsPerHourChart,
  MetricSpark, toneForMetric,
  ResourceTypeChart, RulesByKindChart, NoisyRulesChart, FailingCallersChart,
  latestValue, isCpuMetric, isMemoryMetric,
} from "./charts";
import {
  alertsPerHour,
  resourceTypeDistribution, rulesByKind, topNoisyRules, topFailingCallers,
} from "./rg-agg";

// ── Local primitives (skeleton + empty-state) ───────────────────
//
// These stay local to the observability module until a second module
// needs the same shape. Two of them because "loading" and "empty" are
// visually different states — a shimmer says "wait", an icon+copy
// says "nothing to render". Both are one-line calls.

function Skeleton({ className = "" }: { className?: string }) {
  return (
    <div className={`animate-pulse rounded-sm bg-secondary/50 ${className}`} />
  );
}

function EmptyState({
  icon: Icon = Sparkles, title, body,
}: {
  icon?: typeof Sparkles;
  title: string;
  body?: string;
}) {
  return (
    <div className="flex flex-col items-center gap-1.5 py-6 text-center">
      <Icon className="h-5 w-5 text-muted-foreground/60" />
      <div className="text-[12.5px] font-medium text-foreground/80">{title}</div>
      {body && <div className="text-[11px] text-muted-foreground max-w-sm">{body}</div>}
    </div>
  );
}

// Confidence chip for how a resource's availability_state was derived.
// One place — reused from the drilldown modal + wherever cards want it.
const HEALTH_SOURCE_META: Record<HealthSource, { label: string; tone: string; hover: string }> = {
  resource_health: {
    label: "Azure",
    tone: "text-status-pass border-status-pass/40 bg-status-pass/5",
    hover: "Azure Resource Health reported this state directly. Authoritative — trust it.",
  },
  power_state: {
    label: "powerState",
    tone: "text-status-pass border-status-pass/40 bg-status-pass/5",
    hover: "Real runtime signal — Azure reports the VM powerState. This is genuine 'it's on right now'.",
  },
  provisioning: {
    label: "provisioned",
    tone: "text-status-warning border-status-warning/40 bg-status-warning/5",
    hover: "Weak signal — ARM says provisioningState=Succeeded but that only means the deployment landed. The resource CAN be corrupted / mis-configured despite this. Drill in to verify with metrics.",
  },
  none: {
    label: "no signal",
    tone: "text-muted-foreground border-border bg-secondary/30",
    hover: "No signal at all — neither Resource Health nor ARM provisioning state. Treat state as a placeholder.",
  },
};

function HealthSourceChip({ source }: { source?: HealthSource }) {
  const meta = HEALTH_SOURCE_META[source ?? "none"];
  return (
    <span
      title={meta.hover}
      className={`inline-flex items-center rounded-full border px-1.5 py-0 text-[9px] uppercase tracking-wider font-medium cursor-help ${meta.tone}`}
    >
      via {meta.label}
    </span>
  );
}

// ── Subscription bar (top strip) ─────────────────────────────────

export function SubscriptionBar({
  connections, activeConnId, onChange, onRefresh, loading, lastScanned,
  archOnly, onArchOnlyChange, archWorkload,
}: {
  connections: ConnectionInfo[];
  activeConnId: string | null;
  onChange: (id: string) => void;
  onRefresh: () => void;
  loading: boolean;
  lastScanned: string | null;
  /** When true, filter downstream panels to only RGs whose name
   *  matches the current architecture's workload prefix. Rendered
   *  only when `archWorkload` is set — no point showing an empty
   *  toggle on the sample-architecture path. */
  archOnly?: boolean;
  onArchOnlyChange?: (v: boolean) => void;
  archWorkload?: string;
}) {
  const has = connections.length > 0;
  return (
    <Card>
      <CardContent className="p-3 flex items-center gap-3 flex-wrap">
        <div className="flex items-center gap-2 shrink-0">
          {has ? <PlugZap className="h-4 w-4 text-status-pass" /> : <Plug className="h-4 w-4 text-status-warning" />}
          <div className="text-[10px] uppercase tracking-wider text-muted-foreground">
            Subscription
          </div>
        </div>
        {has ? (
          <div className="flex items-center gap-1 flex-wrap">
            {connections.map((c) => (
              <button
                key={c.id}
                type="button"
                onClick={() => onChange(c.id)}
                className={`px-2.5 py-1 rounded-md text-[11px] font-medium border transition-colors ${
                  activeConnId === c.id
                    ? "bg-status-purple/15 text-status-purple border-status-purple/40"
                    : "text-muted-foreground border-border hover:text-foreground hover:border-border-strong"
                }`}
                title={c.subscription_id ?? c.label}
              >
                {c.label || (c.subscription_id ?? "").slice(0, 8) || "connection"}
                {c.subscription_id && (
                  <span className="ml-1.5 font-mono text-[9.5px] opacity-70">
                    {c.subscription_id.slice(0, 8)}…
                  </span>
                )}
              </button>
            ))}
          </div>
        ) : (
          <div className="text-[11.5px] text-muted-foreground">
            No cloud connections yet.
          </div>
        )}
        {archWorkload && onArchOnlyChange && (
          <label className="ml-auto inline-flex items-center gap-1.5 text-[11px] cursor-pointer select-none">
            <input
              type="checkbox"
              checked={!!archOnly}
              onChange={(e) => onArchOnlyChange(e.target.checked)}
              className="h-3.5 w-3.5 accent-status-purple cursor-pointer"
            />
            <span className={archOnly ? "text-status-purple font-medium" : "text-muted-foreground"}>
              Only my architecture's RGs
            </span>
            <span className="font-mono text-[10px] text-muted-foreground/70" title="Matching prefix">
              ({archWorkload})
            </span>
          </label>
        )}
        <Link
          to="/cloud-assessment"
          className={`text-[11px] text-status-purple hover:underline inline-flex items-center gap-0.5 ${archWorkload ? "" : "ml-auto"}`}
        >
          Manage connections <ArrowRight className="h-3 w-3" />
        </Link>
        <div className="text-[10.5px] text-muted-foreground font-mono">
          {lastScanned ? `Scanned ${_relTime(lastScanned)}` : "Not scanned yet"}
        </div>
        <Button size="sm" variant="outline" onClick={onRefresh} disabled={loading} className="h-7 px-2">
          {loading ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <RefreshCw className="h-3.5 w-3.5" />}
          Refresh
        </Button>
      </CardContent>
    </Card>
  );
}

function _relTime(iso: string): string {
  try {
    const then = new Date(iso).getTime();
    const min = Math.round((Date.now() - then) / 60_000);
    if (min < 1) return "just now";
    if (min < 60) return `${min}m ago`;
    const hr = Math.round(min / 60);
    if (hr < 24) return `${hr}h ago`;
    return `${Math.round(hr / 24)}d ago`;
  } catch { return ""; }
}

// ── Health scorecard ─────────────────────────────────────────────

const AVAILABILITY_META: Record<AvailabilityState, { label: string; tone: string; icon: typeof CheckCircle2; hover: string }> = {
  Available:   {
    label: "Available",   tone: "text-status-pass",    icon: CheckCircle2,
    hover: "Azure Resource Health reports the resource is running normally. No customer-visible impact.",
  },
  Degraded:    {
    label: "Degraded",    tone: "text-status-warning", icon: AlertTriangle,
    hover: "Resource is running but Azure detected reduced performance or partial impairment. Investigate before customers notice.",
  },
  Unavailable: {
    label: "Unavailable", tone: "text-status-fail",    icon: XCircle,
    hover: "Resource is currently down or unreachable per Azure Resource Health. Likely already paging on-call — if not, this is where to start.",
  },
  Unknown:     {
    label: "Unknown",     tone: "text-muted-foreground", icon: HelpCircle,
    hover: "No health signal available. Either the resource type doesn't emit health data (Storage, KV, Redis often don't), the resource is stopped, or the SP's Reader scope is narrower than the sub.",
  },
};

export function HealthScorecard({
  report, loading, onTileClick,
}: {
  report: HealthReport | null;
  loading: boolean;
  /** Click a tile → drills into a modal listing the resources in
   *  that availability state. Optional — the tiles render as static
   *  when unset. */
  onTileClick?: (state: AvailabilityState) => void;
}) {
  if (loading && !report) {
    // Four ghost tiles at the exact final size so the layout doesn't
    // jump when the real data arrives.
    return (
      <Card>
        <CardContent className="p-4 flex flex-col gap-3">
          <Skeleton className="h-4 w-40" />
          <div className="grid grid-cols-2 lg:grid-cols-4 gap-3">
            {[0, 1, 2, 3].map((i) => <Skeleton key={i} className="h-16" />)}
          </div>
        </CardContent>
      </Card>
    );
  }
  if (!report) {
    return (
      <Card>
        <CardContent className="p-4">
          <EmptyState
            icon={Plug}
            title="Pick a subscription to see live health"
            body="Cloud Connect connections are listed above."
          />
        </CardContent>
      </Card>
    );
  }
  const states: AvailabilityState[] = ["Available", "Degraded", "Unavailable", "Unknown"];
  const total = states.reduce((s, k) => s + (report.counts[k] ?? 0), 0);
  return (
    <Card>
      <CardContent className="p-4 flex flex-col gap-3">
        <div className="flex items-center gap-2 flex-wrap">
          <Activity className="h-4 w-4 text-status-purple" />
          <div className="text-sm font-semibold">Resource health</div>
          {report.stub ? (
            <Badge variant="warning" className="text-[10px] uppercase" title={report.stub_reason}>
              View-time · stub
            </Badge>
          ) : (
            <Badge variant="pass" className="text-[10px] uppercase">Live</Badge>
          )}
          <span className="text-[11px] text-muted-foreground ml-2">
            {total} resource{total === 1 ? "" : "s"}
          </span>
          {report.workspace_available ? (
            <Badge variant="outline" className="ml-auto text-[10px] uppercase" title={report.workspace_id ?? ""}>
              Log Analytics: available
            </Badge>
          ) : (
            <Badge variant="outline" className="ml-auto text-[10px] uppercase">
              Log Analytics: not configured
            </Badge>
          )}
        </div>
        <div className="grid grid-cols-2 lg:grid-cols-4 gap-3">
          {states.map((s) => {
            const meta = AVAILABILITY_META[s];
            const Icon = meta.icon;
            const count = report.counts[s] ?? 0;
            const clickable = !!onTileClick && count > 0;
            return (
              <div
                key={s}
                role={clickable ? "button" : undefined}
                tabIndex={clickable ? 0 : undefined}
                onClick={clickable ? () => onTileClick?.(s) : undefined}
                onKeyDown={(e) => {
                  if (clickable && (e.key === "Enter" || e.key === " ")) {
                    e.preventDefault();
                    onTileClick?.(s);
                  }
                }}
                title={meta.hover}
                className={`rounded-md border border-border p-3 flex flex-col gap-1 transition-colors ${
                  clickable
                    ? "cursor-pointer hover:border-status-purple hover:bg-secondary/20"
                    : "cursor-help hover:border-status-purple/40"
                }`}
              >
                <div className="text-[10px] uppercase tracking-wider text-muted-foreground flex items-center gap-1.5">
                  <Icon className={`h-3.5 w-3.5 ${meta.tone}`} /> {meta.label}
                  {clickable && <ChevronRight className="h-3 w-3 ml-auto text-muted-foreground/60" />}
                </div>
                <div className={`text-2xl font-semibold tabular-nums ${meta.tone}`}>{count}</div>
              </div>
            );
          })}
        </div>
      </CardContent>
    </Card>
  );
}

// ── Two-up chart row: alerts-by-severity + alerts-per-hour ──────

export function ChartsRow({
  alerts, rgs,
}: {
  alerts: AlertsReport | null;
  rgs: RgSummary[];
}) {
  const [healthShowAll, setHealthShowAll] = useState(false);
  const buckets = alertsPerHour(alerts, 24);
  return (
    <div className="grid grid-cols-1 lg:grid-cols-2 gap-4">
      <Card>
        <CardContent className="p-4 flex flex-col gap-3">
          <div className="flex items-center gap-2">
            <AlertTriangle className="h-4 w-4 text-status-warning" />
            <div className="text-sm font-semibold">Alerts by severity</div>
            <span className="text-[10.5px] text-muted-foreground ml-auto">last 24h</span>
          </div>
          <AlertsSeverityChart counts={alerts?.counts_by_severity ?? {}} />
          <div className="border-t border-border pt-2 mt-1">
            <div className="text-[10px] uppercase tracking-wider text-muted-foreground mb-1.5">
              Fired per hour
            </div>
            <AlertsPerHourChart buckets={buckets} />
          </div>
        </CardContent>
      </Card>
      <Card>
        <CardContent className="p-4 flex flex-col gap-3">
          <div className="flex items-center gap-2">
            <LineChart className="h-4 w-4 text-status-info" />
            <div className="text-sm font-semibold">Health by resource group</div>
            {rgs.length > 8 ? (
              <button
                type="button"
                onClick={() => setHealthShowAll((v) => !v)}
                className="ml-auto text-[10.5px] text-status-purple hover:underline"
              >
                {healthShowAll ? "Show top 8" : `Show all ${rgs.length}`}
              </button>
            ) : (
              <span className="text-[10.5px] text-muted-foreground ml-auto">sorted by risk</span>
            )}
          </div>
          <HealthByRgChart rgs={rgs} limit={healthShowAll ? rgs.length : 8} />
        </CardContent>
      </Card>
    </div>
  );
}

// ── Resource-group breakdown table (multi-select) ────────────────
//
// Click any row to toggle it into/out of the selection. Selected
// rows highlight purple + show a check icon. Above the table:
// chip strip of currently-selected RGs (each removable) + Select
// all / Clear affordances. Empty selection means "no filter" — all
// downstream panels see the unfiltered reports.

// Sort-toggle column header. Renders as a clickable `<th>` with an
// arrow indicator when the column is the active sort. Same content
// alignment as the underlying `<td>` so nothing shifts on click.
function SortHeader({
  label, active, dir, onClick, align, pl = "px-3",
}: {
  label: string;
  active: boolean;
  dir: "asc" | "desc";
  onClick: () => void;
  align: "left" | "right";
  pl?: string;
}) {
  const Icon = dir === "asc" ? ArrowUp : ArrowDown;
  const justify = align === "right" ? "justify-end" : "justify-start";
  return (
    <th className={`${pl} py-2 font-medium select-none`}>
      <button
        type="button"
        onClick={onClick}
        className={`inline-flex items-center gap-1 w-full ${justify} uppercase tracking-wider text-[10px] ${
          active ? "text-status-purple" : "text-muted-foreground hover:text-foreground"
        }`}
      >
        <span>{label}</span>
        {active && <Icon className="h-3 w-3" />}
      </button>
    </th>
  );
}

// Column sort keys — mapped to a comparator so the header buttons
// don't repeat the switch logic inline. Keys chosen so ascending
// always means "least concerning first" for status-shaped columns
// (health, firing, failures) — clicking toggles to descending.
type SortKey = "name" | "resources" | "firing" | "rules" | "failures";
const COMPARATORS: Record<SortKey, (a: RgSummary, b: RgSummary) => number> = {
  name:      (a, b) => a.name.localeCompare(b.name),
  resources: (a, b) => a.resource_count - b.resource_count,
  firing:    (a, b) => a.firing_count - b.firing_count,
  rules:     (a, b) => a.rule_count - b.rule_count,
  failures:  (a, b) => a.failed_activity_24h - b.failed_activity_24h,
};

export function ResourceGroupTable({
  rgs, selected, onToggle, onSelectAll, onClear,
}: {
  rgs: RgSummary[];
  selected: readonly string[];
  onToggle: (rg: string) => void;
  onSelectAll: () => void;
  onClear: () => void;
}) {
  const [query, setQuery] = useState("");
  // Default sort: none — preserve the risk-ranked order from
  // aggregateByRg (most-broken first). Clicking a header takes over.
  const [sortKey, setSortKey] = useState<SortKey | null>(null);
  const [sortDir, setSortDir] = useState<"asc" | "desc">("desc");
  // Default page size — 10 rows visible, "Show all" reveals the rest.
  // Kept local so the toggle doesn't churn the orchestrator.
  const [showAll, setShowAll] = useState(false);
  const DEFAULT_ROWS = 10;

  const filtered = useMemo(() => {
    const q = query.trim().toLowerCase();
    const list = q ? rgs.filter((r) => r.name.toLowerCase().includes(q)) : rgs;
    if (!sortKey) return list;
    const cmp = COMPARATORS[sortKey];
    const sorted = [...list].sort(cmp);
    return sortDir === "asc" ? sorted : sorted.reverse();
  }, [rgs, query, sortKey, sortDir]);
  const visible = showAll ? filtered : filtered.slice(0, DEFAULT_ROWS);
  const hiddenCount = filtered.length - visible.length;

  const onHeaderClick = (key: SortKey) => {
    if (sortKey !== key) { setSortKey(key); setSortDir("desc"); return; }
    if (sortDir === "desc") { setSortDir("asc"); return; }
    // Third click on the same header → clear sort, restore risk order.
    setSortKey(null);
  };

  const selectedSet = new Set(selected);
  if (rgs.length === 0) {
    return (
      <Card>
        <CardContent className="p-4">
          <EmptyState
            icon={ListChecks}
            title="No resource groups discovered yet"
            body="The subscription may be empty, still scanning, or the SP lacks Reader on the RG scope."
          />
        </CardContent>
      </Card>
    );
  }
  const allSelected = selected.length > 0 && selected.length === rgs.length;
  return (
    <Card>
      <CardContent className="p-0">
        <div className="p-4 pb-2 flex items-center gap-2 flex-wrap">
          <ListChecks className="h-4 w-4 text-status-purple" />
          <div className="text-sm font-semibold">Resource groups</div>
          <Badge variant="outline" className="text-[10px] uppercase">{rgs.length} total</Badge>
          {selected.length > 0 && (
            <Badge variant="pass" className="text-[10px] uppercase">
              {selected.length} selected
            </Badge>
          )}
          {query && visible.length !== rgs.length && (
            <Badge variant="outline" className="text-[10px] uppercase">
              {visible.length} match{visible.length === 1 ? "" : "es"}
            </Badge>
          )}
          <div className="ml-auto flex items-center gap-2">
            <input
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              placeholder="Search RG name…"
              className="h-7 w-40 rounded-md border border-border bg-background px-2 text-[11.5px] placeholder:text-muted-foreground/60 focus:outline-none focus:border-status-purple/40"
            />
            <button
              type="button"
              onClick={allSelected ? onClear : onSelectAll}
              className="text-[11px] text-muted-foreground hover:text-foreground inline-flex items-center gap-1"
              title={allSelected ? "Deselect all" : "Select all"}
            >
              {allSelected ? <XIcon className="h-3 w-3" /> : <Check className="h-3 w-3" />}
              {allSelected ? "Deselect all" : "Select all"}
            </button>
            {selected.length > 0 && !allSelected && (
              <button
                type="button"
                onClick={onClear}
                className="text-[11px] text-status-purple hover:underline inline-flex items-center gap-1"
              >
                <Filter className="h-3 w-3" />
                Clear
              </button>
            )}
          </div>
        </div>
        {selected.length > 0 && (
          <div className="px-4 pb-3 flex items-center gap-1.5 flex-wrap">
            {selected.map((rg) => (
              <button
                key={rg}
                type="button"
                onClick={() => onToggle(rg)}
                className="inline-flex items-center gap-1 rounded-full border border-status-purple/40 bg-status-purple/10 px-2 py-0.5 text-[10.5px] font-mono text-status-purple hover:bg-status-purple/20"
                title={`Remove ${rg} from filter`}
              >
                {rg}
                <XIcon className="h-2.5 w-2.5" />
              </button>
            ))}
          </div>
        )}
        <div className="border-t border-border-soft">
          <table className="w-full text-xs">
            <thead>
              <tr className="bg-secondary/40 text-[10px] uppercase tracking-wider text-muted-foreground">
                <th className="w-8 px-2 py-2"></th>
                <SortHeader label="Resource group" active={sortKey === "name"} dir={sortDir}
                            onClick={() => onHeaderClick("name")} align="left" pl="px-4" />
                <SortHeader label="Resources" active={sortKey === "resources"} dir={sortDir}
                            onClick={() => onHeaderClick("resources")} align="right" />
                <th className="text-left font-medium px-3 py-2 w-40">Health mix</th>
                <SortHeader label="Firing" active={sortKey === "firing"} dir={sortDir}
                            onClick={() => onHeaderClick("firing")} align="right" />
                <SortHeader label="Rules" active={sortKey === "rules"} dir={sortDir}
                            onClick={() => onHeaderClick("rules")} align="right" />
                <SortHeader label="Failures 24h" active={sortKey === "failures"} dir={sortDir}
                            onClick={() => onHeaderClick("failures")} align="right" />
              </tr>
            </thead>
            <tbody>
              {visible.length === 0 ? (
                <tr>
                  <td colSpan={7} className="px-4 py-6 text-center">
                    <EmptyState
                      icon={Filter}
                      title={`No RG matches "${query}"`}
                      body="Clear the search box to see the full list."
                    />
                  </td>
                </tr>
              ) : (
                visible.map((rg) => (
                  <RgRow
                    key={rg.name}
                    rg={rg}
                    active={selectedSet.has(rg.name)}
                    onToggle={() => onToggle(rg.name)}
                  />
                ))
              )}
            </tbody>
          </table>
        </div>
        {(hiddenCount > 0 || showAll) && filtered.length > DEFAULT_ROWS && (
          <div className="border-t border-border-soft px-4 py-2 flex items-center justify-between text-[11px]">
            <span className="text-muted-foreground">
              Showing {visible.length} of {filtered.length}
              {query && ` (matching "${query}")`}
            </span>
            <button
              type="button"
              onClick={() => setShowAll((v) => !v)}
              className="text-status-purple hover:underline font-medium"
            >
              {showAll ? "Show top 10" : `Show all ${filtered.length}`}
            </button>
          </div>
        )}
      </CardContent>
    </Card>
  );
}

function RgRow({ rg, active, onToggle }: { rg: RgSummary; active: boolean; onToggle: () => void }) {
  return (
    <tr
      className={`border-t border-border/60 cursor-pointer transition-colors ${
        active ? "bg-status-purple/10" : "hover:bg-secondary/30"
      }`}
      onClick={onToggle}
    >
      <td className="px-2 py-2">
        <div
          className={`h-3.5 w-3.5 rounded-sm border flex items-center justify-center transition-colors ${
            active
              ? "bg-status-purple border-status-purple text-white"
              : "border-border-strong text-transparent group-hover:border-status-purple"
          }`}
        >
          {active && <Check className="h-2.5 w-2.5" />}
        </div>
      </td>
      <td className="px-4 py-2 font-mono text-[11.5px]">{rg.name}</td>
      <td className="px-3 py-2 text-right tabular-nums">{rg.resource_count}</td>
      <td className="px-3 py-2">
        <MiniHealthBar rg={rg} />
      </td>
      <td className={`px-3 py-2 text-right tabular-nums font-semibold ${rg.firing_count > 0 ? "text-status-warning" : "text-muted-foreground"}`}>
        {rg.firing_count}
      </td>
      <td className="px-3 py-2 text-right tabular-nums text-muted-foreground">{rg.rule_count}</td>
      <td className={`px-3 py-2 text-right tabular-nums ${rg.failed_activity_24h > 0 ? "text-status-fail font-semibold" : "text-muted-foreground"}`}>
        {rg.failed_activity_24h}
      </td>
    </tr>
  );
}

// ── Secondary charts row (resource-type · rules-by-kind · noisy · callers) ──

export function SecondaryChartsRow({
  health, rules, activity,
}: {
  health: HealthReport | null;
  rules: RulesReport | null;
  activity: ActivityReport | null;
}) {
  // Un-capped aggregation — the chart itself decides how many to
  // render based on the local Show-all toggle. Keeping the full list
  // in memory is cheap (bounded by resource type count, usually <30).
  const typeItemsAll = resourceTypeDistribution(health, 999);
  const kindItems = rulesByKind(rules);
  const noisyItems = topNoisyRules(rules, 6);
  const callerItems = topFailingCallers(activity, 6);
  const [typesShowAll, setTypesShowAll] = useState(false);
  const typeItems = typesShowAll ? typeItemsAll : typeItemsAll.slice(0, 8);
  return (
    <div className="grid grid-cols-1 lg:grid-cols-2 gap-4">
      <Card>
        <CardContent className="p-4 flex flex-col gap-3">
          <div className="flex items-center gap-2">
            <BarChart3 className="h-4 w-4 text-status-info" />
            <div className="text-sm font-semibold">Resource types in scope</div>
            {typeItemsAll.length > 8 ? (
              <button
                type="button"
                onClick={() => setTypesShowAll((v) => !v)}
                className="ml-auto text-[10.5px] text-status-purple hover:underline"
              >
                {typesShowAll ? "Show top 8" : `Show all ${typeItemsAll.length}`}
              </button>
            ) : (
              <span className="text-[10.5px] text-muted-foreground ml-auto">
                {typeItemsAll.length} types
              </span>
            )}
          </div>
          <ResourceTypeChart items={typeItems} />
        </CardContent>
      </Card>
      <Card>
        <CardContent className="p-4 flex flex-col gap-3">
          <div className="flex items-center gap-2">
            <Radio className="h-4 w-4 text-status-purple" />
            <div className="text-sm font-semibold">Rules by kind</div>
            <span className="text-[10.5px] text-muted-foreground ml-auto">metric · activity · KQL</span>
          </div>
          <RulesByKindChart items={kindItems} />
        </CardContent>
      </Card>
      <Card>
        <CardContent className="p-4 flex flex-col gap-3">
          <div className="flex items-center gap-2">
            <AlertTriangle className="h-4 w-4 text-status-warning" />
            <div className="text-sm font-semibold">Noisiest rules</div>
            <span className="text-[10.5px] text-muted-foreground ml-auto">fired · last 24h</span>
          </div>
          <NoisyRulesChart items={noisyItems} />
        </CardContent>
      </Card>
      <Card>
        <CardContent className="p-4 flex flex-col gap-3">
          <div className="flex items-center gap-2">
            <XCircle className="h-4 w-4 text-status-fail" />
            <div className="text-sm font-semibold">Top failing callers</div>
            <span className="text-[10.5px] text-muted-foreground ml-auto">failed ops · last 24h</span>
          </div>
          <FailingCallersChart items={callerItems} />
        </CardContent>
      </Card>
    </div>
  );
}

function MiniHealthBar({ rg }: { rg: RgSummary }) {
  const total = rg.resource_count || 1;
  const states: { key: AvailabilityState; color: string }[] = [
    { key: "Available",   color: "var(--color-status-pass)" },
    { key: "Degraded",    color: "var(--color-status-warning)" },
    { key: "Unavailable", color: "var(--color-status-fail)" },
    { key: "Unknown",     color: "var(--color-muted-foreground)" },
  ];
  return (
    <div className="h-2.5 rounded-sm bg-secondary/40 overflow-hidden flex">
      {states.map((s) => {
        const n = rg.health_counts[s.key] ?? 0;
        const pct = (n / total) * 100;
        if (pct === 0) return null;
        return <div key={s.key} style={{ width: `${pct}%`, background: s.color }} title={`${s.key}: ${n}`} />;
      })}
    </div>
  );
}

// ── Per-resource metrics grid (drilldown) ────────────────────────

export function MetricsGrid({
  resources, subscriptionId, onOpen, hiddenNoMetrics,
}: {
  resources: ResourceHealth[];
  subscriptionId: string;
  onOpen?: (r: ResourceHealth) => void;
  /** Count of resources in scope that were excluded because Azure
   *  Monitor doesn't emit metrics for their type (Public IPs, alert
   *  rules, DevOps orgs, etc.). Rendered as an inline note so the
   *  operator knows the grid isn't cutting off arbitrarily. */
  hiddenNoMetrics?: number;
}) {
  if (resources.length === 0) return null;
  return (
    <Card>
      <CardContent className="p-4 flex flex-col gap-3">
        <div className="flex items-center gap-2 flex-wrap">
          <LineChart className="h-4 w-4 text-status-info" />
          <div className="text-sm font-semibold">Live metrics</div>
          <span className="text-[10.5px] text-muted-foreground ml-2">
            top {resources.length} resource{resources.length === 1 ? "" : "s"} · last 1h
          </span>
          {typeof hiddenNoMetrics === "number" && hiddenNoMetrics > 0 && (
            <span
              className="text-[10.5px] text-muted-foreground/70"
              title="These resource types don't emit Azure Monitor data at all — public IPs, alert-rule resources, Azure DevOps orgs, etc. Hidden from the grid so you're not staring at 'No metrics available' cards."
            >
              · {hiddenNoMetrics} hidden (type emits no metrics)
            </span>
          )}
          {onOpen && (
            <span className="ml-auto text-[10.5px] text-muted-foreground/70">
              click any card to open the 24h drilldown →
            </span>
          )}
        </div>
        <div className="grid grid-cols-1 lg:grid-cols-2 gap-3">
          {resources.map((r) => (
            <ResourceMetricCard key={r.resource_id} resource={r} subscriptionId={subscriptionId} onOpen={onOpen} />
          ))}
        </div>
      </CardContent>
    </Card>
  );
}

function ResourceMetricCard({
  resource, subscriptionId, onOpen,
}: {
  resource: ResourceHealth;
  subscriptionId: string;
  onOpen?: (r: ResourceHealth) => void;
}) {
  const [series, setSeries] = useState<MetricSeries[] | null>(null);
  const [loading, setLoading] = useState(false);
  useEffect(() => {
    let alive = true;
    setLoading(true);
    getMetrics(resource.resource_id, { subscriptionId, hours: 1, interval: "PT5M" })
      .then((r) => { if (alive) { setSeries(r.series); setLoading(false); } })
      .catch(() => { if (alive) { setSeries([]); setLoading(false); } });
    return () => { alive = false; };
  }, [resource.resource_id, subscriptionId]);

  return (
    <div
      role={onOpen ? "button" : undefined}
      tabIndex={onOpen ? 0 : undefined}
      onClick={() => onOpen?.(resource)}
      onKeyDown={(e) => {
        if (onOpen && (e.key === "Enter" || e.key === " ")) {
          e.preventDefault();
          onOpen(resource);
        }
      }}
      className={`rounded-md border border-border p-3 flex flex-col gap-2 ${
        onOpen ? "cursor-pointer hover:border-status-purple/40 hover:bg-secondary/20 transition-colors" : ""
      }`}
    >
      <div className="flex items-center gap-2 min-w-0">
        <div className="min-w-0 flex-1">
          <div className="text-[13px] font-medium truncate" title={resource.resource_id}>
            {resource.resource_name}
          </div>
          <div className="text-[10.5px] text-muted-foreground font-mono truncate" title={resource.resource_type}>
            {resource.display_type || resource.resource_type}
          </div>
        </div>
        <AvailabilityChip state={resource.availability_state} />
      </div>
      {loading && !series ? (
        <div className="grid grid-cols-2 gap-2 mt-1">
          <Skeleton className="h-12" />
          <Skeleton className="h-12" />
        </div>
      ) : (series ?? []).length === 0 ? (
        <div className="text-[11px] text-muted-foreground italic">
          No metrics available (resource may be stopped, or SP lacks Reader on it).
        </div>
      ) : (
        (() => {
          // Split series into CPU / memory headline pair + "other" rest.
          // Big cards up top for the two the operator cares about most;
          // secondary metrics render as compact spark rows below.
          const cpu = (series ?? []).find((s) => isCpuMetric(s.metric));
          const mem = (series ?? []).find((s) => isMemoryMetric(s.metric));
          const rest = (series ?? []).filter((s) => s !== cpu && s !== mem);
          return (
            <div className="flex flex-col gap-2 mt-1">
              <div className="grid grid-cols-2 gap-2">
                <MetricHeadline series={cpu} label="CPU" tone="var(--color-status-warning)" />
                <MetricHeadline series={mem} label="Memory" tone="var(--color-status-info)" />
              </div>
              {rest.length > 0 && (
                <div className="flex flex-col gap-1 pt-1 border-t border-border/40">
                  {rest.slice(0, 2).map((s) => (
                    <div key={s.metric} className="flex items-center gap-2 text-[11px]">
                      <span className="w-24 text-muted-foreground truncate" title={s.metric}>{s.metric}</span>
                      <MetricSpark series={s} tone={toneForMetric(s.metric)} />
                    </div>
                  ))}
                </div>
              )}
            </div>
          );
        })()
      )}
    </div>
  );
}

/** Big-number readout for one metric — the top-of-card treatment for
 *  CPU + RAM specifically. Renders "—" when the series is missing so
 *  a resource type that doesn't emit that metric (e.g. Storage → no
 *  CPU) still renders a stable card shape instead of collapsing. */
function MetricHeadline({
  series, label, tone,
}: {
  series: MetricSeries | undefined;
  label: string;
  tone: string;
}) {
  const latest = series ? latestValue(series) : null;
  return (
    <div className="rounded-sm bg-secondary/25 px-2 py-1.5 flex flex-col gap-0.5" title={series?.metric ?? `${label} · not reported for this resource type`}>
      <div className="flex items-baseline gap-1">
        <span className="text-[9.5px] uppercase tracking-wider text-muted-foreground">{label}</span>
        <span className="ml-auto text-[13px] font-semibold tabular-nums" style={{ color: latest ? tone : "var(--color-muted-foreground)" }}>
          {latest?.formatted ?? "—"}
        </span>
      </div>
      {series && <MetricSpark series={series} tone={tone} height={16} showValue={false} />}
    </div>
  );
}

function AvailabilityChip({ state }: { state: AvailabilityState }) {
  const meta = AVAILABILITY_META[state];
  const Icon = meta.icon;
  return (
    <span className={`inline-flex items-center gap-1 text-[10px] uppercase tracking-wider ${meta.tone} shrink-0`}>
      <Icon className="h-3 w-3" />
      {meta.label}
    </span>
  );
}

// ── Active alerts (already existed, moved here) ─────────────────

const SEV_TONE: Record<Severity, string> = {
  Sev0: "text-status-fail",
  Sev1: "text-status-fail",
  Sev2: "text-status-warning",
  Sev3: "text-status-info",
  Sev4: "text-muted-foreground",
};

export function ActiveAlertsPanel({ report }: { report: AlertsReport | null }) {
  if (!report) return null;
  const total = (report.firing ?? []).length;
  return (
    <Card>
      <CardContent className="p-4 flex flex-col gap-3">
        <div className="flex items-center gap-2 flex-wrap">
          <AlertTriangle className="h-4 w-4 text-status-warning" />
          <div className="text-sm font-semibold">Active alerts</div>
          {report.stub ? (
            <Badge variant="warning" className="text-[10px] uppercase" title={report.stub_reason}>
              View-time · stub
            </Badge>
          ) : (
            <Badge variant={total > 0 ? "warning" : "pass"} className="text-[10px] uppercase">
              {total} firing
            </Badge>
          )}
        </div>
        {total === 0 ? (
          <EmptyState
            icon={CheckCircle2}
            title="Quiet — no alerts firing right now"
            body="If you expected alerts, check your alert rules below or widen the time range."
          />
        ) : (
          <ul className="divide-y divide-border/60">
            {report.firing.slice(0, 8).map((a) => <AlertRow key={a.id} a={a} />)}
          </ul>
        )}
      </CardContent>
    </Card>
  );
}

function AlertRow({ a }: { a: ActiveAlert }) {
  const rname = a.target_resource.split("/").pop() ?? a.target_resource;
  return (
    <li className="py-2 flex items-start gap-3">
      <span className={`text-[10px] font-semibold uppercase tracking-wider ${SEV_TONE[a.severity]} mt-0.5 shrink-0 w-10`}>
        {a.severity}
      </span>
      <div className="min-w-0 flex-1">
        <div className="text-sm font-medium">{a.name}</div>
        <div className="text-[11px] text-muted-foreground truncate" title={a.target_resource}>
          {rname} · {a.fired_at ? new Date(a.fired_at).toLocaleString() : ""}
        </div>
      </div>
      <Badge variant="outline" className="text-[10px] uppercase">{a.state}</Badge>
    </li>
  );
}

// ── Activity feed (already existed, moved here) ─────────────────

export function ActivityFeed({ report }: { report: ActivityReport | null }) {
  if (!report) return null;
  const events = report.events ?? [];
  if (events.length === 0) {
    return (
      <Card>
        <CardContent className="p-4">
          <EmptyState
            icon={Users}
            title="No significant activity in the selected scope"
            body="Only Warning / Error / Critical activity-log events are shown; Informational is filtered out."
          />
        </CardContent>
      </Card>
    );
  }
  return (
    <Card>
      <CardContent className="p-4 flex flex-col gap-2">
        <div className="flex items-center gap-2">
          <Users className="h-4 w-4 text-status-info" />
          <div className="text-sm font-semibold">Recent activity</div>
          <Badge variant="outline" className="text-[10px] uppercase">
            {events.length} events
          </Badge>
        </div>
        <ul className="text-[11.5px] font-mono divide-y divide-border/40">
          {events.slice(0, 10).map((e, i) => (
            <li key={i} className="py-1.5 flex items-start gap-2">
              <span className={`shrink-0 w-8 text-[9.5px] uppercase font-semibold ${e.status === "Failed" ? "text-status-fail" : e.level === "Warning" ? "text-status-warning" : "text-muted-foreground"}`}>
                {e.status === "Failed" ? "FAIL" : e.level.slice(0, 4).toUpperCase()}
              </span>
              <div className="min-w-0 flex-1">
                <div className="truncate">{e.operation}</div>
                <div className="text-muted-foreground truncate" title={e.resource_id}>
                  {e.caller || "unknown"} · {e.timestamp ? new Date(e.timestamp).toLocaleString() : ""}
                </div>
              </div>
            </li>
          ))}
        </ul>
      </CardContent>
    </Card>
  );
}

// ── Insights panel + card ───────────────────────────────────────

const KIND_META: Record<InsightKind, { label: string; tone: string; icon: typeof Sparkles }> = {
  missing_alert_coverage: { label: "Missing coverage",  tone: "text-status-warning", icon: AlertTriangle },
  degraded_resource:      { label: "Degraded resource", tone: "text-status-fail",    icon: XCircle },
  alert_fatigue:          { label: "Alert fatigue",     tone: "text-status-info",    icon: Radio },
  stale_alert_rule:       { label: "Stale rule",        tone: "text-muted-foreground", icon: TrendingDown },
  // Service-level cross-resource finding — one card names a whole
  // logical service (grouped via the `service` tag / RG fallback).
  service_correlation:    { label: "Service impact",    tone: "text-status-purple",  icon: Boxes },
};

const SEV_BORDER: Record<InsightSeverity, string> = {
  high:   "border-status-fail/40 bg-status-fail/5",
  medium: "border-status-warning/40 bg-status-warning/5",
  low:    "border-border bg-card",
};

export function ObservabilityInsightsPanel({
  report, loading, subscriptionId, projectId, architectureId,
}: {
  report: InsightsReport | null;
  loading: boolean;
  subscriptionId: string;
  projectId: string | null;
  architectureId: string | null;
}) {
  if (loading && !report) {
    return (
      <Card>
        <CardContent className="p-4 flex flex-col gap-3">
          <Skeleton className="h-4 w-56" />
          <div className="grid grid-cols-1 lg:grid-cols-2 gap-3">
            <Skeleton className="h-28" />
            <Skeleton className="h-28" />
          </div>
        </CardContent>
      </Card>
    );
  }
  if (!report || report.insights.length === 0) {
    return (
      <Card>
        <CardContent className="p-4">
          <EmptyState
            icon={Sparkles}
            title="No actionable findings in this scope"
            body={
              report?.stub_reason
                || "Every workload passed the four checks (missing coverage, degraded, alert fatigue, stale rules)."
            }
          />
        </CardContent>
      </Card>
    );
  }
  return (
    <Card>
      <CardContent className="p-4 flex flex-col gap-3">
        <div className="flex items-center gap-2 flex-wrap">
          <Sparkles className="h-4 w-4 text-status-purple" />
          <div className="text-sm font-semibold">Observability insights</div>
          <Badge variant="pass" className="text-[10px] uppercase">
            {report.insights.length} finding{report.insights.length === 1 ? "" : "s"}
          </Badge>
        </div>
        <div className="text-[11px] text-muted-foreground -mt-1 leading-relaxed">
          <strong>How this works:</strong> each card has a proposed change (Terraform diff for Matrix-managed
          resources, or Azure CLI commands for manually-created ones). Clicking <strong>Apply</strong> files
          an Approval Inbox row — the Security Agent classifies it, a human clicks Approve, then the executor
          either opens a GitOps PR or runs the commands directly. Nothing hits Azure without a human approval.
        </div>
        <div className="grid grid-cols-1 lg:grid-cols-2 gap-3">
          {report.insights.map((i) => (
            <InsightCard
              key={i.id}
              insight={i}
              subscriptionId={subscriptionId}
              projectId={projectId}
              architectureId={architectureId}
            />
          ))}
        </div>
      </CardContent>
    </Card>
  );
}

function InsightCard({
  insight, subscriptionId, projectId, architectureId,
}: {
  insight: ObservabilityInsight;
  subscriptionId: string;
  projectId: string | null;
  architectureId: string | null;
}) {
  const [expanded, setExpanded] = useState(false);
  const [applyState, setApplyState] = useState<"idle" | "sending" | "sent" | "error">("idle");
  const [approvalId, setApprovalId] = useState<string | null>(null);
  const [errorMsg, setErrorMsg] = useState<string>("");
  const meta = KIND_META[insight.kind];
  const KindIcon = meta.icon;

  // Apply-mode default: TF-managed resources → GitOps PR. Manually
  // created → direct ARM. Operator can flip either way per card.
  // `direct_command` may be empty for insight kinds that don't have
  // a direct-ARM equivalent yet (rare — cover them in a follow-up).
  const canGoDirect = !!insight.direct_command;
  const defaultMode: ApplyMode = insight.managed_by_matrix !== false ? "terraform" : "direct";
  const [mode, setMode] = useState<ApplyMode>(
    canGoDirect ? defaultMode : "terraform",
  );

  const onApply = async () => {
    setApplyState("sending"); setErrorMsg("");
    try {
      const res = await applyInsight(insight, {
        subscriptionId,
        projectId: projectId ?? undefined,
        architectureId: architectureId ?? undefined,
        mode,
      });
      setApprovalId(res.id);
      setApplyState("sent");
    } catch (e) {
      setErrorMsg(e instanceof Error ? e.message : String(e));
      setApplyState("error");
    }
  };

  return (
    <div className={`rounded-md border p-3 flex flex-col gap-2 ${SEV_BORDER[insight.severity]}`}>
      <div className="flex items-start gap-2">
        <KindIcon className={`h-3.5 w-3.5 mt-1 shrink-0 ${meta.tone}`} />
        <div className="min-w-0 flex-1">
          <div className="flex items-center gap-2 flex-wrap">
            <span className={`text-[9.5px] uppercase tracking-wider font-medium ${meta.tone}`}>
              {meta.label}
            </span>
            <Badge
              variant={insight.severity === "high" ? "fail" : insight.severity === "medium" ? "warning" : "outline"}
              className="text-[9.5px] uppercase"
            >
              {insight.severity}
            </Badge>
            {canGoDirect && (
              <Badge
                variant="outline"
                className="text-[9.5px] uppercase"
                title={
                  insight.managed_by_matrix !== false
                    ? "Resource carries a managed_by=matrix tag — Terraform PR is the default fix path."
                    : "No managed_by=matrix tag found on this resource. Direct ARM is the default fix path."
                }
              >
                {insight.managed_by_matrix !== false ? "TF-managed" : "Manual"}
              </Badge>
            )}
            {insight.source === "ai" && (
              <Badge
                variant="outline"
                className="text-[9.5px] uppercase text-status-purple border-status-purple/40 bg-status-purple/5"
                title="Authored by the LLM analyzer agent — fires only for unmapped types, degraded resources, or on-demand clicks. Static-registry findings do not carry this badge."
              >
                AI-analyzed
              </Badge>
            )}
          </div>
          <div className="text-sm font-medium mt-1 leading-snug">{insight.title}</div>
        </div>
      </div>

      <div className="text-[11.5px] text-muted-foreground leading-relaxed">
        <span className="font-medium text-foreground">Why: </span>
        {insight.why}
      </div>
      {insight.impact && (
        <div className="text-[11.5px] text-muted-foreground leading-relaxed">
          <span className="font-medium text-foreground">Impact: </span>
          {insight.impact}
        </div>
      )}
      <div className="text-[11.5px] text-muted-foreground leading-relaxed">
        <span className="font-medium text-foreground">How: </span>
        {insight.how}
      </div>

      {expanded && (
        <div className="mt-1 border-t border-border/50 pt-2 flex flex-col gap-2">
          <div>
            <div className="text-[9.5px] uppercase tracking-wider text-muted-foreground mb-1">Evidence</div>
            <ul className="text-[11px] text-muted-foreground space-y-0.5 list-disc list-inside">
              {insight.evidence.map((e, idx) => <li key={idx}>{e}</li>)}
            </ul>
          </div>
          {(mode === "terraform" ? insight.proposed_diff : insight.direct_command) && (
            <div>
              <div className="text-[9.5px] uppercase tracking-wider text-muted-foreground mb-1">
                {mode === "terraform" ? "Proposed diff (GitOps PR body)" : "Proposed commands (direct ARM)"}
              </div>
              <pre className="text-[10.5px] font-mono bg-secondary/40 rounded p-2 overflow-x-auto whitespace-pre">
                {mode === "terraform" ? insight.proposed_diff : insight.direct_command}
              </pre>
            </div>
          )}
        </div>
      )}

      <div className="flex items-center gap-2 mt-1 flex-wrap">
        <Button
          size="sm"
          variant="ghost"
          className="h-7 px-2 text-[11px]"
          onClick={() => setExpanded((v) => !v)}
        >
          {expanded ? "Hide detail" : "See why & diff"}
        </Button>
        {canGoDirect && applyState !== "sent" && (
          <div
            className="inline-flex items-center rounded-md border border-border overflow-hidden text-[10px]"
            title="Terraform: file a GitOps PR against your IaC repo. Direct: run Azure CLI commands after approval (use for manually-created resources)."
          >
            <button
              type="button"
              onClick={() => setMode("terraform")}
              className={`px-2 py-1 uppercase tracking-wider transition-colors ${
                mode === "terraform" ? "bg-status-purple/15 text-status-purple" : "text-muted-foreground hover:text-foreground"
              }`}
            >
              Terraform
            </button>
            <button
              type="button"
              onClick={() => setMode("direct")}
              className={`px-2 py-1 uppercase tracking-wider transition-colors border-l border-border ${
                mode === "direct" ? "bg-status-purple/15 text-status-purple" : "text-muted-foreground hover:text-foreground"
              }`}
            >
              Direct
            </button>
          </div>
        )}
        <div className="ml-auto flex items-center gap-2">
          {applyState === "sent" && approvalId && (
            <>
              <Badge variant="pass" className="text-[9.5px] uppercase">Filed</Badge>
              <Link
                to={`/approvals/${approvalId}`}
                className="text-[11px] text-status-purple hover:underline inline-flex items-center gap-0.5"
              >
                Open approval <ArrowRight className="h-3 w-3" />
              </Link>
            </>
          )}
          {applyState === "error" && (
            <span className="text-[10.5px] text-status-fail" title={errorMsg}>
              Failed · {errorMsg.slice(0, 80)}
            </span>
          )}
          {applyState !== "sent" && (
            <Button
              size="sm"
              variant="primary"
              disabled={applyState === "sending"}
              onClick={onApply}
              className="h-7 px-3 text-[11px]"
            >
              {applyState === "sending"
                ? (<><Loader2 className="h-3 w-3 animate-spin mr-1" /> Filing…</>)
                : (<><Zap className="h-3 w-3 mr-1" /> Apply</>)
              }
            </Button>
          )}
        </div>
      </div>
    </div>
  );
}

// ── RG-filter banner ────────────────────────────────────────────

export function RgFilterBanner({
  selected, onClear,
}: {
  selected: readonly string[];
  onClear: () => void;
}) {
  if (selected.length === 0) return null;
  return (
    <div className="rounded-md border border-status-purple/40 bg-status-purple/5 px-3 py-2 flex items-center gap-2 text-[11.5px] flex-wrap">
      <Filter className="h-3.5 w-3.5 text-status-purple shrink-0" />
      <span className="text-muted-foreground">
        Filtered to {selected.length} resource group{selected.length === 1 ? "" : "s"}:
      </span>
      <div className="flex flex-wrap gap-x-1.5 gap-y-0.5 flex-1 min-w-0">
        {selected.slice(0, 6).map((rg, i) => (
          <span key={rg} className="font-mono font-medium text-[11px]">
            {i > 0 && <span className="text-muted-foreground/60 mr-1.5">·</span>}
            {rg}
          </span>
        ))}
        {selected.length > 6 && (
          <span className="text-muted-foreground">
            + {selected.length - 6} more
          </span>
        )}
      </div>
      <button
        type="button"
        onClick={onClear}
        className="text-status-purple hover:underline text-[11px] shrink-0"
      >
        Clear all
      </button>
    </div>
  );
}

// ── Metrics drilldown drawer ─────────────────────────────────────
//
// Right-side slide-in. Same shape as Cost Optimization's RCADrawer
// so the two modules share visual DNA. Fetches 24h of metrics for
// the target resource, cross-references the already-loaded alerts /
// rules / activity to show what's happening to *this* resource
// specifically.

export function MetricsDrilldownDrawer({
  resource, subscriptionId, health, alerts, rules, activity, onClose,
}: {
  resource: ResourceHealth;
  subscriptionId: string;
  /** Full health report — needed for the on-demand analyzer, which
   *  looks the target resource up server-side by id. Metrics /
   *  alerts / rules / activity are already scoped to this resource
   *  via the client-side filter below. */
  health: HealthReport | null;
  alerts: AlertsReport | null;
  rules: RulesReport | null;
  activity: ActivityReport | null;
  onClose: () => void;
}) {
  const [metrics, setMetrics] = useState<MetricsResponse | null>(null);
  const [loading, setLoading] = useState(true);
  useEffect(() => {
    let alive = true;
    setLoading(true);
    getMetrics(resource.resource_id, { subscriptionId, hours: 24, interval: "PT15M" })
      .then((r) => { if (alive) { setMetrics(r); setLoading(false); } })
      .catch(() => { if (alive) { setMetrics(null); setLoading(false); } });
    return () => { alive = false; };
  }, [resource.resource_id, subscriptionId]);
  const series = metrics?.series ?? null;

  // ── AI analyzer (on-demand) ────────────────────────────────
  // Button state — idle → sending → ready. Result stays visible
  // until the drawer closes (per-resource cache on the server
  // means re-clicking within 5 min is free).
  const [aiState, setAiState] = useState<"idle" | "sending" | "ready" | "error">("idle");
  const [aiInsights, setAiInsights] = useState<ObservabilityInsight[]>([]);
  const [aiError, setAiError] = useState<string>("");
  const [aiEmptyReason, setAiEmptyReason] = useState<string>("");
  const onExplainWithAi = async () => {
    setAiState("sending"); setAiError("");
    try {
      const res = await analyzeResource({
        resourceId: resource.resource_id,
        subscriptionId,
        health, alerts, rules, activity,
      });
      setAiInsights(res.insights);
      setAiEmptyReason(res.stub_reason);
      setAiState("ready");
    } catch (e) {
      setAiError(e instanceof Error ? e.message : String(e));
      setAiState("error");
    }
  };

  // Esc to close — same convention as RCADrawer.
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => { if (e.key === "Escape") onClose(); };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [onClose]);

  // Cross-references — filter the already-fetched sub-scoped reports
  // down to just this resource. No new API calls.
  const rid = resource.resource_id.toLowerCase();
  const myAlerts = (alerts?.firing ?? []).filter((a) => a.target_resource.toLowerCase() === rid);
  const myRules = (rules?.rules ?? []).filter((r) => (r.target_resource_ids ?? []).some((t) => t.toLowerCase() === rid));
  const myActivity = (activity?.events ?? []).filter((e) => e.resource_id.toLowerCase() === rid);
  const meta = AVAILABILITY_META[resource.availability_state];
  const HeaderIcon = meta.icon;

  return (
    <div
      role="dialog"
      aria-modal="true"
      className="fixed inset-0 z-50 flex items-start justify-end"
      onClick={onClose}
    >
      <div className="absolute inset-0 bg-black/40 backdrop-blur-[1px]" />
      <div
        className="relative z-10 h-full w-full max-w-[720px] bg-background border-l border-border shadow-2xl overflow-y-auto"
        onClick={(e) => e.stopPropagation()}
      >
        <header className="sticky top-0 z-10 bg-background border-b border-border px-6 py-4 flex items-center justify-between gap-3">
          <div className="flex items-center gap-2 min-w-0 flex-1">
            <HeaderIcon className={`h-4 w-4 shrink-0 ${meta.tone}`} />
            <div className="min-w-0">
              <div className="text-[10px] uppercase tracking-wider text-muted-foreground flex items-center gap-2">
                <span title={resource.resource_type}>{resource.display_type || resource.resource_type} · {meta.label}</span>
                <HealthSourceChip source={resource.health_source} />
              </div>
              <div className="text-sm font-semibold truncate" title={resource.resource_id}>
                {resource.resource_name}
              </div>
            </div>
          </div>
          <Button
            size="sm"
            variant={aiState === "ready" || aiState === "sending" ? "outline" : "primary"}
            onClick={onExplainWithAi}
            disabled={aiState === "sending"}
            className="h-7 px-2.5 text-[11px] shrink-0"
            title="Ask the AI analyzer agent for a resource-type-specific read on this resource. Runs the observability_analyzer prompt against Foundry. Cached for 5 min per resource."
          >
            {aiState === "sending"
              ? <><Loader2 className="h-3 w-3 animate-spin mr-1" /> Analysing…</>
              : aiState === "ready"
                ? <><Sparkles className="h-3 w-3 mr-1 text-status-purple" /> Re-analyse</>
                : <><Sparkles className="h-3 w-3 mr-1" /> Explain with AI</>}
          </Button>
          <Button size="sm" variant="ghost" onClick={onClose} aria-label="Close drilldown">
            <XIcon className="h-4 w-4" />
          </Button>
        </header>

        <div className="p-6 flex flex-col gap-5">
          {/* AI analyzer output — only rendered after the operator
              clicks "Explain with AI". Empty findings + stub_reason
              show as a friendly note (silence is a valid response
              per the prompt rules). */}
          {aiState !== "idle" && (
            <section className="flex flex-col gap-2">
              <div className="text-[10px] uppercase tracking-wider text-muted-foreground flex items-center gap-2">
                <Sparkles className="h-3 w-3 text-status-purple" />
                AI analyzer · this resource
              </div>
              {aiState === "error" ? (
                <div className="rounded-md border border-status-fail/30 bg-status-fail/5 p-3 text-[11.5px] text-status-fail">
                  {aiError || "Analyzer failed. Foundry may be unreachable — set MADO_LLM_PROVIDER=mock for the offline path."}
                </div>
              ) : aiInsights.length === 0 && aiState === "ready" ? (
                <div className="rounded-md border border-border bg-secondary/20 p-3 text-[11.5px] text-muted-foreground">
                  {aiEmptyReason || "Analyzer returned no findings for this resource."}
                </div>
              ) : (
                <div className="flex flex-col gap-2">
                  {aiInsights.map((i) => (
                    <div
                      key={i.id}
                      className={`rounded-md border p-3 flex flex-col gap-1.5 ${SEV_BORDER[i.severity]}`}
                    >
                      <div className="flex items-center gap-2 flex-wrap">
                        <Badge
                          variant={i.severity === "high" ? "fail" : i.severity === "medium" ? "warning" : "outline"}
                          className="text-[9.5px] uppercase"
                        >
                          {i.severity}
                        </Badge>
                        <Badge
                          variant="outline"
                          className="text-[9.5px] uppercase text-status-purple border-status-purple/40 bg-status-purple/5"
                        >
                          AI-analyzed
                        </Badge>
                        <span className="text-[10.5px] text-muted-foreground">{i.kind.replace(/_/g, " ")}</span>
                      </div>
                      <div className="text-[12.5px] font-medium leading-snug">{i.title}</div>
                      <div className="text-[11px] text-muted-foreground leading-relaxed">
                        <span className="font-medium text-foreground">Why: </span>{i.why}
                      </div>
                      {i.impact && (
                        <div className="text-[11px] text-muted-foreground leading-relaxed">
                          <span className="font-medium text-foreground">Impact: </span>{i.impact}
                        </div>
                      )}
                      <div className="text-[11px] text-muted-foreground leading-relaxed">
                        <span className="font-medium text-foreground">Recommendation: </span>{i.how}
                      </div>
                    </div>
                  ))}
                </div>
              )}
            </section>
          )}

          {/* Metrics — 24h */}
          <section className="flex flex-col gap-2">
            <div className="text-[10px] uppercase tracking-wider text-muted-foreground">
              Metrics · last 24 hours · 15m interval
            </div>
            {loading ? (
              <div className="flex flex-col gap-2">
                {[0, 1, 2].map((i) => <Skeleton key={i} className="h-6 w-full" />)}
              </div>
            ) : (series ?? []).length === 0 || (series ?? []).every((s) => s.points.length === 0) ? (
              <MetricsEmptyDiagnostic
                resource={resource}
                metrics={metrics}
              />
            ) : (
              <div className="flex flex-col gap-1.5">
                {(series ?? []).map((s) => (
                  <div key={s.metric} className="flex items-center gap-2 text-[11px]">
                    <span className="w-40 text-muted-foreground truncate" title={s.metric}>{s.metric}</span>
                    <div className="flex-1"><MetricSpark series={s} tone={toneForMetric(s.metric)} height={22} /></div>
                  </div>
                ))}
              </div>
            )}
          </section>

          {/* Firing alerts on this resource */}
          <section className="flex flex-col gap-2">
            <div className="text-[10px] uppercase tracking-wider text-muted-foreground">
              Firing alerts · this resource
            </div>
            {myAlerts.length === 0 ? (
              <div className="text-[11.5px] text-muted-foreground italic">None right now.</div>
            ) : (
              <ul className="divide-y divide-border/40">
                {myAlerts.map((a) => <AlertRow key={a.id} a={a} />)}
              </ul>
            )}
          </section>

          {/* Rules watching this resource */}
          <section className="flex flex-col gap-2">
            <div className="text-[10px] uppercase tracking-wider text-muted-foreground">
              Alert rules · this resource
            </div>
            {myRules.length === 0 ? (
              <div className="text-[11.5px] text-status-warning">
                No alert rules target this resource — no one will page if it degrades.
              </div>
            ) : (
              <ul className="text-[11.5px] font-mono divide-y divide-border/40">
                {myRules.map((r) => (
                  <li key={r.id} className="py-1.5">
                    <div className="text-foreground truncate">{r.name}</div>
                    <div className="text-muted-foreground text-[10.5px]">
                      {r.kind} · {r.condition_summary} · fired {r.fired_last_24h}× in 24h
                    </div>
                  </li>
                ))}
              </ul>
            )}
          </section>

          {/* Recent activity on this resource */}
          <section className="flex flex-col gap-2">
            <div className="text-[10px] uppercase tracking-wider text-muted-foreground">
              Recent activity · last 24h
            </div>
            {myActivity.length === 0 ? (
              <div className="text-[11.5px] text-muted-foreground italic">No non-informational events.</div>
            ) : (
              <ul className="text-[11.5px] font-mono divide-y divide-border/40">
                {myActivity.slice(0, 10).map((e, i) => (
                  <li key={i} className="py-1.5 flex items-start gap-2">
                    <span className={`shrink-0 w-8 text-[9.5px] uppercase font-semibold ${e.status === "Failed" ? "text-status-fail" : e.level === "Warning" ? "text-status-warning" : "text-muted-foreground"}`}>
                      {e.status === "Failed" ? "FAIL" : e.level.slice(0, 4).toUpperCase()}
                    </span>
                    <div className="min-w-0 flex-1">
                      <div className="truncate">{e.operation}</div>
                      <div className="text-muted-foreground truncate">
                        {e.caller || "unknown"} · {new Date(e.timestamp).toLocaleString()}
                      </div>
                    </div>
                  </li>
                ))}
              </ul>
            )}
          </section>
        </div>
      </div>
    </div>
  );
}

// Local re-exports of availability meta so the drawer can use the
// same chip styling as the scorecard/table without duplicating the
// mapping. `AVAILABILITY_META` is declared above at HealthScorecard.

// ── Availability drilldown modal ─────────────────────────────────
//
// Opens when the operator clicks a Resource-health tile. Renders a
// searchable list of every resource in that state. Clicking a row
// forwards to the same MetricsDrilldownDrawer the metrics grid uses
// — no new endpoint or component.

export function AvailabilityDrilldownModal({
  state, resources, onClose, onPickResource,
}: {
  state: AvailabilityState;
  resources: ResourceHealth[];
  onClose: () => void;
  onPickResource: (r: ResourceHealth) => void;
}) {
  const [query, setQuery] = useState("");
  const meta = AVAILABILITY_META[state];
  const Icon = meta.icon;
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => { if (e.key === "Escape") onClose(); };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [onClose]);
  const q = query.trim().toLowerCase();
  const visible = q
    ? resources.filter((r) =>
        r.resource_name.toLowerCase().includes(q)
        || r.resource_type.toLowerCase().includes(q)
        || r.resource_id.toLowerCase().includes(q),
      )
    : resources;
  return (
    <div
      role="dialog"
      aria-modal="true"
      className="fixed inset-0 z-50 flex items-center justify-center p-6"
      onClick={onClose}
    >
      <div className="absolute inset-0 bg-black/40 backdrop-blur-[1px]" />
      <div
        className="relative z-10 w-full max-w-3xl max-h-[80vh] bg-background border border-border rounded-lg shadow-2xl flex flex-col overflow-hidden"
        onClick={(e) => e.stopPropagation()}
      >
        <header className="border-b border-border px-5 py-3 flex items-center gap-2">
          <Icon className={`h-4 w-4 ${meta.tone}`} />
          <div>
            <div className="text-[10px] uppercase tracking-wider text-muted-foreground">
              Resource health · {meta.label}
            </div>
            <div className="text-sm font-semibold">
              {resources.length} resource{resources.length === 1 ? "" : "s"} in this state
            </div>
          </div>
          <input
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            placeholder="Search name / type / id…"
            className="ml-auto h-7 w-56 rounded-md border border-border bg-background px-2 text-[11.5px] placeholder:text-muted-foreground/60 focus:outline-none focus:border-status-purple/40"
          />
          <Button size="sm" variant="ghost" onClick={onClose} aria-label="Close">
            <XIcon className="h-4 w-4" />
          </Button>
        </header>
        <div className="p-4 overflow-y-auto flex-1">
          {visible.length === 0 ? (
            <EmptyState
              icon={Filter}
              title={q ? `No resource matches "${query}"` : `No resources in ${meta.label}`}
              body={q ? "Clear the search box to see the full list." : "Try clicking a different tile."}
            />
          ) : (
            <ul className="divide-y divide-border/60">
              {visible.map((r) => (
                <li
                  key={r.resource_id}
                  role="button"
                  tabIndex={0}
                  onClick={() => onPickResource(r)}
                  onKeyDown={(e) => {
                    if (e.key === "Enter" || e.key === " ") {
                      e.preventDefault();
                      onPickResource(r);
                    }
                  }}
                  className="py-2 px-1 flex items-center gap-3 cursor-pointer hover:bg-secondary/30 rounded-sm"
                >
                  <div className="min-w-0 flex-1">
                    <div className="text-[13px] font-medium truncate flex items-center gap-2" title={r.resource_id}>
                      <span className="truncate">{r.resource_name}</span>
                      <HealthSourceChip source={r.health_source} />
                    </div>
                    <div className="text-[10.5px] text-muted-foreground font-mono truncate" title={r.resource_type}>
                      {r.display_type || r.resource_type}
                      {r.power_state && ` · powerState=${r.power_state}`}
                      {!r.power_state && r.provisioning_state && ` · provisioningState=${r.provisioning_state}`}
                      {r.managed_by_matrix && " · managed by Matrix"}
                    </div>
                  </div>
                  <ChevronRight className="h-3.5 w-3.5 text-muted-foreground shrink-0" />
                </li>
              ))}
            </ul>
          )}
        </div>
      </div>
    </div>
  );
}

// ── Metrics empty-state diagnostic ────────────────────────────────
//
// Renders when the drawer's /metrics call succeeded but returned no
// datapoints — either from a 403 (permissions), 404 (deleted), or a
// 200-with-empty-timeseries (resource stopped / wrong metric names).
// Reads `empty_reason` + `attempted_metrics` from the backend so the
// operator sees exactly what we tried and the most likely cause,
// rather than a generic "no data" shrug.

function MetricsEmptyDiagnostic({
  resource, metrics,
}: {
  resource: ResourceHealth;
  metrics: MetricsResponse | null;
}) {
  const reason = metrics?.empty_reason ?? "";
  const attempted = metrics?.attempted_metrics ?? [];
  // Copy per reason — one place, so the answers stay consistent
  // whenever we see the same failure mode.
  const CASES: Record<string, { title: string; body: string }> = {
    forbidden: {
      title: "SP can list this resource but can't read its metrics",
      body:
        "Azure returned 403. The Cloud Connect service principal has Reader " +
        "on the RG but is missing Microsoft.Insights/metrics/read on this " +
        "specific resource. Add the Monitoring Reader role at the RG or " +
        "resource scope.",
    },
    not_found: {
      title: "Resource not found",
      body:
        "Azure returned 404. Either the resource was deleted since the last " +
        "health scan or the SP's Reader scope has narrowed. Refresh the " +
        "dashboard to re-scan.",
    },
    empty: {
      title:
        resource.power_state && resource.power_state !== "running"
          ? `Resource is ${resource.power_state} — no metrics while stopped`
          : "Azure Monitor has no data in the last window",
      body:
        resource.power_state && resource.power_state !== "running"
          ? "Stopped / deallocated resources don't emit metrics. Start it " +
            "to see data flow. If it should be running, that's the finding " +
            "— the health chip above says 'Provisioned' meaning we only " +
            "know it deployed cleanly, not that it's actually on."
          : "Three usual causes: (1) the resource is idle so aggregation " +
            "buckets are empty, (2) the metric names below don't match " +
            "this SKU (e.g. some VM series use 'CPU Credits' instead of " +
            "'Percentage CPU'), or (3) diagnostic settings aren't wired. " +
            "Cross-check against the Azure Portal's Metrics blade for this " +
            "resource — if data shows there and not here, the metric-name " +
            "map is the culprit and we should add this SKU's names.",
    },
    azure_error: {
      title: "Azure Monitor returned an error",
      body: metrics?.stub_reason || "Non-2xx response with no additional detail.",
    },
    "": {
      title: "No metrics available for this resource",
      body: "The Metrics API returned nothing — this often means the resource type doesn't emit Azure Monitor data.",
    },
  };
  const c = CASES[reason] ?? CASES[""];

  return (
    <div className="flex flex-col gap-2 rounded-md border border-status-warning/30 bg-status-warning/5 p-3">
      <div className="flex items-start gap-2">
        <AlertTriangle className="h-3.5 w-3.5 text-status-warning shrink-0 mt-0.5" />
        <div className="min-w-0 flex-1">
          <div className="text-[12.5px] font-medium">{c.title}</div>
          <div className="text-[11px] text-muted-foreground mt-1 leading-relaxed">{c.body}</div>
        </div>
      </div>
      {attempted.length > 0 && (
        <div className="pt-2 border-t border-border/40">
          <div className="text-[9.5px] uppercase tracking-wider text-muted-foreground mb-1">
            Metric names we asked Azure for
          </div>
          <div className="flex flex-wrap gap-1">
            {attempted.map((m) => (
              <code
                key={m}
                className="text-[10.5px] font-mono bg-secondary/40 rounded px-1.5 py-0.5"
              >
                {m}
              </code>
            ))}
          </div>
        </div>
      )}
      {resource.provisioning_state && (
        <div className="text-[10.5px] text-muted-foreground font-mono">
          provisioningState: {resource.provisioning_state}
          {resource.power_state && ` · powerState: ${resource.power_state}`}
        </div>
      )}
    </div>
  );
}
