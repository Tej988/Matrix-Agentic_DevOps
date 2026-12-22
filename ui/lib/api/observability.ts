// Observability API client — mirrors backend/matrix_mado/routers/observability.py.
//
// Same stub-fallback contract as cost.ts: endpoints always return a
// schema-valid response with `stub: true` + `stub_reason` when Azure
// isn't reachable, so the UI never has to reason about network errors
// on its own. `rankInsights` is the fast path — takes the reports the
// browser has already fetched and returns ranked findings without any
// re-fetch of Azure Monitor (which throttles).

export type Cloud = "azure" | "aws";
export type Severity = "Sev0" | "Sev1" | "Sev2" | "Sev3" | "Sev4";
export type AvailabilityState = "Available" | "Unavailable" | "Degraded" | "Unknown";
export type InsightKind =
  | "missing_alert_coverage"
  | "alert_fatigue"
  | "stale_alert_rule"
  | "degraded_resource"
  /** Cross-resource finding — names a whole logical service and
   *  lists every affected resource. Emitted by the correlation
   *  generator when 2+ resources under one `service` tag share
   *  a failure mode (multi-degrade, zero-coverage, pager loop). */
  | "service_correlation";
export type InsightSeverity = "low" | "medium" | "high";

// ── Resource Health ──────────────────────────────────────────────
/** Where the availability_state came from. Drives the confidence chip
 *  on cards + drilldown rows so operators can tell "Azure said so
 *  authoritatively" from "we inferred it — could be wrong". */
export type HealthSource = "resource_health" | "power_state" | "provisioning" | "none";

export interface ResourceHealth {
  resource_id: string;
  resource_name: string;
  resource_type: string;
  availability_state: AvailabilityState;
  summary: string;
  reason: string;
  occurred_at: string;
  /** ARM `provisioningState` — deploy-time signal, NOT runtime health. */
  provisioning_state?: string;
  /** VM-only: `powerState` (running / stopped / deallocated / …).
   *  Empty for non-VMs or when the SP couldn't read it. */
  power_state?: string;
  /** Where the availability_state came from. `resource_health` is
   *  Azure's authoritative signal; `power_state` is a real runtime
   *  signal for VMs; `provisioning` is a WEAK inference ("deployed
   *  cleanly" ≠ "actually functional"). UI badges the difference. */
  health_source?: HealthSource;
  /** Whether the resource carries a `managed_by=matrix` (or
   *  `provisioner=terraform`, etc.) tag. */
  managed_by_matrix?: boolean;
  /** Whether the resource type emits Azure Monitor metrics at all —
   *  sourced from the backend RESOURCE_INTEL registry. `false` for
   *  DevOps orgs, alert-rule resources, public IPs, etc. Frontend
   *  filters MetricsGrid on this so cards that would always show
   *  "No metrics" are hidden. */
  supports_metrics?: boolean;
  /** Human-readable resource type ("Virtual Machine", not
   *  "Microsoft.Compute/virtualMachines"). Fallback: raw ARM type. */
  display_type?: string;
  /** Logical service this resource belongs to, from the `service` /
   *  `matrix_service` / `app` tag with RG-name fallback. Drives the
   *  `service_correlation` insight kind and (later) a service-view
   *  UI on top of the existing dashboard. Empty string = ungrouped. */
  service?: string;
}

export interface HealthReport {
  cloud: Cloud;
  subscription_id: string;
  scanned_at: string;
  stub: boolean;
  stub_reason: string;
  counts: Partial<Record<AvailabilityState, number>>;
  resources: ResourceHealth[];
  /** When true, at least one Log Analytics workspace exists on the sub
   *  and the UI can badge KQL-tier features as available. */
  workspace_available: boolean;
  workspace_id: string | null;
}

// ── Active alerts + configured rules ─────────────────────────────
export interface ActiveAlert {
  id: string;
  name: string;
  severity: Severity;
  state: string;
  target_resource: string;
  fired_at: string;
  description: string;
}

export interface AlertsReport {
  cloud: Cloud;
  subscription_id: string;
  scanned_at: string;
  stub: boolean;
  stub_reason: string;
  firing: ActiveAlert[];
  counts_by_severity: Partial<Record<Severity, number>>;
}

export interface AlertRule {
  id: string;
  name: string;
  kind: string;                       // "metric" | "activity" | "scheduled_query"
  enabled: boolean;
  severity: Severity;
  target_resource_ids: string[];
  condition_summary: string;
  fired_last_24h: number;
}

export interface RulesReport {
  cloud: Cloud;
  subscription_id: string;
  scanned_at: string;
  stub: boolean;
  stub_reason: string;
  rules: AlertRule[];
}

