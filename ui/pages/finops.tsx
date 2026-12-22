import { useEffect, useState } from "react";
import { Link, useParams } from "react-router-dom";
import {
  PiggyBank, TrendingUp, TrendingDown, AlertTriangle, ArrowDown, ArrowUp, ArrowRight, BarChart3,
  Zap, Layers, Calendar, Sparkles, Trash2, Wrench, Check, Tag, Users, Calculator, Database, Plug, RefreshCcw,
} from "lucide-react";
import { listScans, getFindings } from "../lib/api/cloud-connect";
import { ResponsiveContainer, AreaChart, Area, XAxis, YAxis, Tooltip, BarChart, Bar, Cell, PieChart, Pie } from "recharts";
import { PageContainer, PageHeader, StatCard } from "../components/ui/section";
import { Card, CardHeader, CardTitle, CardDescription, CardContent } from "../components/ui/card";
import { Badge, modeVariant } from "../components/ui/badge";
import { Button } from "../components/ui/button";
import { Progress } from "../components/ui/progress";
import { InfoTooltip } from "../components/ui/info";
import { Tabs } from "../components/ui/tabs";
import { Input } from "../components/ui/input";
import { NumberTicker } from "../components/ui/number-ticker";
import { TOOLTIPS } from "../lib/tooltips";
import { IntegrationFlow } from "../components/ui/integration-flow";
import {
  FINOPS_RECOMMENDATIONS, FINOPS_COST_BY_SERVICE, FINOPS_DAILY_SPEND, FINOPS_ANOMALIES,
  type FinopsRecommendation,
} from "../lib/mock-data";
import { FINOPS_SOURCES, FINOPS_PIPELINE, FINOPS_OUTPUTS } from "../lib/platform-watch-data";
import { formatCurrency, formatRelativeTime } from "../lib/utils";

function FinopsFlowInner() {
  return <IntegrationFlow sources={FINOPS_SOURCES} pipeline={FINOPS_PIPELINE} outputs={FINOPS_OUTPUTS} />;
}

const TAB_LIST = [
  { id: "overview", label: "Overview", icon: BarChart3 },
  { id: "breakdown", label: "Breakdown", icon: Tag },
  { id: "calculator", label: "RI Calculator", icon: Calculator },
  { id: "anomalies", label: "Anomalies", icon: AlertTriangle },
  { id: "sources", label: "Sources & Pipeline", icon: Database },
];

const COST_BY_TAG = [
  { name: "platform-engineering", value: 4820, color: "var(--color-status-purple)" },
  { name: "data-team", value: 3640, color: "var(--color-status-info)" },
  { name: "product", value: 2120, color: "var(--color-status-warning)" },
  { name: "ml-research", value: 1480, color: "var(--color-status-pass)" },
  { name: "untagged", value: 1742, color: "var(--color-status-fail)" },
];

const COST_BY_ENV = [
  { env: "prod", spend: 8240, deltaPct: 0.04 },
  { env: "staging", spend: 2960, deltaPct: -0.01 },
  { env: "dev", spend: 1860, deltaPct: 0.12 },
  { env: "sandbox", spend: 740, deltaPct: 0 },
];

const CATEGORY_ICON: Record<string, React.ComponentType<{ className?: string }>> = {
  "right-size": Wrench,
  "tier-change": Layers,
  "schedule": Calendar,
  "reserved-instance": Sparkles,
  "idle": Trash2,
  "delete": Trash2,
};

