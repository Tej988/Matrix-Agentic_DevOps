// Observability dashboard — orchestrator.
//
// State + data flow lives here; every panel is imported from
// ./panels.tsx and every chart from ./charts.tsx. Aggregation
// helpers are in ./rg-agg.ts (pure, no state).
//
// Layout (top → bottom):
//   1. Hero + section switcher (ModuleShell)
//   2. SubscriptionBar        — pick + refresh
//   3. HealthScorecard        — 4 tiles (Available / Degraded / …)
//   4. ChartsRow              — alerts-by-severity + alerts-per-hour + health-by-RG
//   5. ResourceGroupTable     — one row per RG; click to filter
//   6. RgFilterBanner         — visible when a RG is selected
//   7. MetricsGrid            — per-resource spark-lines for the top 6 in scope
//   8. ObservabilityInsightsPanel — insights + Apply → Approval Inbox
//   9. ActiveAlertsPanel      — top 8 firing
//  10. ActivityFeed           — last 24h significant events
//
// Every panel below section 5 respects the RG filter — pass the
// filtered reports (from ./rg-agg helpers) so the entire drilldown
// stays consistent.

import { useEffect, useMemo, useState } from "react";
import { Link } from "react-router-dom";
import { Gauge } from "lucide-react";
import { ModuleShell, type ShellSection } from "../_shared/ModuleShell";
import { useActiveArchitecture, CLOUD_META } from "../../lib/projects";
import { listConnections } from "../../lib/api/cloud-connect";
import type { ConnectionInfo } from "../cloud-assessment/cloud-assessment-types";
import type { Cloud } from "../../components/arch-editor/types";
import {
  getHealth, getAlerts, getRules, getActivity, rankInsights,
  type HealthReport, type AlertsReport, type RulesReport, type ActivityReport,
  type InsightsReport, type ResourceHealth, type AvailabilityState,
} from "../../lib/api/observability";
import {
  aggregateByRg,
  filterHealthByRgs, filterAlertsByRgs, filterRulesByRgs, filterActivityByRgs,
  pickResourcesForMetrics,
} from "./rg-agg";
import {
  SubscriptionBar, HealthScorecard, ChartsRow, SecondaryChartsRow,
  ResourceGroupTable, RgFilterBanner, MetricsGrid,
  ObservabilityInsightsPanel, ActiveAlertsPanel, ActivityFeed,
  MetricsDrilldownDrawer, AvailabilityDrilldownModal,
} from "./panels";

type Section = "overview";