// ── Activity log ─────────────────────────────────────────────────
export interface ActivityEvent {
  timestamp: string;
  caller: string;
  operation: string;
  resource_id: string;
  status: string;
  level: string;
}

export interface ActivityReport {
  cloud: Cloud;
  subscription_id: string;
  scanned_at: string;
  stub: boolean;
  stub_reason: string;
  events: ActivityEvent[];
}

// ── Log Analytics workspaces ─────────────────────────────────────
export interface WorkspaceInfo {
  id: string;
  name: string;
  location: string;
  sku: string;
  retention_days: number;
}

export interface WorkspacesReport {
  cloud: Cloud;
  subscription_id: string;
  scanned_at: string;
  stub: boolean;
  stub_reason: string;
  workspaces: WorkspaceInfo[];
}

// ── Metrics (per-resource spark-line data) ───────────────────────
export interface MetricPoint {
  time: string;
  value: number;
}

export interface MetricSeries {
  metric: string;
  unit: string;
  aggregation: string;
  points: MetricPoint[];
}

/** Why the metrics response is empty, when it is. Empty string when
 *  data flowed. Values match the backend's `empty_reason` enum. */
export type MetricsEmptyReason = "" | "empty" | "forbidden" | "not_found" | "azure_error";

export interface MetricsResponse {
  resource_id: string;
  scanned_at: string;
  stub: boolean;
  stub_reason: string;
  series: MetricSeries[];
  /** Metric names we asked Azure Monitor for — surface so the UI can
   *  tell the operator "we tried X, Y, Z" when the answer is empty. */
  attempted_metrics?: string[];
  /** One-word categorisation of an empty response — drives the drawer's
   *  diagnostic copy. Empty string when data flowed. */
  empty_reason?: MetricsEmptyReason;
}

// ── Insights ─────────────────────────────────────────────────────
export type ApplyMode = "terraform" | "direct";
/** Where the insight came from — the static registry (`static`, the
 *  hardcoded four generators + RESOURCE_INTEL alert templates) or the
 *  LLM analyzer agent (`ai`, hybrid Phase-2 path per ADR-008). Drives
 *  the "AI-analyzed" badge on cards. */
export type InsightSource = "static" | "ai";

export interface ObservabilityInsight {
  id: string;
  kind: InsightKind;
  severity: InsightSeverity;
  title: string;
  why: string;
  how: string;
  /** Optional third narrative line — populated by the AI analyzer,
   *  empty for static-registry insights. UI renders as a bold
   *  "Impact:" bullet when present. */
  impact?: string;
  resource_ids: string[];
  resource_names: string[];
  evidence: string[];
  proposed_diff: string;
  action_type: string;
  /** True when the target resource was provisioned via Matrix /
   *  Terraform — controls the Apply-mode default (GitOps PR vs
   *  direct ARM). Sub-scoped insights (budget alerts, etc.) default
   *  to true since those are inherently TF-shaped. */
  managed_by_matrix?: boolean;
  /** Azure CLI commands that fix the same thing as `proposed_diff`.
   *  Filed as the approval body when the operator picks direct-ARM
   *  mode (for resources not managed via Terraform). */
  direct_command?: string;
  /** Whether the finding is static-registry-authored or LLM-authored. */
  source?: InsightSource;
}

export interface InsightsReport {
  cloud: Cloud;
  subscription_id: string;
  scanned_at: string;
  stub: boolean;
  stub_reason: string;
  insights: ObservabilityInsight[];
}

// ── Fetch helpers ────────────────────────────────────────────────

async function _json<T>(url: string, init?: RequestInit): Promise<T> {
  const res = await fetch(url, init);
  if (!res.ok) throw new Error(`${url} → ${res.status}`);
  return res.json() as Promise<T>;
}

export async function getHealth(subscriptionId: string, cloud: Cloud = "azure",
                                signal?: AbortSignal): Promise<HealthReport> {
  const qs = new URLSearchParams({ subscription_id: subscriptionId, cloud });
  return _json<HealthReport>(`/api/observability/health?${qs}`, { signal });
}

export async function getAlerts(subscriptionId: string, cloud: Cloud = "azure",
                                hours = 24, signal?: AbortSignal): Promise<AlertsReport> {
  const qs = new URLSearchParams({
    subscription_id: subscriptionId, cloud, hours: String(hours),
  });
  return _json<AlertsReport>(`/api/observability/alerts?${qs}`, { signal });
}

export async function getRules(subscriptionId: string, cloud: Cloud = "azure",
                               signal?: AbortSignal): Promise<RulesReport> {
  const qs = new URLSearchParams({ subscription_id: subscriptionId, cloud });
  return _json<RulesReport>(`/api/observability/rules?${qs}`, { signal });
}

