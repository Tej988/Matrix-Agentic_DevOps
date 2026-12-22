// Operations module — the Deliver-group surface where AI handles incidents,
// drift, and (post-P1) self-healing. Today it ships two real tabs:
//
//   Incidents — SRE Incident Analyzer (triage → RCA → mitigation, gpt-4.1 +
//               deterministic offline fallback).
//   Health    — the legacy mock-snapshot table (services + open incidents)
//               kept so the Overview / status story still has a target.
//
// Drift + Sessions are stubs — they pair cleanly with gitops/providers.py
// and the SRE session table respectively. They're listed in the sub-nav so
// users can see what's planned without bouncing back to /modules.
import { useEffect, useState } from "react";
import {
  Activity, AlertTriangle, CheckCircle2, Cpu, Gauge, Zap, Bot,
  Stethoscope, GitCompareArrows, History, Ticket as TicketIcon,
} from "lucide-react";
import { Card, CardContent } from "../../components/ui/card";
import { Badge } from "../../components/ui/badge";
import { Button } from "../../components/ui/button";
import { useToast } from "../../components/ui/toast";
import { ModuleShell, type ShellSection } from "../_shared/ModuleShell";
import { getOperations, type OpsService, type OpsIncident } from "../../lib/api/platform";
import { IncidentAnalyzer } from "./IncidentAnalyzer";
import { TicketsTab } from "./TicketsTab";
import { OperationsSetup } from "./setup/OperationsSetup";
import { useModuleSetupStatus } from "../_shared/module-setup-state";
import { useActiveProject } from "../../lib/projects";
import { L1AgentBanner } from "./L1AgentBanner";

type Health = "healthy" | "degraded" | "down";
type OpsTab = "incidents" | "tickets" | "health" | "drift" | "sessions";

// Trimmed 2026-06-25 — Drift + Sessions were "coming soon" stubs.
// Their feature comes back once the first real Foundry SRE sessions
// + the real drift feed land. Until then we don't promise them in the
// sub-nav. Components stay in the file for the bring-back.
const SECTIONS: ShellSection[] = [
  { id: "incidents", label: "Incidents",      icon: AlertTriangle, group: "Analyse" },
  { id: "tickets",   label: "Tickets",        icon: TicketIcon,    group: "Analyse" },
  { id: "health",    label: "Service health", icon: Stethoscope,   group: "Observe" },
];

// Mock data preserved as the placeholder for the Health tab while a real
// observability backend isn't wired yet.
const SERVICES: { name: string; health: Health; latency: string; errorRate: string; slo: number }[] = [
  { name: "api-gateway",   health: "healthy",  latency: "42ms",  errorRate: "0.02%", slo: 99.98 },
  { name: "aks-workload",  health: "healthy",  latency: "88ms",  errorRate: "0.11%", slo: 99.95 },
  { name: "payments-svc",  health: "degraded", latency: "310ms", errorRate: "1.4%",  slo: 99.40 },
  { name: "data-pipeline", health: "healthy",  latency: "—",     errorRate: "0.00%", slo: 99.90 },
  { name: "redis-cache",   health: "healthy",  latency: "3ms",   errorRate: "0.00%", slo: 99.99 },
];

const INCIDENTS: OpsIncident[] = [
  { id: "INC-482", title: "Elevated latency on payments-svc", sev: "SEV2", status: "investigating", rca: "AI: connection-pool exhaustion under load spike" },
  { id: "INC-479", title: "Drift: prod node pool scaled manually", sev: "SEV3", status: "mitigated", rca: "AI: reconcile PR opened (#214)" },
];