export default function Observability() {
  // useActiveArchitecture() returns `ActiveArchitecture | null` directly.
  // Destructuring `.sel` off it would either NPE on null or silently
  // give undefined — matches Cost Optimization's usage pattern.
  const sel = useActiveArchitecture();
  const [active, setActive] = useState<Section>("overview");
  // Cloud lives on the Project row, not on Architecture — same as
  // Cost Optimization. Architecture only carries the canvas + arch id.
  const archCloud: Cloud = sel?.project.cloud ?? "azure";
  const cloud: "azure" | "aws" = archCloud === "aws" ? "aws" : "azure";

  // ── Cloud connections + active-sub picker ─────────────────
  // listConnections is scoped per-project on the wire (see the
  // API docs on withProject). No project selected → no fetch.
  const [connections, setConnections] = useState<ConnectionInfo[]>([]);
  const [activeConnId, setActiveConnId] = useState<string | null>(null);
  const projectId = sel?.project.id;
  const preferredConnId = sel?.project.cloudConnectionId;
  useEffect(() => {
    if (!projectId) { setConnections([]); setActiveConnId(null); return; }
    let alive = true;
    listConnections(projectId)
      .then((r) => {
        if (!alive) return;
        // ConnectionList { connections: ConnectionInfo[] } — not an array.
        const list = r?.connections ?? [];
        setConnections(list);
        const preferred = preferredConnId
          ? list.find((c) => c.id === preferredConnId)
          : null;
        setActiveConnId(preferred?.id ?? list[0]?.id ?? null);
      })
      .catch(() => { if (alive) setConnections([]); });
    return () => { alive = false; };
  }, [projectId, preferredConnId]);
  const activeConn = useMemo<ConnectionInfo | null>(
    () => connections.find((c) => c.id === activeConnId) ?? null,
    [connections, activeConnId],
  );
  const subscriptionId = activeConn?.subscription_id ?? "";

  // ── Data plane fetches ────────────────────────────────────
  const [health, setHealth] = useState<HealthReport | null>(null);
  const [alerts, setAlerts] = useState<AlertsReport | null>(null);
  const [rules, setRules] = useState<RulesReport | null>(null);
  const [activity, setActivity] = useState<ActivityReport | null>(null);
  const [loading, setLoading] = useState(false);
  const [refreshTick, setRefreshTick] = useState(0);

  useEffect(() => {
    if (!subscriptionId || archCloud === "gcp") {
      setHealth(null); setAlerts(null); setRules(null); setActivity(null);
      return;
    }
    let alive = true;
    setLoading(true);
    Promise.all([
      getHealth(subscriptionId, cloud).catch(() => null),
      getAlerts(subscriptionId, cloud).catch(() => null),
      getRules(subscriptionId, cloud).catch(() => null),
      getActivity(subscriptionId, cloud).catch(() => null),
    ]).then(([h, a, r, ev]) => {
      if (!alive) return;
      setHealth(h); setAlerts(a); setRules(r); setActivity(ev);
      setLoading(false);
    });
    return () => { alive = false; };
  }, [subscriptionId, cloud, archCloud, refreshTick]);

  // ── RG filter (multi-select) ─────────────────────────────
  // Clear the RG filter whenever the sub changes — RGs don't
  // cross subs so a stale filter would produce empty panels.
  // Selection is always sorted so equal contents === equal
  // reference-in-order across renders (helps useMemo cache hits).
  const [selectedRgs, setSelectedRgs] = useState<readonly string[]>([]);
  useEffect(() => { setSelectedRgs([]); }, [subscriptionId]);

  const toggleRg = (rg: string) => {
    setSelectedRgs((prev) =>
      prev.includes(rg)
        ? prev.filter((x) => x !== rg)
        : [...prev, rg].sort(),
    );
  };

  const filteredHealth   = useMemo(() => filterHealthByRgs(health, selectedRgs), [health, selectedRgs]);
  const filteredAlerts   = useMemo(() => filterAlertsByRgs(alerts, selectedRgs), [alerts, selectedRgs]);
  const filteredRules    = useMemo(() => filterRulesByRgs(rules, selectedRgs),   [rules, selectedRgs]);
  const filteredActivity = useMemo(() => filterActivityByRgs(activity, selectedRgs), [activity, selectedRgs]);

  // Aggregate the UNFILTERED reports so the RG table always shows every RG.
  const allRgs = useMemo(() => aggregateByRg(health, alerts, rules, activity),
                         [health, alerts, rules, activity]);

  // "Only my architecture's RGs" toggle — matches RGs by substring
  // against the arch's workload name (usually the first vnet name,
  // which is what cafRg uses to derive RG names in terraform-gen).
  // Substring instead of exact-match because the arch may not be
  // deployed yet, or the RG naming may vary slightly per env.
  const archWorkload = sel?.architecture.arch?.vnets?.[0]?.name ?? "";
  const [archOnly, setArchOnly] = useState(false);
  useEffect(() => { setArchOnly(false); }, [subscriptionId]);
  const rgs = useMemo(() => {
    if (!archOnly || !archWorkload) return allRgs;
    const q = archWorkload.toLowerCase();
    return allRgs.filter((r) => r.name.toLowerCase().includes(q));
  }, [allRgs, archOnly, archWorkload]);

  const allRgNames = useMemo(() => rgs.map((r) => r.name).sort(), [rgs]);

  // Metrics drilldown — top-N metric-emitting resources in the
  // current scope. Anything whose type Azure Monitor doesn't emit
  // for gets filtered inside pickResourcesForMetrics; we count how
  // many were skipped so the panel can honestly tell the operator
  // "6 shown, 14 hidden (their type emits no metrics)".
  const metricsResources = useMemo(
    () => pickResourcesForMetrics(filteredHealth, filteredAlerts, filteredRules, 6),
    [filteredHealth, filteredAlerts, filteredRules],
  );
  const hiddenNoMetrics = useMemo(() => {
    const all = filteredHealth?.resources ?? [];
    return all.filter((r) => r.supports_metrics === false).length;
  }, [filteredHealth]);

  // Drawer state — one resource open at a time. Cleared on sub
  // change so a stale resource id from another sub can't linger.
  const [drilldown, setDrilldown] = useState<ResourceHealth | null>(null);
  useEffect(() => { setDrilldown(null); }, [subscriptionId]);

  // Health-tile drilldown modal. Clicking a scorecard tile opens a
  // modal listing every resource in that state; clicking a row in
  // the modal forwards to the metrics drawer above (closing the
  // modal first so both aren't stacked).
  const [tileState, setTileState] = useState<AvailabilityState | null>(null);
  useEffect(() => { setTileState(null); }, [subscriptionId]);
  const tileResources = useMemo(() => {
    if (!tileState) return [];
    const src = filteredHealth?.resources ?? [];
    return src.filter((r) => r.availability_state === tileState);
  }, [tileState, filteredHealth]);

  // ── Insights (server-ranked from the filtered reports) ────
  const [insights, setInsights] = useState<InsightsReport | null>(null);
  const [insightsLoading, setInsightsLoading] = useState(false);
  useEffect(() => {
    if (!subscriptionId) return;
    if (!filteredHealth && !filteredAlerts && !filteredRules && !filteredActivity) return;
    let alive = true;
    setInsightsLoading(true);
    rankInsights({
      subscriptionId,
      cloud,
      health: filteredHealth,
      alerts: filteredAlerts,
      rules: filteredRules,
      activity: filteredActivity,
    })
      .then((r) => { if (alive) { setInsights(r); setInsightsLoading(false); } })
      .catch(() => { if (alive) { setInsights(null); setInsightsLoading(false); } });
    return () => { alive = false; };
  }, [subscriptionId, cloud, filteredHealth, filteredAlerts, filteredRules, filteredActivity]);

  const sections: ShellSection[] = [
    { id: "overview", label: "Overview", icon: Gauge, group: "Observability" },
  ];

  return (
    <ModuleShell
      title="Observability"
      icon={Gauge}
      sections={sections}
      active={active}
      onSelect={(s) => setActive(s as Section)}
      hero={{
        eyebrow: "OPERATE · OBSERVABILITY",
        title: "See it, then fix it — with approval.",
        description:
          "Live Azure Resource Health, active alerts, and configured rules — sliced by subscription + resource group. Findings turn into GitOps PRs via the Approval Inbox.",
        icon: Gauge,
        accent: "var(--color-agent-monitoring)",
      }}
    >
      <div className="mb-4">
        <h1 className="text-xl font-semibold tracking-tight">Overview</h1>
        <p className="text-muted-foreground text-sm mt-0.5">
          {sel ? (
            <>{sel.project.name} / {sel.architecture.name} · {CLOUD_META[archCloud].label}</>
          ) : (
            <>Sample target — <Link to="/" className="underline hover:text-foreground">open a project</Link> to observe yours.</>
          )}
        </p>
      </div>

      <div className="flex flex-col gap-4">
        <SubscriptionBar
          connections={connections}
          activeConnId={activeConnId}
          onChange={setActiveConnId}
          onRefresh={() => setRefreshTick((t) => t + 1)}
          loading={loading}
          lastScanned={health?.scanned_at ?? null}
          archWorkload={archWorkload}
          archOnly={archOnly}
          onArchOnlyChange={setArchOnly}
        />

        <HealthScorecard
          report={filteredHealth}
          loading={loading}
          onTileClick={setTileState}
        />

        <ChartsRow alerts={filteredAlerts} rgs={rgs} />

        <SecondaryChartsRow
          health={filteredHealth}
          rules={filteredRules}
          activity={filteredActivity}
        />

        <ResourceGroupTable
          rgs={rgs}
          selected={selectedRgs}
          onToggle={toggleRg}
          onSelectAll={() => setSelectedRgs(allRgNames)}
          onClear={() => setSelectedRgs([])}
        />

        <RgFilterBanner selected={selectedRgs} onClear={() => setSelectedRgs([])} />

        <MetricsGrid
          resources={metricsResources}
          subscriptionId={subscriptionId}
          onOpen={setDrilldown}
          hiddenNoMetrics={hiddenNoMetrics}
        />

        <ObservabilityInsightsPanel
          report={insights}
          loading={insightsLoading}
          subscriptionId={subscriptionId}
          projectId={sel?.project.id ?? null}
          architectureId={sel?.architecture.id ?? null}
        />

        <ActiveAlertsPanel report={filteredAlerts} />

        <ActivityFeed report={filteredActivity} />
      </div>

      {/* Metrics drilldown drawer — rendered outside the flex column so
          it fixed-positions to the viewport, not the content column. */}
      {drilldown && (
        <MetricsDrilldownDrawer
          resource={drilldown}
          subscriptionId={subscriptionId}
          health={health}
          alerts={alerts}
          rules={rules}
          activity={activity}
          onClose={() => setDrilldown(null)}
        />
      )}

      {/* Availability drilldown modal — opens when a Resource-health tile
          is clicked. Click a row here → close modal + open metrics drawer,
          reusing the same drilldown surface. */}
      {tileState && (
        <AvailabilityDrilldownModal
          state={tileState}
          resources={tileResources}
          onClose={() => setTileState(null)}
          onPickResource={(r) => {
            setTileState(null);
            setDrilldown(r);
          }}
        />
      )}
    </ModuleShell>
  );
}
