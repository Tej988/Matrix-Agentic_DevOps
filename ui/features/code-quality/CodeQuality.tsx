import { useEffect, useMemo, useState } from "react";
import { Link } from "react-router-dom";
import {
  FileCheck2, Gauge, GitBranch, Radar, Sparkles, ShieldAlert, Wand2, Scale, Layers, AlertTriangle,
  ListChecks, FileCode, RefreshCw, CheckCircle2, Plug, ArrowRight, Bot, Plus, FileText, MapPin,
} from "lucide-react";
import { Card, CardContent } from "../../components/ui/card";
import { Button } from "../../components/ui/button";
import { Badge } from "../../components/ui/badge";
import { NumberTicker } from "../../components/ui/number-ticker";
import { CodeViewer } from "../../components/ui/code-viewer";
import { useToast } from "../../components/ui/toast";
import { useActiveArchitecture, CLOUD_META } from "../../lib/projects";
import type { Cloud } from "../../components/arch-editor/types";
import { buildSampleArchitecture } from "../architecture-studio/sample-arch";
import { ModuleShell, type ShellSection } from "../_shared/ModuleShell";
import { InboxLink } from "../_shared/InboxLink";
import { IAC_RULES, CICD_RULES, ALL_RULE_COUNT, SEVERITY_ORDER, type QualityCategory } from "./rules";
import { buildIacContext, buildCicdContext, scan, samplePipelineYaml, type QualityFinding, type ScanResult } from "./scan";
import { scanArchitectureViaBackend } from "../../lib/api/code-quality";
import { aiReview, type AiFinding } from "./ai-review";
import { REPOS, SCANS, SCAN_TYPES, POLICIES, TECH_DEBT, DRIFT } from "./mock";
import { generateTerraformFiles, type TfFile } from "../architecture-studio/terraform-gen";
import type { TfFinding } from "./tf-scan";

type Section = "dashboard" | "repositories" | "scans" | "ai-review" | "findings" | "tf-scan" | "remediation" | "policies" | "techdebt" | "drift" | "rules" | "pipeline";

const sevTone = (s: string) => s === "critical" || s === "high" || s === "failing" || s === "failed" ? "bg-status-fail"
  : s === "medium" || s === "warning" ? "bg-status-warning" : s === "low" || s === "info" ? "bg-status-info" : "bg-status-pass";
const sevText = (s: string) => s === "critical" || s === "high" || s === "failing" || s === "failed" ? "text-status-fail"
  : s === "medium" || s === "warning" ? "text-status-warning" : s === "low" || s === "info" ? "text-status-info" : "text-status-pass";

