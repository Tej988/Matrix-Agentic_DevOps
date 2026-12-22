import { useEffect, useMemo, useState } from "react";
import { Link } from "react-router-dom";
import {
  LayoutDashboard, Bot, Network, ShieldCheck, CircleDollarSign, ShieldAlert,
  Sparkles, Activity, ArrowRight, CheckCircle2, AlertTriangle, Wand2,
  Inbox, Shield, Loader2, XCircle,
} from "lucide-react";
import { Card, CardContent } from "../../components/ui/card";
import { Button } from "../../components/ui/button";
import { NumberTicker } from "../../components/ui/number-ticker";
import { useToast } from "../../components/ui/toast";
import { useProjects, useActiveArchitecture, useProjectPath, CLOUD_META } from "../../lib/projects";
import { buildSampleArchitecture } from "../architecture-studio/sample-arch";
import { analyzeArchitecture } from "../architecture-studio/analyze";
import { buildIacContext, buildCicdContext, scan } from "../code-quality/scan";
import { aiReview } from "../code-quality/ai-review";
import { listApprovals, type Approval } from "../../lib/api/approvals";
import { getDecisions, type ClassificationResult, type Verdict } from "../../lib/api/security-agent";
import { SurfaceHero } from "../../components/layout/SurfaceHero";

// Agent identity for the live activity stream — same hues as the
// --color-agent-* tokens introduced in slice 1.
const AGENT_DOT: Record<string, string> = {
  security:   "bg-[var(--color-agent-security)]",
  infra:      "bg-[var(--color-agent-infra)]",
  l1ops:      "bg-[var(--color-agent-l1ops)]",
  cicd:       "bg-[var(--color-agent-cicd)]",
  monitoring: "bg-[var(--color-agent-monitoring)]",
  quality:    "bg-[var(--color-agent-quality)]",
  rca:        "bg-[var(--color-agent-rca)]",
};
const AGENT_LABEL: Record<string, string> = {
  security: "Security", infra: "Infra", l1ops: "L1 Ops", cicd: "CI/CD",
  monitoring: "Monitoring", quality: "Quality", rca: "RCA",
};
const VERDICT_TONE: Record<Verdict, string> = {
  allow:    "text-status-pass",
  escalate: "text-status-warning",
  deny:     "text-status-fail",
};

