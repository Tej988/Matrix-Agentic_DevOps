// IT Management — the IT-for-IT module. Five agentic flows that
// turn a ticket / request / finding into a closed-loop outcome:
//
//   • Incidents  — Incident Resolver auto-runs RCA on new tickets.
//   • Requests   — Service-catalog requests turn into Terraform + deploy.
//   • Changes    — Impact + risk + execute, with approval gates.
//   • Security   — Cloud-finding watcher creates incidents + remediation.
//   • Connections — ITSM + Ansible connectors (ServiceNow / Jira /
//                   PagerDuty / Ansible Tower).
//
// Reuses every store already in the workspace:
//   tickets-store (Operations) — incidents + change tickets surface
//                                here as the same Ticket shape.
//   service-requests-store     — new in this module.
//   changes-store              — new in this module.
//   cloud-connect              — security findings come from here.
//   agents-store + workflows-store (Agent Control Tower) — the four
//                  pre-seeded workflows show up there too.
//
// Each tab can run its primary agentic workflow with one click.
import { useEffect, useMemo, useState } from "react";
import { useParams } from "react-router-dom";
import {
  Ticket as TicketIcon, Boxes, Workflow as WorkflowIcon, ShieldAlert, Plug,
  Sparkles, Plus, ArrowRight, Brain, CheckCircle2, Activity, AlertTriangle,
} from "lucide-react";
import { Card, CardContent } from "../../components/ui/card";
import { Badge } from "../../components/ui/badge";
import { Button } from "../../components/ui/button";
import { ModuleShell, type ShellSection } from "../_shared/ModuleShell";
import { EmptyState } from "../../components/ui/empty-state";
import { useTickets, STATUS_META as TICKET_STATUS_META, SEVERITY_META } from "../operations/tickets-store";
import { useServiceRequests, REQUEST_KINDS, REQUEST_STATUS_META } from "./service-requests-store";
import { useChanges, CHANGE_STATUS_META, CHANGE_RISK_META } from "./changes-store";
import { seedWorkflows } from "../agent-control-tower/workflows-store";
import { Input } from "../../components/ui/input";
import { NewIncidentModal } from "./NewIncidentModal";
import { NewRequestModal } from "./NewRequestModal";
import { NewChangeModal } from "./NewChangeModal";
import { AgenticRunnerModal } from "./AgenticRunnerModal";
import { useSecurityIncidents, markRemediating, clearRemediating } from "./security-watcher";
import { useWorkflows } from "../agent-control-tower/workflows-store";
import { useToast } from "../../components/ui/toast";
import { pushNotification } from "../notifications/notifications-store";
import { useActiveProject } from "../../lib/projects";
import {
  useIntegrations, connectIntegration, disconnectIntegration, getIntegration,
  INTEGRATION_META, INTEGRATION_KINDS, type IntegrationKind,
} from "./integrations-store";
import { AnimatedModal } from "../../components/ui/animated-modal";
import type { RequestKind } from "./service-requests-store";

type Tab = "incidents" | "requests" | "changes" | "security" | "connections";

const SECTIONS: ShellSection[] = [
  { id: "incidents",   label: "Incident Resolution",  icon: TicketIcon,  group: "Triage" },
  { id: "requests",    label: "Service Requests",     icon: Boxes,       group: "Provision" },
  { id: "changes",     label: "Change Management",    icon: WorkflowIcon, group: "Provision" },
  { id: "security",    label: "Security Remediation", icon: ShieldAlert, group: "Govern" },
  { id: "connections", label: "Connections",          icon: Plug,        group: "Integrate" },
];

