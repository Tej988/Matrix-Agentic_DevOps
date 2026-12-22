// Deployments page — the platform-engineering view over Infra-Agent
// approvals. Same backend data as the Approval Inbox but framed
// through the lifecycle vocabulary the spec calls out
// (PENDING_APPROVAL → APPROVED → RUNNING → SUCCESS/FAILED).
//
// Reference: Argo CD / Spinnaker / Datadog. Operator answers three
// questions on the way in: what's in flight, what broke, what do I do
// next. The hero band exists for question one and two; the grouped row
// list exists for question three.
//
// URL state is the source of truth — every filter is reflected in the
// query string alongside the existing `?focus=<id>`, so a row
// (or a filtered view) is link-shareable.
import { useEffect, useMemo, useRef, useState, useCallback, type ReactNode } from "react";
import { useParams, useSearchParams } from "react-router-dom";
import {
  Rocket, CheckCircle2, XCircle, Loader2, Clock,
  RotateCcw, ChevronDown, ChevronRight, AlertTriangle,
  Search, Activity, GitCommit, FileText, Layers,
  Copy, X, Link2, Square,
} from "lucide-react";
import { SurfaceHero } from "../../components/layout/SurfaceHero";
import { useToast } from "../../components/ui/toast";
import { EmptyState } from "../../components/ui/empty-state";
import { Button } from "../../components/ui/button";
import {
  listDeployments, type Deployment, type DeploymentStatus,
} from "../../lib/api/deployments";
import {
  retry as retryApproval, cancelApproval, getApproval, type Approval,
} from "../../lib/api/approvals";
import { useProjects } from "../../lib/projects";
import { ConfettiBurst } from "../../components/ui/confetti-burst";
import { MatrixCat } from "../../components/ui/matrix-cat";
import DeployReport from "./DeployReport";

// ── Status metadata ──────────────────────────────────────────────────
//
// Each status reads as one of four families — neutral (queued), info
// (in flight), pass (done), fail (broken). The dot color carries the
// signal; the bg tint is a quiet wash so 20 rows in the same status
// don't shout.
type StatusKey = DeploymentStatus;

interface StatusMeta {
  label: string;
  /** Color family — drives the left rail accent + dot. */
  rail: string;
  dot: string;
  badgeBg: string;
  badgeText: string;
  icon: typeof Rocket;
  /** True when the executor is still working on this row. */
  inflight: boolean;
}

const STATUS_META: Record<StatusKey, StatusMeta> = {
  PENDING_APPROVAL: { label: "Pending",   rail: "bg-muted-foreground/30", dot: "bg-muted-foreground",     badgeBg: "bg-secondary",                badgeText: "text-muted-foreground",         icon: Clock,          inflight: true  },
  APPROVED:         { label: "Approved",  rail: "bg-status-info/60",      dot: "bg-status-info",          badgeBg: "bg-status-info/10",           badgeText: "text-status-info",              icon: CheckCircle2,   inflight: true  },
  RUNNING:          { label: "Running",   rail: "bg-status-info",         dot: "bg-status-info",          badgeBg: "bg-status-info/15",           badgeText: "text-status-info",              icon: Loader2,        inflight: true  },
  SUCCESS:          { label: "Success",   rail: "bg-status-pass",         dot: "bg-status-pass",          badgeBg: "bg-status-pass/10",           badgeText: "text-status-pass",              icon: CheckCircle2,   inflight: false },
  FAILED:           { label: "Failed",    rail: "bg-status-fail",         dot: "bg-status-fail",          badgeBg: "bg-status-fail/10",           badgeText: "text-status-fail",              icon: XCircle,        inflight: false },
  DENIED:           { label: "Denied",    rail: "bg-status-fail/70",      dot: "bg-status-fail",          badgeBg: "bg-status-fail/10",           badgeText: "text-status-fail",              icon: XCircle,        inflight: false },
  TIMEOUT:          { label: "Timed out", rail: "bg-status-warning",      dot: "bg-status-warning",       badgeBg: "bg-status-warning/10",        badgeText: "text-status-warning",           icon: AlertTriangle,  inflight: false },
};

const STATUS_FILTERS: { id: StatusKey | "all"; label: string }[] = [
  { id: "all",              label: "All" },
  { id: "PENDING_APPROVAL", label: "Pending" },
  { id: "RUNNING",          label: "Running" },
  { id: "SUCCESS",          label: "Success" },
  { id: "FAILED",           label: "Failed" },
];

type DateRange = "today" | "week" | "month" | "all";
const DATE_RANGES: { id: DateRange; label: string }[] = [
  { id: "today", label: "Today" },
  { id: "week",  label: "7 days" },
  { id: "month", label: "30 days" },
  { id: "all",   label: "All time" },
];

type SortKey = "recent" | "longest" | "duration";
const SORTS: { id: SortKey; label: string }[] = [
  { id: "recent",   label: "Most recent" },
  { id: "longest",  label: "Longest running" },
  { id: "duration", label: "Highest duration" },
];

const URL_PARAMS = ["focus", "status", "project", "range", "sort", "q", "group"] as const;

