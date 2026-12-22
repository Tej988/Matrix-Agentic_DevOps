// Governance — Stage 4 of MATRIX. Six sections:
//   1. Dashboard         — scorecards (architecture · TF · framework
//                          posture · approval audit). Fed by the same
//                          engine that gates deploys. No magic numbers.
//   2. Policy Studio     — author frameworks · custom policies · native
//                          primitives. Emits real Terraform via
//                          policy-emit.ts. See PolicyStudio.tsx.
//   3. Active Policies   — every gating rule across architecture / TF /
//                          CI/CD scanners + the customer's custom
//                          policies (merged from policy-store).
//   4. Open Violations   — real findings (architecture + TF) ordered by
//                          severity. Deep-links to Code Quality.
//   5. Runtime Gate      — folds in the AI Security Agent surface
//                          (Policy + recent decisions). The inline gate
//                          every cloud-mutating action runs through.
//   6. Approval Audit    — recent approval decisions from /api/approvals.
import { useEffect, useMemo, useState } from "react";
import { Link } from "react-router-dom";
import {
  Scale, ShieldCheck, FileCheck2, ListChecks, History, ArrowRight,
  CheckCircle2, AlertTriangle, Loader2, RefreshCw, MapPin, Wand2, Shield,
} from "lucide-react";
import { Card, CardContent } from "../../components/ui/card";
import { Badge } from "../../components/ui/badge";
import { Button } from "../../components/ui/button";
import { NumberTicker } from "../../components/ui/number-ticker";
import { ModuleShell, type ShellSection } from "../_shared/ModuleShell";
import { useActiveArchitecture, useProjectPath, CLOUD_META } from "../../lib/projects";
import { buildSampleArchitecture } from "../architecture-studio/sample-arch";
import { IAC_RULES, CICD_RULES, SEVERITY_ORDER, type QualitySeverity } from "../code-quality/rules";
import { TF_RULES } from "../code-quality/tf-scan";
import { buildIacContext, buildCicdContext, scan } from "../code-quality/scan";
import { generateTerraformFiles } from "../architecture-studio/terraform-gen";
import { listApprovals, type Approval, type ApprovalStatus } from "../../lib/api/approvals";
import { usePolicyOverrides } from "./policy-store";
import { findFramework } from "./policy-frameworks";
import PolicyStudio from "./PolicyStudio";
import RuntimeGate from "./RuntimeGate";
import { getCompliancePosture, type ComplianceReport } from "../../lib/api/governance";

type Section = "dashboard" | "studio" | "policies" | "violations" | "runtime" | "audit";

const sevTone = (s: string) =>
  s === "critical" || s === "high" || s === "failed" || s === "denied" ? "bg-status-fail"
  : s === "medium" || s === "timeout" ? "bg-status-warning"
  : s === "low" || s === "info" ? "bg-status-info"
  : "bg-status-pass";
const sevText = (s: string) =>
  s === "critical" || s === "high" || s === "failed" || s === "denied" ? "text-status-fail"
  : s === "medium" || s === "timeout" ? "text-status-warning"
  : s === "low" || s === "info" ? "text-status-info"
  : "text-status-pass";

// Frameworks we group by — substring match against each rule's
// `framework` string. Order = display order.
const FRAMEWORK_BUCKETS = [
  { id: "cis", label: "CIS", match: /\bCIS\b/i, note: "Center for Internet Security" },
  { id: "pci", label: "PCI-DSS", match: /PCI/i, note: "Payment Card Industry" },
  { id: "soc2", label: "SOC 2", match: /SOC|Change Management|Operational Excellence/i, note: "Service Organization Control 2" },
  { id: "caf", label: "Azure CAF", match: /CAF|Well-Architected/i, note: "Cloud Adoption Framework" },
  { id: "supply", label: "Supply chain", match: /SLSA|Supply Chain|Terraform.*Best/i, note: "SLSA + Terraform supply chain" },
  { id: "finops", label: "FinOps", match: /FinOps/i, note: "Cost allocation + efficiency" },
];

