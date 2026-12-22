// MATRIX Supervisor (agentic orchestration) — matrix_mado /api/orchestration.
// The Supervisor decomposes a prompt into a coordinated, explainable plan of
// task contracts delegated to worker agents. /plan is deterministic (always
// works); /run executes the real Foundry-backed agents.
import type { Cloud } from "../../components/arch-editor/types";

export interface TaskContract {
  task_type: string;
  agent: string;
  description: string;
  depends_on: string[];
  constraints: Record<string, boolean>;
}
export interface ExecutionPlan {
  objective: string;
  cloud: string;
  constraints: Record<string, boolean>;
  tasks: TaskContract[];
  rationale: string[];
}
export interface WorkflowStep {
  agent: string;
  task_type: string;
  status: "completed" | "failed" | "skipped";
  summary: string;
  cost_usd: number;
}
export interface WorkflowResult {
  objective: string;
  cloud: string;
  steps: WorkflowStep[];
  trace: string[];
  total_cost_usd: number;
  status: "ready" | "partial" | "failed";
}

async function post<T>(path: string, body: unknown): Promise<T> {
  const res = await fetch(path, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) });
  if (!res.ok) throw new Error(`${path} → ${res.status}`);
  return res.json() as Promise<T>;
}

export const planWorkflow = (prompt: string, cloud: Cloud) => post<ExecutionPlan>("/api/orchestration/plan", { prompt, cloud, run: false });
export const runWorkflow = (prompt: string, cloud: Cloud) => post<WorkflowResult>("/api/orchestration/run", { prompt, cloud, run: true });

/** Deterministic local fallback mirroring the backend Supervisor decomposition,
 *  so the UI shows a plan even when matrix_mado is offline. */
export function localPlan(prompt: string, cloud: Cloud): ExecutionPlan {
  const s = prompt.toLowerCase();
  const has = (...kw: string[]) => kw.some((k) => s.includes(k));
  const constraints = {
    pci: has("pci", "payment", "bank", "card"),
    private_networking: has("private", "no public", "internal only"),
    multi_region_dr: has("dr", "disaster", "multi-region", "ha", "resilient"),
    kubernetes: has("k8s", "kubernetes", "aks", "eks", "gke", "container"),
    databricks: has("databricks", "lakehouse", "unity catalog"),
    data_factory: has("adf", "data factory"),
  };
  const mk = (task_type: string, agent: string, description: string, depends_on: string[] = []): TaskContract => ({ task_type, agent, description, depends_on, constraints });
  return {
    objective: prompt.trim(), cloud, constraints,
    tasks: [
      mk("requirement_extraction", "requirement_agent", "Extract a structured engineering spec from the brief."),
      mk("architecture_generation", "architecture_agent", "Design the cloud topology, networking, and HA/DR posture.", ["requirement_extraction"]),
      mk("governance_validation", "governance_agent", "Inject CAF + security controls + tagging + policy-as-code.", ["architecture_generation"]),
      mk("terraform_generation", "terraform_agent", "Generate modular Terraform with providers + remote state.", ["architecture_generation"]),
      mk("pipeline_generation", "pipeline_agent", "Generate CI/CD with security scanning, approvals, and rollback.", ["terraform_generation"]),
      mk("gitops_setup", "gitops_agent", "Define branching + PR-based environment promotion.", ["pipeline_generation"]),
    ],
    rationale: ["Supervisor decomposed the objective into an engineering-org workflow (offline plan)."],
  };
}
