// Real AI pipeline generation via matrix_mado (Azure gpt-4.1):
//   POST /api/agents/intent  (prompt → spec)
//   POST /api/agents/cicd    (spec  → CICDBundle)
// Throws on failure so the caller falls back to the deterministic generator.
import type { Cloud } from "../../components/arch-editor/types";
import { CLOUD_META } from "../projects";

export interface BackendStage { name: string; steps: string[]; runs_on: string; needs_approval: boolean }
export interface BackendPipeline { name: string; stages: BackendStage[]; environments_promoted: string[]; required_secrets: string[] }
export interface CICDBundle {
  platform: string;
  summary: string;
  pipelines: BackendPipeline[];
  branching_alignment: string;
  approval_policy: string;
  secrets_management: string;
  assumptions: string[];
}

async function post<T>(path: string, body: unknown): Promise<T> {
  const res = await fetch(path, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) });
  if (!res.ok) throw new Error(`${path} → ${res.status}`);
  return res.json() as Promise<T>;
}

export async function generatePipelineFromPrompt(prompt: string, cloud: Cloud): Promise<CICDBundle> {
  const brief = `Target cloud: ${CLOUD_META[cloud].label}. ${prompt}`.trim();
  const intent = await post<{ spec: unknown }>("/api/agents/intent", { brief });
  const r = await post<{ bundle: CICDBundle }>("/api/agents/cicd", { spec: intent.spec });
  if (!r.bundle) throw new Error("backend returned no bundle");
  return r.bundle;
}

/** Infer the visual-builder category from an LLM stage name. */
export function stageCategory(name: string, needsApproval: boolean): string {
  const n = name.toLowerCase();
  if (needsApproval || n.includes("approv")) return "Approval";
  if (/build|docker|package|compile|restore/.test(n)) return "Build";
  if (/scan|security|checkov|tfsec|trivy|gitleaks|snyk/.test(n)) return "Security";
  if (/terraform|tf-|plan|apply|init|tofu/.test(n)) return "Terraform";
  if (/helm|argocd|kube|k8s|manifest/.test(n)) return "Kubernetes";
  if (/databricks|notebook|dlt|unity/.test(n)) return "Databricks";
  if (/adf|data.?factory|linked.?service|dataset|trigger/.test(n)) return "ADF";
  if (/deploy|release|promote|rollout/.test(n)) return "Deploy";
  if (/lint|test|validate|fmt/.test(n)) return "Validate";
  if (/checkout|clone|source|branch|pr-/.test(n)) return "Source";
  return "Build";
}