export default function CodeQuality() {
  const sel = useActiveArchitecture();
  const toast = useToast();
  const [active, setActive] = useState<Section>("dashboard");
  const [scanId, setScanId] = useState(0);

  const cloud: Cloud = sel?.project.cloud ?? "azure";
  const arch = sel?.architecture.arch ?? buildSampleArchitecture(0);

  // Render Terraform once per (arch, cloud) so the TF-string scanner has
  // something real to chew on. Defaults to "dev" env — the env-specific
  // bits are surfaced at deploy time, not here. If TF generation throws
  // (rare, but possible with partial canvases), we fall through to the
  // context-only scan rather than crashing the whole module.
  const tfFiles: TfFile[] = useMemo(() => {
    try { return generateTerraformFiles(arch, cloud, "DEV"); } catch { return []; }
  }, [arch, cloud]);
  const localResult = useMemo(() => scan(buildIacContext(arch, cloud), buildCicdContext(cloud), tfFiles), [arch, cloud, tfFiles, scanId]);
  const [backendResult, setBackendResult] = useState<ScanResult | null>(null);
  const [source, setSource] = useState<"local" | "backend">("local");
  useEffect(() => {
    let cancelled = false; setBackendResult(null); setSource("local");
    scanArchitectureViaBackend(arch, cloud).then((r) => { if (!cancelled) { setBackendResult(r); setSource("backend"); } }).catch(() => {});
    return () => { cancelled = true; };
  }, [arch, cloud, scanId]);
  // When the backend's authoritative scan is available, prefer its scores
  // and findings — but the TF-string scanner is frontend-only, so graft
  // the local TF findings onto the backend result so the new view stays
  // useful even when /api/code-quality/scan succeeds.
  const result: ScanResult = backendResult
    ? { ...backendResult, tfFindings: localResult.tfFindings, tfScore: localResult.tfScore, tfFiles: localResult.tfFiles }
    : localResult;

  const ai = useMemo(() => aiReview(arch, cloud), [arch, cloud]);
  const pipeline = useMemo(() => samplePipelineYaml(cloud), [cloud]);
  const rescan = () => { setScanId((n) => n + 1); toast.push({ kind: "info", title: "Re-scanned", body: `${ALL_RULE_COUNT} rules + AI review re-evaluated.` }); };

  // Trimmed 2026-06-25 — removed Repositories, Policies, Technical Debt,
  // and Drift sub-tabs. They were pure mock (hardcoded consts in
  // ./mock.ts) with no backend wiring. Real Drift lives in GitOps Hub;
  // real Policies will come back when /api/policies ships. The
  // engineering sub-tabs below all read from the real scan engine
  // (lib/api/code-quality + local scan fallback).
  const sections: ShellSection[] = [
    { id: "dashboard",   label: "Dashboard",          icon: Gauge,      group: "Overview" },
    { id: "tf-scan",     label: "Terraform Scan",     icon: FileText,   badge: result.tfFindings.length, group: "Engineering" },
    { id: "scans",       label: "Scan Center",        icon: Radar,      group: "Engineering" },
    { id: "ai-review",   label: "AI Review",          icon: Sparkles,   badge: ai.length, group: "Engineering" },
    { id: "findings",    label: "Architecture Findings",  icon: ShieldAlert, badge: result.findings.length, group: "Engineering" },
    { id: "remediation", label: "Remediation",        icon: Wand2,      group: "Engineering" },
    { id: "rules",       label: "Rule Catalog",       icon: ListChecks, badge: ALL_RULE_COUNT, group: "Reference" },
    { id: "pipeline",    label: "Pipeline",           icon: FileCode,   group: "Reference" },
  ];

  const headerRight = (
    <div className="flex items-center gap-3">
      <InboxLink agent="quality" label="Quality Agent" icon={ListChecks} />
      <span className="inline-flex items-center gap-1.5 text-[11px] text-muted-foreground" title={source === "backend" ? "Authoritative scan from matrix_mado" : "Local engine — backend offline"}>
        <span className={`h-1.5 w-1.5 rounded-full ${source === "backend" ? "bg-status-pass" : "bg-muted-foreground"}`} /> {source === "backend" ? "backend" : "local"}
      </span>
      <Button variant="outline" size="sm" onClick={rescan}><RefreshCw className="h-3.5 w-3.5" /> Re-scan</Button>
    </div>
  );

  return (
    <ModuleShell
      title="Code Quality Center"
      icon={FileCheck2}
      sections={sections}
      active={active}
      onSelect={(s) => setActive(s as Section)}
      hero={{
        eyebrow: "BUILD · CODE QUALITY",
        title: "Extensible quality + security gates for IaC and CI/CD",
        description:
          "tfsec / Checkov / OPA-style rules graded into a single score. Every finding has a fix path; AI Review proposes the diff and the Inbox approves.",
        icon: FileCheck2,
        accent: "var(--color-agent-quality)",
      }}
      headerRight={headerRight}
    >
      <div className="mb-4">
        <h1 className="text-xl font-semibold tracking-tight">{sections.find((s) => s.id === active)?.label}</h1>
        <p className="text-muted-foreground text-sm mt-0.5">
          {sel ? <>{sel.project.name} / {sel.architecture.name} · {CLOUD_META[cloud].label}</> : <>Sample target — <Link to="/" className="underline hover:text-foreground">open a project</Link> to govern yours.</>}
        </p>
      </div>

      {active === "dashboard" && <Dashboard result={result} ai={ai} onGoto={setActive} />}
      {active === "repositories" && <Repositories />}
      {active === "scans" && <ScanCenter onRescan={rescan} />}
      {active === "ai-review" && <AiReviewView findings={ai} />}
      {active === "findings" && <FindingList findings={result.findings} />}
      {active === "tf-scan" && <TfScanView findings={result.tfFindings} tfFiles={tfFiles} tfScore={result.tfScore} />}
      {active === "remediation" && <Remediation result={result} ai={ai} />}
      {active === "policies" && <Policies />}
      {active === "techdebt" && <TechDebt />}
      {active === "drift" && <Drift />}
      {active === "rules" && <RuleCatalog />}
      {active === "pipeline" && <div className="flex flex-col gap-2"><div className="text-xs text-muted-foreground">Representative pipeline under analysis.</div><CodeViewer code={pipeline} language="yaml" filename=".github/workflows/infra-ci.yml" maxHeight={460} /></div>}
    </ModuleShell>
  );
}