export default function DeploymentsPage() {
  const { projectId: routeProjectId } = useParams<{ projectId: string }>();
  const toast = useToast();
  const projects = useProjects();

  const [rows, setRows] = useState<Deployment[]>([]);
  const [loading, setLoading] = useState(true);
  const [refreshTick, setRefreshTick] = useState(0);

  // URL is the source of truth for every filter — that makes any view
  // of this page link-shareable. The local state mirror would be
  // duplicated truth; we read straight from the URL instead.
  const [searchParams, setSearchParams] = useSearchParams();
  const statusFilter   = (searchParams.get("status") as StatusKey | "all") || "all";
  const projectFilter  = searchParams.get("project") || "all";
  const dateRange      = (searchParams.get("range") as DateRange) || "week";
  const sortKey        = (searchParams.get("sort") as SortKey) || "recent";
  const searchQuery    = searchParams.get("q") || "";
  const grouped        = searchParams.get("group") !== "off"; // default ON
  const expandedId     = searchParams.get("focus");

  const updateParam = useCallback((key: string, value: string | null) => {
    setSearchParams((prev) => {
      const next = new URLSearchParams(prev);
      if (value === null || value === "" || value === "all") next.delete(key);
      else next.set(key, value);
      return next;
    }, { replace: false });
  }, [setSearchParams]);

  const setExpandedId = (next: string | null) => updateParam("focus", next);
  const clearFilters  = () => {
    setSearchParams((prev) => {
      const next = new URLSearchParams(prev);
      URL_PARAMS.forEach((k) => { if (k !== "focus") next.delete(k); });
      return next;
    }, { replace: false });
  };

  // Suppress the loading skeleton on polls — only show it on the first
  // fetch. Otherwise the list flashes every 2s while anything is inflight.
  const hasLoadedOnceRef = useRef(false);
  // Confetti / sad-cat handoff state — set of ids that just transitioned.
  const [celebrating, setCelebrating] = useState<Set<string>>(() => new Set());
  const prevStatusRef = useRef<Map<string, DeploymentStatus>>(new Map());

  useEffect(() => {
    let alive = true;
    if (!hasLoadedOnceRef.current) setLoading(true);
    // We fetch unfiltered + filter client-side, because the hero band
    // wants totals from the same window as the row list. One request
    // per poll keeps it cheap.
    listDeployments({ projectId: routeProjectId })
      .then((data) => {
        if (!alive) return;
        const prev = prevStatusRef.current;
        const newlySucceeded: string[] = [];
        for (const d of data) {
          const before = prev.get(d.id);
          if (before && before !== "SUCCESS" && d.status === "SUCCESS") {
            newlySucceeded.push(d.id);
          }
          prev.set(d.id, d.status);
        }
        if (newlySucceeded.length > 0) {
          setCelebrating((c) => {
            const next = new Set(c);
            newlySucceeded.forEach((id) => next.add(id));
            return next;
          });
          setTimeout(() => {
            setCelebrating((c) => {
              const next = new Set(c);
              newlySucceeded.forEach((id) => next.delete(id));
              return next;
            });
          }, 1500);
        }
        setRows(data);
        setLoading(false);
        hasLoadedOnceRef.current = true;
      })
      .catch((err) => {
        if (!alive) return;
        setRows([]); setLoading(false);
        toast.push({ kind: "error", title: "Couldn't load deployments", body: String(err) });
      });
    return () => { alive = false; };
  }, [routeProjectId, toast, refreshTick]);

  // Live-update while any deployment is in flight.
  const hasInflight = useMemo(
    () => rows.some((r) => STATUS_META[r.status].inflight),
    [rows],
  );
  useEffect(() => {
    if (!hasInflight) return;
    const id = setInterval(() => setRefreshTick((t) => t + 1), 2_000);
    return () => clearInterval(id);
  }, [hasInflight]);

  // ── Project name lookup. The deployment row carries projectId; the
  // human name lives in the local projects store. We project it once
  // here so rows + filters share the same vocabulary.
  const projectName = useCallback((pid: string | null | undefined): string => {
    if (!pid) return "Unscoped";
    const p = projects.find((proj) => proj.id === pid);
    return p?.name ?? pid;
  }, [projects]);

  // ── Derived: stats for the hero band ────────────────────────────────
  const stats = useMemo(() => computeStats(rows), [rows]);

  // ── Derived: filtered + sorted + grouped rows ───────────────────────
  const visibleRows = useMemo(() => {
    const now = Date.now();
    const rangeStart = rangeStartMs(dateRange, now);
    const needle = searchQuery.trim().toLowerCase();

    let out = rows.filter((d) => {
      if (statusFilter !== "all" && d.status !== statusFilter) return false;
      if (projectFilter !== "all" && (d.projectId ?? "") !== projectFilter) return false;
      if (rangeStart && new Date(d.createdAt).getTime() < rangeStart) return false;
      if (needle) {
        const hay = `${d.target} ${d.approvalId} ${d.actionType} ${projectName(d.projectId)}`.toLowerCase();
        if (!hay.includes(needle)) return false;
      }
      return true;
    });

    out = [...out].sort((a, b) => {
      if (sortKey === "longest") {
        // Active deploys first, by how long they've been alive.
        const aLive = STATUS_META[a.status].inflight ? (Date.now() - new Date(a.createdAt).getTime()) : -1;
        const bLive = STATUS_META[b.status].inflight ? (Date.now() - new Date(b.createdAt).getTime()) : -1;
        if (aLive !== bLive) return bLive - aLive;
      }
      if (sortKey === "duration") {
        const aDur = a.durationMs ?? 0;
        const bDur = b.durationMs ?? 0;
        if (aDur !== bDur) return bDur - aDur;
      }
      return new Date(b.createdAt).getTime() - new Date(a.createdAt).getTime();
    });

    return out;
  }, [rows, statusFilter, projectFilter, dateRange, sortKey, searchQuery, projectName]);

  // Group rows by projectId, preserving the sort order. We also build
  // an `order` array so the render loop is deterministic — projects
  // appear in the order of their first row.
  const groups = useMemo(() => {
    const map = new Map<string, Deployment[]>();
    const order: string[] = [];
    for (const d of visibleRows) {
      const key = d.projectId ?? "__unscoped";
      if (!map.has(key)) { map.set(key, []); order.push(key); }
      map.get(key)!.push(d);
    }
    return { map, order };
  }, [visibleRows]);

  // Project list for the filter dropdown — only projects that have at
  // least one deployment in the dataset (avoids a 60-item menu).
  const projectsWithDeploys = useMemo(() => {
    const seen = new Set<string>();
    rows.forEach((r) => { if (r.projectId) seen.add(r.projectId); });
    return Array.from(seen).map((id) => ({ id, name: projectName(id) }))
      .sort((a, b) => a.name.localeCompare(b.name));
  }, [rows, projectName]);

  // ── Actions ─────────────────────────────────────────────────────────
  const onToggle = (d: Deployment) => setExpandedId(expandedId === d.id ? null : d.id);

  const onRetry = async (d: Deployment) => {
    try {
      await retryApproval(d.approvalId);
      toast.push({ kind: "success", title: "Retrying", body: `${d.target} re-queued.` });
      setRefreshTick((t) => t + 1);
    } catch (err) {
      toast.push({ kind: "error", title: "Retry failed", body: String(err) });
    }
  };

  const onCancel = async (d: Deployment) => {
    if (!confirm(`Cancel "${d.target}"? The executor will abort at the next stage boundary (within ~30s). Any resources already created in Azure will remain — re-fire to reconcile, or clean up manually.`)) {
      return;
    }
    try {
      await cancelApproval(d.approvalId);
      toast.push({
        kind: "success",
        title: "Cancel requested",
        body: `${d.target} will stop at the next stage. Watch the log for confirmation.`,
      });
      setRefreshTick((t) => t + 1);
    } catch (err) {
      toast.push({ kind: "error", title: "Cancel failed", body: String(err) });
    }
  };

  const hasActiveFilters =
    statusFilter !== "all" ||
    projectFilter !== "all" ||
    dateRange !== "week" ||
    sortKey !== "recent" ||
    searchQuery.trim() !== "";

  const totalFiltered = visibleRows.length;

  return (
    <div className="h-[calc(100vh-3.5rem)] flex flex-col surface-premium">
      <SurfaceHero
        eyebrow="WORKSPACE · DEPLOYMENTS"
        title="Every cloud-deploy attempt with its live lifecycle"
        description={
          stats.inflight > 0
            ? `${stats.inflight} in flight right now · live-updating every 2s while anything is running.`
            : `${stats.total} deploy${stats.total === 1 ? "" : "s"} on record. Fire one from the Architecture Studio to see it land here.`
        }
        icon={Rocket}
      />

      {/* ── At-a-glance stat band ─────────────────────────────────────
          Four cards, one job each: in flight (now), success rate (7d),
          failed today (clickable → filter), median duration. The
          numbers are set in tabular-nums monospace so they don't dance
          when the 2s poll mutates them under the user's eye. */}
      <div className="px-6 lg:px-8 pt-5 pb-1 shrink-0">
        <div className="grid grid-cols-2 md:grid-cols-4 gap-3">
          <StatCard
            index={0}
            icon={Activity}
            label="In flight"
            value={stats.inflight}
            hint={stats.inflight === 0 ? "Nothing deploying" : `${stats.running} running · ${stats.queued} queued`}
            tone="info"
            pulse={stats.inflight > 0}
            onClick={() => updateParam("status", "RUNNING")}
            active={statusFilter === "RUNNING"}
          />
          <StatCard
            index={1}
            icon={CheckCircle2}
            label="Success rate · 7d"
            value={stats.successPctLabel}
            hint={`${stats.weekSuccess} of ${stats.weekTotal} deploys`}
            tone="pass"
            footer={<WeekTrail dots={stats.weekDots} />}
          />
          <StatCard
            index={2}
            icon={XCircle}
            label="Failed today"
            value={stats.failedToday}
            hint={stats.failedToday === 0 ? "Clean day" : "Click to filter"}
            tone="fail"
            onClick={stats.failedToday > 0 ? () => {
              updateParam("status", "FAILED");
              updateParam("range", "today");
            } : undefined}
            active={statusFilter === "FAILED" && dateRange === "today"}
          />
          <StatCard
            index={3}
            icon={Clock}
            label="Median duration"
            value={stats.medianDurationLabel}
            hint={stats.medianSampleCount === 0 ? "No completed deploys yet" : `p50 over ${stats.medianSampleCount} completed`}
            tone="neutral"
          />
        </div>
      </div>

      {/* ── Filter / search bar ──────────────────────────────────────
          Single row at >=lg, wraps into two on smaller widths. The
          status pills sit on the left because they're the highest-
          frequency action; search drifts right.  */}
      <div className="px-6 lg:px-8 py-3 mt-3 border-b border-border bg-card/30 backdrop-blur-sm shrink-0">
        <div className="flex flex-wrap items-center gap-2">
          {/* Status pills */}
          <div className="inline-flex items-center gap-0.5 rounded-md bg-secondary/60 p-0.5">
            {STATUS_FILTERS.map((f) => {
              const active = statusFilter === f.id;
              return (
                <button
                  key={f.id}
                  onClick={() => updateParam("status", f.id)}
                  className={`px-2.5 py-1 rounded text-[12px] font-medium transition-colors ${
                    active
                      ? "bg-background text-foreground shadow-sm"
                      : "text-muted-foreground hover:text-foreground"
                  }`}
                >
                  {f.label}
                </button>
              );
            })}
          </div>

          {/* Project filter — only shown when there's more than one
              project to choose from; saves screen real estate on
              single-project tenants. */}
          {projectsWithDeploys.length > 1 && (
            <FilterDropdown
              icon={Layers}
              label="Project"
              value={projectFilter}
              options={[
                { id: "all", label: "All projects" },
                ...projectsWithDeploys.map((p) => ({ id: p.id, label: p.name })),
              ]}
              onChange={(v) => updateParam("project", v)}
            />
          )}

          {/* Date range */}
          <FilterDropdown
            icon={Clock}
            label="Range"
            value={dateRange}
            options={DATE_RANGES.map((r) => ({ id: r.id, label: r.label }))}
            onChange={(v) => updateParam("range", v === "week" ? null : v)}
          />

          {/* Sort */}
          <FilterDropdown
            icon={GitCommit}
            label="Sort"
            value={sortKey}
            options={SORTS.map((s) => ({ id: s.id, label: s.label }))}
            onChange={(v) => updateParam("sort", v === "recent" ? null : v)}
          />

          {/* Search — right-aligned via flex spacer */}
          <div className="ml-auto flex items-center gap-2">
            <div className="relative">
              <Search className="absolute left-2 top-1/2 -translate-y-1/2 h-3.5 w-3.5 text-muted-foreground" />
              <input
                type="search"
                value={searchQuery}
                onChange={(e) => updateParam("q", e.target.value)}
                placeholder="Target or approval id"
                className="h-8 pl-7 pr-2 rounded-md bg-secondary/60 border border-transparent focus:bg-background focus:border-status-purple/40 outline-none text-[12px] w-56 transition-colors"
              />
            </div>

            {/* Group toggle — small, lives next to its consequences. */}
            <label className="inline-flex items-center gap-1.5 text-[11px] text-muted-foreground select-none cursor-pointer">
              <input
                type="checkbox"
                checked={grouped}
                onChange={(e) => updateParam("group", e.target.checked ? null : "off")}
                className="h-3.5 w-3.5 accent-status-purple"
              />
              Group by project
            </label>

            {hasActiveFilters && (
              <button
                onClick={clearFilters}
                className="inline-flex items-center gap-1 text-[11px] text-muted-foreground hover:text-foreground transition-colors"
                title="Reset all filters"
              >
                <X className="h-3 w-3" />
                Clear
              </button>
            )}
          </div>
        </div>
        {hasActiveFilters && (
          <div className="mt-2 text-[11px] text-muted-foreground">
            {totalFiltered} of {stats.total} deploys match
          </div>
        )}
      </div>

      {/* ── List ─────────────────────────────────────────────────── */}
      <div className="flex-1 overflow-y-auto">
        {loading ? (
          <div className="flex items-center justify-center h-40 text-muted-foreground text-sm gap-2">
            <Loader2 className="h-4 w-4 animate-spin" /> Loading deployments…
          </div>
        ) : rows.length === 0 ? (
          // First-time empty: invite to Studio with the sad cat as the
          // tonal anchor — same one used on failures, so the visual
          // language is consistent.
          <div className="p-12 flex flex-col items-center text-center">
            <MatrixCat mood="sad" size={64} />
            <div className="mt-4 text-base font-semibold tracking-tight">
              Your first deploy will land here
            </div>
            <p className="mt-1.5 text-sm text-muted-foreground max-w-md">
              Open the Architecture Studio, design something, and click
              <span className="font-medium text-foreground"> Deploy via Infra Agent</span>.
              Each attempt shows up on this page with its full apply log,
              cancel + retry, and a live status while it runs.
            </p>
            <Button
              variant="primary"
              size="sm"
              className="mt-4"
              onClick={() => { window.location.href = "/architecture"; }}
            >
              Open Architecture Studio
            </Button>
          </div>
        ) : visibleRows.length === 0 ? (
          // Filtered to nothing — different message, clear path back.
          <div className="p-12">
            <EmptyState
              icon={Search}
              title="No deploys match these filters"
              description="Loosen one of the filters to see more, or clear them all."
              primaryAction={{ label: "Clear filters", onClick: clearFilters, leadingIcon: X }}
            />
          </div>
        ) : (
          <DeploymentList
            groups={groups}
            grouped={grouped}
            projectName={projectName}
            expandedId={expandedId}
            celebrating={celebrating}
            onToggle={onToggle}
            onRetry={onRetry}
            onCancel={onCancel}
          />
        )}
      </div>
    </div>
  );
}

