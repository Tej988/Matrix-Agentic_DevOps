// Change-management store — IT-for-IT use case 3 (Change Management
// Agent). A change ticket captures an intended modification to live
// infrastructure: an upgrade, a migration, a config change, a planned
// outage. The Change Planner agent emits an impact analysis +
// dependency graph + risk score; the Change Executor runs it during
// the approved window and ledgers each step.
//
// Per-project; listener-pattern + localStorage.
// State machine:
//   draft → impact_analysis → awaiting_approval → approved →
//   executing → done | failed
import { useEffect, useState } from "react";

export type ChangeStatus =
  | "draft" | "impact_analysis" | "awaiting_approval"
  | "approved" | "executing" | "done" | "failed";

export type ChangeRisk = "low" | "medium" | "high" | "critical";

export interface ChangeTicket {
  id: string;
  projectId: string;
  title: string;
  description: string;
  /** What's changing — e.g. "EKS cluster", "Postgres major version". */
  target: string;
  /** Optional before / after state for the readable diff. */
  fromState?: string;
  toState?: string;
  status: ChangeStatus;
  /** Agent-emitted impact analysis (populated after impact_analysis). */
  impact?: ImpactAnalysis;
  /** Approval window — a future ISO string. Execution refuses to start
   *  before this window. */
  approvedWindow?: { start: string; end: string };
  /** External ticket id (ServiceNow / Jira) when integrated. */
  externalTicketId?: string;
  history: ChangeEvent[];
  createdAt: string;
  updatedAt: string;
}

export interface ImpactAnalysis {
  /** Services / resources this change touches directly. */
  directlyImpacted: string[];
  /** Services that indirectly depend on the above (e.g. consumers of a
   *  database, downstream pipelines of an upgraded cluster). */
  downstreamImpacted: string[];
  risk: ChangeRisk;
  /** Justification line for the risk score. */
  riskRationale: string;
  /** Ordered execution plan steps. */
  steps: { order: number; description: string; durationMinutes: number; rollback: string }[];
  /** SLOs at risk during the window. */
  sloImpact: { service: string; description: string }[];
}

export interface ChangeEvent {
  ts: string;
  actor: string;
  type: "created" | "analysis" | "status" | "approval" | "execute" | "comment";
  detail: string;
}

const LKEY = "matrix.changes.v1";

type Listener = () => void;
const listeners = new Set<Listener>();
const emit = () => listeners.forEach((l) => l());

function rid(): string {
  return "chg_" + Math.random().toString(36).slice(2, 8) + Date.now().toString(36).slice(-3);
}

function read(): ChangeTicket[] {
  if (typeof localStorage === "undefined") return [];
  try {
    const raw = localStorage.getItem(LKEY);
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed) ? (parsed as ChangeTicket[]) : [];
  } catch { return []; }
}
function write(items: ChangeTicket[]): void {
  try { localStorage.setItem(LKEY, JSON.stringify(items)); }
  catch (err) { console.error("Failed to persist changes:", err); return; }
  emit();
}

export interface CreateChangeInput {
  projectId: string;
  title: string;
  description: string;
  target: string;
  fromState?: string;
  toState?: string;
}

export function createChange(input: CreateChangeInput): ChangeTicket {
  const now = new Date().toISOString();
  const c: ChangeTicket = {
    id: rid(),
    projectId: input.projectId,
    title: input.title.trim() || "Untitled change",
    description: input.description,
    target: input.target,
    fromState: input.fromState,
    toState: input.toState,
    status: "draft",
    history: [{ ts: now, actor: "you", type: "created", detail: `Filed change against ${input.target}` }],
    createdAt: now,
    updatedAt: now,
  };
  write([c, ...read()]);
  return c;
}

export function updateChange(id: string, patch: Partial<ChangeTicket>, actor = "you"): ChangeTicket | undefined {
  const cur = read();
  const idx = cur.findIndex((c) => c.id === id);
  if (idx < 0) return undefined;
  const prev = cur[idx];
  cur[idx] = { ...prev, ...patch, updatedAt: new Date().toISOString() };
  if (patch.status && patch.status !== prev.status) {
    cur[idx].history = [
      ...cur[idx].history,
      { ts: new Date().toISOString(), actor, type: "status", detail: `${prev.status} → ${patch.status}` },
    ];
  }
  write(cur);
  return cur[idx];
}

export function attachImpact(id: string, impact: ImpactAnalysis): void {
  const cur = read();
  const idx = cur.findIndex((c) => c.id === id);
  if (idx < 0) return;
  cur[idx] = {
    ...cur[idx],
    impact,
    status: "awaiting_approval",
    updatedAt: new Date().toISOString(),
    history: [
      ...cur[idx].history,
      { ts: new Date().toISOString(), actor: "change-planner", type: "analysis", detail: `Risk ${impact.risk} — ${impact.directlyImpacted.length} direct + ${impact.downstreamImpacted.length} downstream` },
    ],
  };
  write(cur);
}

export function approveChange(id: string, window: { start: string; end: string }, actor = "you"): void {
  const cur = read();
  const idx = cur.findIndex((c) => c.id === id);
  if (idx < 0) return;
  cur[idx] = {
    ...cur[idx],
    approvedWindow: window,
    status: "approved",
    updatedAt: new Date().toISOString(),
    history: [
      ...cur[idx].history,
      { ts: new Date().toISOString(), actor, type: "approval", detail: `Window ${new Date(window.start).toLocaleString()} → ${new Date(window.end).toLocaleString()}` },
    ],
  };
  write(cur);
}