export default function Governance() {
  const sel = useActiveArchitecture();
  const pp = useProjectPath();
  const cloud = sel?.project.cloud ?? "azure";
  const arch = sel?.architecture.arch ?? buildSampleArchitecture(0);
  const projectId = sel?.project.id ?? null;
  const [active, setActive] = useState<Section>("dashboard");

  // Per-tenant policy store — drives the Studio + the Active Policies
  // merge below. Sample-mode (no project) still works for the demo.
  const { overrides } = usePolicyOverrides(projectId, cloud);

  // Real scan — same engine Code Quality uses, so the numbers stay in sync.
  const tfFiles = useMemo(() => {
    try { return generateTerraformFiles(arch, cloud, "DEV"); } catch { return []; }
  }, [arch, cloud]);
  const result = useMemo(() => scan(buildIacContext(arch, cloud), buildCicdContext(cloud), tfFiles), [arch, cloud, tfFiles]);

  // Real approval audit.
  const [approvals, setApprovals] = useState<Approval[]>([]);
  const [auditLoading, setAuditLoading] = useState(true);
  const [tick, setTick] = useState(0);
  useEffect(() => {
    let alive = true;
    setAuditLoading(true);
    listApprovals().then((rows) => {
      if (!alive) return;
      setApprovals(rows);
      setAuditLoading(false);
    }).catch(() => { if (alive) setAuditLoading(false); });
    return () => { alive = false; };
  }, [tick]);

  // Live compliance posture — Stage 4 real-time layer. Queries the
  // backend (/api/governance/compliance) which calls Azure Policy
  // Insights when ARM creds are set on the backend container, else
  // returns a schema-valid stub. The response's `stub` flag drives
  // the "view-time only" badge in the UI so we don't oversell.
  const [live, setLive] = useState<ComplianceReport | null>(null);
  const [liveLoading, setLiveLoading] = useState(false);
  useEffect(() => {
    if (cloud !== "azure" && cloud !== "aws") return;
    if (overrides.enabledFrameworks.length === 0) { setLive(null); return; }
    let alive = true;
    setLiveLoading(true);
    // Subscription id is optional — the backend stubs when missing.
    // In a future pass we plumb the customer's connected sub via the
    // Cloud Connect store. For now, empty string → the stub path.
    const subscriptionId = "";
    getCompliancePosture(cloud, subscriptionId, overrides.enabledFrameworks)
      .then((r) => { if (alive) { setLive(r); setLiveLoading(false); } })
      .catch(() => { if (alive) { setLive(null); setLiveLoading(false); } });
    return () => { alive = false; };
  }, [cloud, overrides.enabledFrameworks, tick]);

  // Compute per-framework posture from the real findings. The
  // CIS/PCI/etc buckets read the rule catalog directly so the
  // numbers reflect what actually fired in this project's scan.
  const allBuiltInRules = useMemo(() => {
    return [
      ...IAC_RULES.map((r) => ({ id: r.id, framework: r.framework, severity: r.severity })),
      ...TF_RULES.map((r) => ({ id: r.id, framework: r.framework, severity: r.severity })),
      ...CICD_RULES.map((r) => ({ id: r.id, framework: r.framework, severity: r.severity })),
    ];
  }, []);

  // Merged "active policies" — built-in catalog + customer-authored
  // custom policies. Disabled built-ins are filtered out so the table
  // accurately reflects what gates this project.
  const activePolicies = useMemo(() => {
    const builtIns = allBuiltInRules
      .filter((r) => !overrides.disabledBuiltInRules.includes(r.id))
      .map((r) => ({
        kind: "built-in" as const,
        id: r.id,
        framework: r.framework,
        severity: (overrides.severityOverrides[r.id] ?? r.severity) as QualitySeverity,
      }));
    const custom = overrides.customPolicies.map((p) => ({
      kind: "custom" as const,
      id: p.id,
      framework: `Custom · ${p.scope}`,
      severity: (p.effect === "deny" ? "high" : p.effect === "modify" ? "medium" : "low") as QualitySeverity,
    }));
    return [...builtIns, ...custom];
  }, [allBuiltInRules, overrides]);

  const failedRuleIds = useMemo(() => {
    const ids = new Set<string>();
    for (const f of result.findings) ids.add(f.ruleId);
    for (const f of result.tfFindings) ids.add(f.ruleId);
    return ids;
  }, [result]);

  const frameworkPosture = useMemo(() => {
    return FRAMEWORK_BUCKETS.map((bucket) => {
      const rules = allBuiltInRules.filter((r) => bucket.match.test(r.framework));
      if (rules.length === 0) return { ...bucket, total: 0, passing: 0, score: 100, severity: "info" as QualitySeverity };
      const failing = rules.filter((r) => failedRuleIds.has(r.id));
      const passing = rules.length - failing.length;
      const score = Math.round((passing / rules.length) * 100);
      const worst: QualitySeverity = failing.length === 0 ? "info"
        : failing.some((r) => r.severity === "critical") ? "critical"
        : failing.some((r) => r.severity === "high") ? "high"
        : failing.some((r) => r.severity === "medium") ? "medium"
        : "low";
      return { ...bucket, total: rules.length, passing, score, severity: worst };
    });
  }, [allBuiltInRules, failedRuleIds]);

  // Approval audit stats — count by terminal verdict.
  const auditStats = useMemo(() => {
    const tally = { approved: 0, applied: 0, denied: 0, timeout: 0, failed: 0, pending: 0, total: approvals.length };
    for (const a of approvals) {
      if (a.status === "approved" || a.status === "applying") tally.approved++;
      if (a.status === "applied") tally.applied++;
      if (a.status === "denied") tally.denied++;
      if (a.status === "timeout") tally.timeout++;
      if (a.status === "failed") tally.failed++;
      if (a.status === "pending") tally.pending++;
    }
    return tally;
  }, [approvals]);

  // Combined open-violations list — TF findings include file:line, context
  // findings don't. Both shapes are unified before rendering.
  const violations = useMemo(() => {
    const tfRows = result.tfFindings.map((f) => ({
      ruleId: f.ruleId, title: f.title, severity: f.severity, framework: f.framework,
      rationale: f.rationale, remediation: f.remediation,
      where: `${f.file}:${f.line}` as const,
    }));
    const ctxRows = result.findings.map((f) => ({
      ruleId: f.ruleId, title: f.title, severity: f.severity, framework: f.framework,
      rationale: f.rationale, remediation: f.remediation,
      where: undefined as string | undefined,
    }));
    return [...tfRows, ...ctxRows].sort((a, b) => SEVERITY_ORDER.indexOf(a.severity) - SEVERITY_ORDER.indexOf(b.severity));
  }, [result]);

  const sections: ShellSection[] = [
    { id: "dashboard",  label: "Dashboard",       icon: Scale,         group: "Overview" },
    { id: "studio",     label: "Policy Studio",   icon: Wand2,         badge: overrides.enabledFrameworks.length + overrides.customPolicies.length, group: "Authoring" },
    { id: "policies",   label: "Active Policies", icon: ListChecks,    badge: activePolicies.length, group: "Governance" },
    { id: "violations", label: "Open Violations", icon: AlertTriangle, badge: violations.length, group: "Governance" },
    { id: "runtime",    label: "Runtime Gate",    icon: Shield,        group: "Runtime" },
    { id: "audit",      label: "Approval Audit",  icon: History,       badge: auditStats.total, group: "Runtime" },
  ];

  const refresh = () => setTick((n) => n + 1);

  return (
    <ModuleShell
      title="Governance"
      icon={Scale}
      sections={sections}
      active={active}
      onSelect={(s) => setActive(s as Section)}
      hero={{
        eyebrow: "GOVERN · POLICY & AUDIT",
        title: "Author policy. Emit Terraform. Watch it gate every deploy.",
        description:
          "Pick frameworks (Azure + AWS published initiatives), author custom rules, configure RBAC / tags / locks / budgets / Defender — every toggle compiles to real governance Terraform. Open violations and runtime decisions stream from the same engine.",
        icon: Scale,
        accent: "var(--color-agent-governance)",
      }}
      headerRight={
        <div className="flex items-center gap-3">
          <Link to={pp("code-quality")} className="text-[11px] text-status-purple hover:underline inline-flex items-center gap-1">
            Code Quality <ArrowRight className="h-3 w-3" />
          </Link>
          <Button variant="outline" size="sm" onClick={refresh}><RefreshCw className="h-3.5 w-3.5" /> Refresh</Button>
        </div>
      }
    >
      <div className="mb-4">
        <h1 className="text-xl font-semibold tracking-tight">{sections.find((s) => s.id === active)?.label}</h1>
        <p className="text-muted-foreground text-sm mt-0.5">
          {sel
            ? <>{sel.project.name} / {sel.architecture.name} · {CLOUD_META[cloud].label}</>
            : <>Sample posture — <Link to="/" className="underline hover:text-foreground">open a project</Link> to govern yours.</>}
        </p>
      </div>

      {active === "dashboard" && (
        <>
          <Dashboard
            result={result}
            frameworkPosture={frameworkPosture}
            auditStats={auditStats}
            auditLoading={auditLoading}
            studioStats={{
              frameworks: overrides.enabledFrameworks.length,
              customPolicies: overrides.customPolicies.length,
              updatedAt: overrides.updatedAt,
            }}
            onGoto={setActive}
          />
          {/* Live compliance posture — Stage 4 real-time layer. Renders
              only when the project has at least one framework enabled;
              badges stub vs live so operators trust the numbers. */}
          {overrides.enabledFrameworks.length > 0 && (cloud === "azure" || cloud === "aws") && (
            <LiveCompliancePanel report={live} loading={liveLoading} onRefresh={refresh} />
          )}
        </>
      )}
      {active === "studio" && <PolicyStudio projectId={projectId} cloud={cloud} />}
      {active === "policies" && <PoliciesView activePolicies={activePolicies} failedRuleIds={failedRuleIds} />}
      {active === "violations" && <ViolationsView rows={violations} codeQualityHref={pp("code-quality")} />}
      {active === "runtime" && <RuntimeGate />}
      {active === "audit" && <AuditView rows={approvals} loading={auditLoading} approvalsHref={pp("approvals")} />}
    </ModuleShell>
  );
}

