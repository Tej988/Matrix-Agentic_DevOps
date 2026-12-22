import { useMemo, useState } from "react";
import {
  Bot, Network, ShieldCheck, ShieldAlert, PiggyBank, FileCode, GitBranch, Activity, CircleDot, Loader2,
  CheckCircle2, Clock, Cpu, ChevronRight, Sparkles, Send, Workflow as WorkflowIcon, Plus,
  Trash2, Pencil, Play, ArrowDown, AlertTriangle, Brain, Stethoscope, X,
  Ticket, Boxes, Wrench,
} from "lucide-react";
import type { LucideIcon } from "lucide-react";
import { Card, CardContent } from "../../components/ui/card";
import { Badge } from "../../components/ui/badge";
import { Button } from "../../components/ui/button";
import { Input, Textarea } from "../../components/ui/input";
import { useToast } from "../../components/ui/toast";
import { AnimatedModal } from "../../components/ui/animated-modal";
import { EmptyState } from "../../components/ui/empty-state";
import { useActiveArchitecture, CLOUD_META } from "../../lib/projects";
import {
  planWorkflow, runWorkflow, localPlan,
  type ExecutionPlan, type WorkflowResult,
} from "../../lib/api/orchestration";
import {
  useAgents, createAgent, removeAgent, BUILTIN_AGENTS,
  type AgentDefinition, type AgentStatus,
} from "./agents-store";
import {
  useWorkflows, createWorkflow, removeWorkflow, runWorkflowMock,
  type Workflow,
} from "./workflows-store";

// ── Icon resolver ─────────────────────────────────────────────────
// Agent definitions store an icon NAME (a string) rather than a
// component reference so the agents-store stays JSON-serialisable.
// This map covers every lucide icon the catalog references; unknown
// names fall back to Bot.
const ICON_MAP: Record<string, LucideIcon> = {
  Network, ShieldCheck, ShieldAlert, PiggyBank, FileCode, GitBranch, Bot,
  AlertTriangle, Brain, Stethoscope, Sparkles, Activity,
  // IT-for-IT additions
  Ticket, Boxes, Workflow: WorkflowIcon, Play, Wrench,
};
const iconFor = (name: string): LucideIcon => ICON_MAP[name] ?? Bot;

