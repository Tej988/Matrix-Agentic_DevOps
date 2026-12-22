// Mock data for the Code Quality Center screens that don't derive from the
// architecture (repositories, scan history, policy library, tech debt, drift).
// In production these come from the matrix_mado backend (Git integration,
// scan orchestrator, policy engine, drift engine).

export interface Repo { name: string; provider: string; branch: string; score: number; lastScan: string; status: "passing" | "failing" | "warning" }
export const REPOS: Repo[] = [
  { name: "payments-platform/infra", provider: "GitHub", branch: "main", score: 86, lastScan: "4m ago", status: "warning" },
  { name: "payments-platform/services", provider: "GitHub", branch: "main", score: 92, lastScan: "12m ago", status: "passing" },
  { name: "data-platform/databricks", provider: "Azure Repos", branch: "main", score: 71, lastScan: "1h ago", status: "warning" },
  { name: "landing-zone/terraform", provider: "GitLab", branch: "main", score: 64, lastScan: "3h ago", status: "failing" },
];

export interface ScanRow { id: string; type: string; repo: string; status: "completed" | "running" | "queued" | "failed"; started: string; duration: string; findings: number }
export const SCANS: ScanRow[] = [
  { id: "scan_8842", type: "PR scan", repo: "payments-platform/infra", status: "running", started: "now", duration: "—", findings: 0 },
  { id: "scan_8841", type: "Full scan", repo: "landing-zone/terraform", status: "completed", started: "3h ago", duration: "1m 12s", findings: 9 },
  { id: "scan_8840", type: "Security scan", repo: "payments-platform/services", status: "completed", started: "12m ago", duration: "48s", findings: 2 },
  { id: "scan_8839", type: "Drift scan", repo: "payments-platform/infra", status: "completed", started: "20m ago", duration: "33s", findings: 1 },
  { id: "scan_8838", type: "Terraform scan", repo: "data-platform/databricks", status: "failed", started: "1h ago", duration: "9s", findings: 0 },
];
export const SCAN_TYPES = ["Full scan", "PR scan", "Security scan", "Terraform scan", "Kubernetes scan", "Drift scan"];

export interface Policy { id: string; name: string; category: string; severity: string; enabled: boolean; rego: string }
export const POLICIES: Policy[] = [
  { id: "pol-001", name: "Deny public storage", category: "Security", severity: "critical", enabled: true,
    rego: "package matrix.storage\n\ndeny[msg] {\n  input.resource_type == \"aws_s3_bucket\"\n  input.config.acl == \"public-read\"\n  msg := \"S3 buckets must not be public-read\"\n}" },
  { id: "pol-002", name: "Require encryption at rest", category: "Compliance", severity: "high", enabled: true,
    rego: "package matrix.encryption\n\ndeny[msg] {\n  not input.config.encryption.enabled\n  msg := sprintf(\"%s must enable encryption at rest\", [input.resource_type])\n}" },
  { id: "pol-003", name: "Mandatory tags", category: "FinOps", severity: "low", enabled: true,
    rego: "package matrix.tags\n\nrequired := {\"environment\", \"owner\", \"cost-center\"}\n\ndeny[msg] {\n  some t in required\n  not input.config.tags[t]\n  msg := sprintf(\"missing required tag: %s\", [t])\n}" },
  { id: "pol-004", name: "No floating action tags", category: "Supply Chain", severity: "high", enabled: false,
    rego: "package matrix.actions\n\ndeny[msg] {\n  endswith(input.uses, \"@v4\")\n  msg := \"pin actions to a commit SHA, not a floating tag\"\n}" },
];

export interface DebtArea { area: string; score: number; items: number; note: string }
export const TECH_DEBT: DebtArea[] = [
  { area: "Duplication", score: 88, items: 3, note: "3 near-duplicate Terraform blocks" },
  { area: "Complexity", score: 74, items: 6, note: "network module exceeds recommended size" },
  { area: "Dependency sprawl", score: 81, items: 4, note: "4 providers; 1 unpinned" },
  { area: "Anti-patterns", score: 69, items: 5, note: "hardcoded regions, inline secrets" },
];

export interface DriftRow { resource: string; type: string; detail: string; severity: string }
export const DRIFT: DriftRow[] = [
  { resource: "aks-prod / node-pool", type: "Terraform", detail: "Scaled to 6 nodes out-of-band (IaC: 3)", severity: "medium" },
  { resource: "payments-rg / NSG rule", type: "Security", detail: "Inbound 0.0.0.0/0:22 added manually", severity: "high" },
  { resource: "argocd / app-of-apps", type: "Kubernetes", detail: "Live replicas=5, manifest=3", severity: "low" },
];