export function removeChange(id: string): void {
  write(read().filter((c) => c.id !== id));
}

export function listChanges(projectId: string): ChangeTicket[] {
  return read()
    .filter((c) => c.projectId === projectId)
    .sort((a, b) => b.createdAt.localeCompare(a.createdAt));
}

export function useChanges(projectId: string | undefined): ChangeTicket[] {
  const [v, setV] = useState<ChangeTicket[]>(() => projectId ? listChanges(projectId) : []);
  useEffect(() => {
    if (!projectId) { setV([]); return; }
    const l = () => setV(listChanges(projectId));
    l();
    listeners.add(l);
    return () => { listeners.delete(l); };
  }, [projectId]);
  return v;
}

// ── Visual metadata ───────────────────────────────────────────────
export const CHANGE_STATUS_META: Record<ChangeStatus, { label: string; tone: string; bg: string }> = {
  draft:             { label: "Draft",             tone: "text-muted-foreground", bg: "bg-secondary border-border" },
  impact_analysis:   { label: "Impact analysis",   tone: "text-status-info",      bg: "bg-status-info/10 border-status-info/40" },
  awaiting_approval: { label: "Awaiting approval", tone: "text-status-warning",   bg: "bg-status-warning/10 border-status-warning/40" },
  approved:          { label: "Approved",          tone: "text-status-purple",    bg: "bg-status-purple/10 border-status-purple/40" },
  executing:         { label: "Executing",         tone: "text-status-info",      bg: "bg-status-info/10 border-status-info/40" },
  done:              { label: "Done",              tone: "text-status-pass",      bg: "bg-status-pass/10 border-status-pass/40" },
  failed:            { label: "Failed",            tone: "text-status-fail",      bg: "bg-status-fail/10 border-status-fail/40" },
};

export const CHANGE_RISK_META: Record<ChangeRisk, { label: string; tone: string }> = {
  low:      { label: "Low",      tone: "text-status-pass" },
  medium:   { label: "Medium",   tone: "text-status-warning" },
  high:     { label: "High",     tone: "text-status-fail" },
  critical: { label: "Critical", tone: "text-status-fail" },
};

// ── Frontend-only impact analyzer ─────────────────────────────────
//
// Mirrors what a Change Planner agent would emit. Uses simple
// keyword + target heuristics; replace with real graph queries
// against the catalog + architecture when the backend ships.
export function analyseImpact(c: Pick<ChangeTicket, "target" | "description" | "fromState" | "toState">): ImpactAnalysis {
  const target = c.target.toLowerCase();
  const desc = (c.description + " " + (c.toState ?? "")).toLowerCase();

  const directlyImpacted: string[] = [c.target];
  const downstreamImpacted: string[] = [];
  let risk: ChangeRisk = "low";
  let riskRationale = "Routine change with no high-risk signal in the description.";

  // Cluster / control-plane upgrades — high risk by default.
  if (/eks|aks|gke|kubernetes/.test(target) || /kubernetes|cluster.*upgrad/.test(desc)) {
    downstreamImpacted.push("every workload running on the cluster", "ingress controllers", "Prometheus + Grafana stack");
    risk = "high";
    riskRationale = "Control-plane upgrade — every workload's API client must be compatible with the new minor version.";
  } else if (/database|rds|postgres|sql|mysql|cosmos/.test(target)) {
    downstreamImpacted.push("every application reading the database", "downstream analytics pipelines");
    risk = "high";
    riskRationale = "Database changes are reversal-expensive — confirm the rollback restores the prior state cleanly.";
  } else if (/iam|role|policy|secret/.test(target)) {
    downstreamImpacted.push("services using the affected identity", "audit log consumers");
    risk = "medium";
    riskRationale = "Identity changes can produce silent 403s downstream — verify with a canary.";
  } else if (/network|vpc|subnet|firewall|nsg|sg-/.test(target)) {
    downstreamImpacted.push("cross-VPC traffic", "private endpoints");
    risk = "medium";
    riskRationale = "Network surface change — confirm flow-logs after the cut-over.";
  }

  // Production scope bumps risk a notch.
  if (/prod|production/.test(target + " " + desc)) {
    if (risk === "high") risk = "critical";
    else if (risk === "medium") risk = "high";
    else risk = "medium";
    riskRationale += " Production scope.";
  }

  // Synthesise a reasonable 4-step plan.
  const steps: ImpactAnalysis["steps"] = [
    { order: 1, description: `Snapshot / backup current state of ${c.target}`, durationMinutes: 10, rollback: "Snapshot is the rollback point." },
    { order: 2, description: `Apply change: ${c.toState ?? c.description.slice(0, 80)}`, durationMinutes: 30, rollback: "Re-apply prior config from snapshot." },
    { order: 3, description: "Run health checks + canary traffic", durationMinutes: 15, rollback: "On failure, restore from snapshot in step 1." },
    { order: 4, description: "Promote to full traffic + update CMDB", durationMinutes: 5, rollback: "Drain traffic + restore." },
  ];

  const sloImpact: ImpactAnalysis["sloImpact"] = downstreamImpacted.slice(0, 2).map((s) => ({
    service: s, description: "May see brief latency or errors during the change window.",
  }));

  return { directlyImpacted, downstreamImpacted, risk, riskRationale, steps, sloImpact };
}