// ── Dashboard ───────────────────────────────────────────────────────────

function Dashboard({
  result, frameworkPosture, auditStats, auditLoading, studioStats, onGoto,
}: {
  result: ReturnType<typeof scan>;
  frameworkPosture: ReturnType<typeof buildFrameworkPostureType>;
  auditStats: { approved: number; applied: number; denied: number; timeout: number; failed: number; pending: number; total: number };
  auditLoading: boolean;
  studioStats: { frameworks: number; customPolicies: number; updatedAt: string };
  onGoto: (s: Section) => void;
}) {
  const openCount = result.findings.length + result.tfFindings.length;
  return (
    <div className="flex flex-col gap-5">
      <div className="grid grid-cols-2 lg:grid-cols-4 gap-3">
        <Score label="Overall" value={result.score} suffix={` · ${result.grade}`} />
        <Score label="Architecture" value={result.iacScore} />
        <Score label="Terraform" value={result.tfScore} hint={result.tfFiles ? `${result.tfFiles} files` : "no .tf yet"} />
        <Card><CardContent className="p-4">
          <div className="text-[10px] uppercase tracking-wider text-muted-foreground">Open violations</div>
          <div className="text-3xl font-semibold tabular-nums mt-1">{openCount}</div>
          <div className="flex gap-2 mt-2 text-[11px]">
            {SEVERITY_ORDER.filter((s) => result.bySeverity[s] > 0).map((s) => (
              <span key={s} className={`inline-flex items-center gap-1 ${sevText(s)}`}>
                <span className={`h-1.5 w-1.5 rounded-full ${sevTone(s)}`} />{result.bySeverity[s]}
              </span>
            ))}
            {openCount === 0 && <span className="text-status-pass">all passing</span>}
          </div>
        </CardContent></Card>
      </div>

      {/* Studio CTA strip — surfaces how much of the studio is wired
          and routes the reviewer directly into the authoring surface. */}
      <Card tone="brand">
        <CardContent className="p-4 flex flex-wrap items-center gap-3">
          <Wand2 className="h-5 w-5 text-status-purple shrink-0" />
          <div className="text-sm text-muted-foreground min-w-0 flex-1">
            <span className="text-foreground font-medium">{studioStats.frameworks}</span> framework{studioStats.frameworks === 1 ? "" : "s"} enabled ·{" "}
            <span className="text-foreground font-medium">{studioStats.customPolicies}</span> custom polic{studioStats.customPolicies === 1 ? "y" : "ies"} ·
            updated {relativeFromIso(studioStats.updatedAt)}
          </div>
          <Button size="sm" onClick={() => onGoto("studio")}>
            Open Policy Studio <ArrowRight className="h-3.5 w-3.5" />
          </Button>
        </CardContent>
      </Card>

      <div className="grid lg:grid-cols-2 gap-4">
        <Card><CardContent className="p-4">
          <div className="flex items-center justify-between mb-3">
            <div className="text-xs uppercase tracking-wider text-muted-foreground inline-flex items-center gap-1.5">
              <ShieldCheck className="h-3.5 w-3.5" /> Compliance posture
            </div>
            <button onClick={() => onGoto("policies")} className="text-[11px] text-status-purple hover:underline inline-flex items-center gap-1">
              View policies <ArrowRight className="h-3 w-3" />
            </button>
          </div>
          <div className="flex flex-col gap-2">
            {frameworkPosture.filter((f) => f.total > 0).map((f) => (
              <div key={f.id} className="rounded-md border border-border p-2.5">
                <div className="flex items-center justify-between mb-1">
                  <div>
                    <div className="text-sm font-medium">{f.label}</div>
                    <div className="text-[11px] text-muted-foreground">{f.note}</div>
                  </div>
                  <div className="text-right">
                    <div className={`text-lg font-semibold tabular-nums ${f.score >= 85 ? "text-status-pass" : f.score >= 70 ? "text-status-warning" : "text-status-fail"}`}>{f.score}%</div>
                    <div className="text-[10px] text-muted-foreground">{f.passing}/{f.total} rules</div>
                  </div>
                </div>
                <div className="h-1.5 rounded-full bg-secondary overflow-hidden">
                  <div className={`h-full ${f.score >= 85 ? "bg-status-pass" : f.score >= 70 ? "bg-status-warning" : "bg-status-fail"}`} style={{ width: `${f.score}%` }} />
                </div>
              </div>
            ))}
          </div>
        </CardContent></Card>

        <Card><CardContent className="p-4">
          <div className="flex items-center justify-between mb-3">
            <div className="text-xs uppercase tracking-wider text-muted-foreground inline-flex items-center gap-1.5">
              <History className="h-3.5 w-3.5" /> Approval audit
            </div>
            <button onClick={() => onGoto("audit")} className="text-[11px] text-status-purple hover:underline inline-flex items-center gap-1">
              View audit <ArrowRight className="h-3 w-3" />
            </button>
          </div>
          {auditLoading ? (
            <div className="flex items-center justify-center py-6 text-muted-foreground text-xs">
              <Loader2 className="h-4 w-4 animate-spin mr-2" /> Loading audit…
            </div>
          ) : (
            <div className="grid grid-cols-3 gap-2">
              <AuditTile label="Approved + applied" value={auditStats.approved + auditStats.applied} tone="text-status-pass" />
              <AuditTile label="Denied" value={auditStats.denied} tone="text-status-fail" />
              <AuditTile label="Timed out" value={auditStats.timeout} tone="text-status-warning" />
              <AuditTile label="Failed apply" value={auditStats.failed} tone="text-status-fail" />
              <AuditTile label="Pending" value={auditStats.pending} tone="text-status-info" />
              <AuditTile label="Total" value={auditStats.total} tone="text-foreground" />
            </div>
          )}
        </CardContent></Card>
      </div>
    </div>
  );
}
// Compile-time helper so TS infers the Dashboard prop's array element type.
// eslint-disable-next-line @typescript-eslint/no-unused-vars
function buildFrameworkPostureType(): { id: string; label: string; note: string; match: RegExp; total: number; passing: number; score: number; severity: QualitySeverity }[] {
  return [];
}