export default function OverviewDashboard() {
  const projects = useProjects();
  const sel = useActiveArchitecture();
  const toast = useToast();
  const pp = useProjectPath();
  const cloud = sel?.project.cloud ?? "azure";
  const arch = sel?.architecture.arch ?? buildSampleArchitecture(0);

  const analysis = useMemo(() => analyzeArchitecture(arch, 1), [arch]);
  const cq = useMemo(() => scan(buildIacContext(arch, cloud), buildCicdContext(cloud)), [arch, cloud]);
  const ai = useMemo(() => aiReview(arch, cloud), [arch, cloud]);
  const reliability = analysis.drReadiness === "High" ? 92 : analysis.drReadiness === "Medium" ? 78 : 60;

  // Live data from the slice-1 surfaces — approvals + security decisions.
  // Both endpoints fall through to offline mocks via the lib/api/ clients,
  // so this panel renders even with the backend down.
  const [approvals, setApprovals] = useState<Approval[]>([]);
  const [decisions, setDecisions] = useState<ClassificationResult[]>([]);
  useEffect(() => {
    let alive = true;
    Promise.all([listApprovals(), getDecisions(20)])
      .then(([a, d]) => { if (alive) { setApprovals(a); setDecisions(d); } })
      .catch(() => { /* offline fallback already returned mocks */ });
    return () => { alive = false; };
  }, []);

  const pendingApprovals = approvals.filter((a) => a.status === "pending").length;
  const recentApprovals = useMemo(
    () => [...approvals].sort((x, y) => y.requestedAt.localeCompare(x.requestedAt)).slice(0, 5),
    [approvals],
  );
  const recentAgents = decisions.slice(0, 6);

  return (
    <div className="surface-premium min-h-full">
    <SurfaceHero
      eyebrow="MISSION CONTROL · OVERVIEW"
      title="Autonomous cloud engineering"
      description={sel
        ? `Live across ${sel.project.name} (${CLOUD_META[cloud].label}) and ${projects.length} project${projects.length === 1 ? "" : "s"}.`
        : `${projects.length} project${projects.length === 1 ? "" : "s"} · open one for live metrics.`}
      icon={LayoutDashboard}
      actions={
        <>
          <Link to={pp("approvals")}>
            <Button variant="outline" size="sm" className="gap-1.5">
              <Inbox className="h-3.5 w-3.5" /> Approvals
              {pendingApprovals > 0 && (
                <span className="text-[10px] tabular-nums px-1.5 rounded bg-status-warning/15 text-status-warning">
                  {pendingApprovals}
                </span>
              )}
            </Button>
          </Link>
          <Link to={pp("security")}>
            <Button variant="outline" size="sm" className="gap-1.5">
              <Shield className="h-3.5 w-3.5" /> Security
            </Button>
          </Link>
          <Link to="/"><Button size="sm" className="gap-1.5"><Sparkles className="h-3.5 w-3.5" /> New project</Button></Link>
        </>
      }
    />
    <div className="max-w-7xl mx-auto p-6 lg:p-8 flex flex-col gap-6">

      {/* KPI row — added Pending Approvals as the first tile so it's the
          eye-magnet metric. Other tiles unchanged. */}
      <div className="grid grid-cols-2 lg:grid-cols-5 gap-3">
        <Kpi
          label="Pending approvals"
          value={String(pendingApprovals)}
          tone={pendingApprovals > 0 ? "warning" : "pass"}
          icon={Inbox}
          to={pp("approvals")}
        />
        <Kpi label="Quality" value={`${cq.score}`} suffix={`/100 · ${cq.grade}`} tone={cq.score >= 80 ? "pass" : cq.score >= 60 ? "warning" : "fail"} icon={ShieldCheck} />
        <Kpi label="Security" value={`${analysis.securityScore}%`} tone={analysis.securityScore >= 85 ? "pass" : "warning"} icon={ShieldAlert} />
        <Kpi label="Cost / mo" value={`$${analysis.monthlyUsd.toLocaleString()}`} icon={CircleDollarSign} />
        <Kpi label="Open risks" value={String(analysis.findings.length + cq.findings.length)} tone={analysis.findings.length + cq.findings.length ? "warning" : "pass"} icon={AlertTriangle} />
      </div>

      <div className="grid lg:grid-cols-3 gap-4">
        {/* Recent agent activity — live Security Agent decisions */}
        <Panel title="Recent agent activity" icon={Bot} to={pp("security")} cta="Security Agent" className="lg:col-span-1" accent="var(--brand-violet)">
          {recentAgents.length === 0 ? (
            <div className="text-xs text-muted-foreground">
              No agent runs yet. Trigger one from the Approvals page.
            </div>
          ) : (
            <ul className="flex flex-col gap-2">
              {recentAgents.map((d) => {
                const colorVar = `var(--color-agent-${d.agent})`;
                return (
                  <li key={d.id} className="flex items-center gap-2.5">
                    <span
                      className="inline-flex h-6 w-6 items-center justify-center rounded-md ring-1 shrink-0 text-[10px] font-bold uppercase"
                      style={{
                        backgroundColor: `color-mix(in oklab, ${colorVar} 14%, transparent)`,
                        color: colorVar,
                        borderColor: `color-mix(in oklab, ${colorVar} 26%, transparent)`,
                      } as React.CSSProperties}
                    >
                      {(AGENT_LABEL[d.agent] ?? d.agent).slice(0, 1)}
                    </span>
                    <span className="text-xs font-medium w-16 shrink-0">{AGENT_LABEL[d.agent] ?? d.agent}</span>
                    <span className="text-[11px] text-muted-foreground truncate flex-1">{d.action_type}</span>
                    <span className={`text-[10px] uppercase tracking-wider px-1.5 py-0.5 rounded ${VERDICT_TONE[d.verdict]} bg-secondary/60`}>{d.verdict}</span>
                  </li>
                );
              })}
            </ul>
          )}
        </Panel>

        {/* Architecture overview */}
        <Panel title="Architecture" icon={Network} to={pp("architecture")} cta="Open Studio" accent="var(--brand-indigo)">
          <div className="space-y-1.5">
            <Row k="Cloud" v={CLOUD_META[cloud].label} />
            <Row k="Pattern" v={arch.topology_pattern} />
            <Row k="Networks" v={String(arch.vnets.length)} />
            <Row k="Resources" v={String(analysis.resourceCount)} />
            <Row k="Regions" v={analysis.regions.join(", ") || "—"} />
            <Row k="DR readiness" v={analysis.drReadiness} />
          </div>
        </Panel>

        {/* Governance scorecard */}
        <Panel title="Governance scorecard" icon={ShieldCheck} to={pp("security")} cta="AI Security" accent="var(--brand-fuchsia)">
          <div className="flex flex-col gap-3">
            <Meter label="Security" value={analysis.securityScore} />
            <Meter label="Compliance (CAF)" value={analysis.complianceScore} />
            <Meter label="Reliability" value={reliability} />
            <div className="flex items-center justify-between text-[13px] pt-1">
              <span className="text-muted-foreground">PCI posture</span>
              <span
                className="text-[10px] uppercase tracking-wider px-2 py-0.5 rounded-full font-bold"
                style={{
                  color: analysis.securityScore >= 85 ? "var(--brand-emerald)" : "var(--brand-fuchsia)",
                  background: `color-mix(in oklab, ${analysis.securityScore >= 85 ? "var(--brand-emerald)" : "var(--brand-fuchsia)"} 14%, transparent)`,
                }}
              >
                {analysis.securityScore >= 85 ? "Ready" : "Partial"}
              </span>
            </div>
          </div>
        </Panel>

        {/* Cost — real data from the architecture analysis. The "potential
            savings" number that used to live here was a hardcoded multiplier
            (`3200 + autoFixable × 1300`); we drop it and surface what we
            actually know: current monthly burn, resource count, and a
            link to the Infra Studio cost view. */}
        <Panel title="Cost / month" icon={CircleDollarSign} to={pp("infrastructure")} cta="Open Infra Studio" accent="var(--brand-emerald)">
          <div className="flex items-baseline gap-1">
            <span className="text-3xl font-bold tabular-nums tracking-tight" style={{ color: "var(--brand-emerald)" }}>
              $<NumberTicker value={analysis.monthlyUsd} grouping />
            </span>
            <span className="text-xs text-muted-foreground">/ mo</span>
          </div>
          <div className="text-[11.5px] text-muted-foreground leading-relaxed">
            Estimate from <span className="text-foreground/80 font-medium">{analysis.resourceCount}</span> resources across{" "}
            <span className="text-foreground/80 font-medium">{analysis.regions.length || 1}</span> region(s). Per-env factors applied.
          </div>
          {ai.filter((a) => a.autoFixable).length > 0 && (
            <div className="mt-1 text-[11px] inline-flex items-center gap-1.5 px-2 py-1 rounded-md self-start"
                 style={{
                   background: "color-mix(in oklab, var(--brand-violet) 10%, transparent)",
                   color: "var(--brand-violet)",
                 }}>
              <Sparkles className="h-3 w-3" />
              {ai.filter((a) => a.autoFixable).length} AI-fixable optimisations
            </div>
          )}
        </Panel>

        {/* Pending approvals — wired to the real approvals API the
            page already loads. Surfaces the inbox queue length so
            users don't need to scan the activity tile to know there's
            something waiting. */}
        <Panel title="Approvals queue" icon={Inbox} to={pp("approvals")} cta="Open Inbox" accent="var(--brand-violet)">
          <div className="flex items-baseline gap-1">
            <span
              className="text-3xl font-bold tabular-nums tracking-tight"
              style={{ color: pendingApprovals > 0 ? "var(--brand-fuchsia)" : "var(--brand-emerald)" }}
            >
              {pendingApprovals}
            </span>
            <span className="text-xs text-muted-foreground">pending</span>
          </div>
          <div className="text-[11.5px] text-muted-foreground leading-relaxed">
            {pendingApprovals === 0
              ? "No human-gate required actions waiting."
              : `${pendingApprovals} approval${pendingApprovals === 1 ? "" : "s"} need a decision before cloud writes can fire.`}
          </div>
          {approvals.length > 0 && (
            <div className="grid grid-cols-3 gap-2 mt-1">
              <Mini label="Pending"   value={String(pendingApprovals)} tone={pendingApprovals > 0 ? "warning" : undefined} />
              <Mini label="Applied"   value={String(approvals.filter((a) => a.status === "applied").length)} />
              <Mini label="Denied"    value={String(approvals.filter((a) => a.status === "denied").length)} />
            </div>
          )}
        </Panel>

        {/* Security & drift */}
        <Panel title="Security & drift alerts" icon={ShieldAlert} to={pp("code-quality")} cta="Code Quality" accent="var(--brand-fuchsia)">
          {analysis.findings.length === 0 && cq.findings.length === 0 ? (
            <div className="flex items-center gap-2 text-sm" style={{ color: "var(--brand-emerald)" }}>
              <CheckCircle2 className="h-4 w-4" /> No active alerts.
            </div>
          ) : (
            <div className="flex flex-col gap-2">
              {[...analysis.findings.map((f) => f.message), ...cq.findings.slice(0, 3).map((f) => f.title)].slice(0, 5).map((m, i) => (
                <div key={i} className="flex items-start gap-2 text-[12px]">
                  <span
                    className="h-1.5 w-1.5 rounded-full mt-1.5 shrink-0"
                    style={{ background: "var(--brand-fuchsia)" }}
                  />
                  <span className="leading-snug">{m}</span>
                </div>
              ))}
            </div>
          )}
        </Panel>
      </div>

      <div className="grid lg:grid-cols-[1.4fr,1fr] gap-4">
        {/* AI recommendations */}
        <Panel title="AI recommendations" icon={Sparkles} to={pp("code-quality")} cta="AI Review">
          <div className="flex flex-col gap-2">
            {ai.slice(0, 5).map((a) => (
              <div
                key={a.id}
                className="group flex items-start justify-between gap-3 rounded-md border border-border bg-background/60 p-3 transition-colors hover:border-status-purple/40 hover:bg-status-purple/5"
              >
                <div className="flex items-start gap-2.5 min-w-0">
                  <span className="mt-1 inline-flex h-6 w-6 items-center justify-center rounded-md bg-status-purple/10 text-status-purple ring-1 ring-status-purple/20 shrink-0">
                    <Sparkles className="h-3 w-3" />
                  </span>
                  <div className="min-w-0">
                    <div className="text-sm font-medium leading-snug">{a.title}</div>
                    <div className="text-[11.5px] text-muted-foreground leading-relaxed mt-0.5">{a.recommendation}</div>
                  </div>
                </div>
                <div className="flex items-center gap-1 shrink-0">
                  {a.autoFixable && <Button size="sm" variant="outline" onClick={() => toast.push({ kind: "success", title: "Fix queued", body: a.id })}><Wand2 className="h-3.5 w-3.5" /> Fix</Button>}
                </div>
              </div>
            ))}
          </div>
        </Panel>

        {/* Live event stream — driven by recent approvals so the
            ticker reflects what the agents have actually done today. */}
        <Panel title="Live activity" icon={Activity} to={pp("approvals")} cta="Approvals">
          {recentApprovals.length === 0 ? (
            <div className="text-xs text-muted-foreground">
              No agent activity yet. Run an agent from the Approvals page.
            </div>
          ) : (
            <div className="flex flex-col gap-2.5">
              {recentApprovals.map((a) => (
                <div key={a.id} className="flex items-start gap-2.5 text-sm">
                  <span className="text-[10px] text-muted-foreground tabular-nums mt-0.5 w-12 shrink-0">{relativeShort(a.requestedAt)}</span>
                  {statusIcon(a.status)}
                  <span className="text-foreground leading-snug truncate flex-1">
                    <span className="font-medium">{AGENT_LABEL[a.agent] ?? a.agent}</span>
                    {": "}
                    {a.actionType}
                  </span>
                </div>
              ))}
            </div>
          )}
        </Panel>
      </div>
    </div>
    </div>
  );
}