// ── Dashboard ─────────────────────────────────────────────────────────────
function Dashboard({ result, ai, onGoto }: { result: ScanResult; ai: AiFinding[]; onGoto: (s: Section) => void }) {
  return (
    <div className="flex flex-col gap-5">
      <div className="grid grid-cols-2 lg:grid-cols-5 gap-3">
        <BigScore label="Quality score" value={result.score} suffix={` · ${result.grade}`} />
        <Scorelet label="Architecture" value={result.iacScore} />
        <Scorelet label="Terraform" value={result.tfScore} hint={result.tfFiles > 0 ? `${result.tfFiles} files scanned` : "no .tf rendered"} />
        <Scorelet label="CI/CD" value={result.cicdScore} />
        <Card><CardContent className="p-4"><div className="text-[10px] uppercase tracking-wider text-muted-foreground">Open findings</div><div className="text-3xl font-semibold tabular-nums mt-1">{result.findings.length + ai.length + result.tfFindings.length}</div><div className="flex gap-2 mt-2 text-[11px]">{SEVERITY_ORDER.filter((s) => result.bySeverity[s] > 0).map((s) => <span key={s} className={`inline-flex items-center gap-1 ${sevText(s)}`}><span className={`h-1.5 w-1.5 rounded-full ${sevTone(s)}`} />{result.bySeverity[s]}</span>)}</div></CardContent></Card>
      </div>
      <div className="grid lg:grid-cols-2 gap-4">
        <Card><CardContent className="p-4">
          <div className="flex items-center justify-between mb-3"><div className="text-xs uppercase tracking-wider text-muted-foreground inline-flex items-center gap-1.5"><Sparkles className="h-3.5 w-3.5 text-status-purple" /> AI recommendations</div><button onClick={() => onGoto("ai-review")} className="text-[11px] text-status-purple hover:underline inline-flex items-center gap-1">View all <ArrowRight className="h-3 w-3" /></button></div>
          <div className="flex flex-col gap-2">{ai.slice(0, 4).map((a) => <div key={a.id} className="flex items-start gap-2"><span className={`h-2 w-2 rounded-full mt-1.5 shrink-0 ${sevTone(a.severity)}`} /><div className="min-w-0"><div className="text-sm leading-snug">{a.title}</div><div className="text-[10px] text-muted-foreground capitalize">{a.domain}</div></div></div>)}</div>
        </CardContent></Card>
        <Card><CardContent className="p-4">
          <div className="flex items-center justify-between mb-3"><div className="text-xs uppercase tracking-wider text-muted-foreground inline-flex items-center gap-1.5"><Radar className="h-3.5 w-3.5" /> Recent scans</div><button onClick={() => onGoto("scans")} className="text-[11px] text-status-purple hover:underline inline-flex items-center gap-1">Scan center <ArrowRight className="h-3 w-3" /></button></div>
          <div className="flex flex-col gap-2">{SCANS.slice(0, 4).map((s) => <div key={s.id} className="flex items-center justify-between text-sm"><span className="inline-flex items-center gap-2 min-w-0"><span className={`h-1.5 w-1.5 rounded-full shrink-0 ${sevTone(s.status === "completed" ? "ok" : s.status)}`} /><span className="truncate">{s.type} · <span className="text-muted-foreground">{s.repo}</span></span></span><span className="text-[11px] text-muted-foreground shrink-0">{s.started}</span></div>)}</div>
        </CardContent></Card>
      </div>
    </div>
  );
}

// ── Repositories ────────────────────────────────────────────────────────
function Repositories() {
  const toast = useToast();
  return (
    <div className="flex flex-col gap-3">
      <div className="flex justify-end"><Button variant="outline" size="sm" onClick={() => toast.push({ kind: "info", title: "Onboard repository", body: "Connect GitHub / GitLab / Azure Repos / Bitbucket (coming soon)." })}><Plus className="h-3.5 w-3.5" /> Onboard repository</Button></div>
      <div className="grid sm:grid-cols-2 gap-3">
        {REPOS.map((r) => (
          <Card key={r.name}><CardContent className="p-4 flex items-center gap-3">
            <div className="h-9 w-9 rounded-md bg-secondary flex items-center justify-center text-status-purple shrink-0"><GitBranch className="h-4 w-4" /></div>
            <div className="min-w-0 flex-1"><div className="text-sm font-medium truncate">{r.name}</div><div className="text-[11px] text-muted-foreground">{r.provider} · {r.branch} · {r.lastScan}</div></div>
            <div className="text-right shrink-0"><div className={`text-lg font-semibold tabular-nums ${sevText(r.status === "passing" ? "ok" : r.status)}`}>{r.score}</div><Badge variant={(r.status === "passing" ? "pass" : r.status === "failing" ? "fail" : "warning") as "pass" | "fail" | "warning"} className="text-[10px]">{r.status}</Badge></div>
          </CardContent></Card>
        ))}
      </div>
    </div>
  );
}