// ── Pre-seeded workflows (run once per workspace) ──────────────────
//
// Drops the 4 reference flows into the workflows store so they show
// up in the Agent Control Tower's Workflows section and become
// runnable + editable. Idempotent — each carries a stable seedId.
function seedItForItWorkflows(): void {
  seedWorkflows([
    {
      seedId: "incident-resolution",
      name: "Incident Resolution Pipeline",
      description: "From inbound ticket to closed incident — reads, diagnoses, remediates, updates.",
      steps: [
        { agentId: "incident-resolver", description: "Read ticket + identify affected service" },
        { agentId: "sre-triage",        description: "Classify severity + blast radius" },
        { agentId: "sre-rca",           description: "Rank root-cause hypotheses against the architecture" },
        { agentId: "sre-mitigate",      description: "Generate runbook + immediate steps" },
        { agentId: "ansible",           description: "Apply the OS-level remediation playbook" },
        { agentId: "incident-resolver", description: "Update ticket with RCA + resolution + close" },
      ],
    },
    {
      seedId: "infra-request",
      name: "AWS Infrastructure Request Pipeline",
      description: "Service-catalog request → policy check → Terraform → deploy → CMDB.",
      steps: [
        { agentId: "infra-request", description: "Validate request schema + budget" },
        { agentId: "validation",    description: "Policy check against compliance baseline" },
        { agentId: "iac",           description: "Generate modular Terraform from the request" },
        { agentId: "gitops",        description: "Open PR, await plan, apply on approval" },
        { agentId: "infra-request", description: "Update CMDB + close ticket" },
      ],
    },
    {
      seedId: "change-management",
      name: "Change Management Pipeline",
      description: "Impact + risk → approval gate → execute in window → continuous status updates.",
      steps: [
        { agentId: "change-planner", description: "Impact + dependency + risk analysis" },
        { agentId: "validation",     description: "Validate change against policy + dependencies" },
        { agentId: "security",       description: "Score security blast radius" },
        { agentId: "change-executor", description: "Execute during approved window" },
        { agentId: "ansible",        description: "OS-level steps (patch / restart / drain)" },
        { agentId: "change-planner", description: "Update ticket + post-change verification" },
      ],
    },
    {
      seedId: "security-remediation",
      name: "Security Auto-Remediation Pipeline",
      description: "Cloud finding → severity score → auto-remediate → audit log.",
      steps: [
        { agentId: "security",            description: "Receive finding from Security Hub / Cloud Assessment" },
        { agentId: "security",            description: "Assess severity + auto-remediation safety" },
        { agentId: "security-remediator", description: "Apply the codified fix (block public access, enable encryption, ...)" },
        { agentId: "ansible",             description: "OS-level companions (rotate, restart, re-scan)" },
        { agentId: "security-remediator", description: "Document action + update ServiceNow" },
      ],
    },
  ]);
}

export default function ITManagement() {
  const [tab, setTab] = useState<Tab>("incidents");

  // Seed the four reference workflows on first visit. Idempotent —
  // re-runs after the first noop. Survives across project switches.
  useEffect(() => { seedItForItWorkflows(); }, []);

  return (
    <ModuleShell
      title="IT Management"
      icon={TicketIcon}
      sections={SECTIONS}
      active={tab}
      onSelect={(id) => setTab(id as Tab)}
      hero={{
        eyebrow: "DELIVER · IT MANAGEMENT",
        title: "Agentic IT-for-IT — tickets become outcomes",
        description:
          "Incidents, requests, changes, and security findings flow through one agent loop. ServiceNow / Jira / PagerDuty / Ansible connectors feed the queue; resolution happens here.",
        icon: TicketIcon,
        accent: "var(--color-agent-l1ops)",
      }}
    >
      {tab === "incidents"   && <IncidentsTab />}
      {tab === "requests"    && <RequestsTab />}
      {tab === "changes"     && <ChangesTab />}
      {tab === "security"    && <SecurityTab />}
      {tab === "connections" && <ConnectionsTab />}
    </ModuleShell>
  );
}

