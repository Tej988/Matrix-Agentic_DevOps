// Cost Optimization Center — Stage 7 of the platform pipeline.
//
// Real, deterministic cost numbers off the static pricing table in
// pricing-table.ts. No backend round-trip; the architecture lives in
// the client store via useActiveArchitecture(). The four sections
// (Estimate, Recommendations, Drilldown, Methodology) match what
// finops + leadership asked for:
//
//   • Estimate         — monthly + annual + 5y TCO; per-env breakdown
//                        table; per-resource table sorted by cost; top
//                        expensive resources panel.
//   • Recommendations  — rightsizing + RI + savings plan + lifecycle +
//                        shutdown, sorted by $ saving descending.
//   • Drilldown        — per-resource line with formula breakdown.
//                        Selectable + shows the exact "$X/unit × scale
//                        = $Y" calc the estimator used.
//   • Methodology      — pricing-table sources + scaling assumptions
//                        + recommendation thresholds; quotes the same
//                        constants the engines use.

import { useEffect, useMemo, useState } from "react";
import { Link } from "react-router-dom";
import {
  DollarSign, Calculator, Lightbulb, FileText, Microscope, Sparkles, Zap,
  TrendingDown, TrendingUp, AlertTriangle, Layers,
  CheckCircle2, ArrowRight, Info, RefreshCw, Loader2, Radio,
  Plug, PlugZap, Users, X, GitBranch, ChevronDown,
} from "lucide-react";
import { Card, CardContent } from "../../components/ui/card";
import { Badge } from "../../components/ui/badge";
import { Button } from "../../components/ui/button";
import {
  getLiveSpend, getBudgetsReport, getOwnershipReport, getRCAReport,
  rankInsights, applyInsight,
  type LiveSpendReport, type BudgetsReport, type Budget,
  type OwnershipReport, type RCAReport, type RootCause,
  type Signal, type Confidence, type OwnershipSource, type ResourceOwnership,
  type CostWindow,
  type Insight, type InsightsReport, type InsightKind, type InsightSeverity,
} from "../../lib/api/cost";
import { listConnections } from "../../lib/api/cloud-connect";
import type { ConnectionInfo } from "../cloud-assessment/cloud-assessment-types";
import {
  compareEstimateToActual, summarizeDelta,
  type DeltaRow, type DeltaSummary,
} from "./live-vs-estimate";
import { useActiveArchitecture, CLOUD_META } from "../../lib/projects";
import type { Cloud, NetworkArchitecture } from "../../components/arch-editor/types";
import { buildSampleArchitecture } from "../architecture-studio/sample-arch";
import { ModuleShell, type ShellSection } from "../_shared/ModuleShell";
import {
  estimateCost,
  type CostEstimate,
  type Env,
  ESTIMATOR_CONSTANTS,
} from "./estimator";
import {
  buildRecommendations,
  type Recommendation,
  type RecommendationKind,
  RECOMMENDATION_KINDS,
  RECOMMENDATION_CONSTANTS,
} from "./recommendations";
import { PRICING_COUNTS } from "./pricing-table";
import { CurrencyProvider, useCurrency } from "./currency-context";
import type { CurrencyCode, FxRates } from "../../lib/api/cost";

type Section = "estimate" | "recommendations" | "drilldown" | "methodology";

// ── Currency bridge ────────────────────────────────────────────
//
// The module has ~40 call sites of `usd(n)` across sub-components.
// Rather than plumb `useCurrency()` into every one of them, we keep
// a module-scoped ref to the current formatter and update it during
// render via <CurrencyBridge/>. The bridge sits inside the
// <CurrencyProvider> and runs BEFORE its siblings each frame, so
// by the time downstream components call `usd(n)` in their render
// body, the ref already points at the currency-aware formatter.
//
// Trade-off accepted: mutating a module-level variable during render
// isn't idiomatic React. But it's contained to this module, single-
// threaded (JS), and lets multi-currency ship as a leaf-level change
// instead of a 40-file diff. When the pattern needs to spread beyond
// this module, we replace it with useSyncExternalStore.

let _formatter: (n: number) => string = (n) =>
  new Intl.NumberFormat("en-US", {
    style: "currency", currency: "USD", maximumFractionDigits: 0,
  }).format(n);

let _formatterPrecise: (n: number) => string = (n) =>
  new Intl.NumberFormat("en-US", {
    style: "currency", currency: "USD", maximumFractionDigits: 2,
  }).format(n);

const usd = (n: number) => _formatter(n);
const usdPrecise = (n: number) => _formatterPrecise(n);

function CurrencyBridge() {
  const { format } = useCurrency();
  _formatter = (n: number) => format(n, { decimals: 0 });
  _formatterPrecise = (n: number) => format(n, { decimals: 2 });
  return null;
}

// ── Currency picker ────────────────────────────────────────────
//
// Compact segmented switcher for the top 3 currencies (USD / EUR /
// INR) with an overflow menu for the rest. Sits in the module hero
// via ModuleShell.headerRight. Selection persists per-tenant in
// localStorage (see currency-context.tsx).
//
// A sub-line below the buttons prints the current FX rate + capture
// timestamp — that's the transparency contract from design v2 §06:
// every converted number should have its FX receipt reachable.

const PRIMARY_CURRENCIES: CurrencyCode[] = ["USD", "EUR", "INR"];

// ── Month window helpers ───────────────────────────────────────
//
// Live-spend panel window options:
//   "MTD"        → calendar month-to-date (Jul 1 → today)
//   "BillingMTD" → CURRENT INVOICE PERIOD (matches Azure Portal's
//                  default "Cost analysis" view — the number the
//                  customer sees in the Portal without changing
//                  anything). Billing periods often start mid-month
//                  (e.g. "Jun 21 → Jul 20"), so BillingMTD !== MTD.
//   "YYYY-MM"    → specific calendar month, resolved to a
//                  start_date / end_date custom range.

function _monthToRange(month: string): { start: string; end: string } | null {
  const m = /^(\d{4})-(\d{2})$/.exec(month);
  if (!m) return null;
  const year = Number(m[1]);
  const mIdx = Number(m[2]) - 1;
  const start = new Date(Date.UTC(year, mIdx, 1));
  // Last day of the month = day 0 of NEXT month (Date normalises).
  const end = new Date(Date.UTC(year, mIdx + 1, 0));
  const iso = (d: Date) => d.toISOString().slice(0, 10);
  return { start: iso(start), end: iso(end) };
}

// Named windows the backend passes straight through as `window` param
// (not converted to a custom range). Kept in a Set so we don't try
// to run _monthToRange() on them.
const NAMED_WINDOWS = new Set(["MTD", "BillingMTD", "TheLastBillingMonth", "YTD", "Last30Days", "Last7Days"]);

function _isNamedWindow(v: string): boolean {
  return NAMED_WINDOWS.has(v);
}

function _monthLabel(month: string): string {
  if (month === "MTD") return "Month-to-date · calendar";
  if (month === "BillingMTD") return "Billing period · current";
  if (month === "TheLastBillingMonth") return "Billing period · previous";
  if (month === "YTD") return "Year-to-date";
  if (month === "Last30Days") return "Last 30 days";
  const m = /^(\d{4})-(\d{2})$/.exec(month);
  if (!m) return month;
  const d = new Date(Date.UTC(Number(m[1]), Number(m[2]) - 1, 1));
  return d.toLocaleDateString("en-US", { month: "short", year: "numeric", timeZone: "UTC" });
}

function _lastMonths(n: number): string[] {
  // Returns the picker's option list, ordered by relevance:
  //   1. BillingMTD  — Portal-default view. First choice for
  //                    Portal-exact reconciliation.
  //   2. MTD         — calendar month-to-date.
  //   3. TheLastBillingMonth — full prior invoice cycle.
  //   4. Prior N calendar months (last month, month before, …).
  const out: string[] = ["BillingMTD", "MTD", "TheLastBillingMonth"];
  const now = new Date();
  for (let i = 1; i <= n; i++) {
    const d = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth() - i, 1));
    const yyyy = d.getUTCFullYear();
    const mm = String(d.getUTCMonth() + 1).padStart(2, "0");
    out.push(`${yyyy}-${mm}`);
  }
  return out;
}

function MonthPicker({
  value, onChange, count = 6,
}: {
  value: string;
  onChange: (v: string) => void;
  count?: number;
}) {
  const [open, setOpen] = useState(false);
  useEffect(() => {
    if (!open) return;
    const onDoc = () => setOpen(false);
    window.addEventListener("mousedown", onDoc);
    return () => window.removeEventListener("mousedown", onDoc);
  }, [open]);
  const options = _lastMonths(count);
  return (
    <div className="relative" onMouseDown={(e) => e.stopPropagation()}>
      <button
        type="button"
        onClick={() => setOpen((v) => !v)}
        className="inline-flex items-center gap-1.5 px-2.5 py-1 text-[11px] font-semibold rounded-md border border-border bg-secondary/30 hover:bg-secondary/60 text-status-purple transition-colors"
        aria-haspopup="menu"
        aria-expanded={open}
      >
        {_monthLabel(value)}
        <ChevronDown className="h-3 w-3" />
      </button>
      {open && (
        <div className="absolute right-0 top-full mt-1 z-30 min-w-[160px] rounded-md border border-border bg-card shadow-lg overflow-hidden">
          {options.map((opt) => (
            <button
              key={opt}
              type="button"
              onClick={() => { onChange(opt); setOpen(false); }}
              className={`w-full text-left px-3 py-1.5 text-[11px] font-semibold hover:bg-secondary/60 transition-colors border-b border-border/40 last:border-b-0 ${
                opt === value ? "bg-status-purple/10 text-status-purple" : ""
              }`}
            >
              {_monthLabel(opt)}
            </button>
          ))}
        </div>
      )}
    </div>
  );
}

// ── Subscription picker ────────────────────────────────────────
//
// Dropdown that lists every Azure/AWS Cloud Connection for the
// active project and lets the customer switch which subscription
// they're looking at. When the customer has just one connection the
// picker renders as a read-only badge (still shows WHICH sub is
// active so they never confuse projects).

function SubscriptionPicker({
  connections, activeId, onChange,
}: {
  connections: ConnectionInfo[];
  activeId: string;
  onChange: (id: string) => void;
}) {
  const [open, setOpen] = useState(false);
  useEffect(() => {
    if (!open) return;
    const onDoc = () => setOpen(false);
    window.addEventListener("mousedown", onDoc);
    return () => window.removeEventListener("mousedown", onDoc);
  }, [open]);
  const active = connections.find((c) => c.id === activeId);
  if (!active) return null;

  // Read-only badge when there's only one — no need for a dropdown.
  if (connections.length === 1) {
    return (
      <div className="rounded-md border border-border bg-secondary/30 px-3 py-1.5 text-xs flex items-center gap-2">
        <PlugZap className="h-3.5 w-3.5 text-status-pass" />
        <span className="font-semibold">{active.label}</span>
        <span className="text-muted-foreground font-mono text-[10.5px]">
          {active.subscription_id?.slice(0, 8) || "no sub"}…
        </span>
      </div>
    );
  }

  return (
    <div className="relative" onMouseDown={(e) => e.stopPropagation()}>
      <button
        type="button"
        onClick={() => setOpen((v) => !v)}
        className="rounded-md border border-border bg-secondary/30 hover:bg-secondary/60 px-3 py-1.5 text-xs flex items-center gap-2 transition-colors"
        aria-haspopup="menu"
        aria-expanded={open}
      >
        <PlugZap className="h-3.5 w-3.5 text-status-pass" />
        <span className="font-semibold">{active.label}</span>
        <span className="text-muted-foreground font-mono text-[10.5px]">
          {active.subscription_id?.slice(0, 8) || "no sub"}…
        </span>
        <span className="text-muted-foreground text-[10px]">
          ({connections.length} available)
        </span>
        <ChevronDown className="h-3 w-3 text-muted-foreground" />
      </button>
      {open && (
        <div
          role="menu"
          className="absolute right-0 top-full mt-1 z-30 min-w-[280px] rounded-md border border-border bg-card shadow-lg overflow-hidden"
        >
          {connections.map((c) => (
            <button
              key={c.id}
              type="button"
              onClick={() => { onChange(c.id); setOpen(false); }}
              className={`w-full text-left px-3 py-2 text-xs hover:bg-secondary/60 transition-colors border-b border-border/40 last:border-b-0 ${
                c.id === activeId ? "bg-status-purple/10" : ""
              }`}
            >
              <div className="flex items-center gap-2">
                <span className={`h-1.5 w-1.5 rounded-full ${
                  c.status === "connected" ? "bg-status-pass"
                  : c.status === "auth_failed" ? "bg-status-fail"
                  : "bg-muted-foreground"
                }`} />
                <span className="font-semibold">{c.label}</span>
                {c.id === activeId && (
                  <span className="ml-auto text-[10px] uppercase tracking-wider text-status-purple">Active</span>
                )}
              </div>
              <div className="text-muted-foreground font-mono text-[10.5px] mt-0.5 pl-3.5 truncate">
                {c.subscription_id || "(no subscription id set)"}
              </div>
            </button>
          ))}
        </div>
      )}
    </div>
  );
}

function CurrencyPicker() {
  const { currency, setCurrency, rates, stub, stubReason, loading } = useCurrency();
  const [menuOpen, setMenuOpen] = useState(false);
  const overflow = (rates?.supported ?? []).filter(
    (c) => !PRIMARY_CURRENCIES.includes(c as CurrencyCode),
  ) as CurrencyCode[];
  // Close overflow on outside click.
  useEffect(() => {
    if (!menuOpen) return;
    const onDoc = () => setMenuOpen(false);
    window.addEventListener("mousedown", onDoc);
    return () => window.removeEventListener("mousedown", onDoc);
  }, [menuOpen]);
  return (
    <div className="flex flex-col items-end gap-1">
      <div className="inline-flex items-center gap-1 rounded-md border border-border bg-card p-0.5">
        {PRIMARY_CURRENCIES.map((c) => (
          <button
            key={c}
            type="button"
            onClick={() => setCurrency(c)}
            className={`px-2.5 py-1 text-[11px] font-semibold rounded-sm transition-colors ${
              currency === c
                ? "bg-status-purple/15 text-status-purple"
                : "text-muted-foreground hover:text-foreground"
            }`}
            aria-pressed={currency === c}
          >
            {c}
          </button>
        ))}
        {overflow.length > 0 && (
          <div className="relative" onMouseDown={(e) => e.stopPropagation()}>
            <button
              type="button"
              onClick={() => setMenuOpen((v) => !v)}
              className={`px-2 py-1 text-[11px] font-semibold rounded-sm transition-colors ${
                overflow.includes(currency)
                  ? "bg-status-purple/15 text-status-purple"
                  : "text-muted-foreground hover:text-foreground"
              }`}
              aria-haspopup="menu"
              aria-expanded={menuOpen}
              title="More currencies"
            >
              {overflow.includes(currency) ? currency : "…"}
            </button>
            {menuOpen && (
              <div className="absolute right-0 top-full mt-1 z-30 rounded-md border border-border bg-card shadow-lg min-w-[80px] overflow-hidden">
                {overflow.map((c) => (
                  <button
                    key={c}
                    type="button"
                    onClick={() => { setCurrency(c); setMenuOpen(false); }}
                    className={`w-full text-left px-3 py-1.5 text-[11px] font-semibold hover:bg-secondary/50 ${
                      currency === c ? "text-status-purple" : ""
                    }`}
                  >
                    {c}
                  </button>
                ))}
              </div>
            )}
          </div>
        )}
      </div>
      <FxReceiptLine
        currency={currency}
        rates={rates}
        loading={loading}
        stub={stub}
        stubReason={stubReason}
      />
    </div>
  );
}

// FX receipt sub-line — printed under the picker so every converted
// number in the module has a hover-free path to its FX provenance.
// Matches the design v2 §06 pattern (source + rate + captured-at).
//
// Priority — matches formatCost() in currency-context.tsx:
//   • picker == USD  → Microsoft's own CostUSD column, no ECB.
//   • picker == billing currency (native) → direct from Azure Cost, no ECB.
//   • otherwise → ECB rate applied to CostUSD (this line's rate).