export default function AgentControlTower() {
  const toast = useToast();
  const agents = useAgents();
  const workflows = useWorkflows();
  const [createAgentOpen, setCreateAgentOpen] = useState(false);
  const [createWorkflowOpen, setCreateWorkflowOpen] = useState(false);
  const [approvals, setApprovals] = useState([
    { id: "ap1", agent: "GitOps / Deploy", action: "Apply to prod (terraform apply)", risk: "high" as const },
    { id: "ap2", agent: "Security", action: "Auto-remediate: enable WAF on app gateway", risk: "medium" as const },
  ]);
  const resolve = (id: string, verb: string) => {
    setApprovals((a) => a.filter((x) => x.id !== id));
    toast.push({ kind: "success", title: verb, body: "Action recorded in the audit log." });
  };

  const running = agents.filter((a) => a.status === "running").length;
  const totalCost = agents.reduce((n, a) => n + (a.costUsd ?? 0), 0);

  return (
    <div className="max-w-6xl mx-auto p-6 lg:p-8 flex flex-col gap-6">
      <div className="flex items-start justify-between gap-4 flex-wrap">
        <div>
          <div className="flex items-center gap-2 text-xs uppercase tracking-wider text-status-purple mb-1"><Bot className="h-3.5 w-3.5" /> Agent Control Tower</div>
          <h1 className="text-2xl font-semibold tracking-tight">See the AI think</h1>
          <p className="text-muted-foreground text-sm mt-1">Agent status, live reasoning, cost, and human approval gates — plus authored workflows.</p>
        </div>
        <div className="flex items-center gap-2">
          <Button variant="outline" size="sm" onClick={() => setCreateAgentOpen(true)}>
            <Plus className="h-3.5 w-3.5" /> New agent
          </Button>
          <Button size="sm" onClick={() => setCreateWorkflowOpen(true)} disabled={agents.length === 0}>
            <Plus className="h-3.5 w-3.5" /> New workflow
          </Button>
        </div>
      </div>

      <Supervisor />

      <div className="grid grid-cols-2 lg:grid-cols-4 gap-3">
        <Stat label="Agents" value={`${agents.length}`} sub={`${running} running · ${agents.filter((a) => a.source === "user").length} custom`} />
        <Stat label="Workflows" value={`${workflows.length}`} sub={`${workflows.filter((w) => w.lastRun?.status === "completed").length} run`} />
        <Stat label="Spend today" value={`$${totalCost.toFixed(2)}`} />
        <Stat label="Pending approvals" value={`${approvals.length}`} tone={approvals.length ? "warning" : "pass"} />
      </div>

      {approvals.length > 0 && (
        <Card className="border-status-warning/30"><CardContent className="p-4">
          <div className="text-xs uppercase tracking-wider text-status-warning mb-3">Awaiting human approval</div>
          <div className="flex flex-col gap-2">
            {approvals.map((a) => (
              <div key={a.id} className="flex items-center justify-between gap-3 rounded-md border border-border p-3">
                <div className="min-w-0"><div className="text-sm font-medium">{a.action}</div><div className="text-[11px] text-muted-foreground">{a.agent} · <span className={a.risk === "high" ? "text-status-fail" : "text-status-warning"}>{a.risk} risk</span></div></div>
                <div className="flex items-center gap-2 shrink-0"><Button size="sm" variant="outline" onClick={() => resolve(a.id, "Rejected")}>Reject</Button><Button size="sm" onClick={() => resolve(a.id, "Approved")}>Approve</Button></div>
              </div>
            ))}
          </div>
        </CardContent></Card>
      )}

      {/* Workflows section — appears once the user has authored at
          least one. The supervisor card up top remains the entry
          point for prompt-driven decomposition; this is where
          named, replayable workflows live. */}
      <WorkflowsSection workflows={workflows} agents={agents} onCreateNew={() => setCreateWorkflowOpen(true)} />

      <div className="grid lg:grid-cols-2 gap-4">
        <div className="flex flex-col gap-2">
          <div className="text-xs uppercase tracking-wider text-muted-foreground inline-flex items-center justify-between">
            <span>Agents · {agents.length}</span>
            {agents.filter((a) => a.source === "user").length > 0 && (
              <span className="text-status-purple normal-case">+{agents.filter((a) => a.source === "user").length} custom</span>
            )}
          </div>
          {agents.map((a) => {
            const Icon = iconFor(a.icon);
            return (
              <Card key={a.id} className="hover:border-foreground/20 transition-colors"><CardContent className="p-3.5 flex items-center gap-3">
                <div className="h-9 w-9 rounded-md bg-secondary flex items-center justify-center text-status-purple shrink-0"><Icon className="h-4 w-4" /></div>
                <div className="min-w-0 flex-1">
                  <div className="flex items-center gap-2">
                    <span className="text-sm font-medium">{a.name}</span>
                    <StatusBadge status={a.status ?? "idle"} />
                    {a.source === "user" && <Badge variant="outline" className="text-[9px] uppercase tracking-wider text-status-purple border-status-purple/40">Custom</Badge>}
                  </div>
                  <div className="text-[11px] text-muted-foreground truncate">{a.role}</div>
                </div>
                <div className="text-right text-[11px] text-muted-foreground shrink-0">
                  <div className="inline-flex items-center gap-1"><Cpu className="h-3 w-3" /> {a.model}</div>
                  <div>{a.runs ?? 0} runs · ${(a.costUsd ?? 0).toFixed(2)}</div>
                </div>
                {a.source === "user" && (
                  <button
                    onClick={() => {
                      if (!confirm(`Delete agent "${a.name}"?`)) return;
                      removeAgent(a.id);
                      toast.push({ kind: "info", title: "Agent deleted", body: a.name });
                    }}
                    title="Delete custom agent"
                    className="p-1 rounded text-muted-foreground hover:bg-secondary hover:text-status-fail"
                  >
                    <Trash2 className="h-3.5 w-3.5" />
                  </button>
                )}
              </CardContent></Card>
            );
          })}
        </div>

        <div className="flex flex-col gap-2">
          <div className="flex items-center gap-2 text-xs uppercase tracking-wider text-muted-foreground"><Activity className="h-3.5 w-3.5" /> Live activity</div>
          <Card><CardContent className="p-3">
            <div className="flex flex-col gap-2.5">
              {FEED.map((e, i) => (
                <div key={i} className="flex items-start gap-2.5 text-sm">
                  <span className="text-[10px] text-muted-foreground tabular-nums mt-0.5 w-9 shrink-0">{e.t}</span>
                  <FeedDot kind={e.kind} />
                  <div className="min-w-0"><span className="text-foreground">{e.text}</span><span className="text-[11px] text-muted-foreground"> · {e.agent}</span></div>
                </div>
              ))}
            </div>
          </CardContent></Card>
        </div>
      </div>

      {createAgentOpen && <CreateAgentModal onClose={() => setCreateAgentOpen(false)} />}
      {createWorkflowOpen && <CreateWorkflowModal agents={agents} onClose={() => setCreateWorkflowOpen(false)} />}
    </div>
  );
}