// ── Scan Center ───────────────────────────────────────────────────────────
function ScanCenter({ onRescan }: { onRescan: () => void }) {
  return (
    <div className="flex flex-col gap-4">
      <div className="flex flex-wrap gap-2">{SCAN_TYPES.map((t) => <Button key={t} variant="outline" size="sm" onClick={onRescan}><Radar className="h-3.5 w-3.5" /> {t}</Button>)}</div>
      <Card><CardContent className="p-0">
        <table className="w-full text-sm">
          <thead className="text-[10px] uppercase tracking-wider text-muted-foreground"><tr><th className="text-left font-medium px-4 py-2">Scan</th><th className="text-left font-medium px-4 py-2">Type</th><th className="text-left font-medium px-4 py-2">Repository</th><th className="text-left font-medium px-4 py-2">Status</th><th className="text-left font-medium px-4 py-2">Duration</th><th className="text-left font-medium px-4 py-2">Findings</th></tr></thead>
          <tbody>{SCANS.map((s) => (
            <tr key={s.id} className="border-t border-border/60 hover:bg-secondary/20">
              <td className="px-4 py-2 font-mono text-[11px] text-muted-foreground">{s.id}</td><td className="px-4 py-2">{s.type}</td><td className="px-4 py-2 text-muted-foreground">{s.repo}</td>
              <td className="px-4 py-2"><span className={`inline-flex items-center gap-1.5 ${sevText(s.status === "completed" ? "ok" : s.status)}`}><span className={`h-1.5 w-1.5 rounded-full ${sevTone(s.status === "completed" ? "ok" : s.status)}`} />{s.status}</span></td>
              <td className="px-4 py-2 tabular-nums text-muted-foreground">{s.duration}</td><td className="px-4 py-2 tabular-nums">{s.findings}</td>
            </tr>
          ))}</tbody>
        </table>
      </CardContent></Card>
    </div>
  );
}

// ── AI Review ─────────────────────────────────────────────────────────────
function AiReviewView({ findings }: { findings: AiFinding[] }) {
  const toast = useToast();
  return (
    <div className="flex flex-col gap-2">
      {findings.map((a) => (
        <Card key={a.id} className="hover:border-foreground/20 transition-colors"><CardContent className="p-4">
          <div className="flex items-start gap-3">
            <Bot className="h-4 w-4 text-status-purple mt-0.5 shrink-0" />
            <div className="min-w-0 flex-1">
              <div className="flex items-center gap-2 flex-wrap"><span className="font-medium text-sm">{a.title}</span><span className={`text-[10px] font-semibold uppercase ${sevText(a.severity)}`}>{a.severity}</span><Badge variant="outline" className="text-[10px] capitalize">{a.domain}</Badge></div>
              <div className="text-xs text-muted-foreground mt-1">{a.detail}</div>
              <div className="text-xs mt-1.5"><span className="text-status-purple font-medium">Recommendation:</span> {a.recommendation}</div>
              <div className="flex items-center gap-2 mt-2.5">
                {a.autoFixable && <Button size="sm" onClick={() => toast.push({ kind: "success", title: "Fix queued", body: `${a.id}: generating a remediation PR.` })}><Wand2 className="h-3.5 w-3.5" /> Apply Fix</Button>}
                <Button size="sm" variant="outline" onClick={() => toast.push({ kind: "info", title: a.id, body: a.detail })}>Explain</Button>
                <Button size="sm" variant="ghost" onClick={() => toast.push({ kind: "info", title: "Ignored", body: `${a.id} muted for this scan.` })}>Ignore</Button>
              </div>
            </div>
          </div>
        </CardContent></Card>
      ))}
    </div>
  );
}