function FxReceiptLine({
  currency, rates, loading, stub, stubReason,
}: {
  currency: CurrencyCode;
  rates: FxRates | null;
  loading: boolean;
  stub: boolean;
  stubReason: string;
}) {
  if (loading || !rates) {
    return <div className="text-[10px] text-muted-foreground italic">Fetching FX…</div>;
  }
  if (currency === "USD") {
    return (
      <div className="text-[10px] text-muted-foreground" title="Microsoft's own USD conversion (CostUSD column)">
        Direct from Azure · Microsoft's own USD (no ECB)
      </div>
    );
  }
  const rate = rates.rates?.[currency];
  const age = rates.fetched_at ? _relativeAge(rates.fetched_at) : "";
  if (typeof rate !== "number") {
    return <div className="text-[10px] text-status-fail">Rate for {currency} unavailable</div>;
  }
  return (
    <div className={`text-[10px] font-mono ${stub ? "text-status-warning" : "text-muted-foreground"}`}
         title={`${stub ? stubReason : rates.source} · Azure native billing used when picker matches the sub's currency; ECB only for cross-currency views`}>
      1 USD = {rate.toFixed(currency === "JPY" ? 2 : 2)} {currency} · {rates.source.split("·")[0].trim()} · {age}
      {stub && " · stale"}
    </div>
  );
}

function _relativeAge(iso: string): string {
  try {
    const then = new Date(iso).getTime();
    const now = Date.now();
    const min = Math.round((now - then) / 60_000);
    if (min < 1) return "just now";
    if (min < 60) return `${min}m ago`;
    const hr = Math.round(min / 60);
    if (hr < 24) return `${hr}h ago`;
    return `${Math.round(hr / 24)}d ago`;
  } catch {
    return "";
  }
}

// Wrapper providing CurrencyProvider + Bridge so every usd() call
// inside the module reflows on picker change. The real render is
// in CostOptimizationInner below.
export default function CostOptimization() {
  return (
    <CurrencyProvider>
      <CurrencyBridge />
      <CostOptimizationInner />
    </CurrencyProvider>
  );
}

function CostOptimizationInner() {
  const sel = useActiveArchitecture();
  const [active, setActive] = useState<Section>("estimate");

  // Fall back to a sample architecture so the module isn't a useless
  // empty state when nobody has a project open yet — mirrors the
  // Code Quality module's approach.
  const cloud: Cloud = sel?.project.cloud ?? "azure";
  const arch: NetworkArchitecture = sel?.architecture.arch ?? buildSampleArchitecture(0);

  // Memoise — estimate + recommendation graphs touch every service in
  // the architecture; cheap, but pointless to redo on every render.
  const estimate = useMemo(() => estimateCost(arch, cloud), [arch, cloud]);
  const recommendations = useMemo(
    () => buildRecommendations(arch, cloud, estimate),
    [arch, cloud, estimate],
  );

  // Total potential savings, surfaced in the hero strip and the
  // Recommendations tab. The "real" headline number for finops folk.
  const totalSavings = useMemo(
    () => recommendations.reduce((s, r) => s + r.monthlySavingsUsd, 0),
    [recommendations],
  );

  // ── Live spend (Stage 7 real-time layer) ──────────────────────
  //
  // Backend `/api/cost/live` reads Azure Cost Management. It always
  // answers — real data when a subscription id + ARM creds resolve,
  // a deterministic stub otherwise. Panel badges the response so we
  // never oversell "live" numbers to leadership.
  //
  // Subscription id source: the first configured Cloud Connection
  // for the active project that (a) matches the arch's cloud and
  // (b) exposes a subscription_id. If none, we still hit the
  // endpoint with "" so the UI renders the stub. When the user
  // adds their Cloud Connection, live automatically flips to green.
  const [live, setLive] = useState<LiveSpendReport | null>(null);
  const [liveLoading, setLiveLoading] = useState(false);
  const [liveTick, setLiveTick] = useState(0);
  // Every Azure/AWS Cloud Connection for the active project. The user
  // switches between them via <SubscriptionPicker/> in the header
  // when they have more than one — a single connection auto-selects.
  // Selection persists per-project in localStorage so a customer with
  // 20 subs doesn't have to re-pick every visit.
  const [allConnections, setAllConnections] = useState<ConnectionInfo[]>([]);
  const [activeConnId, setActiveConnId] = useState<string>("");
  const connStorageKey = sel?.project.id
    ? `mado.cost.activeConn.${sel.project.id}`
    : "mado.cost.activeConn.default";
  useEffect(() => {
    if (cloud === "gcp" || !sel?.project.id) { setAllConnections([]); return; }
    let alive = true;
    listConnections(sel.project.id)
      .then((list) => {
        if (!alive) return;
        // Filter to connections matching the arch's cloud with a
        // subscription id set (AWS-account-only connections don't
        // need one; we keep those too for parity).
        const eligible = list.connections.filter(
          (c) => c.cloud === cloud &&
                 (c.subscription_id?.trim() || cloud === "aws"),
        );
        setAllConnections(eligible);
        // Restore prior selection when possible.
        let picked: string = "";
        try {
          const saved = window.localStorage.getItem(connStorageKey) || "";
          if (saved && eligible.find((c) => c.id === saved)) picked = saved;
        } catch { /* private mode */ }
        if (!picked && eligible.length > 0) picked = eligible[0].id;
        setActiveConnId(picked);
      })
      .catch(() => { if (alive) setAllConnections([]); });
    return () => { alive = false; };
  }, [cloud, sel?.project.id, connStorageKey]);
  const activeConn = allConnections.find((c) => c.id === activeConnId) ?? null;
  const subscriptionId = activeConn?.subscription_id ?? "";
  const changeConnection = (id: string) => {
    setActiveConnId(id);
    try { window.localStorage.setItem(connStorageKey, id); } catch { /* fine */ }
  };
  // Live-spend time window. Default MTD (current month to date).
  // When set to a specific month (e.g. "2026-06"), converts to
  // start_date + end_date and hits the /api/cost/live custom-range
  // path. Value "MTD" means Azure's native Month-To-Date.
  // Default to BillingMTD — matches what Azure Portal Cost Analysis
  // shows on first open. Users can switch to calendar MTD or a
  // specific historic month via the picker. Using BillingMTD as
  // the default makes Matrix reconcile with the Portal on landing,
  // which is the top FinOps sanity-check most operators do.
  const [liveMonth, setLiveMonth] = useState<string>("BillingMTD");
  useEffect(() => {
    if (cloud === "gcp") return;   // GCP Billing wiring TBD
    let alive = true;
    setLiveLoading(true);
    // Two dispatch modes:
    //   • Named window (MTD / BillingMTD / etc.) → pass as `window`
    //     param, Cost Management does the date math on its side.
    //     This is what the Azure Portal itself does.
    //   • Specific calendar month (e.g. "2026-06") → resolve to a
    //     start_date/end_date custom range.
    // Type-safe cast: `getLiveSpend`'s window arg is a Literal union
    // but our named-window set is a superset — the runtime accepts
    // any string the backend understands.
    const namedWindow = _isNamedWindow(liveMonth) ? liveMonth : "BillingMTD";
    const range = _isNamedWindow(liveMonth) ? null : _monthToRange(liveMonth);
    getLiveSpend(
      subscriptionId, "",
      namedWindow as CostWindow,
      cloud,
      { startDate: range?.start, endDate: range?.end },
    )
      .then((r) => { if (alive) { setLive(r); setLiveLoading(false); } })
      .catch(() => { if (alive) { setLive(null); setLiveLoading(false); } });
    return () => { alive = false; };
  }, [cloud, subscriptionId, liveTick, liveMonth]);
  const refreshLive = () => setLiveTick((n) => n + 1);

  // ── Budgets + anomaly detection ──────────────────────────────
  //
  // Same auth path + stub-fallback as live spend. Feeds the
  // BudgetsPanel + AnomaliesPanel below on the Estimate tab.
  const [budgets, setBudgets] = useState<BudgetsReport | null>(null);
  useEffect(() => {
    if (cloud === "gcp") return;
    let alive = true;
    getBudgetsReport(subscriptionId, cloud)
      .then((r) => { if (alive) setBudgets(r); })
      .catch(() => { if (alive) setBudgets(null); });
    return () => { alive = false; };
  }, [cloud, subscriptionId, liveTick]);

  // ── Ownership rollup ─────────────────────────────────────────
  //
  // Answers the "whose cost is it?" question from the Cloud
  // Intelligence design. Tag-ladder resolution happens server-side;
  // this hook just fetches the aggregated result and hands it to
  // the treemap panel.
  const [ownership, setOwnership] = useState<OwnershipReport | null>(null);
  useEffect(() => {
    if (cloud === "gcp") return;
    let alive = true;
    getOwnershipReport(subscriptionId, cloud)
      .then((r) => { if (alive) setOwnership(r); })
      .catch(() => { if (alive) setOwnership(null); });
    return () => { alive = false; };
  }, [cloud, subscriptionId, liveTick]);

  // Insights — the "pivot from dashboard to action" ranking. Runs
  // AFTER live/ownership/budgets have loaded and passes their
  // payloads to the backend for pure ranking (no re-fetch of Cost
  // Management, which throttles at ~5 req/s per sub). Waits for at
  // least ownership to be present since 3 of 4 signals need it; the
  // panel then keeps showing the previous ranking while a new one
  // computes in the background so it never regresses to "scanning…".
  const [insights, setInsights] = useState<InsightsReport | null>(null);
  const [insightsLoading, setInsightsLoading] = useState(false);
  useEffect(() => {
    if (cloud === "gcp") return;
    if (!ownership && !live && !budgets) return; // wait for at least one
    let alive = true;
    setInsightsLoading(true);
    rankInsights({
      subscriptionId, cloud: cloud as "azure" | "aws",
      live, ownership, budgets,
    })
      .then((r) => { if (alive) { setInsights(r); setInsightsLoading(false); } })
      .catch(() => { if (alive) { setInsights(null); setInsightsLoading(false); } });
    return () => { alive = false; };
  }, [cloud, subscriptionId, liveTick, live, ownership, budgets]);

  const sections: ShellSection[] = [
    { id: "estimate",        label: "Estimate",        icon: Calculator,    group: "Cost" },
    { id: "recommendations", label: "Recommendations", icon: Lightbulb,     badge: recommendations.length, group: "Cost" },
    { id: "drilldown",       label: "Drilldown",       icon: Microscope, group: "Cost" },
    { id: "methodology",     label: "Methodology",     icon: FileText,      group: "Reference" },
  ];

  const cloudUnsupported = cloud === "gcp";

  return (
    <ModuleShell
      title="Cost Optimization"
      icon={DollarSign}
      sections={sections}
      active={active}
      onSelect={(s) => setActive(s as Section)}
      hero={{
        eyebrow: "BUILD · COST OPTIMIZATION",
        title: "Real spend, real savings, real TCO.",
        description:
          "Stage 7 of the platform pipeline. Walks your architecture, prices every resource against 2026 list rates, and surfaces rightsizing / reserved-instance / savings-plan / lifecycle / shutdown wins.",
        icon: DollarSign,
        accent: "var(--color-agent-finops)",
      }}
      headerRight={<CurrencyPicker />}
    >
      <div className="mb-4 flex items-start justify-between gap-3 flex-wrap">
        <div>
          <h1 className="text-xl font-semibold tracking-tight">
            {sections.find((s) => s.id === active)?.label}
          </h1>
          <p className="text-muted-foreground text-sm mt-0.5">
            {sel ? (
              <>
                {sel.project.name} / {sel.architecture.name} · {CLOUD_META[cloud].label}
              </>
            ) : (
              <>
                Sample target —{" "}
                <Link to="/" className="underline hover:text-foreground">
                  open a project
                </Link>{" "}
                to cost yours.
              </>
            )}
          </p>
        </div>
        {allConnections.length > 0 && (
          <SubscriptionPicker
            connections={allConnections}
            activeId={activeConnId}
            onChange={changeConnection}
          />
        )}
      </div>

      {cloudUnsupported && (
        <Card className="mb-4 border-status-warning/40 bg-status-warning/5">
          <CardContent className="p-4 flex items-start gap-3">
            <AlertTriangle className="h-4 w-4 text-status-warning mt-0.5 shrink-0" />
            <div className="text-xs leading-relaxed">
              <div className="font-medium text-status-warning">GCP pricing not yet seeded.</div>
              <div className="text-muted-foreground mt-1">
                The pricing table covers Azure + AWS today. Add GCP entries to{" "}
                <code className="font-mono">pricing-table.ts</code> to enable cost estimation for this project — the estimator is cloud-agnostic; it just needs entries to look up.
              </div>
            </div>
          </CardContent>
        </Card>
      )}

      {active === "estimate" && (
        <EstimateView
          estimate={estimate}
          totalSavings={totalSavings}
          onGoto={setActive}
          live={live}
          liveLoading={liveLoading}
          onRefreshLive={refreshLive}
          cloud={cloud}
          budgets={budgets}
          ownership={ownership}
          activeConn={activeConn}
          projectId={sel?.project.id ?? null}
          subscriptionId={subscriptionId}
          liveMonth={liveMonth}
          onChangeMonth={setLiveMonth}
          insights={insights}
          insightsLoading={insightsLoading}
          architectureId={sel?.architecture.id ?? null}
        />
      )}
      {active === "recommendations" && (
        <RecommendationsView recommendations={recommendations} totalSavings={totalSavings} />
      )}
      {active === "drilldown" && <DrilldownView estimate={estimate} />}
      {active === "methodology" && <MethodologyView />}
    </ModuleShell>
  );
}

// ─── Estimate ────────────────────────────────────────────────────────