export async function getActivity(subscriptionId: string, cloud: Cloud = "azure",
                                  hours = 24, signal?: AbortSignal): Promise<ActivityReport> {
  const qs = new URLSearchParams({
    subscription_id: subscriptionId, cloud, hours: String(hours),
  });
  return _json<ActivityReport>(`/api/observability/activity?${qs}`, { signal });
}

export async function getWorkspaces(subscriptionId: string, cloud: Cloud = "azure",
                                    signal?: AbortSignal): Promise<WorkspacesReport> {
  const qs = new URLSearchParams({ subscription_id: subscriptionId, cloud });
  return _json<WorkspacesReport>(`/api/observability/workspaces?${qs}`, { signal });
}

export async function getMetrics(resourceId: string,
                                 opts: { subscriptionId?: string; hours?: number;
                                         interval?: string; signal?: AbortSignal } = {},
): Promise<MetricsResponse> {
  const qs = new URLSearchParams({
    resource_id: resourceId,
    subscription_id: opts.subscriptionId ?? "",
    hours: String(opts.hours ?? 1),
    interval: opts.interval ?? "PT5M",
    cloud: "azure",
  });
  return _json<MetricsResponse>(`/api/observability/metrics?${qs}`, { signal: opts.signal });
}

/** Fast path — the frontend has already fetched health/alerts/rules/activity
 *  for the panels, so POST them here for pure server-side ranking with
 *  zero Azure re-fetch. Returns instantly. */
export async function rankInsights(opts: {
  subscriptionId: string;
  cloud?: Cloud;
  health: HealthReport | null;
  alerts: AlertsReport | null;
  rules: RulesReport | null;
  activity: ActivityReport | null;
  signal?: AbortSignal;
}): Promise<InsightsReport> {
  return _json<InsightsReport>(`/api/observability/insights/rank`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    signal: opts.signal,
    body: JSON.stringify({
      subscription_id: opts.subscriptionId,
      cloud: opts.cloud ?? "azure",
      health: opts.health,
      alerts: opts.alerts,
      rules: opts.rules,
      activity: opts.activity,
    }),
  });
}

/** Fires an insight into the Approval Inbox — returns the created row
 *  so the UI can deep-link to /approvals/{id}. 403 = Security Agent
 *  denied (rare — most observability actions are low-blast-radius). */
/** On-demand LLM analyzer for one resource — powers the drilldown
 *  drawer's "Explain with AI" button. Reuses the same reports the
 *  frontend already has so the backend doesn't re-hit Azure. Cached
 *  server-side for 5 min per resource so repeated clicks are free. */
export interface AnalyzeResponse {
  resource_id: string;
  scanned_at: string;
  insights: ObservabilityInsight[];
  stub_reason: string;
}

export async function analyzeResource(opts: {
  resourceId: string;
  subscriptionId: string;
  cloud?: Cloud;
  health: HealthReport | null;
  alerts: AlertsReport | null;
  rules: RulesReport | null;
  activity: ActivityReport | null;
  signal?: AbortSignal;
}): Promise<AnalyzeResponse> {
  const res = await fetch(`/api/observability/insights/analyze`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    signal: opts.signal,
    body: JSON.stringify({
      resource_id: opts.resourceId,
      cloud: opts.cloud ?? "azure",
      subscription_id: opts.subscriptionId,
      health: opts.health,
      alerts: opts.alerts,
      rules: opts.rules,
      activity: opts.activity,
    }),
  });
  if (!res.ok) throw new Error(`observability.analyze → ${res.status}`);
  return res.json() as Promise<AnalyzeResponse>;
}

export async function applyInsight(
  insight: ObservabilityInsight,
  opts: {
    subscriptionId: string;
    architectureId?: string;
    projectId?: string;
    /** "terraform" (default) files a GitOps PR with the TF diff;
     *  "direct" files an approval whose body is the az-CLI commands
     *  the executor runs after human approves. Use "direct" for
     *  manually-created resources with no `managed_by=matrix` tag. */
    mode?: ApplyMode;
    signal?: AbortSignal;
  },
): Promise<{ id: string; status: string }> {
  const res = await fetch(`/api/observability/insights/apply`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    signal: opts.signal,
    body: JSON.stringify({
      insight,
      subscription_id: opts.subscriptionId,
      architecture_id: opts.architectureId ?? null,
      project_id: opts.projectId ?? null,
      mode: opts.mode ?? "terraform",
    }),
  });
  if (!res.ok) {
    const detail = await res.text().catch(() => "");
    throw new Error(`observability.insights.apply → ${res.status} · ${detail}`);
  }
  return res.json() as Promise<{ id: string; status: string }>;
}