function AuditTile({ label, value, tone }: { label: string; value: number; tone: string }) {
  return (
    <div className="rounded-md border border-border p-2.5">
      <div className={`text-2xl font-semibold tabular-nums ${tone}`}>{value}</div>
      <div className="text-[10px] uppercase tracking-wider text-muted-foreground mt-0.5">{label}</div>
    </div>
  );
}

function Score({ label, value, suffix, hint }: { label: string; value: number; suffix?: string; hint?: string }) {
  const tone = value >= 85 ? "text-status-pass" : value >= 70 ? "text-status-warning" : "text-status-fail";
  return (
    <Card><CardContent className="p-4">
      <div className="text-[10px] uppercase tracking-wider text-muted-foreground">{label}</div>
      <div className={`text-3xl font-semibold tabular-nums mt-1 ${tone}`}><NumberTicker value={value} />{suffix}</div>
      <div className="mt-2 h-1.5 rounded-full bg-secondary overflow-hidden">
        <div className={`h-full ${value >= 85 ? "bg-status-pass" : value >= 70 ? "bg-status-warning" : "bg-status-fail"}`} style={{ width: `${value}%` }} />
      </div>
      {hint && <div className="text-[10px] text-muted-foreground mt-1">{hint}</div>}
    </CardContent></Card>
  );
}