// ── Hero: stat card ─────────────────────────────────────────────────
//
// Number is set in tabular-nums monospace — the signature of the page.
// The numbers update under polling; locking them to a tabular grid
// stops digits from sliding sideways when "94%" becomes "100%".

interface StatCardProps {
  index: number;
  icon: typeof Activity;
  label: string;
  value: number | string;
  hint: string;
  tone: "info" | "pass" | "fail" | "neutral";
  pulse?: boolean;
  onClick?: () => void;
  active?: boolean;
  footer?: ReactNode;
}

function StatCard({ index, icon: Icon, label, value, hint, tone, pulse, onClick, active, footer }: StatCardProps) {
  const toneRail = {
    info:    "bg-status-info",
    pass:    "bg-status-pass",
    fail:    "bg-status-fail",
    neutral: "bg-status-purple",
  }[tone];
  const toneIcon = {
    info:    "text-status-info",
    pass:    "text-status-pass",
    fail:    "text-status-fail",
    neutral: "text-status-purple",
  }[tone];
  const interactive = !!onClick;
  // Stagger: 50ms × index, applied as inline style so we don't need
  // 20 Tailwind delay classes.
  const style = { animationDelay: `${index * 50}ms` };

  return (
    <button
      type="button"
      onClick={onClick}
      disabled={!interactive}
      style={style}
      className={`group relative overflow-hidden text-left rounded-xl border bg-card/50 backdrop-blur-sm p-4 transition-all duration-200 animate-stat-in ${
        interactive ? "cursor-pointer hover:bg-card/80 hover:border-status-purple/30" : "cursor-default"
      } ${active ? "border-status-purple/50 ring-1 ring-status-purple/30" : "border-border"}`}
    >
      {/* Left rail — color-coded edge cue. 3px keeps it readable
          without competing with the row rails below. */}
      <span className={`absolute left-0 top-3 bottom-3 w-[3px] rounded-full ${toneRail} opacity-80`} aria-hidden />

      <div className="flex items-center justify-between gap-2 pl-2">
        <div className="flex items-center gap-1.5 text-[10.5px] uppercase tracking-[0.14em] text-muted-foreground font-medium">
          <Icon className={`h-3 w-3 ${toneIcon}`} />
          {label}
        </div>
        {pulse && (
          <span className="relative flex h-2 w-2" title="Live">
            <span className="absolute inline-flex h-full w-full animate-ping rounded-full bg-status-info opacity-60" />
            <span className="relative inline-flex h-2 w-2 rounded-full bg-status-info" />
          </span>
        )}
      </div>

      <div className="pl-2 mt-2 flex items-baseline gap-1">
        <span
          // The signature: tabular monospace for the number. Tracking
          // is tightened slightly so the digits feel composed instead
          // of typewritten.
          className="font-mono tabular-nums text-[28px] font-semibold leading-none tracking-tight text-foreground"
        >
          {value}
        </span>
      </div>

      <div className="pl-2 mt-1.5 text-[11px] text-muted-foreground leading-snug">
        {hint}
      </div>

      {footer && <div className="pl-2 mt-2">{footer}</div>}
    </button>
  );
}