const FEED = [
  { t: "12:06", agent: "GitOps / Deploy", text: "Opened PR #214 — promote staging → prod", kind: "output" },
  { t: "12:05", agent: "Validation / Policy", text: "Flagged: public subnet exposure on data tier", kind: "decision" },
  { t: "12:05", agent: "Architect", text: "AKS configured with private API server", kind: "output" },
  { t: "12:04", agent: "IaC", text: "Regenerated modular Terraform (12 files, 0 errors)", kind: "tool" },
  { t: "12:03", agent: "FinOps", text: "Found $8,400/mo savings — 3 idle disks, NAT consolidation", kind: "decision" },
  { t: "12:02", agent: "Architect", text: "Reasoning: hub-spoke chosen for multi-region DR", kind: "thinking" },
];

// ── Workflows section ─────────────────────────────────────────────
function WorkflowsSection({ workflows, agents, onCreateNew }: {
  workflows: Workflow[];
  agents: AgentDefinition[];
  onCreateNew: () => void;
}) {
  const toast = useToast();
  const [running, setRunning] = useState<string | null>(null);
  const agentNameById = (id: string) => agents.find((a) => a.id === id)?.name ?? id;

  const onRun = async (w: Workflow) => {
    setRunning(w.id);
    try {
      await runWorkflowMock(w.id, agentNameById);
      toast.push({ kind: "success", title: `${w.name} ran end-to-end`, body: `${w.steps.length} step${w.steps.length === 1 ? "" : "s"} completed.` });
    } finally {
      setRunning(null);
    }
  };

  if (workflows.length === 0) {
    return (
      <Card>
        <CardContent>
          <EmptyState
            icon={WorkflowIcon}
            title="No custom workflows yet"
            description="Chain agents into a named, repeatable workflow. Useful for org-specific patterns the built-in supervisor decomposition doesn't cover (e.g. quarterly cost review, monthly drift sweep, post-incident postmortem)."
            primaryAction={{ label: "New workflow", onClick: onCreateNew, leadingIcon: Plus }}
          />
        </CardContent>
      </Card>
    );
  }

  return (
    <div className="flex flex-col gap-2">
      <div className="text-xs uppercase tracking-wider text-muted-foreground inline-flex items-center gap-2">
        <WorkflowIcon className="h-3 w-3" /> Custom workflows · {workflows.length}
      </div>
      <div className="grid sm:grid-cols-2 gap-3">
        {workflows.map((w) => (
          <WorkflowCard
            key={w.id}
            workflow={w}
            agentNameById={agentNameById}
            isRunning={running === w.id}
            onRun={() => onRun(w)}
            onDelete={() => {
              if (!confirm(`Delete workflow "${w.name}"?`)) return;
              removeWorkflow(w.id);
              toast.push({ kind: "info", title: "Workflow deleted", body: w.name });
            }}
          />
        ))}
      </div>
    </div>
  );
}