export default function FinopsPage() {
  const [tab, setTab] = useState("overview");
  const [selected, setSelected] = useState<FinopsRecommendation>(FINOPS_RECOMMENDATIONS[0]);
  const [accepted, setAccepted] = useState<string[]>([]);
  const liveScanSavings = useLiveScanSavings();
  const totalMonthlySaving = FINOPS_RECOMMENDATIONS.reduce((s, r) => s + r.monthlySavingUsd, 0);
  const monthSpend = FINOPS_COST_BY_SERVICE.reduce((s, c) => s + c.spendUsd, 0);
  const dailyChartData = FINOPS_DAILY_SPEND.map((v, i) => ({ day: i + 1, spend: v }));

  return (
    <PageContainer>
      <PageHeader
        title={
          <>
            FinOps Cost Optimization
            <Badge variant={modeVariant("suggest")} className="text-[10px]">mode: suggest</Badge>
            <InfoTooltip title="FinOps module">{TOOLTIPS.module_finops.body}</InfoTooltip>
          </>
        }
        description="Continuously watches Azure spend + utilisation. Ranks optimization opportunities by $ saving × confidence × effort × risk."
        actions={
          <div className="flex gap-2">
            <Button variant="outline" size="sm">
              <BarChart3 className="h-4 w-4" /> Export report
            </Button>
            <Button size="sm">
              Apply selected ({accepted.length})
            </Button>
          </div>
        }
      />

      <Tabs tabs={TAB_LIST} value={tab} onChange={setTab} />

      {/* KPI tiles */}
      <div className="grid grid-cols-2 lg:grid-cols-4 gap-3">
        <StatCardInfo
          label="MTD spend"
          value={formatCurrency(monthSpend)}
          delta="59% of $25k budget"
          tooltipKey="budget"
        />
        <StatCardInfo
          label="Forecast (EOM)"
          value={formatCurrency(monthSpend * 1.34)}
          delta="-3% vs last month"
          positive
          tooltipBody="Linear + day-of-week seasonality fit on the last 30 days. Ignores anomalies."
        />
        <StatCardInfo
          label="Recommended saving"
          value={formatCurrency(totalMonthlySaving) + "/mo"}
          delta={`${FINOPS_RECOMMENDATIONS.length} opportunities`}
          positive
          tooltipBody="Sum of estimated monthly savings across all recommendations. Verified post-application via cost-diff measurement over 30 days."
        />
        <StatCardInfo
          label="Anomaly alerts"
          value={String(FINOPS_ANOMALIES.length)}
          delta="last 24h"
          tooltipBody="Resources where daily spend diverged from 7-day rolling average by > 1.5×. Surfaces silent regressions before month-end shock."
        />
      </div>

      {tab === "breakdown" && <BreakdownPanel />}
      {tab === "calculator" && <RiCalculatorPanel />}
      {tab === "anomalies" && <AnomaliesPanel />}
      {tab === "sources" && <SourcesPanel />}

      {tab !== "overview" ? null : (
      <>
      {/* Live cloud-scan savings banner — appears when the most-recent
          Cloud Assessment scan flagged cost findings. Distinct from the
          mock recommendations below (which are illustrative) — these come
          from the customer's actual scanned account. */}
      {liveScanSavings && liveScanSavings.cost_saving_usd_per_month > 0 && (
        <Card className="border-status-purple/40 bg-status-purple/5">
          <CardContent className="p-4 flex items-start gap-3">
            <Sparkles className="h-4 w-4 text-status-purple shrink-0 mt-0.5" />
            <div className="flex-1 min-w-0">
              <div className="text-sm font-semibold">From your last cloud scan</div>
              <div className="text-xs text-muted-foreground mt-0.5">
                {liveScanSavings.cost_findings} cost finding{liveScanSavings.cost_findings === 1 ? "" : "s"} worth <span className="font-medium text-foreground">${liveScanSavings.cost_saving_usd_per_month}/mo</span> in savings across your connected Azure / AWS accounts.
                {liveScanSavings.compliance_gaps_count > 0 && <> Also {liveScanSavings.compliance_gaps_count} compliance gap{liveScanSavings.compliance_gaps_count === 1 ? "" : "s"} to triage.</>}
              </div>
            </div>
            <Link to="/cloud-assessment?tab=findings"><Button size="sm" variant="outline">View findings <ArrowRight className="h-3 w-3" /></Button></Link>
          </CardContent>
        </Card>
      )}

      {/* Anomalies banner */}
      {FINOPS_ANOMALIES.length > 0 && (
        <Card className="border-status-warning/40 bg-status-warning/5">
          <CardContent className="p-4 flex flex-col gap-2">
            {FINOPS_ANOMALIES.map((a) => (
              <div key={a.id} className="flex items-start gap-3">
                <AlertTriangle className={`h-4 w-4 shrink-0 mt-0.5 ${a.severity === "alert" ? "text-destructive" : "text-status-warning"}`} />
                <div className="flex-1 min-w-0">
                  <div className="text-sm font-medium leading-snug">{a.message}</div>
                  <div className="text-xs text-muted-foreground mt-0.5">
                    {a.resource} · {formatRelativeTime(a.ts)}
                  </div>
                </div>
                <Button variant="ghost" size="sm">Investigate</Button>
              </div>
            ))}
          </CardContent>
        </Card>
      )}

      {/* Spend trend + service breakdown */}
      <div className="grid lg:grid-cols-3 gap-6">
        <Card className="lg:col-span-2">
          <CardHeader>
            <div className="flex items-center justify-between">
              <div>
                <CardTitle className="flex items-center gap-2">
                  Daily spend
                  <InfoTooltip side="bottom">
                    All Azure services across this tenant, in USD. Forecast extrapolates the last 14 days
                    with day-of-week seasonality.
                  </InfoTooltip>
                </CardTitle>
                <CardDescription>Last 30 days · all services</CardDescription>
              </div>
              <Badge variant="outline" className="text-xs">tenant: Northwind · Internal</Badge>
            </div>
          </CardHeader>
          <CardContent>
            <div className="h-56 -mx-2">
              <ResponsiveContainer width="100%" height="100%">
                <AreaChart data={dailyChartData} margin={{ top: 8, right: 8, bottom: 4, left: 4 }}>
                  <defs>
                    <linearGradient id="finops-spend" x1="0" y1="0" x2="0" y2="1">
                      <stop offset="0%" stopColor="var(--color-status-purple)" stopOpacity={0.45} />
                      <stop offset="100%" stopColor="var(--color-status-purple)" stopOpacity={0} />
                    </linearGradient>
                  </defs>
                  <XAxis dataKey="day" stroke="var(--color-muted-foreground)" fontSize={10} tickLine={false} axisLine={false} />
                  <Tooltip
                    contentStyle={{
                      background: "var(--color-popover)",
                      border: "1px solid var(--color-border)",
                      borderRadius: "0.5rem",
                      fontSize: "12px",
                    }}
                    formatter={(v: number) => [`$${v}`, "spend"]}
                    labelFormatter={(l) => `Day ${l}`}
                  />
                  <Area type="monotone" dataKey="spend" stroke="var(--color-status-purple)" strokeWidth={2} fill="url(#finops-spend)" />
                </AreaChart>
              </ResponsiveContainer>
            </div>
          </CardContent>
        </Card>

        <Card>
          <CardHeader>
            <CardTitle className="flex items-center gap-2">
              Top services
              <InfoTooltip>
                Costliest services this month with week-over-week change. Filters to actionable resources only
                (excludes baseline networking + identity).
              </InfoTooltip>
            </CardTitle>
          </CardHeader>
          <CardContent>
            <div className="space-y-2.5">
              {FINOPS_COST_BY_SERVICE.map((c) => (
                <div key={c.service}>
                  <div className="flex items-center justify-between text-sm mb-1">
                    <span className="truncate">{c.service}</span>
                    <span className="tabular-nums shrink-0 ml-2">{formatCurrency(c.spendUsd)}</span>
                  </div>
                  <div className="flex items-center gap-2">
                    <Progress value={c.share * 100} variant="info" className="h-1" />
                    <span className={`text-[10px] tabular-nums w-12 text-right shrink-0 ${
                      c.delta7d > 0.02 ? "text-status-fail" : c.delta7d < -0.02 ? "text-status-pass" : "text-muted-foreground"
                    }`}>
                      {c.delta7d > 0 ? "+" : ""}{(c.delta7d * 100).toFixed(0)}%
                    </span>
                  </div>
                </div>
              ))}
            </div>
          </CardContent>
        </Card>
      </div>

      {/* Recommendations + selected detail */}
      <div className="grid lg:grid-cols-3 gap-6">
        <Card className="lg:col-span-1">
          <CardHeader>
            <div className="flex items-center justify-between">
              <CardTitle className="flex items-center gap-2">
                Opportunities
                <InfoTooltip>
                  Ranked by <strong>$ × confidence × (1 − risk)</strong>. Each card shows expected monthly
                  saving, automation effort, and the risk class.
                </InfoTooltip>
              </CardTitle>
              <Badge variant="outline" className="text-xs">{FINOPS_RECOMMENDATIONS.length}</Badge>
            </div>
          </CardHeader>
          <CardContent className="flex flex-col gap-2">
            {FINOPS_RECOMMENDATIONS.map((r) => {
              const Icon = CATEGORY_ICON[r.category] ?? Wrench;
              const active = selected.id === r.id;
              const isAccepted = accepted.includes(r.id);
              return (
                <button
                  key={r.id}
                  onClick={() => setSelected(r)}
                  className={`text-left p-3 rounded-md border transition-colors ${
                    active ? "border-foreground bg-accent/40" : "border-border hover:bg-accent/30"
                  }`}
                >
                  <div className="flex items-start gap-2.5">
                    <div className={`h-8 w-8 rounded-md bg-secondary flex items-center justify-center shrink-0 ${
                      r.category === "idle" || r.category === "delete" ? "text-destructive" : "text-status-pass"
                    }`}>
                      <Icon className="h-4 w-4" />
                    </div>
                    <div className="flex-1 min-w-0">
                      <div className="text-sm font-medium leading-snug">{r.title}</div>
                      <div className="flex items-center gap-2 mt-1.5 flex-wrap">
                        <span className="text-status-pass text-sm font-semibold tabular-nums">
                          {formatCurrency(r.monthlySavingUsd)}/mo
                        </span>
                        <span className="text-[10px] text-muted-foreground">·</span>
                        <span className="text-[10px] text-muted-foreground tabular-nums">
                          {(r.confidence * 100).toFixed(0)}% conf
                        </span>
                        <Badge variant="outline" className="text-[10px] capitalize">{r.effort}</Badge>
                      </div>
                    </div>
                    {isAccepted && <Check className="h-4 w-4 text-status-pass shrink-0" />}
                  </div>
                </button>
              );
            })}
          </CardContent>
        </Card>

        {/* Detail */}
        <Card className="lg:col-span-2">
          <CardHeader>
            <div className="flex items-start justify-between gap-3">
              <div className="flex-1 min-w-0">
                <CardTitle className="text-lg leading-tight">{selected.title}</CardTitle>
                <CardDescription className="mt-1">
                  <span className="font-mono text-[11px]">{selected.resource}</span>
                </CardDescription>
              </div>
              <div className="flex items-center gap-1.5 shrink-0">
                <Badge variant={selected.risk === "none" || selected.risk === "dev-only" ? "pass" : selected.risk === "review" ? "warning" : "fail"}>
                  risk: {selected.risk}
                </Badge>
                <Badge variant="outline" className="capitalize">{selected.effort}</Badge>
              </div>
            </div>
          </CardHeader>
          <CardContent className="space-y-5">
            {/* Numbers strip */}
            <div className="grid grid-cols-3 gap-3">
              <div className="rounded-md border border-border p-3 bg-status-pass/5">
                <div className="text-[10px] uppercase tracking-wider text-muted-foreground">Monthly saving</div>
                <div className="text-2xl font-semibold tabular-nums text-status-pass mt-1">
                  {formatCurrency(selected.monthlySavingUsd)}
                </div>
                <div className="text-[10px] text-muted-foreground mt-0.5">≈ {formatCurrency(selected.monthlySavingUsd * 12)} annualised</div>
              </div>
              <div className="rounded-md border border-border p-3">
                <div className="text-[10px] uppercase tracking-wider text-muted-foreground flex items-center gap-1">
                  Confidence
                  <InfoTooltip side="bottom">
                    Combined signal from utilisation evidence, observation window length, and pattern match
                    against historical successful applications.
                  </InfoTooltip>
                </div>
                <div className="text-2xl font-semibold tabular-nums mt-1">
                  {(selected.confidence * 100).toFixed(0)}%
                </div>
                <Progress value={selected.confidence * 100} variant={selected.confidence > 0.85 ? "pass" : "warning"} className="h-1 mt-2" />
              </div>
              <div className="rounded-md border border-border p-3">
                <div className="text-[10px] uppercase tracking-wider text-muted-foreground">Category</div>
                <div className="text-base font-medium capitalize mt-1">{selected.category.replace(/-/g, " ")}</div>
                <div className="text-[10px] text-muted-foreground mt-1.5">
                  {selected.effort === "one-click" && "one-click apply (Apply mode)"}
                  {selected.effort === "PR" && "module opens fix PR for review"}
                  {selected.effort === "manual" && "step-by-step instructions provided"}
                  {selected.effort === "procurement" && "requires finops_lead approval"}
                </div>
              </div>
            </div>

            <div>
              <div className="text-xs uppercase tracking-wider text-muted-foreground mb-2 flex items-center gap-1.5">
                Evidence
                <InfoTooltip>
                  Concrete utilisation signals + history that drive the recommendation.
                  Same data the validator uses; you see exactly what the agent saw.
                </InfoTooltip>
              </div>
              <ul className="space-y-1.5">
                {selected.evidence.map((e, i) => (
                  <li key={i} className="flex items-start gap-2 text-sm">
                    <ArrowDown className="h-3.5 w-3.5 text-muted-foreground shrink-0 mt-0.5" />
                    <span>{e}</span>
                  </li>
                ))}
              </ul>
            </div>

            <div>
              <div className="text-xs uppercase tracking-wider text-muted-foreground mb-2">Proposed change</div>
              <pre className="text-xs font-mono leading-relaxed bg-secondary/40 rounded-md p-4 border border-border overflow-auto whitespace-pre">
{selected.actionPreview}
              </pre>
            </div>

            <div className="flex items-center justify-between pt-3 border-t border-border">
              <div className="text-xs text-muted-foreground">
                {selected.effort === "one-click"
                  ? "Available in Apply mode. Currently Suggest — would draft an action card."
                  : selected.effort === "PR"
                  ? "Module would open a Terraform PR with the diff above for review."
                  : selected.effort === "procurement"
                  ? "Requires finops_lead approval before purchase."
                  : "Manual instructions — copy steps to runbook."}
              </div>
              <div className="flex items-center gap-2">
                <Button variant="ghost" size="sm">Snooze 30d</Button>
                {accepted.includes(selected.id) ? (
                  <Button variant="outline" size="sm" onClick={() => setAccepted((a) => a.filter((x) => x !== selected.id))}>
                    <Check className="h-4 w-4" /> Accepted
                  </Button>
                ) : (
                  <Button size="sm" onClick={() => setAccepted((a) => [...a, selected.id])}>
                    <Zap className="h-4 w-4" /> Accept
                  </Button>
                )}
              </div>
            </div>
          </CardContent>
        </Card>
      </div>

      </>
      )}

      {/* Bottom row: total + how it works (always visible) */}
      <Card className="bg-hero-gradient border-status-purple/20">
        <CardContent className="p-6 grid md:grid-cols-3 gap-6 items-center">
          <div className="md:col-span-1">
            <div className="text-xs uppercase tracking-wider text-muted-foreground mb-1">Total opportunity</div>
            <div className="text-4xl font-semibold tabular-nums text-status-pass">
              {formatCurrency(totalMonthlySaving)}<span className="text-base text-muted-foreground font-normal">/mo</span>
            </div>
            <div className="text-sm text-muted-foreground mt-1">
              ≈ {formatCurrency(totalMonthlySaving * 12)} annualised — {Math.round((totalMonthlySaving / monthSpend) * 100)}% of current run-rate
            </div>
          </div>
          <div className="md:col-span-2 grid grid-cols-3 gap-4 text-sm">
            {[
              ["1. Watch", "Pulls Cost Management API, Advisor, Monitor metrics every 6h."],
              ["2. Rank", "$ saving × confidence × (1 − risk). Pattern library matches against playbooks."],
              ["3. Act", "One-click in Apply mode; PR for IaC; procurement track for RIs."],
            ].map(([t, d]) => (
              <div key={t}>
                <div className="font-semibold text-sm mb-1">{t}</div>
                <div className="text-xs text-muted-foreground leading-relaxed">{d}</div>
              </div>
            ))}
          </div>
        </CardContent>
      </Card>
    </PageContainer>
  );
}

