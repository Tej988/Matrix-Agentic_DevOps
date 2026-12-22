// Pipeline Studio data layer: stage catalog, a default deployment pipeline,
// reusable templates, deployment/approval/observability mock data, and a
// deterministic multi-provider YAML generator. Extensible — add a stage to a
// category or a provider to PROVIDERS without touching the UI.
import type { Cloud } from "../../components/arch-editor/types";

export type StageStatus = "success" | "running" | "failed" | "pending" | "idle";
export interface PipelineStage {
  id: string;
  label: string;
  category: string;
  env?: string;
  status: StageStatus;
  duration?: string;
}

export const STAGE_PALETTE: { category: string; stages: string[] }[] = [
  { category: "Source", stages: ["Git checkout", "Branch validation", "PR validation", "Tag validation"] },
  { category: "Build", stages: ["App build", "Docker build", "Package", "Dependency restore"] },
  { category: "Validate", stages: ["Terraform fmt", "Terraform validate", "Lint", "Unit tests", "Integration tests"] },
  { category: "Security", stages: ["tfsec", "Checkov", "Trivy", "GitLeaks", "Container scan"] },
  { category: "Terraform", stages: ["terraform init", "terraform plan", "terraform apply", "Policy validation", "Drift detection"] },
  { category: "Kubernetes", stages: ["Helm deploy", "ArgoCD sync", "Manifest validation", "Policy checks"] },
  { category: "Databricks", stages: ["Notebook deploy", "Asset Bundles", "Unity Catalog", "DLT deploy"] },
  { category: "ADF", stages: ["ADF pipeline deploy", "Linked services", "Datasets", "Triggers"] },
  { category: "Approval", stages: ["Manual approval", "CAB approval", "Security approval"] },
  { category: "Deploy", stages: ["Deploy DEV", "Deploy QA", "Deploy UAT", "Deploy PROD", "Rollback"] },
];

export const DEFAULT_STAGES: PipelineStage[] = [
  { id: "s1", label: "Git checkout", category: "Source", status: "success", duration: "4s" },
  { id: "s2", label: "Build & restore", category: "Build", status: "success", duration: "1m 02s" },
  { id: "s3", label: "Terraform validate", category: "Validate", status: "success", duration: "12s" },
  { id: "s4", label: "Security scan", category: "Security", status: "success", duration: "38s" },
  { id: "s5", label: "Unit tests", category: "Validate", status: "success", duration: "44s" },
  { id: "s6", label: "terraform plan", category: "Terraform", status: "success", duration: "22s" },
  { id: "s7", label: "Approval", category: "Approval", status: "pending", duration: "—" },
  { id: "s8", label: "Deploy DEV", category: "Deploy", env: "DEV", status: "running", duration: "…" },
  { id: "s9", label: "Deploy STAGING", category: "Deploy", env: "STAGING", status: "idle" },
  { id: "s10", label: "Prod approval", category: "Approval", status: "idle" },
  { id: "s11", label: "Deploy PROD", category: "Deploy", env: "PROD", status: "idle" },
];

export interface PipelineTemplate { id: string; name: string; desc: string; tags: string[] }
export const TEMPLATES: PipelineTemplate[] = [
  { id: "t-aks", name: "AKS + ArgoCD", desc: "Terraform AKS → Helm/ArgoCD with approvals", tags: ["kubernetes", "terraform", "gitops"] },
  { id: "t-tf", name: "Terraform landing zone", desc: "fmt/validate → scan → plan → gated apply", tags: ["terraform", "security"] },
  { id: "t-dbx", name: "Databricks CI/CD", desc: "Asset Bundles + Unity Catalog + DLT", tags: ["databricks", "data"] },
  { id: "t-adf", name: "ADF CI/CD", desc: "Pipelines, linked services, triggers", tags: ["adf", "data"] },
  { id: "t-ai", name: "AI platform deploy", desc: "Model endpoint + data plane + guardrails", tags: ["ai"] },
  { id: "t-eks", name: "EKS blue/green", desc: "EKS + ALB + canary/blue-green rollout", tags: ["kubernetes", "aws"] },
];

export interface DeploymentRow { id: string; env: string; status: StageStatus; version: string; when: string; by: string }
export const DEPLOYMENTS: DeploymentRow[] = [
  { id: "d-318", env: "PROD", status: "success", version: "v126", when: "2h ago", by: "gitops-agent" },
  { id: "d-319", env: "STAGING", status: "running", version: "v127", when: "now", by: "gitops-agent" },
  { id: "d-317", env: "DEV", status: "success", version: "v127", when: "20m ago", by: "deploy-agent" },
  { id: "d-316", env: "PROD", status: "failed", version: "v125", when: "1d ago", by: "deploy-agent" },
];

export interface ApprovalRow { id: string; stage: string; env: string; risk: "high" | "medium" | "low"; requestedBy: string }
export const APPROVALS: ApprovalRow[] = [
  { id: "a-1", stage: "terraform apply", env: "PROD", risk: "high", requestedBy: "gitops-agent" },
  { id: "a-2", stage: "Helm deploy", env: "STAGING", risk: "medium", requestedBy: "deploy-agent" },
];

export const OBSERVABILITY = {
  deployFrequency: "12 / week",
  changeFailRate: "8%",
  mttr: "26 min",
  avgDuration: "4m 12s",
  rollbacks: "1 / week",
};

// ── Multi-provider YAML ─────────────────────────────────────────────────────
//
// Stage 6 promises 7 pipeline stages (validate / security / policy /
// plan / apply / post-deploy / rollback) plus dev->qa->uat->prod
// promotion in every emitted pipeline. The per-provider templates
// live in ./pipeline-templates/<provider>.ts so the matrix of
// 5 providers x 2 clouds is tractable.
import { emitYaml as emitGithub } from "./pipeline-templates/github";
import { emitYaml as emitGitlab } from "./pipeline-templates/gitlab";
import { emitYaml as emitAzureDevops } from "./pipeline-templates/azure-devops";
import { emitYaml as emitJenkins } from "./pipeline-templates/jenkins";
import { emitYaml as emitBitbucket } from "./pipeline-templates/bitbucket";

export const PROVIDERS = ["GitHub Actions", "Azure DevOps", "GitLab CI", "Jenkins", "Bitbucket"];

export function pipelineFile(provider: string): { name: string; language: string } {
  switch (provider) {
    case "Azure DevOps": return { name: "azure-pipelines.yml", language: "yaml" };
    case "GitLab CI": return { name: ".gitlab-ci.yml", language: "yaml" };
    case "Jenkins": return { name: "Jenkinsfile", language: "groovy" };
    case "Bitbucket": return { name: "bitbucket-pipelines.yml", language: "yaml" };
    default: return { name: ".github/workflows/deploy.yml", language: "yaml" };
  }
}

export function pipelineYaml(provider: string, cloud: Cloud): string {
  switch (provider) {
    case "Azure DevOps": return emitAzureDevops(cloud);
    case "GitLab CI":    return emitGitlab(cloud);
    case "Jenkins":      return emitJenkins(cloud);
    case "Bitbucket":    return emitBitbucket(cloud);
    default:             return emitGithub(cloud);
  }
}
