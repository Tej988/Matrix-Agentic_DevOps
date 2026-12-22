// Resource-group aggregation for the Observability dashboard.
//
// Rolls the four data planes (health, alerts, rules, activity) up
// into a per-RG summary the dashboard renders as a sortable table.
// Also exposes filter helpers so the child panels can be scoped to a
// single RG when the operator drills in.
//
// All helpers are pure — no fetches, no state — so they're cheap to
// call on every render.

import type {
  HealthReport, AlertsReport, RulesReport, ActivityReport,
  ResourceHealth, ActiveAlert, AlertRule, ActivityEvent,
  AvailabilityState, Severity,
} from "../../lib/api/observability";

// ── Parsers ─────────────────────────────────────────────────────

/** `/subscriptions/{id}/resourceGroups/{rg}/providers/...` → `{rg}`.
 *  Case-insensitive segment match; returns `""` when the id is not
 *  a resource-scoped ARM id (e.g. sub-scoped rules land as `""`). */
export function rgFromResourceId(rid: string): string {
  if (!rid) return "";
  const parts = rid.split("/");
  for (let i = 0; i < parts.length; i++) {
    if (parts[i].toLowerCase() === "resourcegroups" && i + 1 < parts.length) {
      return parts[i + 1];
    }
  }
  return "";
}

/** `/subscriptions/{id}/...` → `{id}`. Returns `""` when absent. */
export function subFromResourceId(rid: string): string {
  const parts = rid.split("/");
  for (let i = 0; i < parts.length; i++) {
    if (parts[i].toLowerCase() === "subscriptions" && i + 1 < parts.length) {
      return parts[i + 1];
    }
  }
  return "";
}

// ── Per-RG rollup ───────────────────────────────────────────────

export interface RgSummary {
  name: string;
  resource_count: number;
  health_counts: Partial<Record<AvailabilityState, number>>;
  firing_count: number;
  firing_by_severity: Partial<Record<Severity, number>>;
  rule_count: number;
  noisy_rule_count: number;
  failed_activity_24h: number;
}

/** Build a per-RG summary from the four fetched reports. Each report
 *  may be null (loading / stubbed) — the aggregator skips gracefully. */
export function aggregateByRg(
  health: HealthReport | null,
  alerts: AlertsReport | null,
  rules: RulesReport | null,
  activity: ActivityReport | null,
): RgSummary[] {
  const bag = new Map<string, RgSummary>();
  const ensure = (rg: string): RgSummary => {
    let row = bag.get(rg);
    if (!row) {
      row = {
        name: rg,
        resource_count: 0,
        health_counts: {},
        firing_count: 0,
        firing_by_severity: {},
        rule_count: 0,
        noisy_rule_count: 0,
        failed_activity_24h: 0,
      };
      bag.set(rg, row);
    }
    return row;
  };

  for (const r of health?.resources ?? []) {
    const rg = rgFromResourceId(r.resource_id);
    if (!rg) continue;
    const row = ensure(rg);
    row.resource_count += 1;
    row.health_counts[r.availability_state] =
      (row.health_counts[r.availability_state] ?? 0) + 1;
  }

  for (const a of alerts?.firing ?? []) {
    const rg = rgFromResourceId(a.target_resource);
    if (!rg) continue;
    const row = ensure(rg);
    row.firing_count += 1;
    row.firing_by_severity[a.severity] =
      (row.firing_by_severity[a.severity] ?? 0) + 1;
  }

  for (const r of rules?.rules ?? []) {
    for (const t of r.target_resource_ids ?? []) {
      const rg = rgFromResourceId(t);
      if (!rg) continue;
      const row = ensure(rg);
      row.rule_count += 1;
      if ((r.fired_last_24h ?? 0) >= 20) row.noisy_rule_count += 1;
    }
  }

  for (const e of activity?.events ?? []) {
    if (e.status !== "Failed") continue;
    const rg = rgFromResourceId(e.resource_id);
    if (!rg) continue;
    const row = ensure(rg);
    row.failed_activity_24h += 1;
  }

  // Sort: most-broken first (unavailable → degraded → firing count → name).
  return Array.from(bag.values()).sort((a, b) => {
    const scoreA =
      (a.health_counts.Unavailable ?? 0) * 100 +
      (a.health_counts.Degraded ?? 0) * 10 +
      a.firing_count;
    const scoreB =
      (b.health_counts.Unavailable ?? 0) * 100 +
      (b.health_counts.Degraded ?? 0) * 10 +
      b.firing_count;
    if (scoreA !== scoreB) return scoreB - scoreA;
    return a.name.localeCompare(b.name);
  });
}