// ── Incidents — overview of incident-tickets + Run agent CTA ────────
function IncidentsTab() {
  const { projectId = "" } = useParams<{ projectId: string }>();
  const tickets = useTickets(projectId);
  const open = useMemo(() => tickets.filter((t) => t.status !== "resolved"), [tickets]);
  const resolved = useMemo(() => tickets.filter((t) => t.status === "resolved"), [tickets]);
  const [composeOpen, setComposeOpen] = useState(false);

  return (
    <div className="flex flex-col gap-5 max-w-6xl">
      <Header
        icon={TicketIcon}
        title="Incident Resolution"
        subtitle="Inbound tickets get an autonomous RCA + remediation pass. The Incident Resolver reads the ticket, queries logs + deployments, diagnoses, and updates the ticket — closing the loop without a human in the path for low-risk fixes."
      />

      <UseCaseFlow steps={[
        "Ticket arrives — INC-12345 — application is down.",
        "Read ticket + identify affected service",
        "Query CloudWatch + logs + deployments + recent infra changes",
        "Diagnose root cause + rank remediation options",
        "Apply codified fix (Ansible / Terraform / scale action)",
        "Update ticket with RCA + resolution and resolve",
      ]} />

      <Card>
        <CardContent className="p-4 flex items-center justify-between gap-3">
          <div className="text-sm">
            <span className="font-semibold">{open.length}</span> open · <span className="font-semibold">{resolved.length}</span> resolved
            <div className="text-xs text-muted-foreground mt-0.5">All incident tickets for {projectId ? "this project" : "the active workspace"}.</div>
          </div>
          <div className="flex items-center gap-2">
            <Button size="sm" onClick={() => setComposeOpen(true)}>
              <Plus className="h-3.5 w-3.5" /> New incident
            </Button>
          </div>
        </CardContent>
      </Card>
      <NewIncidentModal open={composeOpen} onClose={() => setComposeOpen(false)} />

      {/* Compact list of inbound incidents */}
      {open.length === 0 ? (
        <Card>
          <CardContent>
            <EmptyState
              icon={CheckCircle2}
              title="No open incidents"
              description="When an incident lands (manually filed or fed by an external monitor), it appears here for the Incident Resolution agent to work."
              variant="good"
            />
          </CardContent>
        </Card>
      ) : (
        <div className="flex flex-col gap-2">
          {open.slice(0, 8).map((t) => {
            const sev = SEVERITY_META[t.severity];
            const status = TICKET_STATUS_META[t.status];
            return (
              <Card key={t.id}>
                <CardContent className="p-3 flex items-center gap-3">
                  <span className={`text-[10px] uppercase tracking-wider font-semibold ${sev.tone}`}>{sev.label}</span>
                  <span className="text-[10px] text-muted-foreground font-mono">{t.id}</span>
                  <div className="flex-1 min-w-0">
                    <div className="text-sm font-medium truncate">{t.title}</div>
                    <div className="text-[10px] text-muted-foreground truncate">@{t.assignee}{t.rca ? ` · ${t.rca.ranked.length} RCA hypotheses` : " · awaiting RCA"}</div>
                  </div>
                  <Badge variant="outline" className={`text-[10px] capitalize ${status.tone}`}>{status.label}</Badge>
                </CardContent>
              </Card>
            );
          })}
        </div>
      )}
    </div>
  );
}

