// User-defined workflows store. A workflow is a named sequence of
// agent calls with optional dependencies between steps — the same
// shape as backend/matrix_mado/modules/orchestration/supervisor.py's
// ExecutionPlan, but authored from the UI instead of hard-coded.
//
// v1 is frontend-only:
//   • workflows are stored in localStorage (one map; no project scope
//     because workflows are organization-level capabilities).
//   • running a workflow is mocked — each step transitions
//     queued → running → completed over a small simulated delay,
//     surfacing a fake summary + cost. When the backend matures to
//     accept an authored plan, swap the executor with a real
//     orchestration.run() call against the user's plan.
//
// The mock executor lives alongside the store so consumers can fire
// runs without depending on the Control Tower component.
import { useEffect, useState } from "react";

export type WorkflowStepStatus = "queued" | "running" | "completed" | "failed";

export interface WorkflowStep {
  id: string;
  agentId: string;
  /** Free-form description shown in the run trace. */
  description: string;
  /** Other step ids this one waits for. Empty → fan-out from start. */
  dependsOn: string[];
}

export interface Workflow {
  id: string;
  name: string;
  description: string;
  steps: WorkflowStep[];
  /** Last-run summary, if any. Cleared when steps are edited. */
  lastRun?: WorkflowRun;
  createdAt: string;
  updatedAt: string;
}

export interface WorkflowRun {
  id: string;
  startedAt: string;
  finishedAt: string | null;
  status: "running" | "completed" | "failed";
  steps: WorkflowRunStep[];
  totalCostUsd: number;
}

export interface WorkflowRunStep {
  stepId: string;
  agentId: string;
  status: WorkflowStepStatus;
  startedAt: string | null;
  finishedAt: string | null;
  summary: string;
  costUsd: number;
}

const LKEY = "matrix.workflows.v1";

type Listener = () => void;
const listeners = new Set<Listener>();
const emit = () => listeners.forEach((l) => l());

function rid(prefix = "wf"): string {
  return `${prefix}_${Math.random().toString(36).slice(2, 9)}`;
}

function read(): Workflow[] {
  if (typeof localStorage === "undefined") return [];
  try {
    const raw = localStorage.getItem(LKEY);
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed) ? (parsed as Workflow[]) : [];
  } catch { return []; }
}

function write(items: Workflow[]): void {
  try { localStorage.setItem(LKEY, JSON.stringify(items)); }
  catch (err) { console.error("Failed to persist workflows:", err); return; }
  emit();
}

// ── Public API ─────────────────────────────────────────────────────
export interface NewWorkflowInput {
  name: string;
  description: string;
  steps: { agentId: string; description: string; dependsOn?: string[] }[];
}

export function createWorkflow(input: NewWorkflowInput): Workflow {
  const now = new Date().toISOString();
  const stepsWithIds: WorkflowStep[] = input.steps.map((s) => ({
    id: rid("step"),
    agentId: s.agentId,
    description: s.description.trim() || "Step",
    dependsOn: s.dependsOn ?? [],
  }));
  const w: Workflow = {
    id: rid("wf"),
    name: input.name.trim() || "Untitled workflow",
    description: input.description.trim(),
    steps: stepsWithIds,
    createdAt: now,
    updatedAt: now,
  };
  write([w, ...read()]);
  return w;
}

export function updateWorkflow(id: string, patch: Partial<Omit<Workflow, "id" | "createdAt">>): Workflow | undefined {
  const cur = read();
  const idx = cur.findIndex((w) => w.id === id);
  if (idx < 0) return undefined;
  const updated: Workflow = {
    ...cur[idx],
    ...patch,
    updatedAt: new Date().toISOString(),
    // Editing steps invalidates the last-run snapshot — keeping it
    // would let stale agentIds linger in the trace.
    lastRun: patch.steps ? undefined : cur[idx].lastRun,
  };
  cur[idx] = updated;
  write(cur);
  return updated;
}

export function removeWorkflow(id: string): void {
  write(read().filter((w) => w.id !== id));
}

export function listWorkflows(): Workflow[] {
  return read().sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));
}

export function getWorkflow(id: string): Workflow | undefined {
  return read().find((w) => w.id === id);
}

/** Idempotent seeder for built-in workflows. The IT Management module
 *  calls this on mount to ensure the 4 reference flows exist. Identifies
 *  pre-seeded workflows by a stable `seedId` we stash on createdAt so
 *  re-running the seed never duplicates them. */
export function seedWorkflows(seeds: { seedId: string; name: string; description: string; steps: NewWorkflowInput["steps"] }[]): void {
  const cur = read();
  const existing = new Set(cur.map((w) => w.id));
  let touched = false;
  const next = [...cur];
  for (const s of seeds) {
    const wfId = `seed_${s.seedId}`;
    if (existing.has(wfId)) continue;
    const now = new Date().toISOString();
    const w: Workflow = {
      id: wfId,
      name: s.name,
      description: s.description,
      steps: s.steps.map((step) => ({
        id: `step_${s.seedId}_${Math.random().toString(36).slice(2, 7)}`,
        agentId: step.agentId,
        description: step.description.trim(),
        dependsOn: step.dependsOn ?? [],
      })),
      createdAt: now,
      updatedAt: now,
    };
    next.push(w);
    touched = true;
  }
  if (touched) write(next);
}