function statusIcon(status: Approval["status"]) {
  switch (status) {
    case "pending":  return <Loader2 className="h-3.5 w-3.5 text-status-warning mt-0.5 shrink-0" />;
    case "approved":
    case "applying": return <Loader2 className="h-3.5 w-3.5 text-status-info animate-spin mt-0.5 shrink-0" />;
    case "applied":  return <CheckCircle2 className="h-3.5 w-3.5 text-status-pass mt-0.5 shrink-0" />;
    case "denied":   return <XCircle className="h-3.5 w-3.5 text-status-fail mt-0.5 shrink-0" />;
    case "timeout":  return <AlertTriangle className="h-3.5 w-3.5 text-status-warning mt-0.5 shrink-0" />;
    case "failed":   return <XCircle className="h-3.5 w-3.5 text-status-fail mt-0.5 shrink-0" />;
  }
}

function relativeShort(iso: string): string {
  const diff = Date.now() - new Date(iso).getTime();
  const min = Math.round(diff / 60_000);
  if (min < 1) return "now";
  if (min < 60) return `${min}m`;
  const hr = Math.round(min / 60);
  if (hr < 24) return `${hr}h`;
  return `${Math.round(hr / 24)}d`;
}

function Kpi({ label, value, suffix, tone, icon: Icon, to }: { label: string; value: string; suffix?: string; tone?: "pass" | "warning" | "fail"; icon: React.ComponentType<{ className?: string }>; to?: string }) {
  // Recoloured 2026-06-25 — the old saturated red/orange/green
  // KPI tiles were the page's biggest visual problem. The brand
  // palette (violet/indigo/fuchsia/emerald) carries the same
  // information density without screaming. Tone is now an accent
  // hint, not a flashbang colour.
  const accent =
    tone === "pass"    ? "var(--brand-emerald)"
    : tone === "warning" ? "var(--brand-fuchsia)"
    : tone === "fail"  ? "var(--brand-fuchsia)"   // fuchsia for "bad" — still attention-grabbing, less alarming than red
    : "var(--brand-violet)";
  const valueColor =
    tone === "pass"    ? "var(--brand-emerald)"
    : tone === "warning" || tone === "fail" ? "var(--brand-fuchsia)"
    : undefined;  // neutral → default foreground
  const body = (
    <div
      className="relative overflow-hidden rounded-xl card-premium lift-card stat-tile-glow p-4 h-full"
      style={{ "--tile-accent": accent } as React.CSSProperties}
    >
      <span
        aria-hidden
        className="absolute left-0 top-4 bottom-4 w-[3px] rounded-r"
        style={{ background: accent, opacity: 0.85 }}
      />
      <div className="flex items-start justify-between gap-2">
        <div className="text-[10px] font-bold uppercase tracking-[0.18em] text-muted-foreground">{label}</div>
        <span
          className="inline-flex h-7 w-7 items-center justify-center rounded-lg ring-1 shrink-0"
          style={{
            background: `color-mix(in oklab, ${accent} 12%, transparent)`,
            color: accent,
            borderColor: `color-mix(in oklab, ${accent} 24%, transparent)`,
          }}
        >
          <Icon className="h-3.5 w-3.5" />
        </span>
      </div>
      <div
        className="text-[28px] font-bold tabular-nums tracking-tight mt-2 leading-none"
        style={valueColor ? { color: valueColor } : undefined}
      >
        {value}
        {suffix && <span className="text-sm text-muted-foreground font-normal ml-1">{suffix}</span>}
      </div>
    </div>
  );
  return to ? <Link to={to} className="block h-full">{body}</Link> : body;
}