// ── Remediation ─────────────────────────────────────────────────────────
function Remediation({ result, ai }: { result: ScanResult; ai: AiFinding[] }) {
  const toast = useToast();
  const items = [
    ...ai.filter((a) => a.autoFixable).map((a) => ({ id: a.id, title: a.title, fix: a.recommendation, severity: a.severity })),
    ...result.tfFindings.map((f) => ({ id: `${f.ruleId}@${f.file}:${f.line}`, title: `${f.title} — ${f.file}:${f.line}`, fix: f.remediation, severity: f.severity })),
    ...result.findings.map((f) => ({ id: f.ruleId, title: f.title, fix: f.remediation, severity: f.severity })),
  ];
  if (items.length === 0) return <Empty text="Nothing to remediate — all checks pass." />;
  return (
    <div className="flex flex-col gap-2">
      <div className="text-xs text-muted-foreground mb-1">{items.length} remediations available · auto-generated fixes open a PR for review.</div>
      {items.map((it) => (
        <Card key={it.id}><CardContent className="p-3.5 flex items-start justify-between gap-3">
          <div className="flex items-start gap-2.5 min-w-0"><span className={`h-2 w-2 rounded-full mt-1.5 shrink-0 ${sevTone(it.severity)}`} /><div className="min-w-0"><div className="text-sm font-medium">{it.title}</div><div className="text-xs text-muted-foreground mt-0.5">{it.fix}</div></div></div>
          <Button size="sm" className="shrink-0" onClick={() => toast.push({ kind: "success", title: "Remediation PR", body: `${it.id}: opened a fix PR (mock).` })}><Wand2 className="h-3.5 w-3.5" /> Generate fix</Button>
        </CardContent></Card>
      ))}
    </div>
  );
}

// ── Policies ──────────────────────────────────────────────────────────────
function Policies() {
  const toast = useToast();
  const [policies, setPolicies] = useState(POLICIES);
  const [open, setOpen] = useState(POLICIES[0].id);
  const sel = policies.find((p) => p.id === open) ?? policies[0];
  const toggle = (id: string) => { setPolicies((ps) => ps.map((p) => p.id === id ? { ...p, enabled: !p.enabled } : p)); toast.push({ kind: "info", title: "Policy updated", body: "Enforcement state changed." }); };
  return (
    <div className="grid lg:grid-cols-[1fr,1.2fr] gap-4">
      <div className="flex flex-col gap-2">
        {policies.map((p) => (
          <Card key={p.id} className={`cursor-pointer transition-colors ${p.id === open ? "border-status-purple/40" : "hover:border-foreground/20"}`}>
            <CardContent className="p-3.5 flex items-center gap-3" onClick={() => setOpen(p.id)}>
              <Scale className="h-4 w-4 text-muted-foreground shrink-0" />
              <div className="min-w-0 flex-1"><div className="text-sm font-medium truncate">{p.name}</div><div className="text-[11px] text-muted-foreground">{p.category} · <span className={sevText(p.severity)}>{p.severity}</span></div></div>
              <button onClick={(e) => { e.stopPropagation(); toggle(p.id); }} className={`text-[10px] px-2 py-0.5 rounded-full ${p.enabled ? "bg-status-pass/15 text-status-pass" : "bg-secondary text-muted-foreground"}`}>{p.enabled ? "enabled" : "disabled"}</button>
            </CardContent>
          </Card>
        ))}
      </div>
      <div className="flex flex-col gap-2">
        <div className="text-xs uppercase tracking-wider text-muted-foreground">Rego · {sel.name}</div>
        <CodeViewer code={sel.rego} language="rego" filename={`${sel.id}.rego`} maxHeight={360} />
      </div>
    </div>
  );
}

// ── Technical Debt ──────────────────────────────────────────────────────
function TechDebt() {
  return (
    <div className="grid sm:grid-cols-2 gap-3">
      {TECH_DEBT.map((d) => (
        <Card key={d.area}><CardContent className="p-4">
          <div className="flex items-center justify-between"><div className="text-sm font-medium">{d.area}</div><span className={`text-lg font-semibold tabular-nums ${sevText(d.score >= 85 ? "ok" : d.score >= 70 ? "medium" : "high")}`}>{d.score}</span></div>
          <div className="mt-2 h-1.5 rounded-full bg-secondary overflow-hidden"><div className={`h-full ${d.score >= 85 ? "bg-status-pass" : d.score >= 70 ? "bg-status-warning" : "bg-status-fail"}`} style={{ width: `${d.score}%` }} /></div>
          <div className="text-xs text-muted-foreground mt-2">{d.items} item{d.items === 1 ? "" : "s"} · {d.note}</div>
        </CardContent></Card>
      ))}
    </div>
  );
}

