// Agent registry — the catalog of agents available to the Control
// Tower and the Workflow Builder. Two layers, merged at read time:
//
//   • built-in agents — defined in code (BUILTIN_AGENTS). Shipped with
//     the product; cannot be deleted; can be cloned to create a
//     user-defined variant.
//   • user-defined agents — created via "+ New agent" in the Control
//     Tower. Persisted in localStorage; freely editable / deletable.
//
// Each AgentDefinition is a thin metadata shape — what the agent is,
// what it consumes / produces, which underlying model alias drives
// it. The actual function lives elsewhere (modules/agents/agents/*.py
// for the built-ins; future user-defined agents will be powered by a
// configurable prompt template + tool list). For v1 this store is
// frontend-only — running a user-defined agent goes through the same
// mock workflow runner the Workflow Builder uses.
import { useEffect, useState } from "react";

export type AgentStatus = "running" | "idle" | "needs-approval";

export interface AgentDefinition {
  id: string;
  name: string;
  /** One-line description shown in the Control Tower catalog. */
  role: string;
  /** Model alias the agent uses (mado-llm-heavy / mado-llm-light /
   *  free-form for user-defined). Aliases resolve to vendor models
   *  via settings on the backend. */
  model: string;
  /** Icon name from lucide-react. Falls back to "Bot" when unknown. */
  icon: string;
  /** Source — built-in agents come with the product, user-defined
   *  agents were created via the UI. */
  source: "builtin" | "user";
  /** Optional system prompt template. For user-defined agents this
   *  is what powers the agent on the backend (once the runner ships);
   *  built-in agents ignore it and use their hard-coded prompts. */
  systemPrompt?: string;
  /** Optional tool list - free-form strings the agent can invoke. */
  tools?: string[];
  /** Stats — populated lazily on the UI side. */
  runs?: number;
  costUsd?: number;
  status?: AgentStatus;
  createdAt: string;
  updatedAt: string;
}

const LKEY = "matrix.agents.userDefined.v1";

type Listener = () => void;
const listeners = new Set<Listener>();
const emit = () => listeners.forEach((l) => l());

function rid(): string {
  return "agent_" + Math.random().toString(36).slice(2, 9);
}

function readUser(): AgentDefinition[] {
  if (typeof localStorage === "undefined") return [];
  try {
    const raw = localStorage.getItem(LKEY);
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed) ? (parsed as AgentDefinition[]) : [];
  } catch { return []; }
}

function writeUser(items: AgentDefinition[]): void {
  try { localStorage.setItem(LKEY, JSON.stringify(items)); }
  catch (err) { console.error("Failed to persist user agents:", err); return; }
  emit();
}

