// Cost API — Stage 7 · live Azure Cost Management spend.
//
// Backend routers/cost_live.py runs the CM query and either returns
// live per-service spend OR — when creds are missing / mock mode /
// Azure query fails — a schema-valid deterministic stub flagged with
// `stub: true` + `stub_reason` so the UI can badge the numbers as
// view-time only.
//
// Response shape mirrors backend LiveSpendReport exactly.

export interface ServiceCost {
  service: string;
  monthly_usd: number;
  share: number;              // 0..1 fraction of total
  /** Native billing-currency amount — same as the Azure Portal
   *  shows for this service. UI uses this directly (no FX) when the
   *  currency picker matches the sub's billing_currency. */
  monthly_native?: number;
}

export interface ResourceCost {
  resource_id: string;
  resource_name: string;
  service: string;
  monthly_usd: number;
  /** Native billing-currency amount for portal-exact display. */
  monthly_native?: number;
}

export interface LiveSpendReport {
  cloud: "azure" | "aws";
  subscription_id: string;
  resource_group: string;
  window: "MTD" | "YTD" | "Last30Days";
  scanned_at: string;         // ISO-8601
  stub: boolean;              // true → view-time stub, not a live query
  stub_reason: string;
  /** USD-normalized total. Safe to convert via FX rates. */
  total_usd: number;
  currency: string;           // Always "USD" — the currency of `total_usd`.
  /** Native billing currency for the subscription — matches what the
   *  Azure Portal shows in "Cost Analysis". "INR" for Indian tenants,
   *  "EUR" for eurozone, etc. Frontend uses this to skip FX conversion
   *  when the picker matches: shows the portal number exactly. */
  billing_currency?: string;
  /** Same total in the billing currency. Matches the Azure Portal
   *  number to the cent — use when picker === billing_currency. */
  total_native?: number;
  by_service: ServiceCost[];
  top_resources: ResourceCost[];
}

/** Query live cloud spend from the customer's cloud.
 *
 *  Dispatch by ``cloud``:
 *   • ``azure`` → Cost Management Query API. ``subscriptionId`` is
 *     the scope target (empty triggers the deterministic stub).
 *   • ``aws``   → Cost Explorer via boto3 on the backend. Ignores
 *     ``subscriptionId`` — Cost Explorer scopes to the current
 *     account by default; pass "" and the account id is discovered
 *     via `sts.get_caller_identity`.
 *
 * @param subscriptionId  Azure subscription id, or "" for AWS / stub.
 * @param resourceGroup   Optional RG scope (Azure only).
 * @param window          MTD (default) / YTD / Last30Days.
 * @param cloud           "azure" (default) or "aws".
 */
/** All named windows the backend understands. `BillingMTD` /
 *  `TheLastBillingMonth` map to Cost Management's invoice-cycle
 *  windows — those are what the Azure Portal uses by default. Keep
 *  aligned with the Windows literal in cost_live.py. */
export type CostWindow =
  | "MTD" | "BillingMonthToDate" | "BillingMTD"
  | "TheLastBillingMonth"
  | "YTD" | "Last30Days" | "Last7Days";

export async function getLiveSpend(
  subscriptionId: string,
  resourceGroup = "",
  window: CostWindow = "BillingMTD",
  cloud: "azure" | "aws" = "azure",
  opts?: { startDate?: string; endDate?: string; signal?: AbortSignal },
): Promise<LiveSpendReport> {
  // Backend expects the canonical Azure name — normalize the UI's
  // short alias `BillingMTD` to Cost Management's official
  // `BillingMonthToDate` here so callers stay ergonomic.
  const canonicalWindow = window === "BillingMTD" ? "BillingMonthToDate" : window;
  const qs = new URLSearchParams({ subscription_id: subscriptionId, window: canonicalWindow, cloud });
  if (resourceGroup) qs.set("resource_group", resourceGroup);
  if (opts?.startDate && opts?.endDate) {
    qs.set("start_date", opts.startDate);
    qs.set("end_date", opts.endDate);
  }
  const res = await fetch(`/api/cost/live?${qs.toString()}`, { signal: opts?.signal });
  if (!res.ok) throw new Error(`cost.live → ${res.status}`);
  return res.json() as Promise<LiveSpendReport>;
}