export function useWorkflows(): Workflow[] {
  const [v, setV] = useState<Workflow[]>(listWorkflows);
  useEffect(() => {
    const l = () => setV(listWorkflows());
    listeners.add(l);
    return () => { listeners.delete(l); };
  }, []);
  return v;
}

// ── Mock executor ──────────────────────────────────────────────────
//
// Walks steps in dependency-respecting order, transitioning each step
// queued → running → completed with a small delay. Each completion
// generates a fake summary + cost so the trace looks alive. The store
// emits on each transition so subscribed UIs animate smoothly.
//
// When the backend matures, swap this with a single call to
// /api/orchestration/run authored from the workflow's plan.

const STEP_DELAY_MS = 700;
const STEP_JITTER_MS = 600;

export async function runWorkflowMock(workflowId: string, agentNameById: (id: string) => string): Promise<WorkflowRun | undefined> {
  const cur = read();
  const idx = cur.findIndex((w) => w.id === workflowId);
  if (idx < 0) return undefined;
  const w = cur[idx];
  if (w.steps.length === 0) return undefined;

  const runId = rid("run");
  const startedAt = new Date().toISOString();
  const baseRun: WorkflowRun = {
    id: runId,
    startedAt,
    finishedAt: null,
    status: "running",
    totalCostUsd: 0,
    steps: w.steps.map((s) => ({
      stepId: s.id,
      agentId: s.agentId,
      status: "queued",
      startedAt: null,
      finishedAt: null,
      summary: "",
      costUsd: 0,
    })),
  };
  // Commit the initial state so the UI shows the run as in-flight.
  writeWithRun(w.id, baseRun);

  // Topologically sort the steps so dependencies fire first. Steps
  // with circular dependencies fall through in insertion order to
  // avoid infinite loops.
  const order = topoSort(w.steps);
  const completed = new Set<string>();
  let totalCost = 0;

  for (const stepId of order) {
    const step = w.steps.find((x) => x.id === stepId)!;
    // Mark running.
    mutateRun(w.id, (r) => ({
      ...r,
      steps: r.steps.map((s) => s.stepId === stepId ? { ...s, status: "running", startedAt: new Date().toISOString() } : s),
    }));
    await sleep(STEP_DELAY_MS + Math.random() * STEP_JITTER_MS);

    // Mark completed with a fake summary keyed off the agent name.
    const cost = +(0.05 + Math.random() * 0.25).toFixed(2);
    totalCost += cost;
    const summary = `${agentNameById(step.agentId)} → ${step.description}`;
    mutateRun(w.id, (r) => ({
      ...r,
      totalCostUsd: +(r.totalCostUsd + cost).toFixed(2),
      steps: r.steps.map((s) => s.stepId === stepId ? {
        ...s,
        status: "completed",
        finishedAt: new Date().toISOString(),
        summary,
        costUsd: cost,
      } : s),
    }));
    completed.add(stepId);
  }

  mutateRun(w.id, (r) => ({
    ...r,
    finishedAt: new Date().toISOString(),
    status: "completed",
    totalCostUsd: +totalCost.toFixed(2),
  }));

  const refreshed = read().find((x) => x.id === w.id);
  return refreshed?.lastRun;
}

function writeWithRun(workflowId: string, run: WorkflowRun): void {
  const cur = read();
  const idx = cur.findIndex((w) => w.id === workflowId);
  if (idx < 0) return;
  cur[idx] = { ...cur[idx], lastRun: run };
  write(cur);
}

function mutateRun(workflowId: string, fn: (r: WorkflowRun) => WorkflowRun): void {
  const cur = read();
  const idx = cur.findIndex((w) => w.id === workflowId);
  if (idx < 0 || !cur[idx].lastRun) return;
  cur[idx] = { ...cur[idx], lastRun: fn(cur[idx].lastRun!) };
  write(cur);
}

function topoSort(steps: WorkflowStep[]): string[] {
  const byId = new Map(steps.map((s) => [s.id, s]));
  const out: string[] = [];
  const seen = new Set<string>();
  const visit = (id: string, stack: Set<string>) => {
    if (seen.has(id)) return;
    if (stack.has(id)) return; // cycle — bail
    stack.add(id);
    const step = byId.get(id);
    if (step) for (const d of step.dependsOn) visit(d, stack);
    seen.add(id);
    out.push(id);
  };
  for (const s of steps) visit(s.id, new Set());
  return out;
}

function sleep(ms: number): Promise<void> {
  return new Promise((res) => setTimeout(res, ms));
}