// ── Built-in catalog (replaces the inline AGENTS array in the
// Control Tower so the workflow builder + control tower share a
// single source of truth). ───────────────────────────────────────
export const BUILTIN_AGENTS: AgentDefinition[] = [
  { id: "architect", name: "Architect", role: "Generates & extends architecture from the plan", model: "mado-llm-heavy", icon: "Network", source: "builtin", status: "idle", runs: 42, costUsd: 3.12, createdAt: "2026-01-01T00:00:00Z", updatedAt: "2026-01-01T00:00:00Z" },
  { id: "validation", name: "Validation / Policy", role: "CAF + Well-Architected + PCI checks; Apply-Fix", model: "mado-llm-heavy", icon: "ShieldCheck", source: "builtin", status: "running", runs: 118, costUsd: 1.84, createdAt: "2026-01-01T00:00:00Z", updatedAt: "2026-01-01T00:00:00Z" },
  { id: "finops", name: "FinOps", role: "Right-sizing, spot/RI selection, idle cleanup", model: "mado-llm-light", icon: "PiggyBank", source: "builtin", status: "idle", runs: 27, costUsd: 0.91, createdAt: "2026-01-01T00:00:00Z", updatedAt: "2026-01-01T00:00:00Z" },
  { id: "iac", name: "IaC", role: "Keeps Terraform/ARM/CFN modular & in sync", model: "mado-llm-heavy", icon: "FileCode", source: "builtin", status: "idle", runs: 64, costUsd: 2.40, createdAt: "2026-01-01T00:00:00Z", updatedAt: "2026-01-01T00:00:00Z" },
  { id: "gitops", name: "GitOps / Deploy", role: "PR → plan → gated promotion", model: "mado-llm-light", icon: "GitBranch", source: "builtin", status: "needs-approval", runs: 19, costUsd: 0.55, createdAt: "2026-01-01T00:00:00Z", updatedAt: "2026-01-01T00:00:00Z" },
  { id: "security", name: "Security", role: "Exposure + IAM + secrets; remediation PRs", model: "mado-llm-heavy", icon: "ShieldAlert", source: "builtin", status: "idle", runs: 53, costUsd: 1.27, createdAt: "2026-01-01T00:00:00Z", updatedAt: "2026-01-01T00:00:00Z" },
  { id: "sre-triage", name: "SRE Triage", role: "Classifies severity + impacted components + blast radius", model: "mado-llm-heavy", icon: "AlertTriangle", source: "builtin", status: "idle", runs: 38, costUsd: 0.72, createdAt: "2026-01-01T00:00:00Z", updatedAt: "2026-01-01T00:00:00Z" },
  { id: "sre-rca", name: "SRE Root Cause", role: "Ranks root-cause hypotheses with evidence", model: "mado-llm-heavy", icon: "Brain", source: "builtin", status: "idle", runs: 38, costUsd: 0.95, createdAt: "2026-01-01T00:00:00Z", updatedAt: "2026-01-01T00:00:00Z" },
  { id: "sre-mitigate", name: "SRE Mitigate", role: "Produces runbooks + immediate action steps", model: "mado-llm-heavy", icon: "Stethoscope", source: "builtin", status: "idle", runs: 38, costUsd: 0.81, createdAt: "2026-01-01T00:00:00Z", updatedAt: "2026-01-01T00:00:00Z" },

  // ── IT-for-IT agents — registered for the IT Management module ──
  // Each one is a specialist that participates in the agentic flows
  // an enterprise IT operator runs (incident, request, change,
  // security remediation). They compose with the SRE trio above so
  // the same RCA logic shows up wherever it's needed.
  { id: "incident-resolver", name: "Incident Resolver", role: "Reads tickets, runs RCA, posts updates — closes incidents end-to-end.", model: "mado-llm-heavy", icon: "Ticket", source: "builtin", status: "idle", runs: 0, costUsd: 0, createdAt: "2026-01-01T00:00:00Z", updatedAt: "2026-01-01T00:00:00Z" },
  { id: "infra-request", name: "Infrastructure Request", role: "Validates service requests, generates Terraform, drives the deploy + CMDB update.", model: "mado-llm-heavy", icon: "Boxes", source: "builtin", status: "idle", runs: 0, costUsd: 0, createdAt: "2026-01-01T00:00:00Z", updatedAt: "2026-01-01T00:00:00Z" },
  { id: "change-planner", name: "Change Planner", role: "Impact + dependency + risk analysis on change tickets; emits an execution plan.", model: "mado-llm-heavy", icon: "Workflow", source: "builtin", status: "idle", runs: 0, costUsd: 0, createdAt: "2026-01-01T00:00:00Z", updatedAt: "2026-01-01T00:00:00Z" },
  { id: "change-executor", name: "Change Executor", role: "Runs approved changes during the window; rolls back on failure.", model: "mado-llm-light", icon: "Play", source: "builtin", status: "idle", runs: 0, costUsd: 0, createdAt: "2026-01-01T00:00:00Z", updatedAt: "2026-01-01T00:00:00Z" },
  { id: "security-remediator", name: "Security Remediator", role: "Auto-fixes Security Hub findings (public S3, open SG, missing CMK, ...).", model: "mado-llm-heavy", icon: "ShieldAlert", source: "builtin", status: "idle", runs: 0, costUsd: 0, createdAt: "2026-01-01T00:00:00Z", updatedAt: "2026-01-01T00:00:00Z" },
  { id: "ansible", name: "Ansible Agent", role: "Wraps ansible-playbook for OS-level changes — patching, config drift, restarts.", model: "mado-llm-light", icon: "Wrench", source: "builtin", status: "idle", runs: 0, costUsd: 0, createdAt: "2026-01-01T00:00:00Z", updatedAt: "2026-01-01T00:00:00Z" },
];

// ── Public API ─────────────────────────────────────────────────────
export function listAgents(): AgentDefinition[] {
  return [...BUILTIN_AGENTS, ...readUser()];
}

export function getAgent(id: string): AgentDefinition | undefined {
  return listAgents().find((a) => a.id === id);
}

export interface NewAgentInput {
  name: string;
  role: string;
  model: string;
  icon?: string;
  systemPrompt?: string;
  tools?: string[];
}

export function createAgent(input: NewAgentInput): AgentDefinition {
  const now = new Date().toISOString();
  const a: AgentDefinition = {
    id: rid(),
    name: input.name.trim() || "Untitled agent",
    role: input.role.trim() || "Custom agent",
    model: input.model.trim() || "mado-llm-light",
    icon: input.icon || "Bot",
    source: "user",
    systemPrompt: input.systemPrompt,
    tools: input.tools,
    status: "idle",
    runs: 0,
    costUsd: 0,
    createdAt: now,
    updatedAt: now,
  };
  writeUser([a, ...readUser()]);
  return a;
}

export function updateAgent(id: string, patch: Partial<NewAgentInput>): AgentDefinition | undefined {
  const cur = readUser();
  const idx = cur.findIndex((a) => a.id === id);
  if (idx < 0) return undefined;
  const updated: AgentDefinition = {
    ...cur[idx],
    ...patch,
    updatedAt: new Date().toISOString(),
  };
  cur[idx] = updated;
  writeUser(cur);
  return updated;
}

export function removeAgent(id: string): boolean {
  // Built-in agents are immutable; refuse to delete.
  if (BUILTIN_AGENTS.some((a) => a.id === id)) return false;
  writeUser(readUser().filter((a) => a.id !== id));
  return true;
}

export function useAgents(): AgentDefinition[] {
  const [v, setV] = useState<AgentDefinition[]>(listAgents);
  useEffect(() => {
    const l = () => setV(listAgents());
    listeners.add(l);
    return () => { listeners.delete(l); };
  }, []);
  return v;
}