function WorkflowCard({ workflow: w, agentNameById, isRunning, onRun, onDelete }: {
  workflow: Workflow;
  agentNameById: (id: string) => string;
  isRunning: boolean;
  onRun: () => void;
  onDelete: () => void;
}) {
  const runStatus = w.lastRun?.status;
  return (
    <Card className="hover:border-status-purple/40 transition-colors">
      <CardContent className="p-4 flex flex-col gap-3">
        <div className="flex items-start gap-2">
          <div className="flex-1 min-w-0">
            <div className="text-sm font-semibold truncate">{w.name}</div>
            <div className="text-[11px] text-muted-foreground line-clamp-2">{w.description || `${w.steps.length} steps`}</div>
          </div>
          <div className="flex items-center gap-0.5 shrink-0">
            <Button size="sm" variant={isRunning ? "ghost" : "outline"} onClick={onRun} disabled={isRunning}>
              {isRunning ? <Loader2 className="h-3 w-3 animate-spin" /> : <Play className="h-3 w-3" />}
              {isRunning ? "Running" : "Run"}
            </Button>
            <button onClick={onDelete} title="Delete workflow" className="p-1 rounded text-muted-foreground hover:bg-secondary hover:text-status-fail">
              <Trash2 className="h-3 w-3" />
            </button>
          </div>
        </div>
        <ol className="flex flex-col gap-1 text-[11px]">
          {w.steps.map((s, i) => {
            const runStep = w.lastRun?.steps.find((rs) => rs.stepId === s.id);
            return (
              <li key={s.id} className="flex items-start gap-2">
                <span className="text-muted-foreground tabular-nums w-4 shrink-0">{i + 1}</span>
                <StepStatusIcon status={runStep?.status} />
                <div className="flex-1 min-w-0">
                  <span className="text-foreground/90 font-medium">{agentNameById(s.agentId)}</span>
                  <span className="text-muted-foreground"> — {s.description}</span>
                  {runStep?.summary && <div className="text-muted-foreground/80 italic mt-0.5">{runStep.summary}</div>}
                </div>
                {runStep?.costUsd ? <span className="tabular-nums text-muted-foreground shrink-0">${runStep.costUsd.toFixed(2)}</span> : null}
              </li>
            );
          })}
        </ol>
        {w.lastRun && (
          <div className="text-[10px] text-muted-foreground border-t border-border pt-2">
            Last run {new Date(w.lastRun.startedAt).toLocaleString()} · {runStatus ?? "—"} · ${w.lastRun.totalCostUsd.toFixed(2)}
          </div>
        )}
      </CardContent>
    </Card>
  );
}

function StepStatusIcon({ status }: { status?: string }) {
  if (status === "running") return <Loader2 className="h-3 w-3 text-status-info animate-spin mt-0.5 shrink-0" />;
  if (status === "completed") return <CheckCircle2 className="h-3 w-3 text-status-pass mt-0.5 shrink-0" />;
  if (status === "failed") return <X className="h-3 w-3 text-status-fail mt-0.5 shrink-0" />;
  return <CircleDot className="h-3 w-3 text-muted-foreground mt-0.5 shrink-0" />;
}