// ── Budgets + anomalies ────────────────────────────────────────

export interface MtdProjection {
  actual_usd: number;
  day_of_month: number;
  days_in_month: number;
  projected_usd: number;
  burn_pct: number;
  /** Native billing-currency MTD actual — matches Portal to the paise. */
  actual_native?: number;
  /** Native billing-currency full-month projection. */
  projected_native?: number;
}

export type BudgetStatus = "on_track" | "at_risk" | "over_budget" | "unknown";

export interface Budget {
  name: string;
  amount_usd: number;
  spent_usd: number;
  forecast_usd: number;
  period: string;
  status: BudgetStatus;
  /** Portal-exact amounts in the budget's own denomination. */
  amount_native?: number;
  spent_native?: number;
  forecast_native?: number;
  /** ISO currency of the budget itself (INR / USD / EUR / ...) */
  currency?: string;
}

export interface Anomaly {
  detected_at: string;
  service: string;
  actual_usd: number;
  expected_usd: number;
  delta_usd: number;
  reason: string;
}

export interface BudgetsReport {
  cloud: "azure" | "aws";
  subscription_id: string;
  scanned_at: string;
  stub: boolean;
  stub_reason: string;
  mtd_projection: MtdProjection;
  budgets: Budget[];
  anomalies: Anomaly[];
  /** Sub-wide billing currency (INR / USD / EUR) — parallels the field
   *  on LiveSpendReport / OwnershipReport. */
  billing_currency?: string;
}

/** Fetch configured budgets + MTD projection + anomalies.
 *  Same stub-fallback contract as `getLiveSpend`: the endpoint
 *  always returns a schema-valid response — real values when creds
 *  are set, stub otherwise. `stub: true` badges the UI. */
export async function getBudgetsReport(
  subscriptionId: string,
  cloud: "azure" | "aws" = "azure",
  signal?: AbortSignal,
): Promise<BudgetsReport> {
  const qs = new URLSearchParams({ subscription_id: subscriptionId, cloud });
  const res = await fetch(`/api/cost/budgets?${qs.toString()}`, { signal });
  if (!res.ok) throw new Error(`cost.budgets → ${res.status}`);
  return res.json() as Promise<BudgetsReport>;
}

// ── Ownership rollup — v2 signal-scored ────────────────────────

export type OwnershipSource =
  | "activity"     // v2 · Azure Activity Log 30-day dominant caller
  | "deploy"       // v2 · Matrix Approvals applied deploys
  | "contrib"      // v2 · git commit authors on IaC files
  | "tag"          // resource.owner / team tag
  | "rg_prefix"    // RG-name heuristic (low-confidence fallback)
  | "aad_group"    // future — AAD group membership
  | "unassigned";

export type Confidence = "high" | "medium" | "low" | "unassigned";

/** One evidence row inside a resource's `why[]` breakdown. `share`
 *  is the signal's own strength (0..1); `weighted` is its
 *  contribution to the total owner_score after applying the family
 *  weight from the design brief. */
export interface Signal {
  signal: OwnershipSource;
  share: number;
  weighted: number;
  note: string;
  source_ref: string;
}

export interface ResourceAlternate {
  owner_email: string;
  score: number;
  reason: string;
}

export interface TeamRollup {
  team: string;
  cost_usd: number;
  cost_native?: number;      // native billing currency total (portal-exact)
  owner_email: string;
  cost_center: string;
  resource_count: number;
  share: number;
  avg_confidence: number;    // v2 · mean owner_score across team's resources
}

export interface OwnerRollup {
  owner_email: string;
  team: string;
  cost_usd: number;
  cost_native?: number;      // native billing currency total (portal-exact)
  resource_count: number;
  avg_confidence: number;    // v2
}