// ── Service Requests — overview + Catalog stub ──────────────────────
function RequestsTab() {
  const { projectId = "" } = useParams<{ projectId: string }>();
  const requests = useServiceRequests(projectId);
  const open = useMemo(() => requests.filter((r) => r.status !== "deployed" && r.status !== "rejected" && r.status !== "failed"), [requests]);
  const [composeKind, setComposeKind] = useState<RequestKind | undefined>(undefined);
  const [composeOpen, setComposeOpen] = useState(false);

  const openCompose = (kind?: RequestKind) => { setComposeKind(kind); setComposeOpen(true); };

  return (
    <div className="flex flex-col gap-5 max-w-6xl">
      <Header
        icon={Boxes}
        title="AWS Infrastructure Request Agent"
        subtitle="A service-catalog request becomes a deployed resource without a cloud engineer in the loop. The agent validates the request against policy, generates Terraform, runs it, and updates the CMDB."
      />

      <UseCaseFlow steps={[
        "Service request — Create EC2 instance for analytics team.",
        "Validate request schema + check policy (e.g. instance class allowed)",
        "Generate Terraform from the catalog template",
        "Execute deployment (terraform apply) — gated by approvals",
        "Update CMDB + close ticket",
      ]} />

      <Card>
        <CardContent className="p-4 flex items-center justify-between gap-3">
          <div className="text-sm">
            <span className="font-semibold">{open.length}</span> open requests · <span className="font-semibold">{requests.length - open.length}</span> closed
            <div className="text-xs text-muted-foreground mt-0.5">Service-catalog requests for this workspace.</div>
          </div>
          <Button size="sm" onClick={() => openCompose()}>
            <Plus className="h-3.5 w-3.5" /> New request
          </Button>
        </CardContent>
      </Card>
      <NewRequestModal open={composeOpen} onClose={() => setComposeOpen(false)} defaultKind={composeKind} />

      {/* Catalog overview — click a kind tile to file directly. */}
      <div>
        <div className="text-[10px] uppercase tracking-wider text-muted-foreground mb-2">Service catalog · {REQUEST_KINDS.length} kinds</div>
        <div className="grid sm:grid-cols-2 lg:grid-cols-3 gap-3">
          {REQUEST_KINDS.map((k) => (
            <button
              key={k.kind}
              onClick={() => openCompose(k.kind)}
              className="text-left rounded-md border border-border bg-card p-3 flex flex-col gap-1.5 cursor-pointer transition-[transform,border-color,box-shadow] duration-150 ease-out hover:border-status-purple/40 hover:shadow-md active:scale-[0.99]"
            >
              <div className="flex items-center gap-2">
                <span className="text-sm font-semibold">{k.label}</span>
                <Badge variant="outline" className="text-[10px] uppercase tracking-wider">{k.cloud}</Badge>
              </div>
              <div className="text-[11px] text-muted-foreground line-clamp-2">{k.description}</div>
              <div className="text-[10px] text-muted-foreground inline-flex items-center gap-1">{k.parameters.length} parameter{k.parameters.length === 1 ? "" : "s"} · <span className="text-status-purple">file →</span></div>
            </button>
          ))}
        </div>
      </div>

      {/* Recent requests */}
      {requests.length > 0 && (
        <div>
          <div className="text-[10px] uppercase tracking-wider text-muted-foreground mb-2">Recent requests · {requests.length}</div>
          <div className="flex flex-col gap-2">
            {requests.slice(0, 6).map((r) => {
              const status = REQUEST_STATUS_META[r.status];
              return (
                <Card key={r.id}>
                  <CardContent className="p-3 flex items-center gap-3">
                    <span className="text-[10px] text-muted-foreground font-mono">{r.id}</span>
                    <div className="flex-1 min-w-0">
                      <div className="text-sm font-medium truncate">{r.title}</div>
                      <div className="text-[10px] text-muted-foreground truncate">{r.kind.toUpperCase()} · @{r.requestedBy}</div>
                    </div>
                    <Badge variant="outline" className={`text-[10px] capitalize ${status.tone}`}>{status.label}</Badge>
                  </CardContent>
                </Card>
              );
            })}
          </div>
        </div>
      )}
    </div>
  );
}

// ── Change Management ──────────────────────────────────────────────
function ChangesTab() {
  const { projectId = "" } = useParams<{ projectId: string }>();
  const changes = useChanges(projectId);
  const inFlight = changes.filter((c) => c.status !== "done" && c.status !== "failed");
  const [composeOpen, setComposeOpen] = useState(false);

  return (
    <div className="flex flex-col gap-5 max-w-6xl">
      <Header
        icon={WorkflowIcon}
        title="Change Management Agent"
        subtitle="Change tickets get an impact analysis + dependency graph + risk score before a human approves. After the window opens, the executor runs the steps and posts status back continuously."
      />

      <UseCaseFlow steps={[
        "Change ticket — Upgrade EKS Cluster 1.28 → 1.30",
        "Impact analysis: every workload, every API client",
        "Dependency analysis: ingress, observability, CSI drivers",
        "Risk score + change plan with rollback per step",
        "Execute during approved window — Ansible + Terraform",
        "Update ServiceNow continuously",
      ]} />

      <Card>
        <CardContent className="p-4 flex items-center justify-between gap-3">
          <div className="text-sm">
            <span className="font-semibold">{inFlight.length}</span> in flight · <span className="font-semibold">{changes.length - inFlight.length}</span> closed
            <div className="text-xs text-muted-foreground mt-0.5">Change tickets for this workspace.</div>
          </div>
          <Button size="sm" onClick={() => setComposeOpen(true)}>
            <Plus className="h-3.5 w-3.5" /> New change
          </Button>
        </CardContent>
      </Card>
      <NewChangeModal open={composeOpen} onClose={() => setComposeOpen(false)} />

      {changes.length === 0 ? (
        <Card>
          <CardContent>
            <EmptyState
              icon={WorkflowIcon}
              title="No change tickets yet"
              description="File a change — the Planner agent will compute impact + risk live, and the Executor will run it during the approved window."
              primaryAction={{ label: "New change", onClick: () => setComposeOpen(true), leadingIcon: Plus }}
            />
          </CardContent>
        </Card>
      ) : (
        <div className="flex flex-col gap-2">
          {changes.slice(0, 8).map((c) => {
            const status = CHANGE_STATUS_META[c.status];
            const risk = c.impact ? CHANGE_RISK_META[c.impact.risk] : null;
            return (
              <Card key={c.id}>
                <CardContent className="p-3 flex flex-col gap-2">
                  <div className="flex items-center gap-3">
                    <span className="text-[10px] text-muted-foreground font-mono">{c.id}</span>
                    <div className="flex-1 min-w-0">
                      <div className="text-sm font-medium truncate">{c.title}</div>
                      <div className="text-[10px] text-muted-foreground truncate">{c.target}{risk ? ` · risk ${risk.label.toLowerCase()}` : ""}</div>
                    </div>
                    <Badge variant="outline" className={`text-[10px] ${status.tone}`}>{status.label}</Badge>
                  </div>
                  {c.impact && (
                    <div className="text-[10px] text-muted-foreground border-t border-border/60 pt-2 leading-relaxed">
                      {c.impact.directlyImpacted.length} direct + {c.impact.downstreamImpacted.length} downstream · {c.impact.steps.length}-step plan · {c.impact.riskRationale}
                    </div>
                  )}
                </CardContent>
              </Card>
            );
          })}
        </div>
      )}
    </div>
  );
}