// ── Supervisor: prompt → coordinated execution plan → run workflow ─────────
function Supervisor() {
  const sel = useActiveArchitecture();
  const toast = useToast();
  const cloud = sel?.project.cloud ?? "azure";
  const [prompt, setPrompt] = useState("Create a PCI-compliant AKS + Databricks platform with multi-region DR and private networking.");
  const [plan, setPlan] = useState<ExecutionPlan | null>(null);
  const [workflow, setWorkflow] = useState<WorkflowResult | null>(null);
  const [busy, setBusy] = useState<null | "plan" | "run">(null);

  const decompose = async () => {
    if (!prompt.trim()) return;
    setBusy("plan"); setWorkflow(null);
    try { setPlan(await planWorkflow(prompt, cloud)); }
    catch { setPlan(localPlan(prompt, cloud)); toast.push({ kind: "info", title: "Offline plan", body: "Supervisor backend unavailable — showing the local decomposition." }); }
    finally { setBusy(null); }
  };
  const execute = async () => {
    setBusy("run");
    try { const w = await runWorkflow(prompt, cloud); setWorkflow(w); toast.push({ kind: w.status === "ready" ? "success" : "info", title: `Workflow ${w.status}`, body: `${w.steps.filter((s) => s.status === "completed").length}/${w.steps.length} agents completed · $${w.total_cost_usd.toFixed(2)}` }); }
    catch { toast.push({ kind: "error", title: "Run unavailable", body: "Needs the matrix_mado backend + Foundry (MADO_LLM_PROVIDER)." }); }
    finally { setBusy(null); }
  };

  return (
    <Card tone="brand">
      <CardContent className="p-4 flex flex-col gap-3">
        <div className="flex items-center gap-2 text-xs uppercase tracking-wider text-status-purple"><Sparkles className="h-3.5 w-3.5" /> MATRIX Supervisor · ask the agent org</div>
        <Textarea value={prompt} onChange={(e) => setPrompt(e.target.value)} placeholder="Describe what to build — the Supervisor decomposes it across the agent organization…" className="min-h-[64px] text-sm bg-background/60" />
        <div className="flex items-center justify-between">
          <span className="text-[11px] text-muted-foreground">Targets {CLOUD_META[cloud].label}{sel ? ` · ${sel.project.name}` : ""}</span>
          <div className="flex items-center gap-2">
            <Button variant="outline" size="sm" onClick={decompose} disabled={busy !== null}>{busy === "plan" ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <Send className="h-3.5 w-3.5" />} Decompose</Button>
            {plan && <Button size="sm" onClick={execute} disabled={busy !== null}>{busy === "run" ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <WorkflowIcon className="h-3.5 w-3.5" />} Run workflow</Button>}
          </div>
        </div>

        {plan && (
          <div className="flex flex-col gap-2 border-t border-border pt-3">
            <div className="text-[11px] text-muted-foreground">{plan.rationale.join(" ")}</div>
            <div className="flex flex-wrap gap-1.5">{Object.entries(plan.constraints).filter(([, v]) => v).map(([k]) => <Badge key={k} variant="purple" className="text-[10px]">{k.replace(/_/g, " ")}</Badge>)}</div>
            <div className="flex flex-col gap-1.5">
              {plan.tasks.map((t, i) => {
                const step = workflow?.steps.find((s) => s.task_type === t.task_type);
                return (
                  <div key={t.task_type} className="flex items-start gap-2.5 rounded-md border border-border bg-background/60 p-2.5">
                    <span className="text-[10px] text-muted-foreground tabular-nums mt-0.5 w-4 shrink-0">{i + 1}</span>
                    {step ? <StepStatus status={step.status} /> : <CircleDot className="h-3.5 w-3.5 text-muted-foreground mt-0.5 shrink-0" />}
                    <div className="min-w-0 flex-1">
                      <div className="text-sm font-medium">{t.agent.replace(/_/g, " ")}</div>
                      <div className="text-[11px] text-muted-foreground">{step?.summary ?? t.description}</div>
                    </div>
                    {step?.cost_usd ? <span className="text-[10px] text-muted-foreground tabular-nums shrink-0">${step.cost_usd.toFixed(2)}</span> : null}
                  </div>
                );
              })}
            </div>
            {workflow && <div className="text-[10px] text-muted-foreground font-mono leading-relaxed border-t border-border pt-2">{workflow.trace.map((l, i) => <div key={i}>› {l}</div>)}</div>}
          </div>
        )}
      </CardContent>
    </Card>
  );
}