// 7-day pass/fail trail. Dots are positional — leftmost is 7 days ago,
// rightmost is today. Empty days render as a hairline so the trail
// keeps its width.
function WeekTrail({ dots }: { dots: ("pass" | "fail" | "mixed" | "none")[] }) {
  return (
    <div className="flex items-center gap-[3px]" aria-hidden>
      {dots.map((d, i) => {
        const cls =
          d === "pass"  ? "bg-status-pass"
          : d === "fail"  ? "bg-status-fail"
          : d === "mixed" ? "bg-status-warning"
          : "bg-border";
        return <span key={i} className={`h-1.5 w-1.5 rounded-full ${cls}`} />;
      })}
    </div>
  );
}

// ── Filter dropdown ─────────────────────────────────────────────────
//
// Native <select> dressed up — picks up keyboard + a11y for free, lays
// out smaller than a custom popup. The chevron is positioned absolute
// so it doesn't interfere with click-target.

interface FilterDropdownProps {
  icon: typeof Layers;
  label: string;
  value: string;
  options: { id: string; label: string }[];
  onChange: (v: string) => void;
}

function FilterDropdown({ icon: Icon, label, value, options, onChange }: FilterDropdownProps) {
  const current = options.find((o) => o.id === value);
  const isDefault = value === options[0]?.id;
  return (
    <div className="relative inline-flex items-center">
      <Icon className="absolute left-2 top-1/2 -translate-y-1/2 h-3 w-3 text-muted-foreground pointer-events-none" />
      <select
        value={value}
        onChange={(e) => onChange(e.target.value)}
        aria-label={label}
        className={`h-8 pl-6 pr-7 rounded-md text-[12px] font-medium bg-secondary/60 border border-transparent hover:border-status-purple/30 focus:border-status-purple/50 outline-none cursor-pointer transition-colors appearance-none ${
          isDefault ? "text-muted-foreground" : "text-foreground"
        }`}
      >
        {options.map((o) => (
          <option key={o.id} value={o.id} className="bg-background text-foreground">
            {o.label}
          </option>
        ))}
      </select>
      <ChevronDown className="absolute right-1.5 top-1/2 -translate-y-1/2 h-3 w-3 text-muted-foreground pointer-events-none" />
      {/* Screen-reader text confirms the current selection — visually
          implicit via the select itself. */}
      <span className="sr-only">{label}: {current?.label}</span>
    </div>
  );
}

// ── Deployment list (grouped or flat) ───────────────────────────────

interface DeploymentListProps {
  groups: { map: Map<string, Deployment[]>; order: string[] };
  grouped: boolean;
  projectName: (id: string | null | undefined) => string;
  expandedId: string | null;
  celebrating: Set<string>;
  onToggle: (d: Deployment) => void;
  onRetry: (d: Deployment) => void;
  onCancel: (d: Deployment) => void;
}

