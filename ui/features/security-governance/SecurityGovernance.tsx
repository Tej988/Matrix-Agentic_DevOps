import { useMemo } from "react";
import { Link } from "react-router-dom";
import { ShieldCheck, Lock, FileCheck2, Scale, KeyRound, Network } from "lucide-react";
import { Card, CardContent } from "../../components/ui/card";
import { Badge } from "../../components/ui/badge";
import { Button } from "../../components/ui/button";
import { NumberTicker } from "../../components/ui/number-ticker";
import { useActiveArchitecture, useProjectPath, CLOUD_META } from "../../lib/projects";
import { buildSampleArchitecture } from "../architecture-studio/sample-arch";
import { analyzeArchitecture, type Severity } from "../architecture-studio/analyze";

type Posture = "Ready" | "Partial" | "Gaps";

export default function SecurityGovernance() {
  const sel = useActiveArchitecture();
  const pp = useProjectPath();
  const arch = sel?.architecture.arch ?? buildSampleArchitecture(0);
  const cloud = sel?.project.cloud ?? "azure";
  const analysis = useMemo(() => analyzeArchitecture(arch, 1), [arch]);

  const reliability = analysis.drReadiness === "High" ? 92 : analysis.drReadiness === "Medium" ? 78 : 60;
  const costEff = Math.max(40, 100 - Math.round(analysis.monthlyUsd / 400));

  const frameworks: { name: string; posture: Posture; note: string }[] = [
    { name: "Azure CAF", posture: analysis.complianceScore >= 85 ? "Ready" : "Partial", note: "Landing-zone guardrails" },
    { name: "PCI-DSS", posture: analysis.securityScore >= 85 ? "Ready" : "Partial", note: "Encryption + segmentation" },
    { name: "SOC 2", posture: analysis.findings.some((f) => f.severity === "high") ? "Gaps" : "Ready", note: "Access + monitoring controls" },
    { name: "HIPAA", posture: analysis.securityScore >= 80 ? "Partial" : "Gaps", note: "PHI handling + audit" },
  ];

  const controls = [
    { icon: Lock, label: "Encryption at rest + in transit", ok: analysis.securityScore >= 75 },
    { icon: KeyRound, label: "Managed secrets (Key Vault / KMS)", ok: analysis.securityScore >= 80 },
    { icon: Network, label: "Private networking / no public data tier", ok: !analysis.findings.some((f) => /public/i.test(f.message)) },
    { icon: Scale, label: "Policy-as-code gate in CI", ok: true },
  ];

  return (
    <div className="max-w-6xl mx-auto p-6 lg:p-8 flex flex-col gap-6">
      <div>
        <div className="flex items-center gap-2 text-xs uppercase tracking-wider text-status-purple mb-1"><ShieldCheck className="h-3.5 w-3.5" /> Security &amp; Governance</div>
        <h1 className="text-2xl font-semibold tracking-tight">Compliance &amp; security posture</h1>
        <p className="text-muted-foreground text-sm mt-1">
          {sel ? <>Posture for <span className="font-medium">{sel.project.name}</span> ({CLOUD_META[cloud].label}).</> : <>Sample posture — <Link to="/" className="underline hover:text-foreground">open a project</Link> to assess yours.</>}
        </p>
      </div>

      <div className="grid grid-cols-2 lg:grid-cols-4 gap-3">
        <Scorecard label="Security" value={analysis.securityScore} />
        <Scorecard label="Compliance (CAF)" value={analysis.complianceScore} />
        <Scorecard label="Reliability" value={reliability} />
        <Scorecard label="Cost efficiency" value={costEff} />
      </div>

      <div className="grid lg:grid-cols-2 gap-4">
        <Card><CardContent className="p-4">
          <div className="text-xs uppercase tracking-wider text-muted-foreground mb-3">Compliance frameworks</div>
          <div className="flex flex-col gap-2">
            {frameworks.map((f) => (
              <div key={f.name} className="flex items-center justify-between gap-3 rounded-md border border-border p-2.5">
                <div className="flex items-center gap-2"><FileCheck2 className="h-4 w-4 text-muted-foreground" /><div><div className="text-sm font-medium">{f.name}</div><div className="text-[11px] text-muted-foreground">{f.note}</div></div></div>
                <PostureBadge posture={f.posture} />
              </div>
            ))}
          </div>
        </CardContent></Card>

        <Card><CardContent className="p-4">
          <div className="text-xs uppercase tracking-wider text-muted-foreground mb-3">Key controls</div>
          <div className="flex flex-col gap-2">
            {controls.map((c) => (
              <div key={c.label} className="flex items-center justify-between gap-3 rounded-md border border-border p-2.5">
                <div className="flex items-center gap-2"><c.icon className="h-4 w-4 text-muted-foreground" /><span className="text-sm">{c.label}</span></div>
                <Badge variant={(c.ok ? "pass" : "warning") as "pass" | "warning"} className="text-[10px]">{c.ok ? "enforced" : "gap"}</Badge>
              </div>
            ))}
          </div>
        </CardContent></Card>
      </div>

      <Card><CardContent className="p-4">
        <div className="flex items-center justify-between mb-3">
          <div className="text-xs uppercase tracking-wider text-muted-foreground">Open findings ({analysis.findings.length})</div>
          <Link to={pp("code-quality")}><Button variant="outline" size="sm"><FileCheck2 className="h-3.5 w-3.5" /> Code Quality gates</Button></Link>
        </div>
        {analysis.findings.length === 0 ? (
          <div className="flex items-center gap-2 text-sm text-status-pass"><ShieldCheck className="h-4 w-4" /> No open findings — posture is clean.</div>
        ) : (
          <div className="flex flex-col gap-1.5">
            {analysis.findings.map((f) => (
              <div key={f.id} className="flex items-start gap-2 rounded-md border border-border p-2.5">
                <SevDot s={f.severity} />
                <div className="min-w-0"><div className="text-xs leading-snug">{f.message}</div><div className="text-[10px] text-muted-foreground mt-0.5">{f.framework}{f.where ? ` · ${f.where}` : ""}</div></div>
              </div>
            ))}
          </div>
        )}
      </CardContent></Card>
    </div>
  );
}

function Scorecard({ label, value }: { label: string; value: number }) {
  const tone = value >= 85 ? "text-status-pass" : value >= 70 ? "text-status-warning" : "text-status-fail";
  return (
    <Card><CardContent className="p-4">
      <div className="text-[10px] uppercase tracking-wider text-muted-foreground">{label}</div>
      <div className={`text-3xl font-semibold tabular-nums mt-1 ${tone}`}><NumberTicker value={value} />%</div>
      <div className="mt-2 h-1.5 rounded-full bg-secondary overflow-hidden"><div className={`h-full ${value >= 85 ? "bg-status-pass" : value >= 70 ? "bg-status-warning" : "bg-status-fail"}`} style={{ width: `${value}%` }} /></div>
    </CardContent></Card>
  );
}

function PostureBadge({ posture }: { posture: Posture }) {
  const v = posture === "Ready" ? "pass" : posture === "Partial" ? "warning" : "fail";
  return <Badge variant={v as "pass" | "warning" | "fail"} className="text-[10px]">{posture}</Badge>;
}

function SevDot({ s }: { s: Severity }) {
  const c = s === "high" ? "bg-status-fail" : s === "medium" ? "bg-status-warning" : "bg-status-info";
  return <span className={`h-2 w-2 rounded-full mt-1 shrink-0 ${c}`} />;
}