// ── Filters (multi-RG) ─────────────────────────────────────────
//
// All four filters accept a `readonly string[]` selection. An empty
// array means "no filter" — pass the report through unchanged so
// downstream panels always see something to render. When items are
// present, we build a Set once for O(1) membership checks across
// potentially thousands of resources.

function _rgSet(rgs: readonly string[]): Set<string> | null {
  if (rgs.length === 0) return null;
  return new Set(rgs);
}

export function filterHealthByRgs(r: HealthReport | null, rgs: readonly string[]): HealthReport | null {
  if (!r) return null;
  const set = _rgSet(rgs);
  if (!set) return r;
  const resources = r.resources.filter((x) => set.has(rgFromResourceId(x.resource_id)));
  const counts: Partial<Record<AvailabilityState, number>> = {};
  for (const x of resources) counts[x.availability_state] = (counts[x.availability_state] ?? 0) + 1;
  return { ...r, resources, counts };
}

export function filterAlertsByRgs(r: AlertsReport | null, rgs: readonly string[]): AlertsReport | null {
  if (!r) return null;
  const set = _rgSet(rgs);
  if (!set) return r;
  const firing = r.firing.filter((x) => set.has(rgFromResourceId(x.target_resource)));
  const counts_by_severity: Partial<Record<Severity, number>> = {};
  for (const x of firing) counts_by_severity[x.severity] = (counts_by_severity[x.severity] ?? 0) + 1;
  return { ...r, firing, counts_by_severity };
}

export function filterRulesByRgs(r: RulesReport | null, rgs: readonly string[]): RulesReport | null {
  if (!r) return null;
  const set = _rgSet(rgs);
  if (!set) return r;
  // Match if ANY of the rule's target ids lives in the selected RGs —
  // rules routinely span RG scope or sub scope; hiding a rule that
  // partially matches would confuse the operator.
  const rules = r.rules.filter((x) => (x.target_resource_ids ?? []).some(
    (t) => set.has(rgFromResourceId(t)),
  ));
  return { ...r, rules };
}

export function filterActivityByRgs(r: ActivityReport | null, rgs: readonly string[]): ActivityReport | null {
  if (!r) return null;
  const set = _rgSet(rgs);
  if (!set) return r;
  const events = r.events.filter((x) => set.has(rgFromResourceId(x.resource_id)));
  return { ...r, events };
}

// ── Metric-drilldown resource picking ───────────────────────────

/** Choose the top-N resources worth graphing in the metrics grid.
 *  Priority: degraded first, then firing-alert count, then by
 *  presence of an alert rule, then by first-appearance order (which
 *  approximates cost since Resource Health returns them by RG). */
export function pickResourcesForMetrics(
  health: HealthReport | null,
  alerts: AlertsReport | null,
  rules: RulesReport | null,
  limit = 6,
): ResourceHealth[] {
  // Skip resource types Azure Monitor doesn't emit for — DevOps orgs,
  // alert-rule resources, network primitives, managed identities, etc.
  // Backend RESOURCE_INTEL sets supports_metrics=false on those; a
  // missing field defaults to true so unmapped types still show up
  // (and their drilldown will honestly say "no metrics available").
  const resources = (health?.resources ?? []).filter(
    (r) => r.supports_metrics !== false,
  );
  const firingByRid = new Set(
    (alerts?.firing ?? []).map((a) => a.target_resource.toLowerCase()),
  );
  const ruledRids = new Set(
    (rules?.rules ?? []).flatMap((r) => (r.target_resource_ids ?? []).map((t) => t.toLowerCase())),
  );

  const score = (r: ResourceHealth): number => {
    let s = 0;
    if (r.availability_state === "Unavailable") s += 10_000;
    else if (r.availability_state === "Degraded") s += 1_000;
    if (firingByRid.has(r.resource_id.toLowerCase())) s += 100;
    if (ruledRids.has(r.resource_id.toLowerCase())) s += 10;
    return s;
  };

  return [...resources]
    .sort((a, b) => score(b) - score(a))
    .slice(0, limit);
}

// ── Alert-per-hour bucketing for the trend chart ────────────────

export interface HourBucket {
  hour: string;                 // "14:00" for 14h ago → now
  hoursAgo: number;             // 0..23
  count: number;
  by_severity: Partial<Record<Severity, number>>;
}

/** 24-hour histogram of alert-fire timestamps. Buckets align to
 *  the current wall-clock hour. Empty buckets stay in the array so
 *  the chart renders as a continuous rail. */