export default function Operations() {
  const project = useActiveProject();
  // First-run setup gate — same pattern as Architecture Studio.
  // Fresh + no active project → show the setup screen so the user
  // can pick / create a project and wire ticket intake. Once they
  // complete or skip, the status flips and subsequent visits flow
  // straight through.
  const setupStatus = useModuleSetupStatus("operations", project?.id ?? null);
  if (setupStatus === "fresh") return <OperationsSetup />;

  const [tab, setTab] = useState<OpsTab>("incidents");

  return (
    <ModuleShell
      title="Operations"
      icon={Activity}
      sections={SECTIONS}
      active={tab}
      onSelect={(id) => setTab(id as OpsTab)}
      hero={{
        eyebrow: "DELIVER · OPERATIONS",
        title: "AI incident response + ticket triage",
        description:
          "On-call SRE that never sleeps. Triage incidents, run runbooks, action ServiceNow tickets — every approval flows through the L1 Ops Agent and lands in the unified Inbox.",
        icon: Activity,
        accent: "var(--color-agent-l1ops)",
      }}
      headerRight={<L1AgentBanner />}
    >
      {tab === "incidents" && <IncidentAnalyzer />}
      {tab === "tickets" && <TicketsTab />}
      {tab === "health" && <HealthTab />}
      {tab === "drift" && <DriftStub />}
      {tab === "sessions" && <SessionsStub />}
    </ModuleShell>
  );
}

// ── Health (legacy mock snapshot) ────────────────────────────────────────────
function HealthTab() {
  const toast = useToast();
  const [services, setServices] = useState<OpsService[]>(SERVICES);
  const [incidents, setIncidents] = useState<OpsIncident[]>(INCIDENTS);
  useEffect(() => { getOperations().then((d) => { setServices(d.services); setIncidents(d.incidents); }).catch(() => {}); }, []);
  const healthy = services.filter((s) => s.health === "healthy").length;

  return (
    <div className="flex flex-col gap-6 max-w-6xl">
      <div>
        <h1 className="text-xl font-semibold tracking-tight">Service health</h1>
        <p className="text-muted-foreground text-sm mt-1">Live SLOs, latency, and error rates across the fleet. Wire a real backend (Prometheus / Datadog / OTel) to replace the mock snapshot.</p>
      </div>

      <div className="grid grid-cols-2 lg:grid-cols-4 gap-3">
        <Stat label="Services healthy" value={`${healthy}/${services.length}`} tone={healthy === services.length ? "pass" : "warning"} icon={CheckCircle2} />
        <Stat label="Open incidents" value={`${incidents.length}`} tone="warning" icon={AlertTriangle} />
        <Stat label="Avg latency" value="96ms" icon={Zap} />
        <Stat label="Fleet SLO" value="99.84%" icon={Gauge} />
      </div>

      <Card><CardContent className="p-0">
        <div className="px-4 py-2.5 text-xs uppercase tracking-wider text-muted-foreground border-b border-border">Services</div>
        <table className="w-full text-sm">
          <thead className="text-[10px] uppercase tracking-wider text-muted-foreground">
            <tr><th className="text-left font-medium px-4 py-2">Service</th><th className="text-left font-medium px-4 py-2">Health</th><th className="text-left font-medium px-4 py-2">p95</th><th className="text-left font-medium px-4 py-2">Errors</th><th className="text-left font-medium px-4 py-2">SLO</th></tr>
          </thead>
          <tbody>
            {services.map((s) => (
              <tr key={s.name} className="border-t border-border/60 hover:bg-secondary/20">
                <td className="px-4 py-2 font-medium inline-flex items-center gap-2"><Cpu className="h-3.5 w-3.5 text-muted-foreground" /> {s.name}</td>
                <td className="px-4 py-2"><HealthBadge health={s.health} /></td>
                <td className="px-4 py-2 tabular-nums text-muted-foreground">{s.latency}</td>
                <td className="px-4 py-2 tabular-nums text-muted-foreground">{s.errorRate}</td>
                <td className={`px-4 py-2 tabular-nums ${s.slo >= 99.9 ? "text-status-pass" : "text-status-warning"}`}>{s.slo}%</td>
              </tr>
            ))}
          </tbody>
        </table>
      </CardContent></Card>

      <div>
        <div className="text-xs uppercase tracking-wider text-muted-foreground mb-3">Incidents — AI root-cause</div>
        <div className="flex flex-col gap-2">
          {incidents.map((inc) => (
            <Card key={inc.id}><CardContent className="p-4 flex items-start gap-3">
              <AlertTriangle className={`h-4 w-4 mt-0.5 shrink-0 ${inc.sev === "SEV2" ? "text-status-fail" : "text-status-warning"}`} />
              <div className="min-w-0 flex-1">
                <div className="flex items-center gap-2 flex-wrap"><span className="text-sm font-medium">{inc.title}</span><Badge variant={(inc.sev === "SEV2" ? "fail" : "warning") as "fail" | "warning"} className="text-[10px]">{inc.sev}</Badge><span className="text-[10px] text-muted-foreground font-mono">{inc.id}</span></div>
                <div className="text-xs mt-1 inline-flex items-start gap-1.5"><Bot className="h-3.5 w-3.5 text-status-purple shrink-0 mt-0.5" /><span className="text-muted-foreground">{inc.rca}</span></div>
              </div>
              <Button size="sm" variant="outline" className="shrink-0" onClick={() => toast.push({ kind: "info", title: "Self-heal", body: `Applying the AI remediation for ${inc.id}.` })}>Self-heal</Button>
            </CardContent></Card>
          ))}
        </div>
      </div>
    </div>
  );
}