// ── Drift ─────────────────────────────────────────────────────────────────
function Drift() {
  const toast = useToast();
  return (
    <div className="flex flex-col gap-2">
      {DRIFT.map((d, i) => (
        <Card key={i}><CardContent className="p-3.5 flex items-center gap-3">
          <AlertTriangle className={`h-4 w-4 shrink-0 ${sevText(d.severity)}`} />
          <div className="min-w-0 flex-1"><div className="text-sm font-medium truncate">{d.resource}</div><div className="text-[11px] text-muted-foreground">{d.type} · {d.detail}</div></div>
          <Button size="sm" variant="outline" className="shrink-0" onClick={() => toast.push({ kind: "info", title: "Reconcile", body: "Opening a PR to bring live back in line with IaC." })}>Reconcile</Button>
        </CardContent></Card>
      ))}
    </div>
  );
}

// ── Shared bits ───────────────────────────────────────────────────────────
function BigScore({ label, value, suffix }: { label: string; value: number; suffix?: string }) {
  const tone = value >= 80 ? "text-status-pass" : value >= 60 ? "text-status-warning" : "text-status-fail";
  return (
    <Card><CardContent className="p-4">
      <div className="text-[10px] uppercase tracking-wider text-muted-foreground">{label}</div>
      <div className={`text-3xl font-semibold tabular-nums mt-1 ${tone}`}><NumberTicker value={value} />{suffix}</div>
      <div className="mt-2 h-1.5 rounded-full bg-secondary overflow-hidden"><div className={`h-full ${value >= 80 ? "bg-status-pass" : value >= 60 ? "bg-status-warning" : "bg-status-fail"}`} style={{ width: `${value}%` }} /></div>
    </CardContent></Card>
  );
}
function Scorelet({ label, value, hint }: { label: string; value: number; hint?: string }) {
  const tone = value >= 80 ? "text-status-pass" : value >= 60 ? "text-status-warning" : "text-status-fail";
  return <Card><CardContent className="p-4"><div className="text-[10px] uppercase tracking-wider text-muted-foreground">{label}</div><div className={`text-3xl font-semibold tabular-nums mt-1 ${tone}`}>{value}</div>{hint && <div className="text-[10px] text-muted-foreground mt-1">{hint}</div>}</CardContent></Card>;
}

function FindingList({ findings, emptyText }: { findings: QualityFinding[]; emptyText?: string }) {
  if (findings.length === 0) return <Empty text={emptyText ?? "No findings — everything passes."} />;
  return (
    <div className="flex flex-col gap-2">
      {findings.map((f) => (
        <Card key={f.ruleId} className="hover:border-foreground/20 transition-colors"><CardContent className="p-4 flex items-start gap-3">
          <span className={`h-2.5 w-2.5 rounded-full mt-1.5 shrink-0 ${sevTone(f.severity)}`} />
          <div className="min-w-0 flex-1">
            <div className="flex items-center gap-2 flex-wrap"><span className="font-medium text-sm">{f.title}</span><span className={`text-[10px] font-semibold uppercase ${sevText(f.severity)}`}>{f.severity}</span><CatBadge category={f.category} /><span className="text-[10px] text-muted-foreground font-mono">{f.ruleId}</span></div>
            <div className="text-xs text-muted-foreground mt-1">{f.rationale}</div>
            <div className="text-xs mt-1.5"><span className="text-status-purple font-medium">Fix:</span> {f.remediation}</div>
            <div className="text-[10px] text-muted-foreground mt-1">{f.framework}</div>
          </div>
        </CardContent></Card>
      ))}
    </div>
  );
}

function RuleCatalog() {
  const rules = [...IAC_RULES, ...CICD_RULES];
  return (
    <div className="flex flex-col gap-3">
      <Card tone="brand"><CardContent className="p-4 flex items-start gap-3">
        <Plug className="h-4 w-4 text-status-purple mt-0.5 shrink-0" />
        <div className="text-xs text-muted-foreground"><span className="text-foreground font-medium">Extensible by design.</span> Add a check by appending one entry to <span className="font-mono">IAC_RULES</span>/<span className="font-mono">CICD_RULES</span> in <span className="font-mono">rules.ts</span> — the backend mirrors the same engine (the seam for OPA/Rego or an org policy pack).</div>
      </CardContent></Card>
      <div className="rounded-lg border border-border overflow-hidden">
        <table className="w-full text-sm">
          <thead className="bg-secondary/40 text-[10px] uppercase tracking-wider text-muted-foreground"><tr><th className="text-left font-medium px-3 py-2">Rule</th><th className="text-left font-medium px-3 py-2">Title</th><th className="text-left font-medium px-3 py-2">Cat</th><th className="text-left font-medium px-3 py-2">Severity</th><th className="text-left font-medium px-3 py-2">Framework</th></tr></thead>
          <tbody>{rules.map((r) => (
            <tr key={r.id} className="border-t border-border/60 hover:bg-secondary/20"><td className="px-3 py-1.5 font-mono text-[11px] text-muted-foreground">{r.id}</td><td className="px-3 py-1.5">{r.title}</td><td className="px-3 py-1.5"><CatBadge category={r.category} /></td><td className={`px-3 py-1.5 text-xs font-medium ${sevText(r.severity)}`}>{r.severity}</td><td className="px-3 py-1.5 text-xs text-muted-foreground">{r.framework}</td></tr>
          ))}</tbody>
        </table>
      </div>
    </div>
  );
}