export interface ResourceOwnership {
  resource_id: string;
  resource_name: string;
  service: string;
  monthly_usd: number;
  monthly_native?: number;    // native billing currency (portal-exact)
  owner_email: string;
  team: string;
  cost_center: string;
  source: OwnershipSource;
  // v2 additions — the receipt.
  confidence: Confidence;
  score: number;              // 0..1 raw weighted score
  why: Signal[];
  alternatives: ResourceAlternate[];
}

export interface OwnershipReport {
  cloud: "azure" | "aws";
  subscription_id: string;
  scanned_at: string;
  stub: boolean;
  stub_reason: string;
  total_usd: number;
  unassigned_usd: number;
  // Same fields as LiveSpendReport — used to skip FX conversion when
  // the picker matches the billing currency (portal-exact display).
  billing_currency?: string;
  total_native?: number;
  unassigned_native?: number;
  // v2 · $ split by confidence band across the whole report.
  confidence_usd: Record<Confidence, number>;
  by_team: TeamRollup[];
  by_owner: OwnerRollup[];
  by_resource: ResourceOwnership[];
}

/** Fetch the ownership rollup — per-team spend + per-owner spend +
 *  per-resource ownership resolution.  Same stub-fallback contract
 *  as the other cost endpoints. */
export async function getOwnershipReport(
  subscriptionId: string,
  cloud: "azure" | "aws" = "azure",
  signal?: AbortSignal,
): Promise<OwnershipReport> {
  const qs = new URLSearchParams({ subscription_id: subscriptionId, cloud });
  const res = await fetch(`/api/cost/ownership?${qs.toString()}`, { signal });
  if (!res.ok) throw new Error(`cost.ownership → ${res.status}`);
  return res.json() as Promise<OwnershipReport>;
}

// ── Root-Cause Analysis ────────────────────────────────────────

export interface RootCause {
  path: string;
  contribution_pct: number;   // 0..1
  signal: string;
  depth: number;
}

export interface OwnerInfo {
  email: string;
  team: string;
  cost_center: string;
  source: OwnershipSource;
}

export interface RCAReport {
  resource_id: string;
  resource_name: string;
  kind: string;
  monthly_usd: number;
  scanned_at: string;
  stub: boolean;
  stub_reason: string;
  primary_owner: OwnerInfo;
  root_causes: RootCause[];
  peer_context: string;
  confidence: number;         // 0..1
}

/** RCA for a specific resource — composes cost + ownership + service
 *  priors into a ranked list of blame paths. Same stub-fallback
 *  contract as the other cost endpoints. */
export async function getRCAReport(
  resourceId: string,
  subscriptionId: string,
  cloud: "azure" | "aws" = "azure",
  depth = 3,
  signal?: AbortSignal,
): Promise<RCAReport> {
  const qs = new URLSearchParams({
    resource_id: resourceId,
    subscription_id: subscriptionId,
    cloud,
    depth: String(depth),
  });
  const res = await fetch(`/api/cost/rca?${qs.toString()}`, { signal });
  if (!res.ok) throw new Error(`cost.rca → ${res.status}`);
  return res.json() as Promise<RCAReport>;
}

// ── FX rates (v2 · multi-currency) ──────────────────────────────

export type CurrencyCode = "USD" | "EUR" | "GBP" | "INR" | "JPY" | "CAD" | "AUD";

export interface FxRates {
  base: string;                // always "USD" today
  rates: Record<string, number>;
  fetched_at: string;
  source: string;
  stub: boolean;
  stub_reason: string;
  supported: string[];
}

/** Fetch the current FX rates. Cached server-side for 60 minutes,
 *  falls back gracefully to last-known-good then to a hardcoded
 *  floor. Never throws in normal operation — check `stub` on the
 *  response to badge stale rates in the UI. */
export async function getFxRates(signal?: AbortSignal): Promise<FxRates> {
  const res = await fetch(`/api/cost/currency/rates`, { signal });
  if (!res.ok) throw new Error(`cost.currency → ${res.status}`);
  return res.json() as Promise<FxRates>;
}