// ── Drift placeholder ────────────────────────────────────────────────────────
function DriftStub() {
  return (
    <div className="max-w-2xl">
      <h1 className="text-xl font-semibold tracking-tight mb-1">Drift remediation</h1>
      <p className="text-muted-foreground text-sm">Pairs with <span className="font-mono">gitops/providers.py</span>: drift is detected upstream and the SRE agent triages each finding + proposes a reconcile PR. Shipping after the first round of real drift detections lands.</p>
      <Card className="mt-4"><CardContent className="p-4 text-xs text-muted-foreground flex items-start gap-2">
        <GitCompareArrows className="h-4 w-4 text-status-purple shrink-0 mt-0.5" />
        <div>
          <div className="font-medium text-sm text-foreground">No drift detected</div>
          Configure a provider in GitOps &amp; Deployment → Drift to start receiving findings.
        </div>
      </CardContent></Card>
    </div>
  );
}

// ── Sessions placeholder ─────────────────────────────────────────────────────
function SessionsStub() {
  return (
    <div className="max-w-2xl">
      <h1 className="text-xl font-semibold tracking-tight mb-1">SRE sessions</h1>
      <p className="text-muted-foreground text-sm">Every Incident Analyzer run is persisted server-side (kind=<span className="font-mono">sre</span> in the sessions table). This view will list past runs with their triage / RCA / mitigation bundles so post-incident review is one click. Wire-up follows once we have ≥1 real Foundry run to display.</p>
    </div>
  );
}

// ── Stat primitive (reused from the prior Operations.tsx) ────────────────────
function Stat({ label, value, tone, icon: Icon }: { label: string; value: string; tone?: "pass" | "warning"; icon: React.ComponentType<{ className?: string }> }) {
  return (
    <Card><CardContent className="p-4">
      <div className="flex items-center justify-between"><div className="text-[10px] uppercase tracking-wider text-muted-foreground">{label}</div><Icon className="h-3.5 w-3.5 text-muted-foreground" /></div>
      <div className={`text-2xl font-semibold tabular-nums mt-1 ${tone === "warning" ? "text-status-warning" : tone === "pass" ? "text-status-pass" : ""}`}>{value}</div>
    </CardContent></Card>
  );
}

function HealthBadge({ health }: { health: Health }) {
  const v = health === "healthy" ? "pass" : health === "degraded" ? "warning" : "fail";
  return <Badge variant={v as "pass" | "warning" | "fail"} className="text-[10px]">{health}</Badge>;
}