export function alertsPerHour(alerts: AlertsReport | null, hours = 24): HourBucket[] {
  const buckets: HourBucket[] = [];
  const now = new Date();
  now.setMinutes(0, 0, 0);
  for (let i = hours - 1; i >= 0; i--) {
    const h = new Date(now.getTime() - i * 3600_000);
    buckets.push({
      hour: `${String(h.getHours()).padStart(2, "0")}:00`,
      hoursAgo: i,
      count: 0,
      by_severity: {},
    });
  }
  if (!alerts) return buckets;
  for (const a of alerts.firing) {
    const t = a.fired_at ? new Date(a.fired_at).getTime() : NaN;
    if (isNaN(t)) continue;
    const hoursAgo = Math.floor((now.getTime() - t) / 3600_000);
    if (hoursAgo < 0 || hoursAgo >= hours) continue;
    const b = buckets[buckets.length - 1 - hoursAgo];
    if (!b) continue;
    b.count += 1;
    b.by_severity[a.severity] = (b.by_severity[a.severity] ?? 0) + 1;
  }
  return buckets;
}

// ── Aggregators for the secondary charts row ─────────────────────

export interface BarItem {
  label: string;
  value: number;
  meta?: string;                // optional tooltip / secondary line
}

/** Count resources grouped by Azure resource type (`Microsoft.X/typeY`).
 *  Used for the "what's in this scope" horizontal bar chart. Kept as
 *  the full ARM type string so the operator can spot exotic types at
 *  a glance without a translation table. */
export function resourceTypeDistribution(
  health: HealthReport | null,
  limit = 8,
): BarItem[] {
  const counts = new Map<string, number>();
  for (const r of health?.resources ?? []) {
    const t = r.resource_type || "(unknown)";
    counts.set(t, (counts.get(t) ?? 0) + 1);
  }
  return Array.from(counts, ([label, value]) => ({ label, value }))
    .sort((a, b) => b.value - a.value)
    .slice(0, limit);
}

/** Total rules by kind (metric / activity / scheduled_query). Small
 *  chart — the operator uses this to answer "am I over-relying on
 *  metric alerts?" or "do I have any KQL-based alerts wired?". */
export function rulesByKind(rules: RulesReport | null): BarItem[] {
  const counts = new Map<string, number>();
  for (const r of rules?.rules ?? []) {
    counts.set(r.kind, (counts.get(r.kind) ?? 0) + 1);
  }
  const order = ["metric", "activity", "scheduled_query"];
  return order
    .filter((k) => counts.has(k))
    .map((k) => ({ label: k, value: counts.get(k) ?? 0 }));
}

/** Top-N noisiest alert rules by `fired_last_24h`. Same signal as
 *  the `alert_fatigue` insight generator, but surfaced as a chart so
 *  the operator can see the shape of the problem before drilling
 *  into individual rules. */
export function topNoisyRules(
  rules: RulesReport | null,
  limit = 6,
): BarItem[] {
  return (rules?.rules ?? [])
    .filter((r) => (r.fired_last_24h ?? 0) > 0)
    .sort((a, b) => (b.fired_last_24h ?? 0) - (a.fired_last_24h ?? 0))
    .slice(0, limit)
    .map((r) => ({
      label: r.name,
      value: r.fired_last_24h ?? 0,
      meta: r.condition_summary,
    }));
}

/** Top-N callers driving failed operations in the activity log.
 *  Useful for "who's causing the drift?" — usually a runaway CI job
 *  or a script running with too-broad Contributor rights. GUIDs
 *  filter out (they're SPs the operator can't act on directly). */
export function topFailingCallers(
  activity: ActivityReport | null,
  limit = 6,
): BarItem[] {
  const counts = new Map<string, number>();
  for (const e of activity?.events ?? []) {
    if (e.status !== "Failed") continue;
    const c = _sanitiseCaller(e.caller);
    if (!c) continue;
    counts.set(c, (counts.get(c) ?? 0) + 1);
  }
  return Array.from(counts, ([label, value]) => ({ label, value }))
    .sort((a, b) => b.value - a.value)
    .slice(0, limit);
}

/** Strip pure-GUID service-principal callers — the operator can't
 *  action a GUID directly. Same shape as cost_ownership's caller
 *  filter. Returns "" when the caller isn't actionable. */
function _sanitiseCaller(caller: string): string {
  if (!caller) return "";
  const guidLike = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
  if (guidLike.test(caller)) return "";
  return caller;
}