function Panel({ title, icon: Icon, to, cta, children, className, accent }: { title: string; icon: React.ComponentType<{ className?: string }>; to?: string; cta?: string; children: React.ReactNode; className?: string; accent?: string }) {
  // Brand-violet by default; panels can pass an accent (indigo for
  // architecture, fuchsia for security, emerald for cost) to carry
  // their identity in the header strip. Hover-lift via lift-card.
  const a = accent ?? "var(--brand-violet)";
  return (
    <Card className={`lift-card ${className ?? ""}`}>
      <CardContent className="p-4 flex flex-col gap-3 h-full">
        <div className="flex items-center justify-between">
          <div className="text-[10.5px] font-bold uppercase tracking-[0.18em] inline-flex items-center gap-2" style={{ color: a }}>
            <span
              className="inline-flex h-5 w-5 items-center justify-center rounded-md"
              style={{
                background: `color-mix(in oklab, ${a} 14%, transparent)`,
                color: a,
              }}
            >
              <Icon className="h-3 w-3" />
            </span>
            {title}
          </div>
          {to && cta && (
            <Link
              to={to}
              className="text-[11px] font-medium hover:underline inline-flex items-center gap-1 transition-colors"
              style={{ color: a }}
            >
              {cta} <ArrowRight className="h-3 w-3" />
            </Link>
          )}
        </div>
        {children}
      </CardContent>
    </Card>
  );
}