function DeploymentList({
  groups, grouped, projectName, expandedId, celebrating, onToggle, onRetry, onCancel,
}: DeploymentListProps) {
  if (!grouped) {
    // Flat — collapse every group into one stream.
    const flat: Deployment[] = [];
    groups.order.forEach((k) => flat.push(...(groups.map.get(k) ?? [])));
    return (
      <ul className="divide-y divide-border">
        {flat.map((d) => (
          <DeploymentRow
            key={d.id}
            d={d}
            expanded={expandedId === d.id}
            celebrating={celebrating.has(d.id)}
            onToggle={() => onToggle(d)}
            onRetry={() => onRetry(d)}
            onCancel={() => onCancel(d)}
          />
        ))}
      </ul>
    );
  }

  return (
    <div>
      {groups.order.map((key) => {
        const rows = groups.map.get(key) ?? [];
        if (rows.length === 0) return null;
        const name = key === "__unscoped" ? "Unscoped" : projectName(key);
        const summary = summarizeGroup(rows);
        return (
          <section key={key}>
            {/* Sticky project header — `top-0` sticks against the
                list container's scroll. The hairline + soft tint give
                it weight without making it a third visual layer. */}
            <header className="sticky top-0 z-10 px-6 lg:px-8 py-2 flex items-center gap-3 bg-card/85 backdrop-blur-md border-b border-border/70">
              <span className="text-[10px] uppercase tracking-[0.18em] text-muted-foreground/80">Project</span>
              <span className="text-[13px] font-semibold text-foreground tracking-tight">{name}</span>
              <span className="ml-auto flex items-center gap-3 text-[11px] text-muted-foreground">
                {summary.running > 0 && (
                  <span className="inline-flex items-center gap-1 text-status-info">
                    <span className="h-1.5 w-1.5 rounded-full bg-status-info animate-pulse" />
                    {summary.running} running
                  </span>
                )}
                {summary.failed > 0 && (
                  <span className="inline-flex items-center gap-1 text-status-fail">
                    <span className="h-1.5 w-1.5 rounded-full bg-status-fail" />
                    {summary.failed} failed
                  </span>
                )}
                <span className="font-mono tabular-nums">{rows.length} {rows.length === 1 ? "deploy" : "deploys"}</span>
              </span>
            </header>
            <ul className="divide-y divide-border">
              {rows.map((d) => (
                <DeploymentRow
                  key={d.id}
                  d={d}
                  expanded={expandedId === d.id}
                  celebrating={celebrating.has(d.id)}
                  onToggle={() => onToggle(d)}
                  onRetry={() => onRetry(d)}
                  onCancel={() => onCancel(d)}
                />
              ))}
            </ul>
          </section>
        );
      })}
    </div>
  );
}

// ── Deployment row ──────────────────────────────────────────────────

interface DeploymentRowProps {
  d: Deployment;
  expanded: boolean;
  celebrating: boolean;
  onToggle: () => void;
  onRetry: () => void;
  onCancel: () => void;
}

function DeploymentRow({ d, expanded, celebrating, onToggle, onRetry, onCancel }: DeploymentRowProps) {
  const meta = STATUS_META[d.status];
  const Icon = meta.icon;
  const isRunning = d.status === "RUNNING";
  const isFailed  = d.status === "FAILED" || d.status === "TIMEOUT";
  const canRetry  = isFailed && (d.error?.retryable !== false);
  const canCancel = meta.inflight;

  // Lazy-fetch the full approval (with execution log) only when the row
  // is expanded — `listDeployments` returns just the summary. While
  // expanded + the deployment is in flight, refetch every 2s to mirror
  // the apply log live.
  const [approval, setApproval] = useState<Approval | null>(null);
  const [logLoading, setLogLoading] = useState(false);
  useEffect(() => {
    if (!expanded) return;
    let alive = true;
    setLogLoading(true);
    const fetchOnce = () => {
      getApproval(d.approvalId)
        .then((a) => { if (alive) { setApproval(a); setLogLoading(false); } })
        .catch(() => { if (alive) setLogLoading(false); });
    };
    fetchOnce();
    if (!meta.inflight) return () => { alive = false; };
    const id = setInterval(fetchOnce, 2_000);
    return () => { alive = false; clearInterval(id); };
  }, [expanded, d.approvalId, meta.inflight]);

  // Breadcrumb target — best-effort parse of the target string. Falls
  // back to the raw target if we can't split it.
  const breadcrumb = useMemo(() => parseTargetBreadcrumb(d.target), [d.target]);

  return (
    <li className="relative">
      {celebrating && <ConfettiBurst pieces={36} durationMs={1500} />}

      {/* Severity-tinted left rail — 4px, status-coloured. Sits as a
          positioned span so the row content keeps its own padding
          rhythm. */}
      <span className={`absolute left-0 top-0 bottom-0 w-[3px] ${meta.rail}`} aria-hidden />

      <button
        onClick={onToggle}
        aria-expanded={expanded}
        className="w-full text-left px-6 lg:px-8 py-3.5 flex items-start gap-3 hover:bg-card/40 transition-colors group"
      >
        <span className={`mt-0.5 h-8 w-8 rounded-md flex items-center justify-center shrink-0 ${meta.badgeBg}`}>
          <Icon className={`h-4 w-4 ${meta.badgeText} ${isRunning ? "animate-spin" : ""}`} />
        </span>

        <div className="flex-1 min-w-0">
          <div className="flex items-center gap-2 flex-wrap">
            {/* Status badge — colored dot + label. Dot carries the
                signal; label is text the operator can scan. */}
            <span className={`inline-flex items-center gap-1.5 px-1.5 py-0.5 rounded text-[10px] uppercase tracking-wider ${meta.badgeBg} ${meta.badgeText}`}>
              <span className={`h-1.5 w-1.5 rounded-full ${meta.dot} ${isRunning ? "animate-pulse" : ""}`} />
              {meta.label}
            </span>
            <span className="text-[11px] text-muted-foreground font-mono">{d.actionType}</span>
          </div>

          {/* Breadcrumb target — own line, monospace, with subtle
              dividers. This is what the operator scans for "which
              resource group is this?". */}
          <div className="mt-1.5 flex items-center gap-1.5 text-[13px] font-mono text-foreground/90 truncate">
            {breadcrumb.map((seg, i) => (
              <span key={i} className="inline-flex items-center gap-1.5 truncate">
                {i > 0 && <ChevronRight className="h-3 w-3 text-muted-foreground/50 shrink-0" />}
                <span className={i === breadcrumb.length - 1 ? "text-foreground" : "text-muted-foreground"}>{seg}</span>
              </span>
            ))}
          </div>

          {d.error && (
            <div className="mt-2 flex items-start gap-2 rounded-md border border-status-fail/30 bg-status-fail/5 px-2 py-1.5 text-[11px]">
              <span className="text-status-fail shrink-0 mt-0.5" title="Deploy failed">
                <MatrixCat mood="sad" size={28} />
              </span>
              <div className="flex-1 min-w-0">
                <div className="font-medium text-status-fail">{d.error.reason}</div>
                <div className="text-muted-foreground mt-0.5">
                  <span className="text-foreground/70">Fix:</span> {d.error.fix_action}
                </div>
              </div>
            </div>
          )}

          {/* Metadata row — relative times + avatar + connection.
              Everything goes through a single divider character so it
              composes cleanly when fields are missing. */}
          <div className="mt-2 flex items-center gap-2 text-[11px] text-muted-foreground flex-wrap">
            {d.createdBy && <Avatar name={d.createdBy} />}
            <span className="inline-flex items-center gap-1">
              <Clock className="h-3 w-3" />
              {isRunning
                ? <>running for <span className="font-mono tabular-nums text-foreground/80">{relativeElapsed(d.createdAt)}</span></>
                : <>created <span className="font-mono tabular-nums">{relative(d.createdAt)}</span>{d.createdBy ? ` by ${d.createdBy}` : ""}</>}
            </span>
            {d.approvedAt && d.approvedAt !== d.createdAt && (
              <span className="inline-flex items-center gap-1">
                <span className="text-muted-foreground/40">·</span>
                <CheckCircle2 className="h-3 w-3" />
                approved <span className="font-mono tabular-nums">{relative(d.approvedAt)}</span>
                {d.approvedBy && ` · ${d.approvedBy}`}
              </span>
            )}
            {d.completedAt && d.durationMs && (
              <span className="inline-flex items-center gap-1">
                <span className="text-muted-foreground/40">·</span>
                ran for <span className="font-mono tabular-nums text-foreground/80">{formatDuration(d.durationMs)}</span>
              </span>
            )}
            {d.cloudConnectionId && (
              <span className="font-mono text-muted-foreground/70">
                <span className="text-muted-foreground/40">· </span>
                cn:{d.cloudConnectionId.slice(0, 8)}
              </span>
            )}
          </div>
        </div>

        {/* Right side — actions transition in/out via opacity/scale */}
        <div className="flex items-center gap-1.5 self-center shrink-0">
          {canRetry && (
            <button
              type="button"
              onClick={(e) => { e.stopPropagation(); e.preventDefault(); onRetry(); }}
              className="inline-flex items-center gap-1.5 px-2 py-1 rounded-md border border-status-warning/40 bg-status-warning/10 text-[11px] text-status-warning hover:bg-status-warning/20 transition-colors"
              title="Re-fire the executor on this deployment"
            >
              <RotateCcw className="h-3 w-3" />
              Retry
            </button>
          )}

          {canCancel && (
            <button
              type="button"
              onClick={(e) => { e.stopPropagation(); e.preventDefault(); onCancel(); }}
              className="inline-flex items-center gap-1.5 px-2 py-1 rounded-md border border-status-fail/40 bg-status-fail/10 text-[11px] text-status-fail hover:bg-status-fail/20 transition-colors"
              title="Stop this deploy at the next stage boundary (within ~30s)"
            >
              <Square className="h-3 w-3" />
              Cancel
            </button>
          )}

          {expanded ? (
            <ChevronDown className="h-4 w-4 text-foreground shrink-0" />
          ) : (
            <ChevronRight className="h-4 w-4 text-muted-foreground group-hover:text-foreground transition-colors shrink-0" />
          )}
        </div>
      </button>

      {expanded && (
        <ExpandedPanel
          d={d}
          approval={approval}
          loading={logLoading && approval === null}
        />
      )}
    </li>
  );
}