// ── Create-agent modal ────────────────────────────────────────────
function CreateAgentModal({ onClose }: { onClose: () => void }) {
  const toast = useToast();
  const [name, setName] = useState("");
  const [role, setRole] = useState("");
  const [model, setModel] = useState("mado-llm-light");
  const [icon, setIcon] = useState("Bot");
  const [systemPrompt, setSystemPrompt] = useState("");

  const submit = () => {
    if (!name.trim() || !role.trim()) return;
    const a = createAgent({ name, role, model, icon, systemPrompt });
    toast.push({ kind: "success", title: "Agent created", body: `${a.name} is ready to drop into workflows.` });
    onClose();
  };

  return (
    <AnimatedModal open onClose={onClose}>
      <div className="bg-card border border-border rounded-xl shadow-2xl overflow-hidden flex flex-col max-h-[80vh]">
        <header className="px-5 py-3 border-b border-border flex items-center gap-2 shrink-0">
          <Sparkles className="h-4 w-4 text-status-purple" />
          <div>
            <div className="text-sm font-semibold">New agent</div>
            <div className="text-[11px] text-muted-foreground">Custom agents drop into the same workflow runner as the built-ins. The system prompt template runs on the chosen model alias.</div>
          </div>
          <button onClick={onClose} className="ml-auto p-1 rounded text-muted-foreground hover:bg-secondary hover:text-foreground"><X className="h-3.5 w-3.5" /></button>
        </header>
        <div className="p-5 flex flex-col gap-3 overflow-y-auto">
          <Labelled label="Name">
            <Input value={name} onChange={(e) => setName(e.target.value)} placeholder="Cost-policy reviewer" autoFocus className="text-sm" />
          </Labelled>
          <Labelled label="Role">
            <Input value={role} onChange={(e) => setRole(e.target.value)} placeholder="Reviews proposed changes against FinOps thresholds" className="text-sm" />
          </Labelled>
          <div className="grid sm:grid-cols-2 gap-3">
            <Labelled label="Model alias">
              <select value={model} onChange={(e) => setModel(e.target.value)} className="w-full h-9 rounded-md border border-border bg-background px-2.5 text-sm focus:outline-none focus:ring-2 focus:ring-status-purple/40">
                <option value="mado-llm-heavy">mado-llm-heavy (gpt-4.1 class)</option>
                <option value="mado-llm-light">mado-llm-light (gpt-4o-mini class)</option>
              </select>
            </Labelled>
            <Labelled label="Icon">
              <select value={icon} onChange={(e) => setIcon(e.target.value)} className="w-full h-9 rounded-md border border-border bg-background px-2.5 text-sm focus:outline-none focus:ring-2 focus:ring-status-purple/40">
                {Object.keys(ICON_MAP).map((k) => <option key={k} value={k}>{k}</option>)}
              </select>
            </Labelled>
          </div>
          <Labelled label="System prompt (optional)" help="What the agent should be / do. The runner will prepend this when the agent is invoked.">
            <Textarea value={systemPrompt} onChange={(e) => setSystemPrompt(e.target.value)} placeholder="You are a senior FinOps engineer..." rows={4} className="text-sm" />
          </Labelled>
        </div>
        <footer className="px-5 py-3 border-t border-border flex items-center justify-end gap-2 shrink-0">
          <Button size="sm" variant="ghost" onClick={onClose}>Cancel</Button>
          <Button size="sm" onClick={submit} disabled={!name.trim() || !role.trim()}>Create agent</Button>
        </footer>
      </div>
    </AnimatedModal>
  );
}