function Row({ k, v }: { k: string; v: string }) { return <div className="flex items-center justify-between gap-3 text-[13px]"><span className="text-muted-foreground">{k}</span><span className="font-medium text-right truncate capitalize">{v}</span></div>; }
function Meter({ label, value, accent }: { label: string; value: number; accent?: string }) {
  // Recoloured — uses brand palette instead of pass/warning/fail.
  // High values get emerald; medium get violet; low get fuchsia
  // (attention but not alarm). The accent prop overrides for
  // panels that want a uniform colour.
  const c =
    accent
      ?? (value >= 85 ? "var(--brand-emerald)"
          : value >= 70 ? "var(--brand-violet)"
          : "var(--brand-fuchsia)");
  return (
    <div>
      <div className="flex items-center justify-between text-[11.5px] mb-1">
        <span className="text-foreground/80">{label}</span>
        <span className="tabular-nums font-medium" style={{ color: c }}>{value}%</span>
      </div>
      <div className="h-1.5 rounded-full bg-secondary/60 overflow-hidden">
        <div
          className="h-full transition-[width] duration-500 ease-out"
          style={{
            width: `${value}%`,
            background: `linear-gradient(90deg, ${c} 0%, color-mix(in oklab, ${c} 60%, var(--brand-fuchsia)) 100%)`,
          }}
        />
      </div>
    </div>
  );
}
function Mini({ label, value, tone }: { label: string; value: string; tone?: "warning" }) {
  const c = tone === "warning" ? "var(--brand-fuchsia)" : "var(--brand-violet)";
  return (
    <div
      className="rounded-lg border p-2.5 text-center"
      style={{
        borderColor: `color-mix(in oklab, ${c} 22%, transparent)`,
        background: `color-mix(in oklab, ${c} 6%, transparent)`,
      }}
    >
      <div className="text-lg font-bold tabular-nums tracking-tight" style={{ color: c }}>{value}</div>
      <div className="text-[10px] uppercase tracking-wider text-muted-foreground">{label}</div>
    </div>
  );
}