// ── Insights (v3 · dashboard → action pivot) ──────────────────────
//
// The insights endpoint composes live spend + ownership + budgets
// into ranked, actionable findings. Each insight carries a *why*
// (evidence), a *how* (proposed change), and a `proposed_diff` the
// FinOps agent files into the Approval Inbox when the operator
// clicks Apply.

export type InsightKind = "budget_breach" | "off_hours" | "overprovisioned" | "idle";
export type InsightSeverity = "low" | "medium" | "high";

export interface Insight {
  id: string;
  kind: InsightKind;
  severity: InsightSeverity;
  title: string;
  why: string;
  how: string;
  monthly_savings_usd: number;
  monthly_savings_native: number;
  resource_ids: string[];
  resource_names: string[];
  evidence: string[];
  proposed_diff: string;
  action_type: string;
}

export interface InsightsReport {
  cloud: "azure" | "aws";
  subscription_id: string;
  scanned_at: string;
  stub: boolean;
  stub_reason: string;
  billing_currency?: string;
  total_savings_usd: number;
  total_savings_native: number;
  insights: Insight[];
}

/** Fetch the ranked insights + Apply-ready diffs for a sub.
 *
 *  Server-composed path — the endpoint queries live/ownership/budgets
 *  itself. Use `rankInsights` instead when the frontend already has
 *  those reports; it POSTs them in and returns without any Azure I/O
 *  (avoids Cost Management's ~5 req/s per-sub throttle). */
export async function getInsights(
  subscriptionId: string,
  cloud: "azure" | "aws" = "azure",
  resourceGroup = "",
  signal?: AbortSignal,
): Promise<InsightsReport> {
  const qs = new URLSearchParams({ subscription_id: subscriptionId, cloud });
  if (resourceGroup) qs.set("resource_group", resourceGroup);
  const res = await fetch(`/api/cost/insights?${qs.toString()}`, { signal });
  if (!res.ok) throw new Error(`cost.insights → ${res.status}`);
  return res.json() as Promise<InsightsReport>;
}

/** Rank insights from reports the frontend already has. Preferred
 *  over `getInsights` because it avoids double-fetching the same
 *  Azure Cost Management data the panels have already queried. */
export async function rankInsights(
  opts: {
    subscriptionId: string;
    cloud?: "azure" | "aws";
    live: LiveSpendReport | null;
    ownership: OwnershipReport | null;
    budgets: BudgetsReport | null;
    signal?: AbortSignal;
  },
): Promise<InsightsReport> {
  const res = await fetch(`/api/cost/insights/rank`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    signal: opts.signal,
    body: JSON.stringify({
      subscription_id: opts.subscriptionId,
      cloud: opts.cloud ?? "azure",
      live: opts.live,
      ownership: opts.ownership,
      budgets: opts.budgets,
    }),
  });
  if (!res.ok) throw new Error(`cost.insights.rank → ${res.status}`);
  return res.json() as Promise<InsightsReport>;
}

/** File an insight into the Approval Inbox. Returns the created
 *  approval so the UI can deep-link to /approvals/{id}. The backend
 *  runs the Security Agent policy gate inside `create_approval`; a
 *  403 means the policy denied it (e.g. writes to prod without a
 *  change window). */
export async function applyInsight(
  insight: Insight,
  opts: {
    subscriptionId: string;
    architectureId?: string;
    projectId?: string;
    signal?: AbortSignal;
  },
): Promise<{ id: string; status: string }> {
  const res = await fetch(`/api/cost/insights/apply`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    signal: opts.signal,
    body: JSON.stringify({
      insight,
      subscription_id: opts.subscriptionId,
      architecture_id: opts.architectureId ?? null,
      project_id: opts.projectId ?? null,
    }),
  });
  if (!res.ok) {
    const detail = await res.text().catch(() => "");
    throw new Error(`cost.insights.apply → ${res.status} · ${detail}`);
  }
  return res.json() as Promise<{ id: string; status: string }>;
}