function EstimateView({
  estimate, totalSavings, onGoto, live, liveLoading, onRefreshLive, cloud, budgets, ownership, activeConn, projectId, subscriptionId, liveMonth, onChangeMonth,
  insights, insightsLoading, architectureId,
}: {
  estimate: CostEstimate;
  totalSavings: number;
  onGoto: (s: Section) => void;
  live: LiveSpendReport | null;
  liveLoading: boolean;
  onRefreshLive: () => void;
  cloud: Cloud;
  budgets: BudgetsReport | null;
  ownership: OwnershipReport | null;
  activeConn: ConnectionInfo | null;
  projectId: string | null;
  subscriptionId: string;
  liveMonth: string;
  onChangeMonth: (m: string) => void;
  insights: InsightsReport | null;
  insightsLoading: boolean;
  architectureId: string | null;
}) {
  // RCA drawer state — populated when the user clicks "explain" on a
  // top-driver row. Fetches from /api/cost/rca on open, closes on
  // Escape or backdrop click. State lives here (not in the panel)
  // so the drawer can also be triggered from the treemap in a
  // follow-up when we want "explain this resource" from unassigned.
  const [rcaTarget, setRcaTarget] = useState<string | null>(null);
  const top = useMemo(() => topResources(estimate), [estimate]);
  const hasResources = estimate.perResource.some((r) => !r.unknown);

  if (!hasResources) {
    return (
      <Card>
        <CardContent className="p-8 flex flex-col items-center gap-2 text-center">
          <Info className="h-8 w-8 text-status-info" />
          <div className="text-sm font-medium">No priced resources yet.</div>
          <div className="text-xs text-muted-foreground max-w-md">
            Either the architecture is empty, or none of its services have a
            pricing entry. Methodology tab explains what to add.
          </div>
        </CardContent>
      </Card>
    );
  }

  return (
    <div className="flex flex-col gap-6">
      {/* Data-source explainer — sits above every panel to answer
          the two questions the user kept asking: "which panel is the
          arch estimate?" and "which panel is my real bill?". Rendered
          as a Card so it holds its own visual weight above the
          eyebrows below. */}
      <DataSourceExplainer />

      {/* ═════ 1 · FROM YOUR CANVAS ═════════════════════════════════
          The estimator projection. Deterministic — walks the arch you
          drew in Studio, prices each service against Matrix's 2026
          pricing table. No cloud call, no currency conversion. Same
          numbers regardless of which subscription is selected. */}
      <SectionEyebrow
        label="① From your canvas · estimator projection"
        hint="What this architecture would cost at Azure 2026 list rates. Not your bill."
      />
      <div className="grid grid-cols-2 lg:grid-cols-4 gap-3">
        <Headline
          label="Projected · monthly"
          value={estimate.totalMonthlyUsd}
          icon={DollarSign}
          accent="var(--color-status-purple)"
        />
        <Headline
          label="Projected · annual"
          value={estimate.totalAnnualUsd}
          icon={TrendingUp}
          accent="var(--color-status-info)"
        />
        <Headline
          label="5-year TCO"
          value={estimate.fiveYearTcoUsd}
          icon={Layers}
          accent="var(--color-status-warning)"
          hint="3% YoY escalation compounded"
        />
        <Card className="border-status-pass/30">
          <CardContent className="p-4">
            <div className="flex items-center gap-2 text-[10px] uppercase tracking-wider text-muted-foreground">
              <TrendingDown className="h-3.5 w-3.5 text-status-pass" /> Potential savings
            </div>
            <div className="text-3xl font-semibold tabular-nums mt-1 text-status-pass">
              {/* Format the total via the currency-aware helper so this
                  tile respects the picker's selection instead of
                  forcing a "$" prefix onto a converted number. Drop
                  NumberTicker's animation to avoid animating strings
                  like "₹1,58,000" character-by-character. */}
              {usd(totalSavings)}
              <span className="text-sm text-muted-foreground font-normal ml-1">/mo</span>
            </div>
            <button
              onClick={() => onGoto("recommendations")}
              className="mt-1.5 text-[11px] text-status-purple hover:underline inline-flex items-center gap-0.5"
            >
              See recommendations <ArrowRight className="h-3 w-3" />
            </button>
          </CardContent>
        </Card>
      </div>

      {/* ═════ INSIGHTS + ACTIONS ══════════════════════════════════════
          The pivot from "another cost dashboard" to "insights + AI
          actions" (v3). Ranked findings composed server-side from
          live spend + ownership + budgets, each with a proposed_diff
          the FinOps agent files into the Approval Inbox on Apply. */}
      {(cloud === "azure" || cloud === "aws") && (
        <SectionEyebrow
          label="② FinOps agent · insights & one-click actions"
          hint="Ranked cost-saving findings with GitOps diffs · Apply files an approval, no direct cloud writes."
        />
      )}
      {(cloud === "azure" || cloud === "aws") && (
        <InsightsPanel
          report={insights}
          loading={insightsLoading}
          subscriptionId={subscriptionId}
          projectId={projectId}
          architectureId={architectureId}
        />
      )}

      {/* ═════ LIVE FROM CLOUD ═══════════════════════════════════════
          The four "real-time" panels — Live spend, Ownership, Estimate
          vs Actual, Budgets — sit together under one eyebrow so
          operators know these are actual-bill numbers, not the
          estimator's forecast. Rendered only when the arch's cloud
          is supported by the live endpoints. */}
      {(cloud === "azure" || cloud === "aws") && (
        <SectionEyebrow
          label="③ From your cloud · real billing data"
          hint={cloud === "aws"
            ? "AWS Cost Explorer + Budgets + Cost Anomaly Detection · matches the AWS console"
            : "Azure Cost Management + Consumption Budgets · matches the Azure Portal"}
        />
      )}

      {/* ── Live spend (Azure Cost Management / AWS Cost Explorer) ── */}
      {(cloud === "azure" || cloud === "aws") && (
        <LiveSpendPanel
          report={live} loading={liveLoading} onRefresh={onRefreshLive}
          activeConn={activeConn} projectId={projectId} cloud={cloud}
          onExplain={setRcaTarget}
          liveMonth={liveMonth} onChangeMonth={onChangeMonth}
        />
      )}

      {/* ── RCA drawer — modal-style panel that renders the /rca output
             when the user clicks a top-cost row. Kept at EstimateView
             scope so a future "explain unassigned" trigger from the
             ownership treemap can reuse the same drawer. */}
      {rcaTarget && (
        <RCADrawer
          resourceId={rcaTarget}
          subscriptionId={subscriptionId}
          cloud={cloud}
          onClose={() => setRcaTarget(null)}
        />
      )}

      {/* ── Ownership treemap — "whose cost is it?" from the design
             brief. Sits below live spend because it segments the
             SAME dollars into team-shaped buckets: same total, new
             lens. */}
      {ownership && (cloud === "azure" || cloud === "aws") && (
        <OwnershipTreemapPanel report={ownership} />
      )}

      {/* ── Estimate vs Actual — folds live spend into per-service
             deltas against the deterministic estimator. Only renders
             when we have both sides. Hidden entirely on GCP + when
             the live call is still resolving. */}
      {live && (cloud === "azure" || cloud === "aws") && (
        <EstimateVsActualPanel estimate={estimate} live={live} />
      )}

      {/* ── Budgets + anomalies — Azure Consumption / AWS Budgets +
             Cost Anomaly Detection. Stub-fallback when creds missing. */}
      {budgets && (cloud === "azure" || cloud === "aws") && (
        <BudgetsPanel report={budgets} activeConn={activeConn} projectId={projectId} cloud={cloud} />
      )}

      {/* ═════ DEEP DIVE ═════════════════════════════════════════════
          Estimator-side breakdown — per-env scaling, resource-family
          rollup, and the top expensive resources table. These are
          the "what if I ship this" numbers, not the "what's my bill"
          numbers, hence the visual break from the LIVE section above. */}
      <SectionEyebrow
        label="③ Deep dive · estimator breakdown"
        hint="Same estimator data as ①, broken down per-env and per-resource"
      />

      {/* ── Per-env breakdown ── */}
      <Card>
        <CardContent className="p-4">
          <div className="flex items-center justify-between mb-3">
            <div className="text-xs uppercase tracking-wider text-muted-foreground inline-flex items-center gap-1.5">
              <Layers className="h-3.5 w-3.5" /> Cost by environment
            </div>
            <span className="text-[10px] text-muted-foreground">
              Compute/data: DEV 10% · QA 15% · UAT 20% · PROD 100% · Storage flat 50% non-prod
            </span>
          </div>
          <table className="w-full text-sm">
            <thead className="text-[10px] uppercase tracking-wider text-muted-foreground">
              <tr>
                <th className="text-left font-medium pb-2">Env</th>
                <th className="text-right font-medium pb-2">Monthly</th>
                <th className="text-right font-medium pb-2">Annual</th>
                <th className="text-right font-medium pb-2">% of total</th>
                <th className="text-left font-medium pb-2 pl-4">Share</th>
              </tr>
            </thead>
            <tbody>
              {(Object.keys(estimate.perEnv) as Env[]).map((env) => {
                const m = estimate.perEnv[env];
                const pct = estimate.totalMonthlyUsd > 0 ? (m / estimate.totalMonthlyUsd) * 100 : 0;
                return (
                  <tr key={env} className="border-t border-border/60">
                    <td className="py-2 font-medium">{env}</td>
                    <td className="py-2 text-right tabular-nums">{usd(m)}</td>
                    <td className="py-2 text-right tabular-nums text-muted-foreground">{usd(m * 12)}</td>
                    <td className="py-2 text-right tabular-nums text-muted-foreground">{pct.toFixed(1)}%</td>
                    <td className="py-2 pl-4">
                      <div className="h-1.5 rounded-full bg-secondary overflow-hidden w-full max-w-[180px]">
                        <div
                          className={`h-full ${env === "PROD" ? "bg-status-purple" : "bg-muted-foreground/50"}`}
                          style={{ width: `${pct}%` }}
                        />
                      </div>
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </CardContent>
      </Card>

      {/* ── Two-column: top expensive + family breakdown ── */}
      <div className="grid lg:grid-cols-2 gap-4">
        <Card>
          <CardContent className="p-4">
            <div className="flex items-center gap-1.5 text-xs uppercase tracking-wider text-muted-foreground mb-3">
              <TrendingUp className="h-3.5 w-3.5 text-status-fail" /> Top expensive resources
            </div>
            <div className="flex flex-col gap-2">
              {top.slice(0, 8).map((r) => {
                const pct = estimate.totalMonthlyUsd > 0 ? (r.totalMonthly / estimate.totalMonthlyUsd) * 100 : 0;
                return (
                  <div key={r.name} className="flex items-center gap-3 text-sm">
                    <span className="h-2 w-2 rounded-full bg-status-purple shrink-0" />
                    <span className="min-w-0 flex-1 truncate">{r.name} <span className="text-[10px] text-muted-foreground">· {r.type}</span></span>
                    <span className="tabular-nums shrink-0 text-right">{usd(r.totalMonthly)}/mo</span>
                    <span className="text-[10px] text-muted-foreground tabular-nums shrink-0 w-10 text-right">{pct.toFixed(0)}%</span>
                  </div>
                );
              })}
              {top.length === 0 && <div className="text-xs text-muted-foreground italic">No priced resources yet.</div>}
            </div>
          </CardContent>
        </Card>

        <Card>
          <CardContent className="p-4">
            <div className="flex items-center gap-1.5 text-xs uppercase tracking-wider text-muted-foreground mb-3">
              <Layers className="h-3.5 w-3.5" /> Cost by resource family
            </div>
            <FamilyBreakdown estimate={estimate} />
          </CardContent>
        </Card>
      </div>

      {/* ── Full per-resource table (PROD-line only to keep it compact) ── */}
      <Card>
        <CardContent className="p-0">
          <div className="px-4 py-2 border-b border-border/60 text-[10px] uppercase tracking-wider text-muted-foreground">
            Per-resource (PROD baseline, sorted by cost desc)
          </div>
          <table className="w-full text-sm">
            <thead className="text-[10px] uppercase tracking-wider text-muted-foreground">
              <tr>
                <th className="text-left font-medium px-4 py-2">Resource</th>
                <th className="text-left font-medium px-4 py-2">Type</th>
                <th className="text-left font-medium px-4 py-2">Family</th>
                <th className="text-right font-medium px-4 py-2">PROD $/mo</th>
                <th className="text-right font-medium px-4 py-2">All envs $/mo</th>
              </tr>
            </thead>
            <tbody>
              {top.slice(0, 25).map((r) => (
                <tr key={r.name} className="border-t border-border/60 hover:bg-secondary/20">
                  <td className="px-4 py-1.5 truncate">{r.name}</td>
                  <td className="px-4 py-1.5 text-muted-foreground text-[12px]">{r.type}</td>
                  <td className="px-4 py-1.5 text-[12px]">
                    <Badge variant="outline" className="text-[10px] capitalize">{r.family}</Badge>
                  </td>
                  <td className="px-4 py-1.5 text-right tabular-nums">{usd(r.prodMonthly)}</td>
                  <td className="px-4 py-1.5 text-right tabular-nums">{usd(r.totalMonthly)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </CardContent>
      </Card>

      {/* ── Unknown resources panel ── */}
      {estimate.unknownResources.length > 0 && (
        <Card className="border-status-warning/30 bg-status-warning/5">
          <CardContent className="p-4">
            <div className="flex items-start gap-3">
              <AlertTriangle className="h-4 w-4 text-status-warning mt-0.5 shrink-0" />
              <div className="text-xs leading-relaxed">
                <div className="font-medium text-status-warning">
                  {estimate.unknownResources.length} resource{estimate.unknownResources.length === 1 ? "" : "s"} have no pricing entry
                </div>
                <div className="text-muted-foreground mt-1">
                  The estimator skipped these — add entries to{" "}
                  <code className="font-mono">pricing-table.ts</code> to include them:{" "}
                  <span className="font-mono">{estimate.unknownResources.join(", ")}</span>
                </div>
              </div>
            </div>
          </CardContent>
        </Card>
      )}
    </div>
  );
}

function Headline({
  label, value, icon: Icon, accent, hint,
}: {
  label: string;
  value: number;
  icon: typeof DollarSign;
  accent: string;
  hint?: string;
}) {
  return (
    <Card>
      <CardContent className="p-4">
        <div className="flex items-center gap-2 text-[10px] uppercase tracking-wider text-muted-foreground">
          <Icon className="h-3.5 w-3.5" style={{ color: accent }} />
          {label}
        </div>
        <div className="text-3xl font-semibold tabular-nums mt-1">
          {/* Currency-aware — respects the picker instead of a
              hardcoded $ prefix that broke on INR / EUR. */}
          {usd(value)}
        </div>
        {hint && <div className="text-[10px] text-muted-foreground mt-1">{hint}</div>}
      </CardContent>
    </Card>
  );
}

// Group per-resource lines (which are env-split) by name + sum.
function topResources(estimate: CostEstimate) {
  const map = new Map<string, { name: string; type: string; family: string; totalMonthly: number; prodMonthly: number }>();
  for (const line of estimate.perResource) {
    if (line.unknown) continue;
    const k = line.name;
    if (!map.has(k)) {
      map.set(k, { name: line.name, type: line.type, family: line.family, totalMonthly: 0, prodMonthly: 0 });
    }
    const agg = map.get(k)!;
    agg.totalMonthly += line.monthlyUsd;
    if (line.env === "PROD") agg.prodMonthly += line.monthlyUsd;
  }
  return [...map.values()].sort((a, b) => b.totalMonthly - a.totalMonthly);
}

function FamilyBreakdown({ estimate }: { estimate: CostEstimate }) {
  const families = new Map<string, number>();
  for (const r of estimate.perResource) {
    if (r.unknown) continue;
    families.set(r.family, (families.get(r.family) ?? 0) + r.monthlyUsd);
  }
  const rows = [...families.entries()].sort((a, b) => b[1] - a[1]);
  const max = rows[0]?.[1] ?? 1;
  if (rows.length === 0) {
    return <div className="text-xs text-muted-foreground italic">No priced resources yet.</div>;
  }
  return (
    <div className="flex flex-col gap-2">
      {rows.map(([family, total]) => {
        const pct = (total / max) * 100;
        return (
          <div key={family} className="flex items-center gap-3 text-sm">
            <span className="min-w-0 flex-1 capitalize">{family}</span>
            <span className="tabular-nums shrink-0 w-24 text-right">{usd(total)}</span>
            <div className="h-1.5 rounded-full bg-secondary overflow-hidden w-32 shrink-0">
              <div className="h-full bg-status-purple" style={{ width: `${pct}%` }} />
            </div>
          </div>
        );
      })}
    </div>
  );
}

// ─── Recommendations ─────────────────────────────────────────────────

function RecommendationsView({
  recommendations, totalSavings,
}: {
  recommendations: Recommendation[];
  totalSavings: number;
}) {
  if (recommendations.length === 0) {
    return (
      <Card>
        <CardContent className="p-8 flex flex-col items-center gap-2 text-center">
          <CheckCircle2 className="h-8 w-8 text-status-pass" />
          <div className="text-sm font-medium">Nothing to optimise — the architecture is already lean.</div>
          <div className="text-xs text-muted-foreground max-w-md">
            We checked rightsizing, RIs, savings plans, storage lifecycle, and non-prod shutdown across every resource. Either the workloads are too small to justify the overhead, or they already use the smaller SKUs.
          </div>
        </CardContent>
      </Card>
    );
  }

  // Group by kind so the page reads as five sections.
  const byKind = new Map<RecommendationKind, Recommendation[]>();
  for (const r of recommendations) {
    if (!byKind.has(r.kind)) byKind.set(r.kind, []);
    byKind.get(r.kind)!.push(r);
  }

  return (
    <div className="flex flex-col gap-4">
      <Card className="border-status-pass/30 bg-status-pass/5">
        <CardContent className="p-4 flex items-center gap-3">
          <TrendingDown className="h-5 w-5 text-status-pass shrink-0" />
          <div className="flex-1">
            <div className="text-sm font-semibold">
              Potential savings: {usd(totalSavings)}/mo · {usd(totalSavings * 12)}/yr
            </div>
            <div className="text-xs text-muted-foreground mt-0.5">
              {recommendations.length} recommendation{recommendations.length === 1 ? "" : "s"} across {byKind.size} categor{byKind.size === 1 ? "y" : "ies"}.
            </div>
          </div>
        </CardContent>
      </Card>

      {RECOMMENDATION_KINDS.filter((rk) => byKind.has(rk.kind)).map((rk) => {
        const rows = byKind.get(rk.kind)!;
        const kindTotal = rows.reduce((s, r) => s + r.monthlySavingsUsd, 0);
        return (
          <Card key={rk.kind}>
            <CardContent className="p-0">
              <div className="px-4 py-2.5 border-b border-border/60 flex items-center gap-2">
                <span
                  className="h-2 w-2 rounded-full shrink-0"
                  style={{ background: rk.accent }}
                />
                <span className="text-sm font-medium">{rk.label}</span>
                <Badge variant="outline" className="text-[10px]">{rows.length}</Badge>
                <span className="ml-auto tabular-nums text-sm font-semibold text-status-pass">
                  {usd(kindTotal)}/mo
                </span>
              </div>
              <ul className="divide-y divide-border/60">
                {rows.map((r) => (
                  <li key={r.id} className="px-4 py-3 hover:bg-secondary/20">
                    <div className="flex items-start gap-3">
                      <div className="min-w-0 flex-1">
                        <div className="text-sm font-medium">{r.resource}</div>
                        <div className="text-xs text-muted-foreground mt-1 leading-relaxed">{r.rationale}</div>
                        <div className="text-xs mt-1.5">
                          <span className="text-status-purple font-medium">Action:</span> {r.action}
                        </div>
                      </div>
                      <div className="text-right shrink-0">
                        <div className="text-lg font-semibold tabular-nums text-status-pass">
                          {usdPrecise(r.monthlySavingsUsd)}
                        </div>
                        <div className="text-[10px] text-muted-foreground">/mo saved</div>
                      </div>
                    </div>
                  </li>
                ))}
              </ul>
            </CardContent>
          </Card>
        );
      })}
    </div>
  );
}

// ─── Drilldown ───────────────────────────────────────────────────────

function DrilldownView({ estimate }: { estimate: CostEstimate }) {
  const [selectedId, setSelectedId] = useState<string | null>(
    estimate.perResource[0]?.id ?? null,
  );
  const sel = estimate.perResource.find((r) => r.id === selectedId) ?? estimate.perResource[0];

  if (estimate.perResource.length === 0) {
    return (
      <Card>
        <CardContent className="p-8 flex flex-col items-center gap-2 text-center">
          <Info className="h-8 w-8 text-status-info" />
          <div className="text-sm font-medium">No resources to drill into yet.</div>
        </CardContent>
      </Card>
    );
  }

  return (
    <div className="grid lg:grid-cols-[1.3fr,1fr] gap-4">
      <Card>
        <CardContent className="p-0">
          <div className="px-3.5 py-2 border-b border-border/60 text-[10px] uppercase tracking-wider text-muted-foreground">
            All lines · {estimate.perResource.length}
          </div>
          <div className="max-h-[640px] overflow-y-auto">
            <table className="w-full text-sm">
              <thead className="text-[10px] uppercase tracking-wider text-muted-foreground sticky top-0 bg-card">
                <tr>
                  <th className="text-left font-medium px-3.5 py-2">Resource</th>
                  <th className="text-left font-medium px-2 py-2">Env</th>
                  <th className="text-right font-medium px-3.5 py-2">$/mo</th>
                </tr>
              </thead>
              <tbody>
                {estimate.perResource.map((r) => (
                  <tr
                    key={r.id}
                    onClick={() => setSelectedId(r.id)}
                    className={`border-t border-border/60 cursor-pointer hover:bg-secondary/30 ${sel?.id === r.id ? "bg-secondary/40" : ""}`}
                  >
                    <td className="px-3.5 py-1.5">
                      <span className="block truncate">{r.name}</span>
                      <span className="block text-[10px] text-muted-foreground truncate">{r.type}</span>
                    </td>
                    <td className="px-2 py-1.5 text-[11px] text-muted-foreground font-mono">{r.env}</td>
                    <td className="px-3.5 py-1.5 text-right tabular-nums">
                      {r.unknown ? <span className="text-status-warning text-[11px]">unknown</span> : usd(r.monthlyUsd)}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </CardContent>
      </Card>

      {sel && (
        <Card className="sticky top-2 h-fit">
          <CardContent className="p-4 flex flex-col gap-3">
            <div>
              <div className="flex items-center gap-2 flex-wrap">
                <span className="text-sm font-semibold">{sel.name}</span>
                <Badge variant="outline" className="text-[10px] capitalize">{sel.family}</Badge>
                <Badge variant="outline" className="text-[10px] font-mono">{sel.env}</Badge>
              </div>
              <div className="text-[11px] text-muted-foreground mt-1">{sel.type}</div>
            </div>
            <div>
              <div className="text-[10px] uppercase tracking-wider text-muted-foreground">Monthly cost</div>
              <div className="text-2xl font-semibold tabular-nums">
                {sel.unknown ? <span className="text-status-warning">—</span> : usd(sel.monthlyUsd)}
              </div>
            </div>
            {sel.priceEntry && (
              <>
                <div>
                  <div className="text-[10px] uppercase tracking-wider text-muted-foreground mb-1">Pricing reference</div>
                  <div className="rounded-md bg-secondary/40 border border-border/60 px-3 py-2 text-xs">
                    <div><span className="font-mono">{sel.priceEntry.defaultSku}</span></div>
                    <div className="text-muted-foreground mt-0.5">
                      ${sel.priceEntry.monthlyUsdPerUnit}/{sel.priceEntry.unit}
                    </div>
                  </div>
                </div>
                <div>
                  <div className="text-[10px] uppercase tracking-wider text-muted-foreground mb-1">Formula</div>
                  <div className="rounded-md bg-status-purple/5 border border-status-purple/20 px-3 py-2 text-[11.5px] font-mono leading-relaxed">
                    {sel.details}
                  </div>
                </div>
                {sel.priceEntry.notes && (
                  <div className="text-[11px] text-muted-foreground leading-relaxed italic">
                    {sel.priceEntry.notes}
                  </div>
                )}
                {sel.priceEntry.smallerSku && (
                  <div className="rounded-md bg-status-pass/8 border border-status-pass/25 px-3 py-2 text-xs">
                    <div className="text-[10px] uppercase tracking-wider text-status-pass font-medium mb-1">
                      Rightsizing option
                    </div>
                    <div className="text-foreground/85">
                      Smaller SKU: <span className="font-mono">{sel.priceEntry.smallerSku.sku}</span> @ ${sel.priceEntry.smallerSku.monthlyUsdPerUnit}/unit
                    </div>
                  </div>
                )}
                {sel.priceEntry.riDiscount && (
                  <div className="rounded-md bg-status-info/8 border border-status-info/25 px-3 py-2 text-xs">
                    <div className="text-[10px] uppercase tracking-wider text-status-info font-medium mb-1">
                      Reservation discounts
                    </div>
                    <div className="text-foreground/85">
                      1-year: {Math.round(sel.priceEntry.riDiscount.oneYear * 100)}% off · 3-year: {Math.round(sel.priceEntry.riDiscount.threeYear * 100)}% off
                    </div>
                  </div>
                )}
              </>
            )}
            {sel.unknown && (
              <div className="rounded-md bg-status-warning/8 border border-status-warning/25 px-3 py-2 text-xs">
                <div className="text-[10px] uppercase tracking-wider text-status-warning font-medium mb-1">
                  No pricing entry
                </div>
                <div className="text-foreground/85">
                  Add an entry to <code className="font-mono">pricing-table.ts</code> with stencilKey matching this resource so future estimates include it.
                </div>
              </div>
            )}
          </CardContent>
        </Card>
      )}
    </div>
  );
}

// ─── Methodology ─────────────────────────────────────────────────────

function MethodologyView() {
  return (
    <div className="flex flex-col gap-4">
      <Card>
        <CardContent className="p-4 flex flex-col gap-2">
          <div className="text-xs uppercase tracking-wider text-muted-foreground">Pricing data</div>
          <p className="text-sm leading-relaxed">
            Static 2026 list prices for Azure (East US) and AWS (us-east-1). Cross-checked against the Azure Pricing Calculator and AWS Pricing Pages on the most recent refresh. We ship static rather than fetching live for three reasons:
          </p>
          <ul className="list-disc list-inside text-sm text-muted-foreground leading-relaxed pl-2 space-y-1">
            <li>Live pricing APIs don't have CORS-friendly auth — would need a backend round-trip.</li>
            <li>Demo determinism beats freshness when the same arch is shown twice.</li>
            <li>Operators dispute exact $ figures regardless; we need defensible order-of-magnitude, not penny-perfect.</li>
          </ul>
          <div className="text-[11px] text-muted-foreground mt-2">
            Coverage: <span className="font-medium text-foreground">{PRICING_COUNTS.azure}</span> Azure SKUs · <span className="font-medium text-foreground">{PRICING_COUNTS.aws}</span> AWS SKUs · <span className="font-medium text-foreground">{PRICING_COUNTS.total}</span> total. GCP entries will land in the next pass.
          </div>
        </CardContent>
      </Card>

      <Card>
        <CardContent className="p-4 flex flex-col gap-2">
          <div className="text-xs uppercase tracking-wider text-muted-foreground">Environment scaling</div>
          <p className="text-sm leading-relaxed">
            One service node = one priced unit at PROD rates. Non-prod environments scale down the same way most production runbooks describe them: smaller SKUs, fewer replicas, lower retention.
          </p>
          <table className="w-full text-sm mt-2">
            <thead className="text-[10px] uppercase tracking-wider text-muted-foreground">
              <tr>
                <th className="text-left font-medium pb-1">Env</th>
                <th className="text-right font-medium pb-1">Compute / Data</th>
                <th className="text-right font-medium pb-1">Storage</th>
              </tr>
            </thead>
            <tbody>
              {ESTIMATOR_CONSTANTS.envs.map((env) => (
                <tr key={env} className="border-t border-border/60">
                  <td className="py-1.5 font-medium">{env}</td>
                  <td className="py-1.5 text-right tabular-nums">
                    {(ESTIMATOR_CONSTANTS.envScale.compute_data[env] * 100).toFixed(0)}%
                  </td>
                  <td className="py-1.5 text-right tabular-nums">
                    {(ESTIMATOR_CONSTANTS.envScale.storage[env] * 100).toFixed(0)}%
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </CardContent>
      </Card>

      <Card>
        <CardContent className="p-4 flex flex-col gap-2">
          <div className="text-xs uppercase tracking-wider text-muted-foreground">5-year TCO formula</div>
          <p className="text-sm leading-relaxed">
            TCO compounds an annual list-price escalation. Cloud providers don't publish escalation curves, but the AWS + Azure list-price history of the last 3 years averages 2-4% YoY on non-reserved capacity. We pick the midpoint:
          </p>
          <pre className="rounded-md bg-secondary/40 border border-border/60 px-3 py-2 text-[12px] font-mono leading-relaxed mt-1 overflow-x-auto">
{`escalation = ${(ESTIMATOR_CONSTANTS.annualPriceEscalation * 100).toFixed(1)}% per year, compounded

annualBase = monthlyTotal × 12

5y TCO   = sum( annualBase × (1 + escalation)^y  for y = 0..4 )
         ≈ annualBase × ${((Math.pow(1 + ESTIMATOR_CONSTANTS.annualPriceEscalation, 5) - 1) / ESTIMATOR_CONSTANTS.annualPriceEscalation).toFixed(3)}`}
          </pre>
        </CardContent>
      </Card>

      <Card>
        <CardContent className="p-4 flex flex-col gap-2">
          <div className="text-xs uppercase tracking-wider text-muted-foreground">Recommendation thresholds</div>
          <ul className="text-sm leading-relaxed flex flex-col gap-1.5">
            <li>
              <span className="font-medium">Rightsizing</span> — triggers when the pricing entry exposes a <code className="font-mono text-[12px]">smallerSku</code> and the saving exceeds $5/mo across all envs.
            </li>
            <li>
              <span className="font-medium">Reserved Instance (1y)</span> — triggers when PROD monthly &gt; ${RECOMMENDATION_CONSTANTS.riMinMonthly} on entries that carry an <code className="font-mono text-[12px]">riDiscount</code>. Savings = PROD × oneYear discount.
            </li>
            <li>
              <span className="font-medium">Reserved Instance (3y)</span> — adds when PROD monthly &gt; ${RECOMMENDATION_CONSTANTS.ri3yearMinMonthly}. Convertible RI assumed.
            </li>
            <li>
              <span className="font-medium">AWS Savings Plan</span> — triggers when total AWS PROD compute &gt; ${RECOMMENDATION_CONSTANTS.savingsPlanMinMonthly}/mo; applies a {Math.round(RECOMMENDATION_CONSTANTS.savingsPlanDiscount * 100)}% blended discount across EC2/Fargate/Lambda.
            </li>
            <li>
              <span className="font-medium">Storage Lifecycle</span> — applies to every storage entry; typical Hot → Cool @ 30d / Cool → Archive @ 90d cuts storage spend by {Math.round(RECOMMENDATION_CONSTANTS.lifecycleSavingsRate * 100)}%.
            </li>
            <li>
              <span className="font-medium">Shutdown Schedule</span> — applies to non-prod compute/data &gt; $30/mo; assumes 9h × 5d use vs 24×7 baseline → {Math.round(RECOMMENDATION_CONSTANTS.shutdownSavingsRate * 100)}% reclaim.
            </li>
          </ul>
        </CardContent>
      </Card>

      <Card>
        <CardContent className="p-4 flex flex-col gap-2">
          <div className="text-xs uppercase tracking-wider text-muted-foreground">Honesty caveats</div>
          <ul className="list-disc list-inside text-sm text-muted-foreground leading-relaxed pl-2 space-y-1">
            <li>List prices only — negotiated EA discounts, marketplace billing, and spot pricing aren't modelled.</li>
            <li>Data egress is not estimated. Workloads with heavy cross-region egress (large data lakes, CDN-fed apps) will bill higher than this surface shows.</li>
            <li>One canvas node = one priced unit. Multi-node clusters (AKS / EKS / VMSS) bake the typical 3-node baseline into the SKU notes, not the unit count.</li>
            <li>The 60% off-hours shutdown saving assumes the workload is OK to be cold-started. Some data platforms (Synapse, Redshift) charge for paused state.</li>
          </ul>
        </CardContent>
      </Card>
    </div>
  );
}

// ─── Live spend panel ───────────────────────────────────────────────
//
// Renders the response from /api/cost/live. Two visual states worth
// calling out:
//   • Live (green badge)         — real Azure Cost Management data.
//                                  Timestamp + subscription id shown.
//   • View-time · stub (amber)   — schema-valid stub, either because
//                                  ARM creds aren't set or the CM
//                                  query failed. Hover the badge to
//                                  see the reason.
//
// Layout mirrors LiveCompliancePanel in Governance/Dashboard so the
// two Stage-4/Stage-7 real-time layers look and behave the same.

// ─── Insights + one-click actions (v3 · dashboard→action pivot) ───
//
// The "insights first" panel that sits above the raw live-spend
// dashboard. Cards are ranked findings composed server-side from
// live + ownership + budgets. Each card has three surfaces:
//
//   1. Title + severity chip + savings pill — the "at a glance"
//   2. See why (expander) — evidence rows the FinOps agent used
//   3. Apply — files an Approval Inbox row with the proposed_diff
//      as the change body. Security Agent policy runs inside
//      create_approval; a 403 means the policy denied it.

function InsightsPanel({
  report, loading, subscriptionId, projectId, architectureId,
}: {
  report: InsightsReport | null;
  loading: boolean;
  subscriptionId: string;
  projectId: string | null;
  architectureId: string | null;
}) {
  const { formatCost } = useCurrency();
  const money = (u: number, n?: number): string =>
    formatCost({
      usd: u,
      native: n,
      billingCurrency: report?.billing_currency,
    }).text;
  if (loading && !report) {
    return (
      <Card>
        <CardContent className="p-4 text-xs text-muted-foreground italic">
          <div className="flex items-center gap-2">
            <Loader2 className="h-3.5 w-3.5 animate-spin" />
            FinOps agent is ranking your cost signals…
          </div>
        </CardContent>
      </Card>
    );
  }
  if (!report || report.insights.length === 0) {
    return (
      <Card>
        <CardContent className="p-4 flex flex-col gap-1.5">
          <div className="flex items-center gap-2 text-sm font-semibold">
            <Sparkles className="h-4 w-4 text-status-purple" />
            No actionable findings right now
          </div>
          <div className="text-xs text-muted-foreground">
            {report?.stub_reason
              || "Every workload passed the four checks (budget breach, off-hours, overprovisioned, idle). Nothing to file."}
          </div>
        </CardContent>
      </Card>
    );
  }
  const totalSavings = money(report.total_savings_usd, report.total_savings_native);
  return (
    <Card>
      <CardContent className="p-4 flex flex-col gap-3">
        <div className="flex items-center gap-2 flex-wrap">
          <Sparkles className="h-4 w-4 text-status-purple" />
          <div className="text-sm font-semibold">FinOps insights</div>
          <Badge variant="pass" className="text-[10px] uppercase">
            {report.insights.length} finding{report.insights.length === 1 ? "" : "s"}
          </Badge>
          <span className="text-[11px] text-muted-foreground">
            Est. total monthly savings if all applied:
          </span>
          <span className="text-sm font-semibold text-status-pass tabular-nums">
            {totalSavings}
          </span>
        </div>
        <div className="text-[11px] text-muted-foreground -mt-1">
          These are proposed changes. <strong>Apply</strong> files a GitOps PR into the Approval Inbox — the Security Agent gates it before anything hits your cloud.
        </div>
        <div className="grid grid-cols-1 lg:grid-cols-2 gap-3 mt-1">
          {report.insights.map((i) => (
            <InsightCard
              key={i.id}
              insight={i}
              billingCurrency={report.billing_currency}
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

const KIND_META: Record<InsightKind, { label: string; tone: string; icon: typeof Sparkles }> = {
  budget_breach:   { label: "Budget breach", tone: "text-status-fail",    icon: AlertTriangle },
  off_hours:       { label: "Off-hours",     tone: "text-status-warning", icon: Radio },
  overprovisioned: { label: "Overprovisioned", tone: "text-status-info",  icon: TrendingDown },
  idle:            { label: "Idle / no owner", tone: "text-muted-foreground", icon: Users },
};

const SEV_TONE: Record<InsightSeverity, string> = {
  high:   "border-status-fail/40 bg-status-fail/5",
  medium: "border-status-warning/40 bg-status-warning/5",
  low:    "border-border bg-card",
};

function InsightCard({
  insight, billingCurrency, subscriptionId, projectId, architectureId,
}: {
  insight: Insight;
  billingCurrency?: string;
  subscriptionId: string;
  projectId: string | null;
  architectureId: string | null;
}) {
  const { formatCost } = useCurrency();
  const [expanded, setExpanded] = useState(false);
  const [applyState, setApplyState] = useState<"idle" | "sending" | "sent" | "error">("idle");
  const [approvalId, setApprovalId] = useState<string | null>(null);
  const [errorMsg, setErrorMsg] = useState<string>("");
  const meta = KIND_META[insight.kind];
  const KindIcon = meta.icon;

  const savings = formatCost({
    usd: insight.monthly_savings_usd,
    native: insight.monthly_savings_native,
    billingCurrency,
  }).text;

  const onApply = async () => {
    setApplyState("sending");
    setErrorMsg("");
    try {
      const res = await applyInsight(insight, {
        subscriptionId,
        projectId: projectId ?? undefined,
        architectureId: architectureId ?? undefined,
      });
      setApprovalId(res.id);
      setApplyState("sent");
    } catch (e) {
      setErrorMsg(e instanceof Error ? e.message : String(e));
      setApplyState("error");
    }
  };

  return (
    <div className={`rounded-md border p-3 flex flex-col gap-2 ${SEV_TONE[insight.severity]}`}>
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
            <span className="ml-auto text-xs font-semibold text-status-pass tabular-nums">
              {savings}/mo
            </span>
          </div>
          <div className="text-sm font-medium mt-1 leading-snug">{insight.title}</div>
        </div>
      </div>

      <div className="text-[11.5px] text-muted-foreground leading-relaxed">
        <span className="font-medium text-foreground">Why: </span>
        {insight.why}
      </div>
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
          {insight.proposed_diff && (
            <div>
              <div className="text-[9.5px] uppercase tracking-wider text-muted-foreground mb-1">Proposed diff (PR body)</div>
              <pre className="text-[10.5px] font-mono bg-secondary/40 rounded p-2 overflow-x-auto whitespace-pre">
                {insight.proposed_diff}
              </pre>
            </div>
          )}
        </div>
      )}

      <div className="flex items-center gap-2 mt-1">
        <Button
          size="sm"
          variant="ghost"
          className="h-7 px-2 text-[11px]"
          onClick={() => setExpanded((v) => !v)}
        >
          {expanded ? "Hide detail" : "See why & diff"}
        </Button>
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

function LiveSpendPanel({
  report, loading, onRefresh, activeConn, projectId, cloud, onExplain, liveMonth, onChangeMonth,
}: {
  report: LiveSpendReport | null;
  loading: boolean;
  onRefresh: () => void;
  activeConn: ConnectionInfo | null;
  projectId: string | null;
  cloud: Cloud;
  onExplain?: (resourceId: string) => void;
  liveMonth: string;
  onChangeMonth: (m: string) => void;
}) {
  // Human-readable label for the current window. Preferred over
  // `report.window` (which the backend leaves as "MTD" even when a
  // custom range fires) so the panel accurately advertises which
  // month's data the user is looking at.
  const monthLabel = _monthLabel(liveMonth);

  // "Portal-exact" formatter — when the currency picker matches the
  // subscription's billing currency, display `total_native` directly.
  // That's the number the Azure Portal shows to the cent (Microsoft's
  // own FX rate, applied by Cost Management before we ever see it).
  // Otherwise fall back to `total_usd` and let the picker's ECB rate
  // do the conversion. This is what fixed the "portal says ₹2,000
  // but Matrix shows ₹2 lakh" mismatch — v1 was double-counting FX.
  // Format money via the context — the "trust Microsoft's numbers
  // first, ECB only as last resort" rule now lives in currency-context.
  const { currency: pickerCurrency, formatCost } = useCurrency();
  const billing = report?.billing_currency;
  const usePortalExact = !!report && !!billing && billing === pickerCurrency;
  const formatMoney = (fallback_usd: number, native?: number): string => {
    if (!report) return usd(fallback_usd);
    return formatCost({
      usd: fallback_usd, native, billingCurrency: billing,
    }).text;
  };
  return (
    <Card>
      <CardContent className="p-4 flex flex-col gap-3">
        <div className="flex items-center justify-between gap-3">
          <div className="flex items-center gap-2 flex-wrap">
            <Radio className="h-4 w-4 text-status-purple" />
            <div className="text-sm font-semibold">Live cloud spend</div>
            {report && !report.stub && (
              <Badge variant="pass" className="text-[10px] uppercase">Live</Badge>
            )}
            {report && report.stub && (
              <Badge variant="warning" className="text-[10px] uppercase" title={report.stub_reason}>
                View-time · stub
              </Badge>
            )}
            <MonthPicker value={liveMonth} onChange={onChangeMonth} count={6} />
          </div>
          <Button size="sm" variant="outline" onClick={onRefresh} disabled={loading}>
            {loading ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <RefreshCw className="h-3.5 w-3.5" />}
            Refresh
          </Button>
        </div>

        {/* Connection source strip — always visible so operators know
            which sub/account these numbers belong to (or that none is
            configured yet). Sits above the loading/empty branches so
            it's the first thing they see. */}
        <ConnectionSourceStrip conn={activeConn} projectId={projectId} cloud={cloud} liveReport={report} />

        {loading && !report ? (
          <div className="text-xs text-muted-foreground italic">Loading…</div>
        ) : !report ? (
          <div className="text-xs text-muted-foreground italic">
            No live spend yet. Connect a subscription via Cloud Connect, then refresh.
          </div>
        ) : (
          <>
            <div className="text-[11px] text-muted-foreground">
              {report.stub
                ? report.cloud === "aws"
                  ? "Numbers below are stub estimates — configure AWS creds on the backend (env, IAM role, or connect an AWS account in Cloud Connect) to switch to live Cost Explorer data."
                  : "Numbers below are stub estimates — set ARM_TENANT_ID / ARM_CLIENT_ID / ARM_CLIENT_SECRET on the backend and connect a subscription to switch to live Azure Cost Management data."
                : (
                  <>
                    Scanned {new Date(report.scanned_at).toLocaleString()}
                    {report.subscription_id ? <> · subscription {report.subscription_id.slice(0, 8)}…</> : null}
                    {report.resource_group ? <> · rg {report.resource_group}</> : null}
                  </>
                )}
            </div>

            <div className="grid grid-cols-2 lg:grid-cols-4 gap-3">
              <div className="rounded-md border border-border p-3">
                <div className="text-[10px] uppercase tracking-wider text-muted-foreground">Actual · {monthLabel}</div>
                <div className="text-2xl font-semibold tabular-nums mt-1 text-status-purple">
                  {formatMoney(report.total_usd, report.total_native)}
                </div>
                <div className="text-[10px] text-muted-foreground mt-0.5">
                  {usePortalExact
                    ? <>Billed in <strong>{report.billing_currency}</strong> · matches Azure Portal exactly</>
                    : report.billing_currency && report.billing_currency !== "USD"
                      ? <>Billed in {report.billing_currency} · showing USD equivalent (ECB rate)</>
                      : "USD"}
                </div>
              </div>
              <div className="rounded-md border border-border p-3 col-span-2 lg:col-span-3">
                <div className="text-[10px] uppercase tracking-wider text-muted-foreground mb-1.5">Spend by service</div>
                <div className="flex flex-col gap-1.5">
                  {report.by_service.slice(0, 6).map((s) => (
                    <div key={s.service} className="flex items-center gap-3 text-xs">
                      <span className="min-w-0 flex-1 truncate">{s.service}</span>
                      <span className="tabular-nums shrink-0 text-right w-20">{formatMoney(s.monthly_usd, s.monthly_native)}</span>
                      <div className="h-1.5 rounded-full bg-secondary overflow-hidden w-24 shrink-0">
                        <div
                          className="h-full bg-status-purple"
                          style={{ width: `${Math.round(s.share * 100)}%` }}
                        />
                      </div>
                      <span className="text-[10px] text-muted-foreground tabular-nums w-9 text-right shrink-0">
                        {(s.share * 100).toFixed(0)}%
                      </span>
                    </div>
                  ))}
                  {report.by_service.length === 0 && (
                    <div className="text-[11px] text-muted-foreground italic">No spend recorded for this window.</div>
                  )}
                </div>
              </div>
            </div>

            {report.top_resources.length > 0 && (
              <div className="rounded-md border border-border p-3">
                <div className="text-[10px] uppercase tracking-wider text-muted-foreground mb-1.5 inline-flex items-center gap-1.5">
                  <TrendingUp className="h-3.5 w-3.5 text-status-fail" /> Top resources by cost
                  <span className="ml-auto text-[10px] normal-case tracking-normal text-muted-foreground">
                    Click a row to explain why
                  </span>
                </div>
                <div className="flex flex-col gap-0.5">
                  {report.top_resources.slice(0, 5).map((r) => (
                    <button
                      key={r.resource_id}
                      onClick={() => onExplain?.(r.resource_id)}
                      className="w-full flex items-center gap-3 text-xs text-left rounded-sm px-2 py-1.5 -mx-2 hover:bg-secondary/50 transition-colors group"
                    >
                      <span className="min-w-0 flex-1 truncate" title={r.resource_id}>
                        {r.resource_name}
                        <span className="text-[10px] text-muted-foreground ml-1.5">· {r.service}</span>
                      </span>
                      <span className="tabular-nums shrink-0 text-right">{formatMoney(r.monthly_usd, r.monthly_native)}</span>
                      <Microscope className="h-3 w-3 text-muted-foreground opacity-0 group-hover:opacity-100 transition-opacity shrink-0" />
                    </button>
                  ))}
                </div>
              </div>
            )}
          </>
        )}
      </CardContent>
    </Card>
  );
}

// ─── Estimate vs Actual ─────────────────────────────────────────────
//
// The FinOps-critical view: for each service, compare what the
// deterministic estimator said we WOULD spend against what the cloud
// bill says we ARE spending. Highlights drift (running-but-not-in-arch),
// overruns (>5% over estimate), and unused capacity (>5% under).

function EstimateVsActualPanel({
  estimate, live,
}: { estimate: CostEstimate; live: LiveSpendReport }) {
  const rows = useMemo(() => compareEstimateToActual(estimate, live), [estimate, live]);
  const summary = useMemo(() => summarizeDelta(rows), [rows]);
  const topRows = rows.slice(0, 10);

  const overallTone: "pass" | "warn" | "fail" =
    summary.deltaPct === null ? "warn"
    : summary.deltaPct > 0.10 ? "fail"
    : summary.deltaPct < -0.05 ? "warn"
    : "pass";

  return (
    <Card>
      <CardContent className="p-4 flex flex-col gap-3">
        <div className="flex items-center gap-2">
          <Calculator className="h-4 w-4 text-status-purple" />
          <div className="text-sm font-semibold">Estimate vs Actual</div>
          <Badge
            variant={overallTone === "pass" ? "pass" : overallTone === "fail" ? "fail" : "warning"}
            className="text-[10px] uppercase"
          >
            {summary.deltaPct === null
              ? "no baseline"
              : summary.deltaPct > 0
                ? `+${(summary.deltaPct * 100).toFixed(1)}% over`
                : `${(summary.deltaPct * 100).toFixed(1)}% under`}
          </Badge>
        </div>

        <SummaryStrip summary={summary} />

        {topRows.length === 0 ? (
          <div className="text-xs text-muted-foreground italic">
            No overlapping services yet — neither the estimator nor the live feed
            has scored any priced resources.
          </div>
        ) : (
          <div className="rounded-md border border-border overflow-hidden">
            <table className="w-full text-xs">
              <thead>
                <tr className="bg-secondary/40 text-[10px] uppercase tracking-wider text-muted-foreground">
                  <th className="text-left font-medium px-3 py-2">Service</th>
                  <th className="text-right font-medium px-3 py-2">Estimate</th>
                  <th className="text-right font-medium px-3 py-2">Actual</th>
                  <th className="text-right font-medium px-3 py-2">Delta</th>
                  <th className="text-right font-medium px-3 py-2 w-20">Δ %</th>
                  <th className="text-left font-medium px-3 py-2">Match</th>
                </tr>
              </thead>
              <tbody>
                {topRows.map((r) => <DeltaTableRow key={r.service} row={r} />)}
              </tbody>
            </table>
          </div>
        )}

        {rows.length > topRows.length && (
          <div className="text-[11px] text-muted-foreground italic">
            Showing the {topRows.length} largest lines · {rows.length - topRows.length} more services below $0.01 delta hidden.
          </div>
        )}
      </CardContent>
    </Card>
  );
}

function SummaryStrip({ summary }: { summary: DeltaSummary }) {
  return (
    <div className="grid grid-cols-2 lg:grid-cols-4 gap-3">
      <div className="rounded-md border border-border p-3">
        <div className="text-[10px] uppercase tracking-wider text-muted-foreground">Estimate total</div>
        <div className="text-lg font-semibold tabular-nums mt-0.5">{usd(summary.totalEstimateUsd)}</div>
      </div>
      <div className="rounded-md border border-border p-3">
        <div className="text-[10px] uppercase tracking-wider text-muted-foreground">Actual total</div>
        <div className="text-lg font-semibold tabular-nums mt-0.5">{usd(summary.totalActualUsd)}</div>
      </div>
      <div className={`rounded-md border p-3 ${summary.deltaUsd > 0 ? "border-status-fail/40 bg-status-fail/5" : summary.deltaUsd < 0 ? "border-status-pass/40 bg-status-pass/5" : "border-border"}`}>
        <div className="text-[10px] uppercase tracking-wider text-muted-foreground">Delta</div>
        <div className={`text-lg font-semibold tabular-nums mt-0.5 ${summary.deltaUsd > 0 ? "text-status-fail" : summary.deltaUsd < 0 ? "text-status-pass" : ""}`}>
          {summary.deltaUsd > 0 ? "+" : ""}{usd(summary.deltaUsd)}
        </div>
      </div>
      <div className="rounded-md border border-border p-3">
        <div className="text-[10px] uppercase tracking-wider text-muted-foreground">Signal</div>
        <div className="text-[11px] leading-tight mt-1 space-y-0.5">
          {summary.overCount > 0 && (
            <div><span className="text-status-fail font-medium">{summary.overCount}</span> over budget</div>
          )}
          {summary.underCount > 0 && (
            <div><span className="text-status-pass font-medium">{summary.underCount}</span> under budget</div>
          )}
          {summary.driftCount > 0 && (
            <div><span className="text-status-warning font-medium">{summary.driftCount}</span> drift</div>
          )}
          {summary.overCount === 0 && summary.underCount === 0 && summary.driftCount === 0 && (
            <div className="text-muted-foreground">Aligned</div>
          )}
        </div>
      </div>
    </div>
  );
}

function DeltaTableRow({ row }: { row: DeltaRow }) {
  const deltaColour =
    row.match === "actual-only" ? "text-status-warning" :
    row.match === "estimate-only" ? "text-muted-foreground" :
    row.deltaUsd > row.estimateUsd * 0.05 ? "text-status-fail" :
    row.deltaUsd < row.estimateUsd * -0.05 ? "text-status-pass" :
    "text-foreground";
  const matchLabel =
    row.match === "both" ? "matched" :
    row.match === "actual-only" ? "DRIFT" :
    "estimate-only";
  const matchClass =
    row.match === "actual-only" ? "text-status-warning font-medium" :
    row.match === "estimate-only" ? "text-muted-foreground" :
    "text-muted-foreground";
  return (
    <tr className="border-t border-border/60">
      <td className="px-3 py-2 font-medium">{row.service}</td>
      <td className="px-3 py-2 text-right tabular-nums text-muted-foreground">
        {row.match === "actual-only" ? "—" : usd(row.estimateUsd)}
      </td>
      <td className="px-3 py-2 text-right tabular-nums">
        {row.match === "estimate-only" ? "—" : usd(row.actualUsd)}
      </td>
      <td className={`px-3 py-2 text-right tabular-nums ${deltaColour}`}>
        {row.deltaUsd > 0 ? "+" : ""}{usd(row.deltaUsd)}
      </td>
      <td className={`px-3 py-2 text-right tabular-nums ${deltaColour}`}>
        {row.deltaPct === null ? "—" : `${row.deltaPct > 0 ? "+" : ""}${(row.deltaPct * 100).toFixed(1)}%`}
      </td>
      <td className={`px-3 py-2 text-[10px] uppercase tracking-wider ${matchClass}`}>{matchLabel}</td>
    </tr>
  );
}

// ─── Budgets + anomalies ────────────────────────────────────────
//
// Combines three cards: MTD projection (straight-line burn), per-
// budget status, and anomaly detection hits. Same Live / stub badge
// pattern as LiveSpendPanel so operators know which numbers to trust.

function BudgetsPanel({
  report, activeConn, projectId, cloud,
}: {
  report: BudgetsReport;
  activeConn: ConnectionInfo | null;
  projectId: string | null;
  cloud: Cloud;
}) {
  const proj = report.mtd_projection;
  const { formatCost } = useCurrency();
  // Portal-exact money for the MTD/projection tiles. Backend fills
  // `*_native` when Azure returned Cost + Currency; picker matches
  // → native is displayed directly, no ECB.
  const money = (u: number, n?: number): string =>
    formatCost({ usd: u, native: n, billingCurrency: report.billing_currency }).text;
  const projTone: "pass" | "warning" | "fail" =
    proj.burn_pct === 0 ? "warning"
    : proj.burn_pct > 1.05 ? "fail"
    : proj.burn_pct > 0.85 ? "warning"
    : "pass";
  return (
    <Card>
      <CardContent className="p-4 flex flex-col gap-3">
        <div className="flex items-center gap-2">
          <TrendingUp className="h-4 w-4 text-status-purple" />
          <div className="text-sm font-semibold">Budgets &amp; anomalies</div>
          {!report.stub ? (
            <Badge variant="pass" className="text-[10px] uppercase">Live</Badge>
          ) : (
            <Badge variant="warning" className="text-[10px] uppercase" title={report.stub_reason}>
              View-time · stub
            </Badge>
          )}
          <Badge variant="outline" className="text-[10px] uppercase">
            {report.budgets.length} budget{report.budgets.length === 1 ? "" : "s"}
          </Badge>
          {report.anomalies.length > 0 && (
            <Badge variant="fail" className="text-[10px] uppercase">
              {report.anomalies.length} anomal{report.anomalies.length === 1 ? "y" : "ies"}
            </Badge>
          )}
        </div>

        {/* Source strip — same identity readout as the live spend
            panel so operators can confirm which sub/account is being
            monitored for budget breaches. */}
        <ConnectionSourceStrip conn={activeConn} projectId={projectId} cloud={cloud} />

        {/* MTD projection strip */}
        <div className="grid grid-cols-2 lg:grid-cols-4 gap-3">
          <div className="rounded-md border border-border p-3">
            <div className="text-[10px] uppercase tracking-wider text-muted-foreground">MTD actual</div>
            <div className="text-lg font-semibold tabular-nums mt-0.5">{money(proj.actual_usd, proj.actual_native)}</div>
            <div className="text-[10px] text-muted-foreground mt-0.5">day {proj.day_of_month} / {proj.days_in_month}</div>
          </div>
          <div className={`rounded-md border p-3 ${projTone === "fail" ? "border-status-fail/40 bg-status-fail/5" : projTone === "warning" ? "border-status-warning/40 bg-status-warning/5" : "border-status-pass/40 bg-status-pass/5"}`}>
            <div className="text-[10px] uppercase tracking-wider text-muted-foreground">Full-month projection</div>
            <div className={`text-lg font-semibold tabular-nums mt-0.5 ${projTone === "fail" ? "text-status-fail" : projTone === "warning" ? "text-status-warning" : "text-status-pass"}`}>
              {money(proj.projected_usd, proj.projected_native)}
            </div>
            <div className="text-[10px] text-muted-foreground mt-0.5">
              {proj.burn_pct > 0 ? `${(proj.burn_pct * 100).toFixed(0)}% of budget` : "no baseline"}
            </div>
          </div>
          <div className="rounded-md border border-border p-3 col-span-2">
            <div className="text-[10px] uppercase tracking-wider text-muted-foreground">Trend</div>
            <div className="mt-1.5 h-2 rounded-full bg-secondary overflow-hidden">
              <div
                className={`h-full ${proj.burn_pct > 1.0 ? "bg-status-fail" : proj.burn_pct > 0.85 ? "bg-status-warning" : "bg-status-pass"}`}
                style={{ width: `${Math.min(100, Math.max(2, proj.burn_pct * 100))}%` }}
              />
            </div>
            <div className="text-[10px] text-muted-foreground mt-1">
              {proj.burn_pct === 0
                ? "No budget baseline — projection shown without threshold."
                : proj.burn_pct > 1.05
                ? `Trending ${((proj.burn_pct - 1) * 100).toFixed(0)}% OVER top budget. Review the recommendations tab.`
                : proj.burn_pct > 0.85
                ? `Within 15% of top budget — monitor closely.`
                : `On track — ${((1 - proj.burn_pct) * 100).toFixed(0)}% headroom against top budget.`}
            </div>
          </div>
        </div>

        {/* Configured budgets table */}
        {report.budgets.length > 0 ? (
          <div className="rounded-md border border-border overflow-hidden">
            <div className="px-3 py-2 text-[10.5px] text-muted-foreground border-b border-border-soft bg-secondary/20">
              <strong className="text-foreground">Data source · </strong>
              Azure Consumption Budgets API. Rows below are the budgets you configured in the Azure Portal (or Matrix), scoped to
              <span className="font-mono ml-1">/subscriptions/{report.subscription_id.slice(0, 8)}…</span>.
              {" "}
              <em>Env-labelled budgets</em> (e.g. <code className="font-mono">prod-*</code>, <code className="font-mono">non-prod-*</code>) come from names YOU chose in Azure — Matrix doesn't invent them. Nothing in your resource metadata drives them directly.
            </div>
            <table className="w-full text-xs">
              <thead>
                <tr className="bg-secondary/40 text-[10px] uppercase tracking-wider text-muted-foreground">
                  <th className="text-left font-medium px-3 py-2">Budget</th>
                  <th className="text-left font-medium px-3 py-2">Period</th>
                  <th className="text-right font-medium px-3 py-2">Cap</th>
                  <th className="text-right font-medium px-3 py-2">Spent</th>
                  <th className="text-right font-medium px-3 py-2">Forecast</th>
                  <th className="text-left font-medium px-3 py-2 pl-3">Status</th>
                </tr>
              </thead>
              <tbody>
                {report.budgets.map((b) => (
                  <BudgetRow key={b.name} b={b} />
                ))}
              </tbody>
            </table>
          </div>
        ) : (
          <div className="text-xs text-muted-foreground italic">
            No budgets configured on this {report.cloud === "aws" ? "account" : "subscription"}.
            Add one in the {report.cloud === "aws" ? "AWS Budgets console" : "Azure Portal → Cost Management → Budgets"}.
          </div>
        )}

        {/* Anomalies list */}
        {report.anomalies.length > 0 && (
          <div className="flex flex-col gap-2">
            <div className="text-[10px] uppercase tracking-wider text-muted-foreground inline-flex items-center gap-1.5">
              <AlertTriangle className="h-3 w-3 text-status-fail" /> Detected anomalies
            </div>
            {report.anomalies.map((a, i) => (
              <div key={`${a.service}-${i}`} className="rounded-md border border-status-fail/30 bg-status-fail/5 p-3 text-xs">
                <div className="flex items-baseline justify-between gap-2">
                  <div className="font-medium">{a.service}</div>
                  <div className="tabular-nums text-status-fail font-semibold">
                    +{usd(a.delta_usd)} ({a.expected_usd > 0 ? ((a.delta_usd / a.expected_usd) * 100).toFixed(0) + "%" : "?"} above expected)
                  </div>
                </div>
                <div className="text-muted-foreground mt-1">{a.reason}</div>
                <div className="text-[10px] text-muted-foreground mt-0.5">
                  detected {new Date(a.detected_at).toLocaleString()} · actual {usd(a.actual_usd)} · expected {usd(a.expected_usd)}
                </div>
              </div>
            ))}
          </div>
        )}
      </CardContent>
    </Card>
  );
}

function BudgetRow({ b }: { b: Budget }) {
  const { formatCost } = useCurrency();
  // Budgets are denominated in a specific currency; use whichever
  // side of the pair has value. Percent is unit-free — prefer native.
  const capNative = b.amount_native ?? 0;
  const spentNative = b.spent_native ?? 0;
  const pct = capNative > 0
    ? spentNative / capNative
    : b.amount_usd > 0 ? b.spent_usd / b.amount_usd : 0;
  const money = (u: number, n?: number): string =>
    formatCost({ usd: u, native: n, billingCurrency: b.currency }).text;
  const tone =
    b.status === "over_budget" ? "text-status-fail" :
    b.status === "at_risk" ? "text-status-warning" :
    b.status === "on_track" ? "text-status-pass" : "text-muted-foreground";
  const barCol =
    b.status === "over_budget" ? "bg-status-fail" :
    b.status === "at_risk" ? "bg-status-warning" :
    b.status === "on_track" ? "bg-status-pass" : "bg-muted-foreground/40";
  const statusLabel =
    b.status === "over_budget" ? "OVER" :
    b.status === "at_risk" ? "AT RISK" :
    b.status === "on_track" ? "ON TRACK" : "UNKNOWN";
  return (
    <tr className="border-t border-border/60">
      <td className="px-3 py-2 font-medium">{b.name}</td>
      <td className="px-3 py-2 text-muted-foreground">{b.period}</td>
      <td className="px-3 py-2 text-right tabular-nums">{money(b.amount_usd, b.amount_native)}</td>
      <td className="px-3 py-2 text-right tabular-nums">
        {money(b.spent_usd, b.spent_native)}
        <div className="mt-1 h-1 rounded-full bg-secondary overflow-hidden w-24 ml-auto">
          <div className={`h-full ${barCol}`} style={{ width: `${Math.min(100, Math.max(2, pct * 100))}%` }} />
        </div>
      </td>
      <td className="px-3 py-2 text-right tabular-nums">{money(b.forecast_usd, b.forecast_native)}</td>
      <td className={`px-3 py-2 text-[10px] uppercase tracking-wider ${tone} font-medium`}>{statusLabel}</td>
    </tr>
  );
}

// ─── Connection source strip ─────────────────────────────────────
//
// Small identity readout the cost panels reuse. Answers "whose bill
// am I looking at?" — the single thing missing from the previous
// LiveSpend + Budgets cards. Renders one of three states:
//
//   1. Connected + subscription id → green plug, connection label,
//      cloud, sub id (last 8), status. Optional `liveReport.scanned_at`
//      timestamp gets tacked on when the caller passes it.
//   2. Connection selected but no subscription id (AWS assume-role
//      without an explicit account, or a broken Azure SP) → amber
//      plug, "auth only" tag, still shows the label.
//   3. No connection at all → grey plug + a "Connect a cloud" link
//      that deep-links to /connections. Also fires when the arch's
//      cloud isn't Azure/AWS.

function ConnectionSourceStrip({
  conn, projectId, cloud, liveReport,
}: {
  conn: ConnectionInfo | null;
  projectId: string | null;
  cloud: Cloud;
  liveReport?: LiveSpendReport | null;
}) {
  const connectHref = projectId ? `/p/${projectId}/connections` : "/connections";

  if (!conn) {
    return (
      <div className="rounded-md border border-dashed border-border/70 bg-secondary/20 px-3 py-2 text-xs text-muted-foreground flex items-center gap-2">
        <Plug className="h-3.5 w-3.5 shrink-0" />
        <div className="flex-1 min-w-0">
          <span className="font-medium text-foreground">No cloud connection.</span>
          {" "}Numbers below are a deterministic stub keyed on the project.
        </div>
        <Link
          to={connectHref}
          className="text-[11px] text-status-purple hover:underline inline-flex items-center gap-0.5 shrink-0"
        >
          Connect {cloud === "aws" ? "AWS" : "Azure"} <ArrowRight className="h-3 w-3" />
        </Link>
      </div>
    );
  }

  const statusTone =
    conn.status === "connected" ? "text-status-pass" :
    conn.status === "auth_failed" ? "text-status-fail" :
    "text-status-warning";
  const statusLabel = conn.status.replace(/_/g, " ");
  const hasSub = !!(conn.subscription_id && conn.subscription_id.trim());
  const subMasked = hasSub
    ? `${cloud === "aws" ? "account" : "sub"} ${conn.subscription_id!.slice(0, 8)}…`
    : cloud === "aws"
      ? "account discovered server-side"
      : "no subscription set";

  return (
    <div className="rounded-md border border-border bg-secondary/30 px-3 py-2 text-xs flex items-center gap-3 flex-wrap">
      <PlugZap className={`h-3.5 w-3.5 shrink-0 ${conn.status === "connected" ? "text-status-pass" : "text-status-warning"}`} />
      <div className="flex items-center gap-1.5 min-w-0">
        <span className="font-semibold truncate">{conn.label}</span>
        <Badge variant="outline" className="text-[9px] uppercase shrink-0">{conn.cloud}</Badge>
      </div>
      <span className="text-muted-foreground text-[11px] shrink-0 font-mono">{subMasked}</span>
      <span className={`text-[10px] uppercase tracking-wider ${statusTone} shrink-0`}>{statusLabel}</span>
      {liveReport && !liveReport.stub && (
        <span className="text-[10px] text-muted-foreground shrink-0">
          scanned {new Date(liveReport.scanned_at).toLocaleString()}
        </span>
      )}
      <Link
        to={connectHref}
        className="ml-auto text-[11px] text-muted-foreground hover:text-foreground hover:underline inline-flex items-center gap-0.5 shrink-0"
      >
        Manage connections <ArrowRight className="h-3 w-3" />
      </Link>
    </div>
  );
}

// ─── Ownership treemap ───────────────────────────────────────────
//
// Answers "whose cost is it?" — the second core question from the
// Cloud Intelligence design brief. Same total dollars as LiveSpend,
// segmented by team.
//
// The visual pattern is a bar-treemap: each team gets a horizontal
// tile sized proportional to its share, with the team name + $
// stacked inside, and a per-owner drill-down list underneath.
// A team-color stripe on the left of each tile encodes the team
// identity across the panel so operators can eyeball ownership
// alignment across other panels (e.g. an anomaly on the treemap
// stripe matches the color on the future RCA card).

const TEAM_COLORS: Record<string, string> = {
  "Data Platform":   "bg-status-purple",
  "App Eng":         "bg-status-info",
  "Platform SRE":    "bg-status-pass",
  "Network":         "bg-status-warning",
  "Security":        "bg-status-fail",
  "ML Platform":     "bg-status-purple",
  "Unassigned":      "bg-muted-foreground/60",
};

function teamColorClass(team: string): string {
  return TEAM_COLORS[team] ?? "bg-muted-foreground/40";
}

function OwnershipTreemapPanel({ report }: { report: OwnershipReport }) {
  // Money formatter — delegates to currency-context's formatCost,
  // which picks between Microsoft's native / Microsoft's USD /
  // ECB-converted based on the picker + billing currency.
  const { formatCost } = useCurrency();
  const moneyFor = (fallback_usd: number, native?: number): string =>
    formatCost({ usd: fallback_usd, native, billingCurrency: report.billing_currency }).text;

  const assigned = report.total_usd - report.unassigned_usd;
  const assignedNative = (report.total_native ?? 0) - (report.unassigned_native ?? 0);
  const unassignedPct = report.total_usd > 0 ? (report.unassigned_usd / report.total_usd) * 100 : 0;
  const [expanded, setExpanded] = useState<string | null>(null);
  // Sort teams by cost DESC, but keep "Unassigned" pinned to the end
  // regardless — it's a follow-up action item, not a category.
  const teams = [...report.by_team].sort((a, b) => {
    if (a.team === "Unassigned") return 1;
    if (b.team === "Unassigned") return -1;
    // Sort by native when available (never zero on real rows), fall
    // back to USD when the sub didn't return native amounts.
    const aVal = a.cost_native ?? a.cost_usd;
    const bVal = b.cost_native ?? b.cost_usd;
    return bVal - aVal;
  });
  return (
    <Card>
      <CardContent className="p-4 flex flex-col gap-3">
        <div className="flex items-center gap-2 flex-wrap">
          <Users className="h-4 w-4 text-status-purple" />
          <div className="text-sm font-semibold">Ownership · whose cost is it?</div>
          {!report.stub ? (
            <Badge variant="pass" className="text-[10px] uppercase">Live</Badge>
          ) : (
            <Badge variant="warning" className="text-[10px] uppercase" title={report.stub_reason}>
              View-time · stub
            </Badge>
          )}
          <Badge variant="outline" className="text-[10px] uppercase">
            {report.by_team.length} team{report.by_team.length === 1 ? "" : "s"}
          </Badge>
          {report.unassigned_usd > 0 && (
            <Badge variant="fail" className="text-[10px] uppercase" title="Resources with no owner/team tag and no RG-prefix match.">
              {unassignedPct.toFixed(0)}% unassigned
            </Badge>
          )}
        </div>

        <div className="text-[11px] text-muted-foreground">
          Total {moneyFor(report.total_usd, report.total_native)} ·
          {" "}{moneyFor(assigned, assignedNative)} owned ·
          {" "}{moneyFor(report.unassigned_usd, report.unassigned_native)} unassigned ·
          scored across activity (30d) + deploy history + git contributors + tags.
        </div>

        {/* v2 · Confidence band strip — the "trustworthiness of your
            ownership map" at-a-glance. Percentages sum to 100%, colour
            encodes signal quality (green = HIGH from multi-signal
            agreement, red = UNASSIGNED / needs tagging). */}
        <ConfidenceBandStrip report={report} />


        {/* Team tiles — bar treemap, one row per team, width ∝ share.
            Clicking a tile expands the per-owner list underneath. */}
        <div className="flex flex-col gap-1.5">
          {teams.map((t) => {
            const share = report.total_usd > 0 ? (t.cost_usd / report.total_usd) * 100 : 0;
            const isOpen = expanded === t.team;
            const owners = report.by_owner.filter((o) => o.team === t.team);
            const isUnassigned = t.team === "Unassigned";
            return (
              <div key={t.team}>
                <button
                  onClick={() => setExpanded(isOpen ? null : t.team)}
                  className={`w-full text-left rounded-md border ${isUnassigned ? "border-status-fail/30 bg-status-fail/5" : "border-border bg-secondary/20"} hover:border-status-purple/40 transition-colors`}
                >
                  <div className="flex items-stretch gap-3 p-3">
                    <div className={`w-1 rounded-sm shrink-0 ${teamColorClass(t.team)}`} />
                    <div className="flex-1 min-w-0">
                      <div className="flex items-baseline justify-between gap-3">
                        <div className="min-w-0 flex-1">
                          <div className="flex items-center gap-2">
                            <div className="text-sm font-semibold truncate">{t.team}</div>
                            {!isUnassigned && (
                              <ConfidencePill score={t.avg_confidence} />
                            )}
                          </div>
                          <div className="text-[11px] text-muted-foreground truncate">
                            {t.owner_email ? `Primary: ${t.owner_email}` : "No primary owner"}
                            {t.cost_center ? ` · ${t.cost_center}` : ""}
                            {` · ${t.resource_count} resource${t.resource_count === 1 ? "" : "s"}`}
                          </div>
                        </div>
                        <div className="shrink-0 text-right">
                          <div className="text-sm font-semibold tabular-nums">{moneyFor(t.cost_usd, t.cost_native)}</div>
                          <div className="text-[10px] text-muted-foreground tabular-nums">
                            {share.toFixed(1)}%
                          </div>
                        </div>
                      </div>
                      <div className="mt-2 h-1.5 rounded-full bg-secondary overflow-hidden">
                        <div
                          className={`h-full ${teamColorClass(t.team)}`}
                          style={{ width: `${Math.max(2, share)}%` }}
                        />
                      </div>
                    </div>
                  </div>
                </button>

                {isOpen && (
                  <div className="ml-4 mt-1 rounded-md border border-border/60 overflow-hidden">
                    {isUnassigned ? (
                      <UnassignedDrilldown report={report} />
                    ) : (
                      <TeamResourceReceipts team={t.team} report={report} />
                    )}
                  </div>
                )}
              </div>
            );
          })}
        </div>

        {/* Attribution-source badges — surfaces how each dollar was
            resolved so operators can push toward more tag-based
            (higher-confidence) ownership over time. */}
        <AttributionBreakdown report={report} />
      </CardContent>
    </Card>
  );
}

// ── v2 · Confidence UI helpers ────────────────────────────────
//
// A resource carries three pieces of ownership evidence: the assigned
// owner + team, a raw weighted score (0..1), and a confidence band
// (HIGH / MEDIUM / LOW / UNASSIGNED). The pill visualises the band
// with the score; the strip visualises the aggregate $ split; the
// receipt table renders the full why[] breakdown per resource.

function confidenceBand(score: number): Confidence {
  if (score <= 0) return "unassigned";
  if (score >= 0.6) return "high";
  if (score >= 0.35) return "medium";
  return "low";
}

const CONF_TONE: Record<Confidence, { text: string; bg: string; label: string }> = {
  high:       { text: "text-status-pass",    bg: "bg-status-pass",    label: "HIGH" },
  medium:     { text: "text-status-warning", bg: "bg-status-warning", label: "MEDIUM" },
  low:        { text: "text-status-fail",    bg: "bg-status-fail",    label: "LOW" },
  unassigned: { text: "text-muted-foreground", bg: "bg-muted-foreground/60", label: "—" },
};

function ConfidencePill({ score, band }: { score: number; band?: Confidence }) {
  // If caller doesn't pass the band explicitly, derive from score.
  const b: Confidence = band ?? confidenceBand(score);
  const tone = CONF_TONE[b];
  const pct = Math.round(Math.max(0, Math.min(1, score)) * 100);
  return (
    <span
      className={`inline-flex items-center gap-1 text-[9px] uppercase tracking-wider font-semibold ${tone.text}`}
      title={`Owner score ${pct}% · confidence ${b}`}
    >
      <span className={`h-1.5 w-1.5 rounded-full ${tone.bg}`} />
      {tone.label}
      {b !== "unassigned" && <span className="text-muted-foreground font-mono tabular-nums normal-case">· {pct}%</span>}
    </span>
  );
}

function ConfidenceBandStrip({ report }: { report: OwnershipReport }) {
  const total = report.total_usd || 1;
  const bands: { key: Confidence; label: string }[] = [
    { key: "high", label: "High" },
    { key: "medium", label: "Medium" },
    { key: "low", label: "Low" },
    { key: "unassigned", label: "Unassigned" },
  ];
  return (
    <div>
      <div className="text-[10px] uppercase tracking-wider text-muted-foreground mb-1.5">
        Confidence · $ share by band
      </div>
      <div className="flex h-2 rounded-full overflow-hidden border border-border">
        {bands.map((b) => {
          const amt = report.confidence_usd?.[b.key] ?? 0;
          const pct = (amt / total) * 100;
          if (pct <= 0) return null;
          return (
            <div
              key={b.key}
              className={`h-full ${CONF_TONE[b.key].bg}`}
              style={{ width: `${pct}%` }}
              title={`${b.label} · ${usd(amt)} (${pct.toFixed(1)}%)`}
            />
          );
        })}
      </div>
      <div className="flex flex-wrap gap-x-3 gap-y-1 mt-1.5 text-[10.5px]">
        {bands.map((b) => {
          const amt = report.confidence_usd?.[b.key] ?? 0;
          if (amt <= 0) return null;
          const pct = (amt / total) * 100;
          return (
            <div key={b.key} className="flex items-center gap-1.5">
              <span className={`h-2 w-2 rounded-sm ${CONF_TONE[b.key].bg}`} />
              <span className={`font-semibold uppercase tracking-wider ${CONF_TONE[b.key].text}`}>{b.label}</span>
              <span className="text-muted-foreground tabular-nums">{usd(amt)} · {pct.toFixed(0)}%</span>
            </div>
          );
        })}
      </div>
    </div>
  );
}

// Per-team drilldown showing every resource + its confidence + an
// expandable receipt. Replaces the old flat owner-summary table.

function TeamResourceReceipts({ team, report }: { team: string; report: OwnershipReport }) {
  const { formatCost } = useCurrency();
  const moneyFor = (fallback_usd: number, native?: number): string =>
    formatCost({ usd: fallback_usd, native, billingCurrency: report.billing_currency }).text;
  const rows = report.by_resource
    .filter((r) => r.team === team)
    .sort((a, b) => (b.monthly_native ?? b.monthly_usd) - (a.monthly_native ?? a.monthly_usd));
  const [openRid, setOpenRid] = useState<string | null>(null);
  if (rows.length === 0) {
    return (
      <div className="p-3 text-xs text-muted-foreground italic">
        No priced resources currently attributed to {team}.
      </div>
    );
  }
  return (
    <div className="divide-y divide-border/60">
      {rows.map((r) => {
        const isOpen = openRid === r.resource_id;
        return (
          <div key={r.resource_id}>
            <button
              type="button"
              onClick={() => setOpenRid(isOpen ? null : r.resource_id)}
              className="w-full text-left px-3 py-2 hover:bg-secondary/40 transition-colors flex items-center gap-3 text-xs"
            >
              <div className="min-w-0 flex-1">
                <div className="flex items-center gap-2 min-w-0">
                  <span className="font-medium truncate">{r.resource_name}</span>
                  <ConfidencePill score={r.score} band={r.confidence} />
                </div>
                <div className="text-[10.5px] text-muted-foreground truncate">
                  {r.owner_email || <em>no named owner</em>}
                  {" · "}
                  <span className="font-mono">{r.service}</span>
                  {" · "}
                  <span className="uppercase tracking-wider">{r.source.replace("_", " ")}</span>
                </div>
              </div>
              <div className="tabular-nums shrink-0 text-right">{moneyFor(r.monthly_usd, r.monthly_native)}</div>
              <ChevronToggle open={isOpen} />
            </button>
            {isOpen && <ReceiptBlock row={r} />}
          </div>
        );
      })}
    </div>
  );
}

// Chevron helper — small caret that rotates when the row is open.

function ChevronToggle({ open }: { open: boolean }) {
  return (
    <span
      aria-hidden="true"
      className={`text-muted-foreground text-[10px] transition-transform shrink-0 ${open ? "rotate-90" : ""}`}
    >
      ▶
    </span>
  );
}

// The receipt itself — v2's answer to "why this owner?" for a single
// resource. Renders the ranked signal breakdown from why[] plus any
// runner-up candidates from alternatives[].

function ReceiptBlock({ row }: { row: ResourceOwnership }) {
  return (
    <div className="px-4 py-3 bg-secondary/30 border-t border-border/60 flex flex-col gap-3">
      <div>
        <div className="text-[10px] uppercase tracking-wider text-muted-foreground mb-1.5">
          Why this owner
        </div>
        {row.why.length === 0 ? (
          <div className="text-[11px] text-muted-foreground italic">
            No signal — resource has no activity, no deploys, no contributors, no tags. Add an <code className="font-mono">owner</code> tag or run a deployment to establish ownership.
          </div>
        ) : (
          <div className="flex flex-col gap-1">
            {row.why.map((s, i) => (
              <SignalRow key={`${s.signal}-${i}`} signal={s} />
            ))}
          </div>
        )}
      </div>
      {row.alternatives.length > 0 && (
        <div>
          <div className="text-[10px] uppercase tracking-wider text-muted-foreground mb-1">
            Runner-up candidates
          </div>
          <div className="flex flex-col gap-0.5">
            {row.alternatives.map((a) => (
              <div key={a.owner_email} className="text-[11px] flex items-baseline gap-2">
                <span className="font-mono truncate">{a.owner_email}</span>
                <span className="text-muted-foreground tabular-nums">score {Math.round(a.score * 100)}%</span>
                <span className="text-muted-foreground italic truncate">— {a.reason}</span>
              </div>
            ))}
          </div>
        </div>
      )}
    </div>
  );
}

const SIGNAL_LABEL: Record<OwnershipSource, string> = {
  activity: "Activity log",
  deploy: "Deployment history",
  contrib: "Git contributors",
  tag: "Explicit tag",
  rg_prefix: "RG-name heuristic",
  aad_group: "AAD group",
  unassigned: "—",
};

function SignalRow({ signal }: { signal: Signal }) {
  const label = SIGNAL_LABEL[signal.signal] ?? signal.signal;
  return (
    <div className="grid grid-cols-[110px_1fr_auto] gap-2 items-baseline text-[11px]">
      <div className="text-[10px] uppercase tracking-wider text-muted-foreground font-semibold">
        {label}
      </div>
      <div className="min-w-0">
        <div className="text-slate-800 dark:text-slate-200 truncate" title={signal.source_ref}>
          {signal.note}
        </div>
        <div className="mt-0.5 h-1 rounded-full bg-secondary overflow-hidden max-w-[240px]">
          <div className="h-full bg-status-purple" style={{ width: `${Math.round(signal.share * 100)}%` }} />
        </div>
      </div>
      <div className="text-muted-foreground tabular-nums font-mono text-[10.5px]">
        {(signal.share * 100).toFixed(0)}% · w{signal.weighted.toFixed(2)}
      </div>
    </div>
  );
}

function AttributionBreakdown({ report }: { report: OwnershipReport }) {
  // v2 · aggregate cost by DOMINANT signal source.
  const { formatCost } = useCurrency();
  const moneyFor = (fallback_usd: number, native?: number): string =>
    formatCost({ usd: fallback_usd, native, billingCurrency: report.billing_currency }).text;
  // Track both totals so we can format via moneyFor() below.
  const totalsUsd: Record<string, number> = {
    activity: 0, deploy: 0, contrib: 0, tag: 0, rg_prefix: 0, aad_group: 0, unassigned: 0,
  };
  const totalsNative: Record<string, number> = {
    activity: 0, deploy: 0, contrib: 0, tag: 0, rg_prefix: 0, aad_group: 0, unassigned: 0,
  };
  for (const r of report.by_resource) {
    totalsUsd[r.source] = (totalsUsd[r.source] ?? 0) + r.monthly_usd;
    totalsNative[r.source] = (totalsNative[r.source] ?? 0) + (r.monthly_native ?? 0);
  }
  // Filter zero-spend sources — use whichever total actually has values.
  // (native is only populated when Azure returned Cost column; usd from CostUSD.)
  const totals = Object.values(totalsNative).some((v) => v > 0) ? totalsNative : totalsUsd;
  const items = [
    { key: "activity" as const,  label: "Activity log",       tone: "text-status-pass",    desc: "30d dominant caller from Log Analytics" },
    { key: "deploy" as const,    label: "Deployment history", tone: "text-status-pass",    desc: "who applied / approved the last 30d of deploys" },
    { key: "contrib" as const,   label: "Git contributors",   tone: "text-status-info",    desc: "commit authors on the file that defines the resource" },
    { key: "tag" as const,       label: "Explicit tag",       tone: "text-status-info",    desc: "resource.tags.owner / team set" },
    { key: "rg_prefix" as const, label: "RG-name heuristic",  tone: "text-status-warning", desc: "no signal, matched RG naming convention" },
    { key: "aad_group" as const, label: "AAD group",          tone: "text-status-info",    desc: "resolved via Azure AD membership" },
    { key: "unassigned" as const,label: "Unassigned",         tone: "text-status-fail",    desc: "no signal — add an owner tag or run a deploy" },
  ].filter((i) => (totals[i.key] ?? 0) > 0);
  if (items.length === 0) return null;
  return (
    <div className="pt-2 mt-1 border-t border-border/60">
      <div className="text-[10px] uppercase tracking-wider text-muted-foreground mb-1.5">Attribution source</div>
      <div className="flex flex-wrap gap-x-4 gap-y-1 text-[11px]">
        {items.map((i) => (
          <div key={i.key} className="flex items-center gap-2">
            <span className={`font-semibold tabular-nums ${i.tone}`}>{moneyFor(totalsUsd[i.key] ?? 0, totalsNative[i.key] ?? 0)}</span>
            <span className="text-muted-foreground">{i.label}</span>
            <span className="text-muted-foreground/70">— {i.desc}</span>
          </div>
        ))}
      </div>
    </div>
  );
}

function UnassignedDrilldown({ report }: { report: OwnershipReport }) {
  // Portal-exact currency — same rule as the parent panel, delegated to formatCost.
  const { formatCost } = useCurrency();
  const moneyFor = (fallback_usd: number, native?: number): string =>
    formatCost({ usd: fallback_usd, native, billingCurrency: report.billing_currency }).text;
  const orphans = report.by_resource
    .filter((r) => r.team === "Unassigned")
    .sort((a, b) => (b.monthly_native ?? b.monthly_usd) - (a.monthly_native ?? a.monthly_usd))
    .slice(0, 5);
  if (orphans.length === 0) return null;
  return (
    <table className="w-full text-xs">
      <thead>
        <tr className="bg-secondary/40 text-[10px] uppercase tracking-wider text-muted-foreground">
          <th className="text-left font-medium px-3 py-2">Resource</th>
          <th className="text-left font-medium px-3 py-2">Service</th>
          <th className="text-right font-medium px-3 py-2">Monthly</th>
        </tr>
      </thead>
      <tbody>
        {orphans.map((r) => (
          <tr key={r.resource_id} className="border-t border-border/60">
            <td className="px-3 py-2 font-medium truncate max-w-[240px]" title={r.resource_id}>
              {r.resource_name}
            </td>
            <td className="px-3 py-2 text-muted-foreground font-mono text-[10.5px]">{r.service}</td>
            <td className="px-3 py-2 text-right tabular-nums">{moneyFor(r.monthly_usd, r.monthly_native)}</td>
          </tr>
        ))}
      </tbody>
    </table>
  );
}

// ─── Root-Cause Analysis drawer ─────────────────────────────────
//
// Modal-style overlay that renders when the user clicks "explain"
// on a top-cost row. Fetches /api/cost/rca lazily, shows the primary
// owner + ranked root-cause paths + peer context + confidence.
//
// UX principles:
//   • Backdrop click + Escape both close.
//   • Owner block is FIRST because "who signs the cheque" is the
//     most immediately actionable answer.
//   • Root-cause paths use a graph-path visual (small pill-arrow-pill)
//     rather than a plain sentence so the graph nature of the answer
//     is obvious at a glance.
//   • Confidence bar visualises how much signal we had — a low
//     confidence should not be treated as a diagnosis, just as a
//     starting point for the operator's own investigation.

function RCADrawer({
  resourceId, subscriptionId, cloud, onClose,
}: {
  resourceId: string;
  subscriptionId: string;
  cloud: Cloud;
  onClose: () => void;
}) {
  const [report, setReport] = useState<RCAReport | null>(null);
  const [error, setError] = useState<string | null>(null);
  useEffect(() => {
    let alive = true;
    setReport(null);
    setError(null);
    // The endpoint doesn't handle GCP — the render sites already gate
    // on azure|aws, but narrow here defensively so tsc is happy.
    const dispatchCloud: "azure" | "aws" = cloud === "aws" ? "aws" : "azure";
    getRCAReport(resourceId, subscriptionId, dispatchCloud, 3)
      .then((r) => { if (alive) setReport(r); })
      .catch((e) => { if (alive) setError(e instanceof Error ? e.message : String(e)); });
    return () => { alive = false; };
  }, [resourceId, subscriptionId, cloud]);

  // Esc key closes the drawer — standard modal a11y.
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => { if (e.key === "Escape") onClose(); };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [onClose]);

  return (
    <div
      role="dialog"
      aria-modal="true"
      className="fixed inset-0 z-50 flex items-start justify-end"
      onClick={onClose}
    >
      <div className="absolute inset-0 bg-black/40 backdrop-blur-[1px]" />
      <div
        className="relative z-10 h-full w-full max-w-[640px] bg-background border-l border-border shadow-2xl overflow-y-auto"
        onClick={(e) => e.stopPropagation()}
      >
        <header className="sticky top-0 z-10 bg-background border-b border-border px-6 py-4 flex items-center justify-between gap-3">
          <div className="flex items-center gap-2 min-w-0 flex-1">
            <GitBranch className="h-4 w-4 text-status-purple shrink-0" />
            <div className="min-w-0">
              <div className="text-[10px] uppercase tracking-wider text-muted-foreground">Root cause · why is this cost high?</div>
              <div className="text-sm font-semibold truncate">
                {report?.resource_name ?? "Loading…"}
              </div>
            </div>
          </div>
          <Button size="sm" variant="ghost" onClick={onClose} aria-label="Close root-cause drawer">
            <X className="h-4 w-4" />
          </Button>
        </header>

        <div className="p-6 flex flex-col gap-5">
          {error ? (
            <div className="rounded-md border border-status-fail/30 bg-status-fail/5 p-4 text-sm">
              <div className="font-medium text-status-fail mb-1">Couldn't fetch RCA</div>
              <div className="text-muted-foreground">{error}</div>
            </div>
          ) : !report ? (
            <div className="flex items-center gap-2 text-sm text-muted-foreground italic">
              <Loader2 className="h-4 w-4 animate-spin" /> Traversing graph…
            </div>
          ) : (
            <>
              {/* Header strip — monthly $, service kind, stub badge */}
              <div className="grid grid-cols-3 gap-3">
                <div className="rounded-md border border-border p-3">
                  <div className="text-[10px] uppercase tracking-wider text-muted-foreground">Monthly</div>
                  <div className="text-xl font-semibold tabular-nums mt-0.5">{usd(report.monthly_usd)}</div>
                </div>
                <div className="rounded-md border border-border p-3">
                  <div className="text-[10px] uppercase tracking-wider text-muted-foreground">Service class</div>
                  <div className="text-sm font-semibold mt-0.5">{report.kind}</div>
                </div>
                <div className={`rounded-md border p-3 ${report.confidence >= 0.75 ? "border-status-pass/40 bg-status-pass/5" : report.confidence >= 0.55 ? "border-status-warning/40 bg-status-warning/5" : "border-status-fail/40 bg-status-fail/5"}`}>
                  <div className="text-[10px] uppercase tracking-wider text-muted-foreground">Confidence</div>
                  <div className="text-xl font-semibold tabular-nums mt-0.5">
                    {(report.confidence * 100).toFixed(0)}%
                  </div>
                  <div className="mt-1 h-1 rounded-full bg-secondary overflow-hidden">
                    <div
                      className={`h-full ${report.confidence >= 0.75 ? "bg-status-pass" : report.confidence >= 0.55 ? "bg-status-warning" : "bg-status-fail"}`}
                      style={{ width: `${Math.max(4, report.confidence * 100)}%` }}
                    />
                  </div>
                </div>
              </div>

              {/* Owner block — first because "who signs the cheque" is
                  the most immediately actionable answer. */}
              <div className="rounded-md border border-border p-4">
                <div className="flex items-center gap-2 mb-2">
                  <Users className="h-4 w-4 text-status-purple" />
                  <div className="text-sm font-semibold">Owner</div>
                  <Badge
                    variant={report.primary_owner.source === "tag" ? "pass"
                      : report.primary_owner.source === "rg_prefix" ? "warning"
                      : report.primary_owner.source === "aad_group" ? "info"
                      : "fail"}
                    className="text-[10px] uppercase"
                    title={`Resolved via ${report.primary_owner.source.replace("_", " ")}`}
                  >
                    {report.primary_owner.source === "tag" ? "Tag" :
                     report.primary_owner.source === "rg_prefix" ? "RG-prefix" :
                     report.primary_owner.source === "aad_group" ? "AAD" : "Unassigned"}
                  </Badge>
                </div>
                {report.primary_owner.email ? (
                  <>
                    <div className="text-sm font-mono">{report.primary_owner.email}</div>
                    <div className="text-xs text-muted-foreground mt-0.5">
                      Team <strong className="text-foreground">{report.primary_owner.team}</strong>
                      {report.primary_owner.cost_center && (
                        <> · cost centre <strong className="text-foreground">{report.primary_owner.cost_center}</strong></>
                      )}
                    </div>
                  </>
                ) : (
                  <div className="text-sm text-muted-foreground italic">
                    No owner resolved. Add an <code className="font-mono text-[11px]">owner</code> tag to the resource, or name a team by prefixing its resource group (<code className="font-mono text-[11px]">rg-&lt;team&gt;-*</code>).
                  </div>
                )}
              </div>

              {/* Root-cause paths — ranked by contribution. Each path
                  renders as a bar + graph pill sequence + signal
                  paragraph. */}
              <div className="rounded-md border border-border">
                <div className="px-4 py-3 border-b border-border-soft flex items-center gap-2">
                  <GitBranch className="h-4 w-4 text-status-purple" />
                  <div className="text-sm font-semibold">Root-cause paths</div>
                  <Badge variant="outline" className="text-[10px] uppercase">
                    depth 3 · graph traversal
                  </Badge>
                </div>
                {report.root_causes.length === 0 ? (
                  <div className="p-4 text-sm text-muted-foreground italic">
                    No signal — resource has no owner, no peer group, and no known service prior. Verify utilisation directly in the provider console.
                  </div>
                ) : (
                  <div className="divide-y divide-border/60">
                    {report.root_causes.map((c, i) => (
                      <RootCausePath key={`${c.path}-${i}`} cause={c} />
                    ))}
                  </div>
                )}
              </div>

              {/* Peer context — the "you're 1.5× the median" call-out. */}
              {report.peer_context && (
                <div className="rounded-md border border-status-warning/30 bg-status-warning/5 p-3 text-xs">
                  <div className="flex items-center gap-2 mb-1">
                    <TrendingUp className="h-3.5 w-3.5 text-status-warning" />
                    <div className="text-[10px] uppercase tracking-wider text-status-warning font-semibold">Peer context</div>
                  </div>
                  <div className="text-muted-foreground">{report.peer_context}</div>
                </div>
              )}

              {/* Stub disclaimer — surfaces the assumption source. */}
              {report.stub && (
                <div className="text-[11px] text-muted-foreground italic border-t border-border-soft pt-3">
                  {report.stub_reason.includes("SP creds")
                    ? "Utilisation numbers above are service-class priors, not live metrics. Configure ARM_TENANT_ID / ARM_CLIENT_ID / ARM_CLIENT_SECRET on the backend to switch to real Log Analytics data."
                    : `Stub mode — ${report.stub_reason}`}
                </div>
              )}
            </>
          )}
        </div>
      </div>
    </div>
  );
}

function RootCausePath({ cause }: { cause: RootCause }) {
  // Parse "A(x) → EDGE → B(y)" into nodes + edges for the graph
  // visual. Falls back to the raw path string if parsing fails —
  // never lose data.
  const segments: string[] = cause.path.split(/\s+[→←]\s+/);
  const arrows: string[] = cause.path.match(/[→←]/g) ?? [];
  return (
    <div className="p-4">
      <div className="flex items-baseline gap-3 mb-2">
        <div className="text-xs uppercase tracking-wider text-muted-foreground font-semibold tabular-nums">
          {(cause.contribution_pct * 100).toFixed(0)}% blame
        </div>
        <div className="flex-1 h-1 rounded-full bg-secondary overflow-hidden">
          <div className="h-full bg-status-purple" style={{ width: `${Math.max(4, cause.contribution_pct * 100)}%` }} />
        </div>
        <div className="text-[10px] text-muted-foreground uppercase tracking-wider">depth {cause.depth}</div>
      </div>

      {/* Path pills — small badges connected by arrows. Wraps to
          multiple lines on narrow screens so the drawer stays
          readable at any width. */}
      <div className="flex items-center gap-1.5 flex-wrap mb-2">
        {segments.map((seg, i) => (
          <span key={`${seg}-${i}`} className="inline-flex items-center gap-1.5">
            <span className="inline-block rounded border border-border bg-secondary/40 px-2 py-1 text-[11px] font-mono">
              {seg.trim()}
            </span>
            {i < segments.length - 1 && (
              <span className="text-muted-foreground text-xs" aria-hidden="true">
                {arrows[i] ?? "→"}
              </span>
            )}
          </span>
        ))}
      </div>

      <div className="text-xs text-muted-foreground leading-relaxed">
        {cause.signal}
      </div>
    </div>
  );
}

// ─── Section eyebrow ─────────────────────────────────────────────
//
// Small uppercase label + thin divider that groups related panels
// into visual bands. Matches the Governance dashboard's pattern of
// eyebrow strips between KPI + sub-sections and gives the Cost
// Optimization Estimate view the same "structured document" feel
// the rest of the platform has.
//
// Kept intentionally small — no card, no border-boxed container —
// so the grouping reads as typography rather than another chrome.

// ── Data-source explainer ──────────────────────────────────────
//
// A short card at the top of the Estimate tab that names the two
// systems Matrix stitches together — the deterministic estimator
// (from the canvas) and the live cloud feed (from the connected
// subscription). Users kept confusing panels because "cost" without
// a source label is ambiguous. This card is the answer to "which
// number should I trust?".

function DataSourceExplainer() {
  const [dismissed, setDismissed] = useState(false);
  // Persist dismissal so returning users don't see it every visit.
  useEffect(() => {
    try {
      if (window.localStorage.getItem("mado.cost.explainer.dismissed") === "1") {
        setDismissed(true);
      }
    } catch { /* private mode */ }
  }, []);
  if (dismissed) return null;
  const dismiss = () => {
    setDismissed(true);
    try { window.localStorage.setItem("mado.cost.explainer.dismissed", "1"); } catch { /* fine */ }
  };
  return (
    <Card className="border-status-purple/25 bg-status-purple/[0.02]">
      <CardContent className="p-4">
        <div className="flex items-start gap-3">
          <Info className="h-4 w-4 text-status-purple shrink-0 mt-0.5" />
          <div className="flex-1 min-w-0">
            <div className="text-sm font-semibold mb-2">Two views, one page. Here's what's what.</div>
            <div className="grid md:grid-cols-2 gap-3">
              <div className="rounded-md border border-status-info/25 bg-status-info/5 p-3">
                <div className="flex items-center gap-2 text-[11px] uppercase tracking-wider font-semibold text-status-info">
                  <Calculator className="h-3 w-3" /> ① From your canvas
                </div>
                <div className="text-[12px] mt-1.5 leading-relaxed">
                  Every service on your Architecture Studio canvas × Matrix's built-in
                  2026 pricing table. Deterministic. <strong>Not your bill.</strong>
                </div>
                <div className="text-[10.5px] text-muted-foreground mt-1.5 font-mono">
                  source: pricing-table.ts · walked against arch
                </div>
              </div>
              <div className="rounded-md border border-status-pass/25 bg-status-pass/5 p-3">
                <div className="flex items-center gap-2 text-[11px] uppercase tracking-wider font-semibold text-status-pass">
                  <Radio className="h-3 w-3" /> ② From your cloud
                </div>
                <div className="text-[12px] mt-1.5 leading-relaxed">
                  Real usage read from Azure Cost Management (or AWS Cost Explorer).
                  <strong> Same numbers as the Azure Portal.</strong>
                </div>
                <div className="text-[10.5px] text-muted-foreground mt-1.5 font-mono">
                  source: /api/cost/live · via your Cloud Connection
                </div>
              </div>
            </div>
            <div className="text-[11.5px] text-muted-foreground mt-2.5 leading-relaxed">
              The <strong>Estimate vs Actual</strong> panel below compares them —
              positive delta means you're spending more than the arch predicted;
              negative means you're under.
            </div>
          </div>
          <button
            type="button"
            onClick={dismiss}
            className="text-[11px] text-muted-foreground hover:text-foreground shrink-0 -mr-1 -mt-1 px-2 py-0.5"
            title="Hide this explainer"
          >
            <X className="h-3.5 w-3.5" />
          </button>
        </div>
      </CardContent>
    </Card>
  );
}

function SectionEyebrow({ label, hint }: { label: string; hint?: string }) {
  return (
    <div className="flex items-baseline gap-3 pt-2 first:pt-0">
      <div className="text-[10px] uppercase tracking-[0.18em] font-semibold text-status-purple">
        {label}
      </div>
      <div className="h-px flex-1 bg-border/70" />
      {hint && (
        <div className="text-[10.5px] text-muted-foreground italic">
          {hint}
        </div>
      )}
    </div>
  );
}