// ── Expanded panel: apply log + plan diff + resources tabs ──────────

interface ExpandedPanelProps {
  d: Deployment;
  approval: Approval | null;
  loading: boolean;
}

function ExpandedPanel({ d, approval, loading }: ExpandedPanelProps) {
  type TabId = "log" | "diff" | "resources" | "report";
  const [tab, setTab] = useState<TabId>(d.error ? "log" : "log");
  const toast = useToast();
  const lines = approval?.execution?.lines ?? [];
  const diff = approval?.diff ?? "";
  const resources = useMemo(() => extractResources(diff, lines), [diff, lines]);

  const copyPermalink = async () => {
    try {
      await navigator.clipboard.writeText(window.location.href);
      toast.push({ kind: "success", title: "Link copied", body: "Paste this URL to point a teammate at this deploy." });
    } catch {
      toast.push({ kind: "error", title: "Couldn't copy link", body: "Browser blocked the clipboard." });
    }
  };

  return (
    // 200ms ease-out reveal — height auto via CSS keyframe, opacity
    // fades the content. We avoid `transition-all` on auto-height
    // because the browser can't animate to "auto"; the keyframe is
    // explicit instead.
    <div className="bg-card/40 border-t border-border animate-expand">
      <div className="px-6 lg:px-8 pt-3 pb-4">
        {/* Tabs + meta strip */}
        <div className="flex items-center justify-between flex-wrap gap-2 mb-3">
          <div className="inline-flex items-center gap-0.5 rounded-md bg-secondary/60 p-0.5">
            {([
              { id: "log",       label: "Apply log",         icon: Activity, count: lines.length },
              { id: "diff",      label: "Plan diff",         icon: GitCommit, count: diff ? diff.split("\n").length : 0 },
              { id: "resources", label: "Resources affected", icon: FileText, count: resources.length },
              { id: "report",    label: "Deploy report",      icon: FileText, count: 0 },
            ] as { id: TabId; label: string; icon: typeof Activity; count: number }[]).map((t) => {
              const active = tab === t.id;
              const Icon = t.icon;
              return (
                <button
                  key={t.id}
                  onClick={() => setTab(t.id)}
                  className={`inline-flex items-center gap-1.5 px-2.5 py-1 rounded text-[12px] font-medium transition-colors ${
                    active
                      ? "bg-background text-foreground shadow-sm"
                      : "text-muted-foreground hover:text-foreground"
                  }`}
                >
                  <Icon className="h-3 w-3" />
                  {t.label}
                  {t.count > 0 && (
                    <span className={`font-mono tabular-nums text-[10px] ${active ? "text-muted-foreground" : "text-muted-foreground/60"}`}>
                      {t.count}
                    </span>
                  )}
                </button>
              );
            })}
          </div>

          <div className="flex items-center gap-2 text-[11px] text-muted-foreground">
            {approval?.id && (
              <span className="font-mono">approval <span className="text-foreground/70">{approval.id.slice(0, 12)}</span></span>
            )}
            {approval?.git?.commit_url && (
              <a href={approval.git.commit_url} target="_blank" rel="noreferrer" className="inline-flex items-center gap-1 text-status-info hover:underline">
                <GitCommit className="h-3 w-3" /> commit
              </a>
            )}
            {approval?.git?.pr_url && (
              <a href={approval.git.pr_url} target="_blank" rel="noreferrer" className="inline-flex items-center gap-1 text-status-info hover:underline">
                <Link2 className="h-3 w-3" /> PR
              </a>
            )}
            <button
              onClick={copyPermalink}
              className="inline-flex items-center gap-1 hover:text-foreground transition-colors"
              title="Copy a link to this deploy"
            >
              <Copy className="h-3 w-3" />
              Copy link
            </button>
          </div>
        </div>

        {/* Tab body */}
        {loading ? (
          <div className="flex items-center gap-2 text-xs text-muted-foreground py-3">
            <Loader2 className="h-3.5 w-3.5 animate-spin" /> Loading apply log…
          </div>
        ) : !approval ? (
          <div className="text-[11px] text-muted-foreground py-2">
            Couldn't load the underlying approval. It may have been deleted.
          </div>
        ) : tab === "log" ? (
          lines.length > 0 ? (
            <LogBlock lines={lines} />
          ) : (
            <div className="text-[11px] text-muted-foreground italic py-2">
              No execution log yet — the executor hasn't started, or this deployment was in mock mode.
            </div>
          )
        ) : tab === "diff" ? (
          diff ? (
            <DiffBlock diff={diff} />
          ) : (
            <div className="text-[11px] text-muted-foreground italic py-2">
              No plan diff captured for this deployment.
            </div>
          )
        ) : tab === "resources" ? (
          <ResourcesList resources={resources} />
        ) : (
          // Auto-doc tab — comprehensive markdown report rendered inline
          // and downloadable. Pinned to the architecture; doubles as the
          // per-arch change-management artefact.
          <DeployReport deployment={d} approval={approval} resources={resources} />
        )}
      </div>
    </div>
  );
}