// ── Security Remediation ───────────────────────────────────────────
function SecurityTab() {
  const toast = useToast();
  const project = useActiveProject();
  const incidents = useSecurityIncidents(project?.id);
  const workflows = useWorkflows();
  const remediationWf = useMemo(() => workflows.find((w) => w.id === "seed_security-remediation"), [workflows]);
  const [running, setRunning] = useState<{ findingId: string; resourceId: string; findingType: string } | null>(null);

  const fireRemediation = (incident: typeof incidents[number]) => {
    if (!remediationWf) return;
    markRemediating(incident.finding.id);
    setRunning({
      findingId: incident.finding.id,
      resourceId: incident.finding.resource_id,
      findingType: incident.finding.rule_id,
    });
  };

  const onRunComplete = () => {
    if (!running) return;
    toast.push({
      kind: "success",
      title: "Finding remediated",
      body: `${running.findingType} — fix applied, audit recorded.`,
    });
    pushNotification({
      channel: "ai",
      title: `Security finding auto-remediated`,
      body: running.findingType,
    });
    clearRemediating(running.findingId);
    setRunning(null);
  };

  return (
    <div className="flex flex-col gap-5 max-w-6xl">
      <Header
        icon={ShieldAlert}
        title="Security Remediation Agent"
        subtitle="Cloud Security Hub / Defender findings flow in. The agent creates an incident, scores severity, applies the codified fix (block public access, enable encryption, rotate the key), documents the action, and posts back to ServiceNow."
      />

      <UseCaseFlow steps={[
        "Security Hub finding — Public S3 bucket",
        "Create incident + ServiceNow record",
        "Assess severity + auto-remediation safety",
        "Apply the codified fix (block public, enable encryption, rotate)",
        "Document actions + update ServiceNow",
      ]} />

      <Card>
        <CardContent className="p-4 flex items-center justify-between gap-3">
          <div className="text-sm">
            <span className="font-semibold">{incidents.length}</span> open security finding{incidents.length === 1 ? "" : "s"}
            <div className="text-xs text-muted-foreground mt-0.5">Sourced live from the per-project Cloud Assessment cache. Critical + high only.</div>
          </div>
        </CardContent>
      </Card>

      {incidents.length === 0 ? (
        <Card>
          <CardContent>
            <EmptyState
              icon={CheckCircle2}
              title="No open security findings"
              description="When a scan in Cloud Assessment surfaces a critical or high-severity issue, it appears here for the Security Remediator to work."
              variant="good"
            />
          </CardContent>
        </Card>
      ) : (
        <div className="flex flex-col gap-2">
          {incidents.map((i) => (
            <Card key={i.finding.id}>
              <CardContent className="p-3 flex items-center gap-3">
                <span className={`text-[10px] uppercase tracking-wider font-semibold ${i.finding.severity === "critical" ? "text-status-fail" : "text-status-warning"}`}>{i.finding.severity}</span>
                <div className="flex-1 min-w-0">
                  <div className="text-sm font-medium truncate">{i.finding.title}</div>
                  <div className="text-[10px] text-muted-foreground truncate">{i.finding.rule_id} · {i.finding.resource_id.split(":").pop()}</div>
                </div>
                <Button
                  size="sm"
                  variant={i.remediating ? "ghost" : "primary"}
                  onClick={() => fireRemediation(i)}
                  disabled={i.remediating}
                >
                  {i.remediating ? "Remediating…" : (<><Sparkles className="h-3 w-3" /> Auto-remediate</>)}
                </Button>
              </CardContent>
            </Card>
          ))}
        </div>
      )}

      <AgenticRunnerModal
        open={!!running}
        onClose={() => { if (running) clearRemediating(running.findingId); setRunning(null); }}
        workflow={remediationWf ?? null}
        title="Security Auto-Remediation Pipeline"
        subtitle={running?.findingType}
        initialContext={{
          findingId: running?.findingId,
          findingType: running?.findingType,
          resourceId: running?.resourceId,
          projectName: project?.name,
        }}
        onComplete={onRunComplete}
      />
    </div>
  );
}