// ── Active Policies ─────────────────────────────────────────────────────

function PoliciesView({
  activePolicies, failedRuleIds,
}: {
  activePolicies: Array<{ kind: "built-in" | "custom"; id: string; framework: string; severity: QualitySeverity }>;
  failedRuleIds: Set<string>;
}) {
  // Enrich built-in rows with titles by looking up the originating
  // rule set. Custom rows already carry a name (we resolve below).
  const builtInMeta = new Map<string, { title: string; framework: string; severity: QualitySeverity; category: "iac" | "tf" | "cicd" }>();
  for (const r of IAC_RULES) builtInMeta.set(r.id, { title: r.title, framework: r.framework, severity: r.severity, category: "iac" });
  for (const r of TF_RULES) builtInMeta.set(r.id, { title: r.title, framework: r.framework, severity: r.severity, category: "tf" });
  for (const r of CICD_RULES) builtInMeta.set(r.id, { title: r.title, framework: r.framework, severity: r.severity, category: "cicd" });

  // Custom titles come from the Studio store via the surrounding
  // component; pass them through using the framework string.
  return (
    <div className="flex flex-col gap-3">
      <Card tone="brand"><CardContent className="p-4 flex items-start gap-3">
        <Scale className="h-4 w-4 text-status-purple mt-0.5 shrink-0" />
        <div className="text-xs text-muted-foreground">
          <span className="text-foreground font-medium">{activePolicies.length} active polic{activePolicies.length === 1 ? "y" : "ies"}</span> — built-in catalog (architecture / Terraform / CI-CD) plus customer custom definitions from the Policy Studio. Disabled built-ins are filtered out so this list reflects what actually gates this project.
        </div>
      </CardContent></Card>
      <div className="rounded-lg border border-border overflow-hidden">
        <table className="w-full text-sm">
          <thead className="bg-secondary/40 text-[10px] uppercase tracking-wider text-muted-foreground">
            <tr>
              <th className="text-left font-medium px-3 py-2">Policy</th>
              <th className="text-left font-medium px-3 py-2">Title</th>
              <th className="text-left font-medium px-3 py-2">Source</th>
              <th className="text-left font-medium px-3 py-2">Severity</th>
              <th className="text-left font-medium px-3 py-2">Framework</th>
              <th className="text-left font-medium px-3 py-2">State</th>
            </tr>
          </thead>
          <tbody>
            {activePolicies.map((r) => {
              const meta = builtInMeta.get(r.id);
              const failed = failedRuleIds.has(r.id);
              const isCustom = r.kind === "custom";
              return (
                <tr key={r.id} className="border-t border-border/60 hover:bg-secondary/20">
                  <td className="px-3 py-1.5 font-mono text-[11px] text-muted-foreground">{r.id}</td>
                  <td className="px-3 py-1.5">{meta?.title ?? (isCustom ? "(custom)" : "—")}</td>
                  <td className="px-3 py-1.5">
                    <Badge variant="outline" className="text-[10px] uppercase">
                      {isCustom ? "Custom" : meta?.category === "tf" ? "TF" : meta?.category === "iac" ? "Arch" : "CI/CD"}
                    </Badge>
                  </td>
                  <td className={`px-3 py-1.5 text-xs font-medium ${sevText(r.severity)}`}>{r.severity}</td>
                  <td className="px-3 py-1.5 text-xs text-muted-foreground">{r.framework}</td>
                  <td className="px-3 py-1.5">
                    <Badge variant={(failed ? "fail" : "pass") as "fail" | "pass"} className="text-[10px]">
                      {failed ? "violating" : "compliant"}
                    </Badge>
                  </td>
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>
    </div>
  );
}

// ── Violations ──────────────────────────────────────────────────────────

function ViolationsView({ rows, codeQualityHref }: { rows: Array<{ ruleId: string; title: string; severity: QualitySeverity; framework: string; rationale: string; remediation: string; where?: string }>; codeQualityHref: string }) {
  if (rows.length === 0) {
    return (
      <Card className="border-status-pass/30 bg-status-pass/5"><CardContent className="p-6 flex flex-col items-center gap-2 text-center">
        <CheckCircle2 className="h-8 w-8 text-status-pass" />
        <div className="text-sm font-medium">Clean — no open policy violations.</div>
        <div className="text-xs text-muted-foreground">All gating policies pass against the current architecture and rendered Terraform.</div>
      </CardContent></Card>
    );
  }
  return (
    <div className="flex flex-col gap-2">
      <div className="text-xs text-muted-foreground mb-1 flex items-center justify-between">
        <span>{rows.length} open violation{rows.length === 1 ? "" : "s"} · grouped by severity</span>
        <Link to={codeQualityHref} className="text-status-purple hover:underline inline-flex items-center gap-1 text-[11px]">
          Open Code Quality <ArrowRight className="h-3 w-3" />
        </Link>
      </div>
      {rows.map((r, i) => (
        <Card key={`${r.ruleId}-${i}`} className="hover:border-foreground/20 transition-colors"><CardContent className="p-4 flex items-start gap-3">
          <span className={`h-2.5 w-2.5 rounded-full mt-1.5 shrink-0 ${sevTone(r.severity)}`} />
          <div className="min-w-0 flex-1">
            <div className="flex items-center gap-2 flex-wrap">
              <span className="font-medium text-sm">{r.title}</span>
              <span className={`text-[10px] font-semibold uppercase ${sevText(r.severity)}`}>{r.severity}</span>
              <span className="text-[10px] text-muted-foreground font-mono">{r.ruleId}</span>
              {r.where && (
                <span className="text-[10px] text-muted-foreground inline-flex items-center gap-1">
                  <MapPin className="h-3 w-3" /> {r.where}
                </span>
              )}
            </div>
            <div className="text-xs text-muted-foreground mt-1">{r.rationale}</div>
            <div className="text-xs mt-1.5"><span className="text-status-purple font-medium">Fix:</span> {r.remediation}</div>
            <div className="text-[10px] text-muted-foreground mt-1">{r.framework}</div>
          </div>
        </CardContent></Card>
      ))}
    </div>
  );
}

// ── Audit ───────────────────────────────────────────────────────────────

function AuditView({ rows, loading, approvalsHref }: { rows: Approval[]; loading: boolean; approvalsHref: string }) {
  if (loading) {
    return (
      <Card><CardContent className="p-8 flex items-center justify-center gap-2 text-muted-foreground">
        <Loader2 className="h-4 w-4 animate-spin" /> Loading approval audit…
      </CardContent></Card>
    );
  }
  if (rows.length === 0) {
    return (
      <Card><CardContent className="p-8 flex flex-col items-center gap-2 text-center">
        <FileCheck2 className="h-8 w-8 text-muted-foreground" />
        <div className="text-sm font-medium">No approval activity yet.</div>
        <div className="text-xs text-muted-foreground">When an agent requests a cloud-mutating action it will land in the Inbox; the decision is recorded here.</div>
      </CardContent></Card>
    );
  }
  return (
    <div className="flex flex-col gap-2">
      <div className="text-xs text-muted-foreground mb-1 flex items-center justify-between">
        <span>{rows.length} approval record{rows.length === 1 ? "" : "s"}</span>
        <Link to={approvalsHref} className="text-status-purple hover:underline inline-flex items-center gap-1 text-[11px]">
          Open Inbox <ArrowRight className="h-3 w-3" />
        </Link>
      </div>
      <div className="rounded-lg border border-border overflow-hidden">
        <table className="w-full text-sm">
          <thead className="bg-secondary/40 text-[10px] uppercase tracking-wider text-muted-foreground">
            <tr>
              <th className="text-left font-medium px-3 py-2">Action</th>
              <th className="text-left font-medium px-3 py-2">Target</th>
              <th className="text-left font-medium px-3 py-2">Agent</th>
              <th className="text-left font-medium px-3 py-2">Status</th>
              <th className="text-left font-medium px-3 py-2">Decided by</th>
              <th className="text-left font-medium px-3 py-2">When</th>
            </tr>
          </thead>
          <tbody>
            {rows.slice(0, 50).map((a) => (
              <tr key={a.id} className="border-t border-border/60 hover:bg-secondary/20">
                <td className="px-3 py-1.5">{a.actionType}</td>
                <td className="px-3 py-1.5 font-mono text-[11px] text-muted-foreground truncate max-w-[18ch]">{a.target}</td>
                <td className="px-3 py-1.5 text-xs">{a.agent}</td>
                <td className="px-3 py-1.5">
                  <span className={`inline-flex items-center gap-1.5 text-xs ${sevText(statusTone(a.status))}`}>
                    <span className={`h-1.5 w-1.5 rounded-full ${sevTone(statusTone(a.status))}`} />
                    {a.status}
                  </span>
                </td>
                <td className="px-3 py-1.5 text-xs text-muted-foreground truncate max-w-[20ch]">{a.decidedBy ?? a.createdBy ?? "—"}</td>
                <td className="px-3 py-1.5 text-xs text-muted-foreground tabular-nums">{formatWhen(a.decidedAt ?? a.requestedAt)}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </div>
  );
}

function statusTone(s: ApprovalStatus): string {
  if (s === "approved" || s === "applied") return "ok";
  if (s === "denied" || s === "failed") return "high";
  if (s === "timeout") return "medium";
  return "info";
}

function formatWhen(iso?: string): string {
  if (!iso) return "—";
  try {
    const d = new Date(iso);
    const ms = Date.now() - d.getTime();
    const min = Math.round(ms / 60_000);
    if (min < 1) return "just now";
    if (min < 60) return `${min}m ago`;
    const hr = Math.round(min / 60);
    if (hr < 24) return `${hr}h ago`;
    const day = Math.round(hr / 24);
    if (day < 30) return `${day}d ago`;
    return d.toLocaleDateString();
  } catch {
    return iso;
  }
}

function relativeFromIso(iso: string): string {
  try {
    const diff = Date.now() - new Date(iso).getTime();
    const min = Math.round(diff / 60_000);
    if (min < 1) return "just now";
    if (min < 60) return `${min}m ago`;
    const hr = Math.round(min / 60);
    if (hr < 24) return `${hr}h ago`;
    const day = Math.round(hr / 24);
    return `${day}d ago`;
  } catch {
    return "—";
  }
}

// Keep `findFramework` referenced so the dependency graph is explicit
// even when the dashboard chooses not to render per-framework cards.
// eslint-disable-next-line @typescript-eslint/no-unused-vars
const _findFramework = findFramework;

// ── Live Compliance Panel ─────────────────────────────────────────
//
// Renders the response of GET /api/governance/compliance. When the
// backend is running in mock mode OR ARM creds aren't set, it comes
// back as a stub — we still render the numbers but stamp a clear
// "view-time only" badge so the user knows the compliance % is
// simulated, not live. When the stub flag is false, we badge the
// panel "LIVE" and show the last-scanned timestamp.
function LiveCompliancePanel({
  report, loading, onRefresh,
}: {
  report: ComplianceReport | null;
  loading: boolean;
  onRefresh: () => void;
}) {
  return (
    <Card className="mt-4">
      <CardContent className="p-4 flex flex-col gap-3">
        <div className="flex items-center justify-between gap-3">
          <div className="flex items-center gap-2">
            <ShieldCheck className="h-4 w-4 text-status-purple" />
            <div className="text-sm font-semibold">Live compliance posture</div>
            {report && !report.stub && (
              <Badge variant="pass" className="text-[10px] uppercase">Live</Badge>
            )}
            {report && report.stub && (
              <Badge variant="warning" className="text-[10px] uppercase" title={report.stub_reason}>
                View-time · stub
              </Badge>
            )}
          </div>
          <Button size="sm" variant="outline" onClick={onRefresh} disabled={loading}>
            {loading ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <RefreshCw className="h-3.5 w-3.5" />}
            Refresh from cloud
          </Button>
        </div>
        {loading && !report ? (
          <div className="text-xs text-muted-foreground italic">Loading…</div>
        ) : !report ? (
          <div className="text-xs text-muted-foreground italic">
            No compliance data yet. Enable at least one framework in the Policy Studio, then refresh.
          </div>
        ) : report.initiatives.length === 0 ? (
          <div className="text-xs text-muted-foreground italic">
            No enabled initiatives to score. Toggle one in the Policy Studio → Frameworks tab.
          </div>
        ) : (
          <>
            <div className="text-[11px] text-muted-foreground">
              {report.stub
                ? "Numbers below are stub estimates — enable ARM_TENANT_ID / ARM_CLIENT_ID / ARM_CLIENT_SECRET on the backend and add a Cloud Connection to switch to live."
                : `Scanned ${new Date(report.scanned_at).toLocaleString()} · subscription ${report.subscription_id.slice(0, 8)}…`}
            </div>
            <ul className="rounded-md border border-border overflow-hidden text-xs">
              {report.initiatives.map((init) => {
                const total = init.compliant + init.non_compliant;
                const tone = init.score >= 85 ? "text-status-pass" : init.score >= 70 ? "text-status-warning" : "text-status-fail";
                return (
                  <li key={init.id} className="px-3 py-2 border-t border-border/60 first:border-t-0 flex items-center gap-3">
                    <div className="flex-1 min-w-0">
                      <div className="font-medium truncate">{init.name}</div>
                      <div className="text-muted-foreground text-[10.5px] font-mono truncate">{init.built_in_id}</div>
                    </div>
                    <div className="shrink-0 text-right">
                      <div className={`font-semibold tabular-nums ${tone}`}>{init.score}%</div>
                      <div className="text-[10px] text-muted-foreground">
                        {init.compliant} / {total} resources
                      </div>
                    </div>
                  </li>
                );
              })}
            </ul>
          </>
        )}
      </CardContent>
    </Card>
  );
}