function SourcesPanel() {
  return (
    <div className="space-y-4">
      <div className="rounded-lg bg-hero-gradient border border-status-info/20 p-4">
        <div className="flex items-start gap-3">
          <div className="h-10 w-10 rounded-md bg-status-info/15 flex items-center justify-center text-status-info shrink-0">
            <Plug className="h-5 w-5" />
          </div>
          <div className="flex-1">
            <div className="flex items-center gap-2 flex-wrap mb-1">
              <span className="text-sm font-semibold">How FinOps measures cost</span>
              <Badge variant="info" className="text-[10px]">all 6 sources connected</Badge>
            </div>
            <p className="text-xs text-muted-foreground leading-relaxed">
              Six Azure APIs feed our pipeline every 6 hours (some real-time). Data lands in Postgres, runs through anomaly
              detection, then a Sonnet 4.6 agent + a curated playbook catalog produces ranked recommendations.
            </p>
          </div>
        </div>
      </div>

      <Card>
        <CardContent className="p-4">
          <FinopsIntegrationFlow />
        </CardContent>
      </Card>

      <div className="grid md:grid-cols-2 gap-4">
        <Card>
          <CardHeader>
            <CardTitle className="text-base flex items-center gap-2">
              <RefreshCcw className="h-4 w-4" /> Last ingestion run
            </CardTitle>
            <CardDescription>Per-source freshness and health.</CardDescription>
          </CardHeader>
          <CardContent>
            <table className="w-full text-sm">
              <tbody className="divide-y divide-border">
                {[
                  ["Cost Management",   "2h 14m ago", "✓ 312 resources synced"],
                  ["Advisor",           "8h 02m ago", "✓ 47 recommendations"],
                  ["Monitor metrics",   "0h 38m ago", "✓ top-100 drivers updated"],
                  ["RI recommendations","4d ago",     "✓ 3 SKU classes"],
                  ["Budgets",           "real-time",  "✓ 4 alerts active"],
                  ["Resource Graph",    "5h 18m ago", "⚠ 312 untagged resources flagged"],
                ].map(([source, when, status], i) => (
                  <tr key={i}>
                    <td className="py-2 font-medium text-xs">{source}</td>
                    <td className="py-2 text-xs text-muted-foreground">{when}</td>
                    <td className={`py-2 text-xs text-right ${(status as string).startsWith("⚠") ? "text-status-warning" : "text-status-pass"}`}>{status as string}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </CardContent>
        </Card>

        <Card>
          <CardHeader>
            <CardTitle className="text-base flex items-center gap-2">
              <Wrench className="h-4 w-4" /> Setup
            </CardTitle>
            <CardDescription>What it takes to enable FinOps for a tenant.</CardDescription>
          </CardHeader>
          <CardContent>
            <ol className="space-y-3 text-sm">
              {[
                ["Grant Reader role on the subscription", "to the Matrix service principal · 1 click in Azure Portal"],
                ["Authorise Cost Management API", "delegated to platform_admin · OAuth flow"],
                ["Set monthly budget", "Settings → Tenant → Budget · used as alert threshold"],
                ["(Optional) Map cost-center tags", "lets the Breakdown tab group spend by team"],
              ].map(([t, d], i) => (
                <li key={i} className="flex gap-3">
                  <div className="h-6 w-6 rounded-full bg-secondary text-foreground text-xs font-semibold flex items-center justify-center shrink-0">{i + 1}</div>
                  <div>
                    <div className="font-medium leading-tight text-sm">{t as string}</div>
                    <div className="text-xs text-muted-foreground">{d as string}</div>
                  </div>
                </li>
              ))}
            </ol>
          </CardContent>
        </Card>
      </div>

      <Card className="bg-status-info/5 border-status-info/20">
        <CardContent className="p-5 flex items-start gap-3">
          <Sparkles className="h-4 w-4 text-status-info shrink-0 mt-0.5" />
          <div className="text-xs leading-relaxed">
            <div className="font-medium text-foreground mb-1">Variance loop closes back to pre-sales</div>
            Every weekly variance report (estimated vs actual on engagements that came from the Pre-sales module) is fed
            back into the Architecture &amp; Cost Validator (M3) eval set — so future proposals get more accurate cost
            estimates over time.
          </div>
        </CardContent>
      </Card>
    </div>
  );
}

function FinopsIntegrationFlow() {
  // Imported lazily so the BreakdownPanel + others stay simple.
  // Component import is at top of file.
  return <FinopsFlowInner />;
}

function BreakdownPanel() {
  return (
    <div className="grid lg:grid-cols-2 gap-6">
      <Card>
        <CardHeader>
          <CardTitle className="flex items-center gap-2">
            <Tag className="h-4 w-4" /> Cost by tag
            <InfoTooltip>
              Spend grouped by the <code>cost_center</code> / <code>team</code> tag on resources. Untagged spend
              is a red flag for governance — surfaces here so it can't hide.
            </InfoTooltip>
          </CardTitle>
          <CardDescription>This month · click a slice for resource list</CardDescription>
        </CardHeader>
        <CardContent>
          <div className="grid grid-cols-2 gap-4 items-center">
            <div className="h-48">
              <ResponsiveContainer width="100%" height="100%">
                <PieChart>
                  <Pie
                    data={COST_BY_TAG}
                    dataKey="value"
                    nameKey="name"
                    innerRadius={48}
                    outerRadius={80}
                    paddingAngle={2}
                    stroke="var(--color-card)"
                  >
                    {COST_BY_TAG.map((d, i) => (
                      <Cell key={i} fill={d.color} />
                    ))}
                  </Pie>
                  <Tooltip
                    contentStyle={{ background: "var(--color-popover)", border: "1px solid var(--color-border)", borderRadius: "0.5rem", fontSize: "12px" }}
                    formatter={(v: number) => formatCurrency(v)}
                  />
                </PieChart>
              </ResponsiveContainer>
            </div>
            <div className="flex flex-col gap-2">
              {COST_BY_TAG.map((t) => (
                <div key={t.name} className="flex items-center gap-2 text-sm">
                  <span className="h-2.5 w-2.5 rounded-sm shrink-0" style={{ background: t.color }} />
                  <span className="flex-1 truncate font-mono text-xs">{t.name}</span>
                  <span className="tabular-nums shrink-0">{formatCurrency(t.value)}</span>
                </div>
              ))}
            </div>
          </div>
        </CardContent>
      </Card>

      <Card>
        <CardHeader>
          <CardTitle className="flex items-center gap-2">
            <Layers className="h-4 w-4" /> Cost by environment
          </CardTitle>
          <CardDescription>Watch dev/sandbox creep — silent killer.</CardDescription>
        </CardHeader>
        <CardContent>
          <div className="h-48">
            <ResponsiveContainer width="100%" height="100%">
              <BarChart data={COST_BY_ENV} margin={{ top: 8, right: 8, bottom: 4, left: 4 }}>
                <XAxis dataKey="env" stroke="var(--color-muted-foreground)" fontSize={10} tickLine={false} axisLine={false} />
                <YAxis stroke="var(--color-muted-foreground)" fontSize={10} tickLine={false} axisLine={false} width={40} />
                <Tooltip
                  contentStyle={{ background: "var(--color-popover)", border: "1px solid var(--color-border)", borderRadius: "0.5rem", fontSize: "12px" }}
                  formatter={(v: number) => formatCurrency(v)}
                />
                <Bar dataKey="spend" radius={[4, 4, 0, 0]}>
                  {COST_BY_ENV.map((e, i) => (
                    <Cell key={i} fill={e.env === "prod" ? "var(--color-status-purple)" : e.env === "staging" ? "var(--color-status-info)" : "var(--color-status-warning)"} />
                  ))}
                </Bar>
              </BarChart>
            </ResponsiveContainer>
          </div>
          <div className="mt-3 grid grid-cols-2 gap-2 text-xs">
            {COST_BY_ENV.map((e) => (
              <div key={e.env} className="flex items-center justify-between border-b border-border py-1">
                <span className="capitalize">{e.env}</span>
                <span className="tabular-nums">{formatCurrency(e.spend)}</span>
                <span className={`tabular-nums w-12 text-right ${e.deltaPct > 0.05 ? "text-status-fail" : e.deltaPct < -0.02 ? "text-status-pass" : "text-muted-foreground"}`}>
                  {e.deltaPct > 0 ? "+" : ""}{(e.deltaPct * 100).toFixed(0)}%
                </span>
              </div>
            ))}
          </div>
        </CardContent>
      </Card>

      <Card className="lg:col-span-2">
        <CardHeader>
          <CardTitle className="flex items-center gap-2">
            <Users className="h-4 w-4" /> Top cost drivers · this month
          </CardTitle>
          <CardDescription>Resources with the largest week-over-week jump.</CardDescription>
        </CardHeader>
        <CardContent className="p-0">
          <table className="w-full text-sm">
            <thead className="bg-secondary/40">
              <tr className="text-xs uppercase tracking-wider text-muted-foreground">
                <th className="text-left font-medium px-5 py-2.5">Resource</th>
                <th className="text-left font-medium px-5 py-2.5">Tag</th>
                <th className="text-right font-medium px-5 py-2.5">Spend</th>
                <th className="text-right font-medium px-5 py-2.5">Δ 7d</th>
                <th className="text-right font-medium px-5 py-2.5">Action</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-border">
              {[
                ["aks-app-1 / nodepool-app", "platform-engineering", 2120, 0.41, "Right-size"],
                ["dbw-prod / cluster-pool", "data-team", 1840, 0.06, "—"],
                ["synapse / sqlpool-warehouse", "data-team", 1820, 0.0, "Schedule pause"],
                ["openai / completion (eastus2)", "untagged", 84, 1.0, "Tag + investigate"],
                ["stsapadflogs", "data-team", 312, 0.0, "Tier → Cool"],
              ].map((r, i) => (
                <tr key={i} className="hover:bg-accent/30">
                  <td className="px-5 py-3 font-mono text-xs">{r[0]}</td>
                  <td className="px-5 py-3 text-xs text-muted-foreground">{r[1]}</td>
                  <td className="px-5 py-3 text-right tabular-nums">{formatCurrency(r[2] as number)}</td>
                  <td className={`px-5 py-3 text-right tabular-nums text-xs ${(r[3] as number) > 0.1 ? "text-status-fail" : "text-muted-foreground"}`}>
                    {((r[3] as number) * 100).toFixed(0)}%
                  </td>
                  <td className="px-5 py-3 text-right">
                    {r[4] !== "—" ? <Badge variant="outline" className="text-[10px]">{r[4] as string}</Badge> : <span className="text-xs text-muted-foreground">—</span>}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </CardContent>
      </Card>
    </div>
  );
}

function RiCalculatorPanel() {
  const [coverage, setCoverage] = useState(75);
  const [term, setTerm] = useState<"1y" | "3y">("1y");
  const [upfront, setUpfront] = useState<"none" | "partial" | "all">("none");

  const baselineMonthly = 6160;
  const savingPctByTerm = term === "1y" ? 0.38 : 0.62;
  const upfrontUplift = upfront === "all" ? 0.06 : upfront === "partial" ? 0.03 : 0;
  const effectivePct = Math.min(0.72, savingPctByTerm + upfrontUplift);
  const monthlySaving = Math.round((baselineMonthly * coverage) / 100 * effectivePct);
  const annualSaving = monthlySaving * 12;
  const totalCommit = Math.round((baselineMonthly * coverage) / 100 * (1 - effectivePct) * 12);

  return (
    <div className="grid lg:grid-cols-3 gap-6">
      <Card className="lg:col-span-1">
        <CardHeader>
          <CardTitle className="flex items-center gap-2">
            <Calculator className="h-4 w-4" /> Reserved Instance modeller
            <InfoTooltip>
              Shapes a 1-year or 3-year RI plan against your stable baseline. Commitment terms apply —
              never automated; requires <code>finops_lead</code> approval before purchase.
            </InfoTooltip>
          </CardTitle>
          <CardDescription>Tweak coverage % to see saving / commitment trade-off.</CardDescription>
        </CardHeader>
        <CardContent className="space-y-4">
          <div>
            <div className="text-xs uppercase tracking-wider text-muted-foreground mb-1.5">Coverage target</div>
            <div className="flex items-center gap-3">
              <input
                type="range"
                min={20}
                max={95}
                step={5}
                value={coverage}
                onChange={(e) => setCoverage(parseInt(e.target.value))}
                className="flex-1 accent-status-purple"
              />
              <span className="font-semibold tabular-nums w-12 text-right">{coverage}%</span>
            </div>
          </div>

          <div>
            <div className="text-xs uppercase tracking-wider text-muted-foreground mb-1.5">Term</div>
            <div className="flex gap-2">
              {(["1y", "3y"] as const).map((t) => (
                <button
                  key={t}
                  onClick={() => setTerm(t)}
                  className={`px-3 py-1.5 rounded-md border text-sm flex-1 ${term === t ? "border-foreground bg-accent/40" : "border-border hover:bg-accent/30"}`}
                >
                  {t === "1y" ? "1 year" : "3 years"}
                </button>
              ))}
            </div>
          </div>

          <div>
            <div className="text-xs uppercase tracking-wider text-muted-foreground mb-1.5">Upfront</div>
            <div className="flex gap-2">
              {(["none", "partial", "all"] as const).map((u) => (
                <button
                  key={u}
                  onClick={() => setUpfront(u)}
                  className={`px-3 py-1.5 rounded-md border text-xs flex-1 capitalize ${upfront === u ? "border-foreground bg-accent/40" : "border-border hover:bg-accent/30"}`}
                >
                  {u}
                </button>
              ))}
            </div>
          </div>

          <div className="pt-3 border-t border-border space-y-2 text-sm">
            <div className="flex justify-between">
              <span className="text-muted-foreground">Effective saving</span>
              <span className="tabular-nums">{(effectivePct * 100).toFixed(0)}%</span>
            </div>
            <div className="flex justify-between">
              <span className="text-muted-foreground">Annual commitment</span>
              <span className="tabular-nums">{formatCurrency(totalCommit)}</span>
            </div>
          </div>
        </CardContent>
      </Card>

      <Card className="lg:col-span-2 bg-hero-gradient border-status-pass/20">
        <CardContent className="p-6 flex flex-col justify-center h-full gap-5">
          <div>
            <div className="text-xs uppercase tracking-wider text-muted-foreground mb-1">Monthly saving</div>
            <div className="text-5xl font-semibold text-status-pass tabular-nums">
              <NumberTicker value={monthlySaving} prefix="$" />
            </div>
            <div className="text-sm text-muted-foreground mt-1">
              <NumberTicker value={annualSaving} prefix="$" /> annualised
            </div>
          </div>

          <div className="grid grid-cols-2 gap-3 text-sm">
            <div className="rounded-md border border-border p-3 bg-card/60">
              <div className="text-[10px] uppercase tracking-wider text-muted-foreground">Coverage on baseline</div>
              <div className="font-semibold tabular-nums">{coverage}% of {formatCurrency(baselineMonthly)}/mo</div>
            </div>
            <div className="rounded-md border border-border p-3 bg-card/60">
              <div className="text-[10px] uppercase tracking-wider text-muted-foreground">Commitment risk</div>
              <div className="font-semibold">{coverage > 80 ? "High" : coverage > 60 ? "Medium" : "Low"}</div>
            </div>
          </div>

          <div className="text-xs text-muted-foreground leading-relaxed">
            ⓘ The agent only suggests RI purchases when underlying workloads have been stable for ≥ 90 days. For ACME-Logistics
            workloads in this tenant, that condition is currently <span className="text-status-pass font-medium">met</span>.
          </div>

          <Button>
            Submit to <code className="font-mono mx-1">finops_lead</code> for approval
          </Button>
        </CardContent>
      </Card>
    </div>
  );
}

function AnomaliesPanel() {
  const detail = [
    {
      title: "AKS spend up 41% vs 7-day avg",
      resource: "Azure Kubernetes Service · aks-app-1",
      severity: "alert" as const,
      ts: "3h ago",
      body: `Cluster scaled from 3→8 nodes at 02:14 UTC and never scaled back. Likely cause: HPA target metric stuck after a deploy that changed the readiness probe semantics. Cost burn at current rate: ≈ $186/day extra.`,
      hypothesis: "Auto-scaler target metric stuck.",
      runbook: ["kubectl get hpa -n app1", "kubectl describe hpa <name>", "Verify probe semantics on the new image"],
    },
    {
      title: "First-time spend on Azure OpenAI",
      resource: "Azure OpenAI · eastus2",
      severity: "warn" as const,
      ts: "18h ago",
      body: `New service detected: $84/day on OpenAI completion endpoint. Resource is untagged — owner unknown. Could be legitimate new workload, or could be a misconfigured experiment leaking spend.`,
      hypothesis: "Untagged exploratory workload.",
      runbook: ["az monitor diagnostic-settings list --resource <id>", "Check who created the resource (Activity Log)", "Tag it or stop it"],
    },
  ];

  return (
    <div className="grid lg:grid-cols-2 gap-4">
      {detail.map((a, i) => (
        <Card key={i} className={a.severity === "alert" ? "border-destructive/40" : "border-status-warning/40"}>
          <CardHeader>
            <div className="flex items-start justify-between gap-2">
              <div>
                <CardTitle className="flex items-center gap-2">
                  <AlertTriangle className={`h-4 w-4 ${a.severity === "alert" ? "text-destructive" : "text-status-warning"}`} />
                  {a.title}
                </CardTitle>
                <CardDescription>{a.resource} · {a.ts}</CardDescription>
              </div>
              <Badge variant={a.severity === "alert" ? "fail" : "warning"} className="text-[10px] uppercase">
                {a.severity}
              </Badge>
            </div>
          </CardHeader>
          <CardContent className="space-y-4">
            <div className="text-sm leading-relaxed">{a.body}</div>
            <div>
              <div className="text-[10px] uppercase tracking-wider text-muted-foreground mb-1">Hypothesis</div>
              <div className="text-sm">{a.hypothesis}</div>
            </div>
            <div>
              <div className="text-[10px] uppercase tracking-wider text-muted-foreground mb-1">Runbook</div>
              <ol className="text-xs font-mono space-y-1 text-muted-foreground">
                {a.runbook.map((r, ri) => (
                  <li key={ri}>{ri + 1}. {r}</li>
                ))}
              </ol>
            </div>
            <div className="flex gap-2 pt-2 border-t border-border">
              <Button size="sm">Investigate</Button>
              <Button variant="outline" size="sm">Mark resolved</Button>
            </div>
          </CardContent>
        </Card>
      ))}
    </div>
  );
}

function StatCardInfo({
  label, value, delta, positive, tooltipKey, tooltipBody,
}: {
  label: string; value: string; delta?: string; positive?: boolean;
  tooltipKey?: keyof typeof TOOLTIPS; tooltipBody?: React.ReactNode;
}) {
  const tt = tooltipKey ? TOOLTIPS[tooltipKey] : null;
  return (
    <div className="rounded-lg border border-border bg-card p-4 flex flex-col gap-1">
      <div className="text-xs text-muted-foreground uppercase tracking-wider flex items-center gap-1.5">
        {label}
        {(tt || tooltipBody) && (
          <InfoTooltip title={tt?.title} side="bottom">
            {tt?.body ?? tooltipBody}
          </InfoTooltip>
        )}
      </div>
      <div className="text-2xl font-semibold tabular-nums">{value}</div>
      {delta && <div className={`text-xs ${positive === undefined ? "text-muted-foreground" : positive ? "text-status-pass" : "text-status-fail"}`}>{delta}</div>}
    </div>
  );
}


// ── Live cloud-scan savings (Phase 6 wire-up) ─────────────────────────────
// Pulls the latest Cloud Assessment scan + its findings so the FinOps
// page can surface real numbers above the mock recommendations.
interface LiveScanSavings {
  cost_saving_usd_per_month: number;
  cost_findings: number;
  compliance_gaps_count: number;
}
function useLiveScanSavings(): LiveScanSavings | null {
  // Project-scoped: finops lives at /p/:projectId/finops so the
  // cloud-connect calls need that projectId. When the param is
  // absent (legacy entry, route mismatch) the banner just stays
  // hidden — same graceful degradation as the catch below.
  const { projectId = "" } = useParams<{ projectId: string }>();
  const [v, setV] = useState<LiveScanSavings | null>(null);
  useEffect(() => {
    if (!projectId) return;
    let cancelled = false;
    (async () => {
      try {
        const scans = await listScans(projectId);
        const top = scans[0];
        if (!top) return;
        const report = await getFindings(projectId, top.id);
        if (cancelled) return;
        const costFindings = report.findings.filter((f) => f.domain === "cost").length;
        if (report.cost_saving_usd_per_month === 0 && costFindings === 0 && report.compliance_gaps_count === 0) return;
        setV({
          cost_saving_usd_per_month: report.cost_saving_usd_per_month,
          cost_findings: costFindings,
          compliance_gaps_count: report.compliance_gaps_count,
        });
      } catch { /* offline / no scans — banner stays hidden */ }
    })();
    return () => { cancelled = true; };
  }, [projectId]);
  return v;
}