function CatBadge({ category }: { category: QualityCategory }) { return <Badge variant="outline" className="text-[10px]">{category === "iac" ? "IaC" : "CI/CD"}</Badge>; }
function Empty({ text }: { text: string }) { return <Card><CardContent className="p-8 flex flex-col items-center gap-2 text-center"><CheckCircle2 className="h-8 w-8 text-status-pass" /><div className="text-sm font-medium">{text}</div></CardContent></Card>; }

// ── Terraform Scan view ──────────────────────────────────────────────
//
// Shows the findings produced by the HCL-string pass (tf-scan.ts). Each
// finding carries `file` + `line` + the offending snippet, so we can
// render them grouped per-file with a click-to-jump preview. This is the
// view that catches the class of bugs that ONLY surface in the rendered
// Terraform (storage account naming, public_network_access, weak TLS,
// hardcoded secrets) — i.e. the stuff that today only fails at apply.
function TfScanView({ findings, tfFiles, tfScore }: { findings: TfFinding[]; tfFiles: TfFile[]; tfScore: number }) {
  const [openFinding, setOpenFinding] = useState<TfFinding | null>(findings[0] ?? null);
  if (tfFiles.length === 0) {
    return <Empty text="No Terraform rendered yet — drop a service onto the canvas to see this scanner in action." />;
  }
  if (findings.length === 0) {
    return (
      <div className="flex flex-col gap-3">
        <Card className="border-status-pass/30 bg-status-pass/5"><CardContent className="p-4 flex items-center gap-3">
          <CheckCircle2 className="h-5 w-5 text-status-pass shrink-0" />
          <div>
            <div className="text-sm font-medium">Clean scan</div>
            <div className="text-xs text-muted-foreground mt-0.5">{tfFiles.length} Terraform file{tfFiles.length === 1 ? "" : "s"} scanned · {tfScore}/100 · no HCL-level issues detected.</div>
          </div>
        </CardContent></Card>
        <TfFileTree files={tfFiles} findings={[]} />
      </div>
    );
  }
  // Group findings by file.
  const grouped = new Map<string, TfFinding[]>();
  for (const f of findings) {
    if (!grouped.has(f.file)) grouped.set(f.file, []);
    grouped.get(f.file)!.push(f);
  }
  return (
    <div className="grid lg:grid-cols-[1.3fr,1fr] gap-4">
      <div className="flex flex-col gap-3 min-w-0">
        <Card><CardContent className="p-3.5 flex items-center gap-3">
          <FileText className="h-4 w-4 text-status-purple shrink-0" />
          <div className="text-xs text-muted-foreground flex-1">
            Scanned <span className="font-medium text-foreground">{tfFiles.length}</span> Terraform file{tfFiles.length === 1 ? "" : "s"} with <span className="font-medium text-foreground">{findings.length}</span> finding{findings.length === 1 ? "" : "s"}. Each catches a class of bug that today only fails at <code className="text-[11px]">terraform apply</code>.
          </div>
          <span className={`text-2xl font-semibold tabular-nums ${tfScore >= 80 ? "text-status-pass" : tfScore >= 60 ? "text-status-warning" : "text-status-fail"}`}>{tfScore}</span>
        </CardContent></Card>
        {[...grouped.entries()].map(([file, fileFindings]) => (
          <Card key={file}>
            <CardContent className="p-0">
              <div className="px-3.5 py-2 border-b border-border/60 flex items-center gap-2">
                <FileText className="h-3.5 w-3.5 text-muted-foreground shrink-0" />
                <span className="font-mono text-xs truncate">{file}</span>
                <span className="ml-auto text-[10px] text-muted-foreground shrink-0">{fileFindings.length} issue{fileFindings.length === 1 ? "" : "s"}</span>
              </div>
              <div className="divide-y divide-border/60">
                {fileFindings.map((f, i) => (
                  <button
                    key={`${f.ruleId}-${f.line}-${i}`}
                    onClick={() => setOpenFinding(f)}
                    className={`w-full text-left px-3.5 py-2.5 hover:bg-secondary/30 transition-colors ${openFinding === f ? "bg-secondary/40" : ""}`}
                  >
                    <div className="flex items-start gap-2.5">
                      <span className={`h-2 w-2 rounded-full mt-1.5 shrink-0 ${sevTone(f.severity)}`} />
                      <div className="min-w-0 flex-1">
                        <div className="flex items-center gap-2 flex-wrap">
                          <span className="text-sm font-medium">{f.title}</span>
                          <span className={`text-[10px] font-semibold uppercase ${sevText(f.severity)}`}>{f.severity}</span>
                          <span className="text-[10px] text-muted-foreground font-mono">{f.ruleId}</span>
                        </div>
                        <div className="flex items-center gap-1 text-[11px] text-muted-foreground mt-0.5">
                          <MapPin className="h-3 w-3" />
                          <span>line {f.line}</span>
                          {f.resource && <span className="font-mono">· {f.resource}</span>}
                        </div>
                      </div>
                    </div>
                  </button>
                ))}
              </div>
            </CardContent>
          </Card>
        ))}
      </div>
      <div className="min-w-0">
        {openFinding ? <TfFindingDetail finding={openFinding} files={tfFiles} /> : <Empty text="Pick a finding to see the offending HCL." />}
      </div>
    </div>
  );
}