// ── Create-workflow modal ─────────────────────────────────────────
function CreateWorkflowModal({ agents, onClose }: { agents: AgentDefinition[]; onClose: () => void }) {
  const toast = useToast();
  const [name, setName] = useState("");
  const [description, setDescription] = useState("");
  const [steps, setSteps] = useState<{ agentId: string; description: string }[]>([
    { agentId: BUILTIN_AGENTS[0].id, description: "" },
  ]);

  const addStep = () => setSteps((cur) => [...cur, { agentId: agents[0]?.id ?? "", description: "" }]);
  const removeStep = (i: number) => setSteps((cur) => cur.filter((_, idx) => idx !== i));
  const updateStep = (i: number, patch: Partial<{ agentId: string; description: string }>) =>
    setSteps((cur) => cur.map((s, idx) => (idx === i ? { ...s, ...patch } : s)));

  const submit = () => {
    if (!name.trim() || steps.length === 0) return;
    const stepsWithDeps = steps.map((s, i, arr) => ({
      ...s,
      dependsOn: i === 0 ? [] : [`__step_${i - 1}`], // placeholder; final ids assigned in store
    }));
    // The store assigns step ids, so we re-link dependsOn after
    // creation in a follow-up update. For v1 the linear chain
    // matches the order the user added them.
    const w = createWorkflow({ name, description, steps: stepsWithDeps.map(({ dependsOn, ...rest }) => rest) });
    toast.push({ kind: "success", title: "Workflow created", body: `${w.name} · ${w.steps.length} step${w.steps.length === 1 ? "" : "s"}.` });
    onClose();
  };

  return (
    <AnimatedModal open onClose={onClose}>
      <div className="bg-card border border-border rounded-xl shadow-2xl overflow-hidden flex flex-col max-h-[85vh] w-[640px] max-w-[calc(100vw-2rem)]">
        <header className="px-5 py-3 border-b border-border flex items-center gap-2 shrink-0">
          <WorkflowIcon className="h-4 w-4 text-status-purple" />
          <div>
            <div className="text-sm font-semibold">New workflow</div>
            <div className="text-[11px] text-muted-foreground">Chain agents into a named, repeatable flow. Steps run top-to-bottom; each step waits for the previous one.</div>
          </div>
          <button onClick={onClose} className="ml-auto p-1 rounded text-muted-foreground hover:bg-secondary hover:text-foreground"><X className="h-3.5 w-3.5" /></button>
        </header>
        <div className="p-5 flex flex-col gap-4 overflow-y-auto">
          <div className="grid sm:grid-cols-[1fr_2fr] gap-3">
            <Labelled label="Name">
              <Input value={name} onChange={(e) => setName(e.target.value)} placeholder="Quarterly cost review" autoFocus className="text-sm" />
            </Labelled>
            <Labelled label="Description">
              <Input value={description} onChange={(e) => setDescription(e.target.value)} placeholder="FinOps → Validation → GitOps for the quarterly true-up." className="text-sm" />
            </Labelled>
          </div>

          <div>
            <div className="text-[10px] uppercase tracking-wider text-muted-foreground mb-2 flex items-center justify-between">
              <span>Steps · {steps.length}</span>
              <button onClick={addStep} className="text-[11px] text-status-purple hover:underline inline-flex items-center gap-1">
                <Plus className="h-3 w-3" /> Add step
              </button>
            </div>
            <div className="flex flex-col gap-2">
              {steps.map((s, i) => (
                <div key={i} className="flex flex-col gap-2">
                  <div className="flex items-start gap-2 rounded-md border border-border p-3">
                    <span className="text-[10px] text-muted-foreground tabular-nums mt-1 w-4 shrink-0">{i + 1}</span>
                    <div className="flex-1 min-w-0 grid sm:grid-cols-2 gap-2">
                      <select
                        value={s.agentId}
                        onChange={(e) => updateStep(i, { agentId: e.target.value })}
                        className="w-full h-9 rounded-md border border-border bg-background px-2.5 text-sm focus:outline-none focus:ring-2 focus:ring-status-purple/40"
                      >
                        {agents.map((a) => <option key={a.id} value={a.id}>{a.name}{a.source === "user" ? " (custom)" : ""}</option>)}
                      </select>
                      <Input
                        value={s.description}
                        onChange={(e) => updateStep(i, { description: e.target.value })}
                        placeholder="What this step does"
                        className="text-sm"
                      />
                    </div>
                    {steps.length > 1 && (
                      <button onClick={() => removeStep(i)} title="Remove step" className="p-1 rounded text-muted-foreground hover:bg-secondary hover:text-status-fail">
                        <Trash2 className="h-3.5 w-3.5" />
                      </button>
                    )}
                  </div>
                  {i < steps.length - 1 && (
                    <div className="flex justify-center">
                      <ArrowDown className="h-3 w-3 text-muted-foreground" />
                    </div>
                  )}
                </div>
              ))}
            </div>
          </div>
        </div>
        <footer className="px-5 py-3 border-t border-border flex items-center justify-end gap-2 shrink-0">
          <Button size="sm" variant="ghost" onClick={onClose}>Cancel</Button>
          <Button size="sm" onClick={submit} disabled={!name.trim() || steps.some((s) => !s.agentId)}>
            Create workflow
          </Button>
        </footer>
      </div>
    </AnimatedModal>
  );
}