// ── Connections — mock-OAuth connectors backed by an integrations store
function ConnectionsTab() {
  const integrations = useIntegrations();
  const [connectKind, setConnectKind] = useState<IntegrationKind | null>(null);
  const byKind = useMemo(() => new Map(integrations.map((i) => [i.kind, i])), [integrations]);

  return (
    <div className="flex flex-col gap-5 max-w-5xl">
      <Header
        icon={Plug}
        title="Integrations"
        subtitle="ITSM + automation systems the IT Management agents need to fan out into. Each connector is read + write; today they all run as local stubs, swapped for real OAuth in Q2."
      />
      <div className="grid sm:grid-cols-2 gap-3">
        {INTEGRATION_KINDS.map((kind) => {
          const meta = INTEGRATION_META[kind];
          const live = byKind.get(kind);
          return (
            <Card key={kind}>
              <CardContent className="p-4 flex flex-col gap-2">
                <div className="flex items-center gap-2">
                  <span className="text-sm font-semibold">{meta.label}</span>
                  {live ? (
                    <Badge variant="pass" className="text-[10px]">Connected</Badge>
                  ) : meta.status === "coming" ? (
                    <Badge variant="warning" className="text-[10px]">Coming soon</Badge>
                  ) : (
                    <Badge variant="outline" className="text-[10px]">Available</Badge>
                  )}
                </div>
                <div className="text-[11px] text-muted-foreground">{meta.description}</div>
                {live && (
                  <div className="text-[10px] text-muted-foreground font-mono truncate">
                    {live.endpoint}{live.account ? ` · ${live.account}` : ""}
                  </div>
                )}
                <div className="flex items-center gap-2 mt-1">
                  {live ? (
                    <>
                      <Button size="sm" variant="outline" onClick={() => setConnectKind(kind)}>
                        Reconfigure
                      </Button>
                      <Button
                        size="sm"
                        variant="ghost"
                        onClick={() => { if (confirm(`Disconnect ${meta.label}?`)) disconnectIntegration(kind); }}
                      >
                        Disconnect
                      </Button>
                    </>
                  ) : (
                    <Button
                      size="sm"
                      variant="outline"
                      disabled={meta.status === "coming"}
                      onClick={() => setConnectKind(kind)}
                    >
                      Connect <ArrowRight className="h-3 w-3" />
                    </Button>
                  )}
                </div>
              </CardContent>
            </Card>
          );
        })}
      </div>
      {connectKind && (
        <ConnectIntegrationModal kind={connectKind} onClose={() => setConnectKind(null)} />
      )}
    </div>
  );
}