// Apply log — monospace, syntax-tinted line markers. We don't try to
// be a full ANSI parser; we just paint the prefixes that matter:
//   $ ...                shell prompts → muted slate
//   [matrix] ...         agent narration → indigo
//   error / failed / ✗   → rose
//   ✓ / SUCCESS / Apply complete → green
function LogBlock({ lines }: { lines: string[] }) {
  return (
    <pre className="text-[11.5px] font-mono leading-[1.55] bg-background/80 border border-border rounded-md p-3 max-h-96 overflow-auto whitespace-pre-wrap">
      {lines.map((line, i) => (
        <div key={i} className={lineTone(line)}>
          {line || " "}
        </div>
      ))}
    </pre>
  );
}

function lineTone(line: string): string {
  const l = line.trim();
  if (!l) return "text-muted-foreground";
  if (l.startsWith("$")) return "text-muted-foreground";
  if (l.startsWith("[matrix]") || l.startsWith("[infra]") || l.startsWith("[agent]")) return "text-status-purple";
  if (/^(error|failed|fatal|panic|✗|❌)/i.test(l)) return "text-status-fail";
  if (/(error|failed|fatal):/i.test(l)) return "text-status-fail";
  if (/^(✓|✔|success|apply complete|deployment succeeded)/i.test(l)) return "text-status-pass";
  if (/^(warning|warn|⚠)/i.test(l)) return "text-status-warning";
  if (/^(plan|init|apply|destroy)\b/i.test(l)) return "text-status-info";
  return "text-foreground/85";
}

// Plan diff — same monospace block, but we tint `+` / `-` / `~` lines
// the way terraform does, so the operator's existing terraform-eye
// works on it.
function DiffBlock({ diff }: { diff: string }) {
  const lines = diff.split("\n");
  return (
    <pre className="text-[11.5px] font-mono leading-[1.55] bg-background/80 border border-border rounded-md p-3 max-h-96 overflow-auto whitespace-pre-wrap">
      {lines.map((line, i) => {
        const t = line.trim();
        let cls = "text-foreground/85";
        if (t.startsWith("+")) cls = "text-status-pass";
        else if (t.startsWith("-")) cls = "text-status-fail";
        else if (t.startsWith("~")) cls = "text-status-warning";
        else if (t.startsWith("#")) cls = "text-muted-foreground";
        return <div key={i} className={cls}>{line || " "}</div>;
      })}
    </pre>
  );
}

// Resources affected — extracted from the diff or, failing that, from
// "module.X.azurerm_*" mentions in the log. We dedupe, then render as
// a compact list with the resource type as a small left-tag.
function ResourcesList({ resources }: { resources: { type: string; name: string }[] }) {
  if (resources.length === 0) {
    return (
      <div className="text-[11px] text-muted-foreground italic py-2">
        No discrete resources parsed from this deploy.
      </div>
    );
  }
  return (
    <ul className="grid grid-cols-1 md:grid-cols-2 gap-1.5">
      {resources.map((r, i) => (
        <li
          key={`${r.type}.${r.name}.${i}`}
          className="flex items-center gap-2 px-2 py-1.5 rounded border border-border/60 bg-background/40 text-[11.5px]"
        >
          <span className="font-mono text-[10px] uppercase tracking-wider text-muted-foreground px-1.5 py-0.5 rounded bg-secondary/60">
            {prettyResourceType(r.type)}
          </span>
          <span className="font-mono text-foreground/90 truncate">{r.name}</span>
        </li>
      ))}
    </ul>
  );
}