// ── Small layout helpers ──────────────────────────────────────────
function Labelled({ label, help, children }: { label: string; help?: string; children: React.ReactNode }) {
  return (
    <div className="flex flex-col gap-1">
      <label className="text-[10px] uppercase tracking-wider text-muted-foreground">{label}</label>
      {children}
      {help && <p className="text-[10px] text-muted-foreground">{help}</p>}
    </div>
  );
}

function StepStatus({ status }: { status: string }) {
  if (status === "completed") return <CheckCircle2 className="h-3.5 w-3.5 text-status-pass mt-0.5 shrink-0" />;
  if (status === "failed") return <span className="h-3.5 w-3.5 rounded-full bg-status-fail/20 text-status-fail mt-0.5 shrink-0 flex items-center justify-center text-[9px]">!</span>;
  return <CircleDot className="h-3.5 w-3.5 text-muted-foreground mt-0.5 shrink-0" />;
}

function Stat({ label, value, sub, tone }: { label: string; value: string; sub?: string; tone?: "pass" | "warning" }) {
  return (
    <Card><CardContent className="p-4">
      <div className="text-[10px] uppercase tracking-wider text-muted-foreground">{label}</div>
      <div className={`text-2xl font-semibold tabular-nums mt-1 ${tone === "warning" ? "text-status-warning" : tone === "pass" ? "text-status-pass" : ""}`}>{value}</div>
      {sub && <div className="text-[11px] text-muted-foreground mt-0.5">{sub}</div>}
    </CardContent></Card>
  );
}

function StatusBadge({ status }: { status: AgentStatus }) {
  if (status === "running") return <span className="inline-flex items-center gap-1 text-[10px] text-status-info"><Loader2 className="h-3 w-3 animate-spin" /> running</span>;
  if (status === "needs-approval") return <span className="inline-flex items-center gap-1 text-[10px] text-status-warning"><Clock className="h-3 w-3" /> approval</span>;
  return <span className="inline-flex items-center gap-1 text-[10px] text-muted-foreground"><CircleDot className="h-3 w-3 text-status-pass" /> idle</span>;
}

function FeedDot({ kind }: { kind: string }) {
  const c = kind === "decision" ? "text-status-warning" : kind === "tool" ? "text-status-info" : kind === "thinking" ? "text-status-purple" : "text-status-pass";
  const Icon = kind === "output" ? CheckCircle2 : kind === "thinking" ? Bot : ChevronRight;
  return <Icon className={`h-3.5 w-3.5 mt-0.5 shrink-0 ${c}`} />;
}