function ConnectIntegrationModal({ kind, onClose }: { kind: IntegrationKind; onClose: () => void }) {
  const meta = INTEGRATION_META[kind];
  const existing = getIntegration(kind);
  const toast = useToast();
  const [label, setLabel] = useState(existing?.label ?? meta.label);
  const [endpoint, setEndpoint] = useState(existing?.endpoint ?? "");
  const [account, setAccount] = useState(existing?.account ?? "");
  const [testing, setTesting] = useState(false);

  const onConnect = async () => {
    if (!endpoint.trim()) return;
    setTesting(true);
    // Mock OAuth "test connection" — a short delay so it feels like
    // an actual handshake. Real impl will redirect to an OAuth flow.
    await new Promise((r) => setTimeout(r, 700));
    connectIntegration({ kind, label, endpoint, account });
    toast.push({ kind: "success", title: `${meta.label} connected`, body: endpoint });
    setTesting(false);
    onClose();
  };

  return (
    <AnimatedModal open onClose={onClose}>
      <div className="bg-card border border-border rounded-xl shadow-2xl overflow-hidden flex flex-col w-[480px] max-w-[calc(100vw-2rem)]">
        <header className="px-5 py-3 border-b border-border flex items-center gap-2 shrink-0">
          <Plug className="h-4 w-4 text-status-purple" />
          <div>
            <div className="text-sm font-semibold">{existing ? "Reconfigure" : "Connect"} {meta.label}</div>
            <div className="text-[11px] text-muted-foreground">Mock connector — real OAuth ships in Q2. Endpoint + service-account label only.</div>
          </div>
        </header>
        <div className="p-5 flex flex-col gap-3">
          <div>
            <label className="text-[10px] uppercase tracking-wider text-muted-foreground">Label</label>
            <Input value={label} onChange={(e) => setLabel(e.target.value)} className="mt-1 text-sm" />
          </div>
          <div>
            <label className="text-[10px] uppercase tracking-wider text-muted-foreground">Endpoint</label>
            <Input value={endpoint} onChange={(e) => setEndpoint(e.target.value)} placeholder={meta.endpointHint} className="mt-1 text-sm font-mono" autoFocus />
          </div>
          {meta.accountHint && (
            <div>
              <label className="text-[10px] uppercase tracking-wider text-muted-foreground">Service account / token name</label>
              <Input value={account} onChange={(e) => setAccount(e.target.value)} placeholder={meta.accountHint} className="mt-1 text-sm font-mono" />
            </div>
          )}
        </div>
        <footer className="px-5 py-3 border-t border-border flex items-center justify-end gap-2 shrink-0">
          <Button size="sm" variant="ghost" onClick={onClose}>Cancel</Button>
          <Button size="sm" onClick={onConnect} disabled={!endpoint.trim() || testing}>
            {testing ? "Testing…" : (existing ? "Save" : "Connect")}
          </Button>
        </footer>
      </div>
    </AnimatedModal>
  );
}

// ── Shared widgets ─────────────────────────────────────────────────
function Header({ icon: Icon, title, subtitle }: { icon: React.ComponentType<{ className?: string }>; title: string; subtitle: string }) {
  return (
    <div className="flex items-start gap-3">
      <div className="h-10 w-10 rounded-md bg-status-purple/10 text-status-purple flex items-center justify-center shrink-0">
        <Icon className="h-5 w-5" />
      </div>
      <div className="flex-1 min-w-0">
        <h1 className="text-xl font-semibold tracking-tight inline-flex items-center gap-2">
          {title}
          <Badge variant="purple" className="text-[10px] uppercase tracking-wider">Alpha</Badge>
        </h1>
        <p className="text-xs text-muted-foreground mt-0.5 leading-relaxed">{subtitle}</p>
      </div>
    </div>
  );
}

function UseCaseFlow({ steps }: { steps: string[] }) {
  return (
    <Card tone="brand">
      <CardContent className="p-4">
        <div className="text-[10px] uppercase tracking-wider text-status-purple mb-3 inline-flex items-center gap-1.5">
          <Sparkles className="h-3 w-3" /> What the agent does
        </div>
        <ol className="flex flex-col gap-1.5">
          {steps.map((s, i) => (
            <li key={i} className="flex items-start gap-2 text-xs">
              <span className="text-[10px] tabular-nums text-muted-foreground w-4 shrink-0 mt-0.5">{i + 1}</span>
              {i === 0
                ? <AlertTriangle className="h-3 w-3 text-status-warning mt-0.5 shrink-0" />
                : i === steps.length - 1
                  ? <CheckCircle2 className="h-3 w-3 text-status-pass mt-0.5 shrink-0" />
                  : <Brain className="h-3 w-3 text-status-purple mt-0.5 shrink-0" />}
              <span className="leading-relaxed">{s}</span>
            </li>
          ))}
        </ol>
      </CardContent>
    </Card>
  );
}