// ── Avatar — initials chip from "name email@example.com" or "name". ──
function Avatar({ name }: { name: string }) {
  const initials = name
    .replace(/[<>"@].*/g, "")
    .trim()
    .split(/[\s.]+/)
    .filter(Boolean)
    .slice(0, 2)
    .map((s) => s[0]?.toUpperCase())
    .join("") || "?";
  // Deterministic tint by initial — keeps the same person the same
  // colour across rows.
  const palette = [
    "bg-status-info/20 text-status-info",
    "bg-status-pass/20 text-status-pass",
    "bg-status-purple/20 text-status-purple",
    "bg-status-warning/20 text-status-warning",
  ];
  const tint = palette[(initials.charCodeAt(0) ?? 0) % palette.length];
  return (
    <span
      className={`inline-flex items-center justify-center h-4 w-4 rounded-full text-[9px] font-semibold font-mono ${tint}`}
      title={name}
    >
      {initials}
    </span>
  );
}

// ── Helpers ─────────────────────────────────────────────────────────

function relative(iso: string): string {
  const diff = Date.now() - new Date(iso).getTime();
  const min = Math.round(diff / 60_000);
  if (min < 1) return "just now";
  if (min < 60) return `${min}m ago`;
  const hr = Math.round(min / 60);
  if (hr < 24) return `${hr}h ago`;
  const day = Math.round(hr / 24);
  return `${day}d ago`;
}

// "Running for 2m17s" — used on inflight rows, updates every poll.
function relativeElapsed(iso: string): string {
  const diff = Math.max(0, Date.now() - new Date(iso).getTime());
  const s = Math.floor(diff / 1000);
  if (s < 60) return `${s}s`;
  const m = Math.floor(s / 60);
  const rs = s % 60;
  if (m < 60) return rs ? `${m}m ${rs}s` : `${m}m`;
  const h = Math.floor(m / 60);
  const rm = m % 60;
  return rm ? `${h}h ${rm}m` : `${h}h`;
}

function formatDuration(ms: number): string {
  if (ms < 1000) return `${ms}ms`;
  const s = Math.round(ms / 1000);
  if (s < 60) return `${s}s`;
  const m = Math.floor(s / 60);
  const rs = s % 60;
  return rs ? `${m}m ${rs}s` : `${m}m`;
}

function rangeStartMs(range: DateRange, now: number): number | null {
  if (range === "all") return null;
  const d = new Date(now);
  if (range === "today") {
    d.setHours(0, 0, 0, 0);
    return d.getTime();
  }
  if (range === "week") return now - 7 * 24 * 60 * 60 * 1000;
  if (range === "month") return now - 30 * 24 * 60 * 60 * 1000;
  return null;
}

// Best-effort target → breadcrumb. Backend conventions seen so far:
//   "rg-prod-eu/aks-prod-eu/system-pool"   → rg-prod-eu ▸ aks-prod-eu ▸ system-pool
//   "module.aks.azurerm_kubernetes_cluster.this" → module.aks ▸ azurerm_kubernetes_cluster ▸ this
//   "matrix/payments/aks-prod-eu" → matrix ▸ payments ▸ aks-prod-eu
// If we can't split it, return [target].
function parseTargetBreadcrumb(target: string): string[] {
  if (!target) return ["(no target)"];
  if (target.includes("/")) return target.split("/").filter(Boolean);
  if (target.includes(".")) {
    const segs = target.split(".");
    // Collapse the leading "module." prefix into a single segment.
    if (segs[0] === "module" && segs.length >= 2) {
      return [`module.${segs[1]}`, ...segs.slice(2)];
    }
    return segs;
  }
  return [target];
}

// Extract resources from a TF plan diff. Looks for `resource "type" "name"`,
// `# module.X.azurerm_*.name will be ...`, or `+ resource "type" "name"`.
function extractResources(diff: string, lines: string[]): { type: string; name: string }[] {
  const out = new Map<string, { type: string; name: string }>();
  const pushIf = (type: string, name: string) => {
    const key = `${type}::${name}`;
    if (!out.has(key)) out.set(key, { type, name });
  };

  const re1 = /(?:^|\s)#\s+([\w.]+\.)?(azurerm_[a-z0-9_]+|aws_[a-z0-9_]+|google_[a-z0-9_]+|kubernetes_[a-z0-9_]+)\.([a-zA-Z0-9_-]+)\s/g;
  const re2 = /resource\s+"([\w-]+)"\s+"([\w-]+)"/g;

  const scan = (s: string) => {
    let m;
    while ((m = re1.exec(s)) !== null) pushIf(m[2], m[3]);
    while ((m = re2.exec(s)) !== null) pushIf(m[1], m[2]);
  };
  scan(diff);
  lines.forEach((l) => scan(l));

  return Array.from(out.values()).slice(0, 50);
}

function prettyResourceType(t: string): string {
  // azurerm_kubernetes_cluster → aks · kubernetes_cluster
  if (t.startsWith("azurerm_")) return "az · " + t.slice("azurerm_".length);
  if (t.startsWith("aws_"))     return "aws · " + t.slice("aws_".length);
  if (t.startsWith("google_"))  return "gcp · " + t.slice("google_".length);
  if (t.startsWith("kubernetes_")) return "k8s · " + t.slice("kubernetes_".length);
  return t;
}

// ── Hero stats computation ──────────────────────────────────────────

interface ComputedStats {
  total: number;
  inflight: number;
  running: number;
  queued: number;
  failedToday: number;
  weekTotal: number;
  weekSuccess: number;
  successPctLabel: string;
  weekDots: ("pass" | "fail" | "mixed" | "none")[];
  medianDurationLabel: string;
  medianSampleCount: number;
}

function computeStats(rows: Deployment[]): ComputedStats {
  const now = Date.now();
  const todayStart = new Date(now); todayStart.setHours(0, 0, 0, 0);
  const weekStart = now - 7 * 24 * 60 * 60 * 1000;

  let inflight = 0, running = 0, queued = 0, failedToday = 0;
  let weekTotal = 0, weekSuccess = 0;
  const durations: number[] = [];

  // 7-day dots — leftmost is 6 days ago, rightmost is today.
  const dayBuckets: { pass: number; fail: number }[] = Array.from({ length: 7 }, () => ({ pass: 0, fail: 0 }));

  for (const d of rows) {
    const meta = STATUS_META[d.status];
    if (meta.inflight) {
      inflight++;
      if (d.status === "RUNNING") running++;
      else queued++;
    }
    const created = new Date(d.createdAt).getTime();
    if (d.status === "FAILED" && created >= todayStart.getTime()) failedToday++;
    if (created >= weekStart) {
      const isTerminal = !meta.inflight && d.status !== "DENIED";
      if (isTerminal) {
        weekTotal++;
        if (d.status === "SUCCESS") weekSuccess++;
      }
      // Bucket index 6 = today, 0 = 6 days ago.
      const daysAgo = Math.floor((now - created) / (24 * 60 * 60 * 1000));
      const bucketIdx = 6 - Math.min(6, Math.max(0, daysAgo));
      if (d.status === "SUCCESS") dayBuckets[bucketIdx].pass++;
      else if (d.status === "FAILED") dayBuckets[bucketIdx].fail++;
    }
    if (d.durationMs && (d.status === "SUCCESS" || d.status === "FAILED")) {
      durations.push(d.durationMs);
    }
  }

  const weekDots = dayBuckets.map((b): "pass" | "fail" | "mixed" | "none" => {
    if (b.pass === 0 && b.fail === 0) return "none";
    if (b.fail === 0) return "pass";
    if (b.pass === 0) return "fail";
    return "mixed";
  });

  durations.sort((a, b) => a - b);
  const median = durations.length === 0
    ? null
    : durations[Math.floor(durations.length / 2)];

  return {
    total: rows.length,
    inflight,
    running,
    queued,
    failedToday,
    weekTotal,
    weekSuccess,
    successPctLabel: weekTotal === 0 ? "—" : `${Math.round((weekSuccess / weekTotal) * 100)}%`,
    weekDots,
    medianDurationLabel: median === null ? "—" : formatDuration(median),
    medianSampleCount: durations.length,
  };
}

function summarizeGroup(rows: Deployment[]): { running: number; failed: number } {
  let running = 0, failed = 0;
  for (const d of rows) {
    if (d.status === "RUNNING" || d.status === "APPROVED" || d.status === "PENDING_APPROVAL") running++;
    if (d.status === "FAILED" || d.status === "TIMEOUT") failed++;
  }
  return { running, failed };
}