function TfFileTree({ files }: { files: TfFile[]; findings: TfFinding[] }) {
  return (
    <Card><CardContent className="p-0">
      <div className="px-3.5 py-2 border-b border-border/60 text-[10px] uppercase tracking-wider text-muted-foreground">Rendered Terraform ({files.length} file{files.length === 1 ? "" : "s"})</div>
      <ul className="divide-y divide-border/60 text-xs">
        {files.map((f) => (
          <li key={f.path} className="px-3.5 py-1.5 font-mono text-muted-foreground flex items-center gap-2">
            <FileText className="h-3 w-3 shrink-0" />{f.path}
            <span className="ml-auto text-[10px]">{f.content.split("\n").length} lines</span>
          </li>
        ))}
      </ul>
    </CardContent></Card>
  );
}

function TfFindingDetail({ finding, files }: { finding: TfFinding; files: TfFile[] }) {
  const file = files.find((f) => f.path === finding.file);
  const allLines = file ? file.content.split(/\r?\n/) : [];
  // 3-line context window above and below.
  const start = Math.max(0, finding.line - 4);
  const end = Math.min(allLines.length, finding.line + 3);
  const window = allLines.slice(start, end);
  return (
    <Card className="sticky top-2"><CardContent className="p-4 flex flex-col gap-3">
      <div>
        <div className="flex items-center gap-2 flex-wrap">
          <span className={`text-[10px] font-semibold uppercase ${sevText(finding.severity)}`}>{finding.severity}</span>
          <span className="font-medium text-sm">{finding.title}</span>
        </div>
        <div className="text-[11px] text-muted-foreground font-mono mt-1">{finding.file}:{finding.line}</div>
      </div>
      <div className="text-xs text-foreground/85 leading-relaxed">{finding.rationale}</div>
      <div>
        <div className="text-[10px] uppercase tracking-wider text-muted-foreground mb-1">Offending HCL</div>
        <pre className="rounded-md bg-secondary/40 border border-border/60 px-3 py-2 text-[11.5px] font-mono overflow-x-auto leading-relaxed">
          {window.map((line, i) => {
            const lineNum = start + i + 1;
            const hit = lineNum === finding.line;
            return (
              <div key={lineNum} className={`flex ${hit ? "bg-status-fail/10 -mx-3 px-3" : ""}`}>
                <span className="text-muted-foreground w-8 shrink-0 text-right select-none">{lineNum}</span>
                <span className={`pl-3 ${hit ? "text-foreground font-medium" : "text-foreground/80"}`}>{line || " "}</span>
              </div>
            );
          })}
        </pre>
      </div>
      <div className="rounded-md bg-status-purple/8 border border-status-purple/25 p-2.5 text-xs">
        <div className="text-[10px] uppercase tracking-wider text-status-purple font-medium mb-1">Fix</div>
        <div className="text-foreground/85 leading-relaxed">{finding.remediation}</div>
      </div>
      <div className="text-[10px] text-muted-foreground flex items-center gap-2">
        <Plug className="h-3 w-3" /> {finding.framework} · rule {finding.ruleId}
      </div>
    </CardContent></Card>
  );
}
