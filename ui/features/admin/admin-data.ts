// Identity / RBAC / Admin mock data. In production these come from the backend
// auth + rbac + audit + billing services; here they drive the admin portal UI.

export interface Role { name: string; users: number; scope: string; key: string }
export const ROLES: Role[] = [
  { name: "Super Admin", key: "super", users: 2, scope: "Full platform: tenants, billing, global policy" },
  { name: "Organization Admin", key: "orgadmin", users: 5, scope: "Users, workspaces, policy, AI governance" },
  { name: "Platform Engineer", key: "platform", users: 14, scope: "Architecture, Terraform, pipelines, deploy approvals" },
  { name: "DevOps Engineer", key: "devops", users: 22, scope: "Deploy, CI/CD, GitOps, rollback" },
  { name: "Security Admin", key: "security", users: 4, scope: "Policy, compliance, security approvals" },
  { name: "Data Engineer", key: "data", users: 9, scope: "Databricks, ADF, notebooks, DLT" },
  { name: "Auditor", key: "auditor", users: 3, scope: "Read-only governance + audit logs" },
  { name: "Read Only", key: "readonly", users: 31, scope: "View dashboards, architecture, status" },
];

export const RESOURCES = ["projects", "repos", "terraform", "environments", "pipelines", "databricks", "adf", "agents", "deployments", "secrets", "policies"];
export const ACTIONS = ["read", "create", "update", "delete", "approve", "deploy", "rollback", "remediate", "manage"];

// roleKey → resource → allowed actions (granular RBAC matrix)
export const PERMISSIONS: Record<string, Record<string, string[]>> = {
  super: Object.fromEntries(RESOURCES.map((r) => [r, [...ACTIONS]])),
  orgadmin: Object.fromEntries(RESOURCES.map((r) => [r, ["read", "create", "update", "delete", "manage"]])),
  platform: { projects: ["read", "create", "update"], terraform: ["read", "create", "update", "approve"], pipelines: ["read", "create", "update"], environments: ["read", "deploy", "approve"], deployments: ["read", "deploy"], agents: ["read"], policies: ["read"] },
  devops: { pipelines: ["read", "create", "update"], deployments: ["read", "deploy", "rollback"], environments: ["read", "deploy"], repos: ["read", "update"], terraform: ["read"] },
  security: { policies: ["read", "create", "update", "delete", "manage"], secrets: ["read", "manage"], deployments: ["read", "approve"], agents: ["read", "approve"] },
  data: { databricks: ["read", "create", "update", "deploy"], adf: ["read", "create", "update", "deploy"], projects: ["read"] },
  auditor: Object.fromEntries(RESOURCES.map((r) => [r, ["read"]])),
  readonly: { projects: ["read"], deployments: ["read"], pipelines: ["read"] },
};

export interface UserRow { name: string; email: string; role: string; status: "active" | "invited" | "suspended"; lastLogin: string; mfa: boolean }
export const USERS: UserRow[] = [
  { name: "Alex Rivera", email: "alex.rivera@northwindtech.com", role: "Super Admin", status: "active", lastLogin: "now", mfa: true },
  { name: "Jordan Lee", email: "jordan.lee@northwindtech.com", role: "Platform Engineer", status: "active", lastLogin: "12m ago", mfa: true },
  { name: "Sam Patel", email: "sam.patel@northwindtech.com", role: "Security Admin", status: "active", lastLogin: "1h ago", mfa: true },
  { name: "Taylor Kim", email: "taylor.kim@northwindtech.com", role: "DevOps Engineer", status: "active", lastLogin: "3h ago", mfa: false },
  { name: "Sara Lee", email: "sara.lee@contractor.com", role: "Read Only", status: "invited", lastLogin: "—", mfa: false },
];

export interface AiRule { id: string; rule: string; env: string; approval: string; enabled: boolean }
export const AI_GOVERNANCE: AiRule[] = [
  { id: "aig-1", rule: "AI can generate Terraform & architecture", env: "DEV / QA", approval: "none", enabled: true },
  { id: "aig-2", rule: "AI cannot auto-deploy to PROD", env: "PROD", approval: "blocked", enabled: true },
  { id: "aig-3", rule: "AI auto-remediation requires approval", env: "all", approval: "Security Admin", enabled: true },
  { id: "aig-4", rule: "AI may open PRs (never merge)", env: "all", approval: "1 reviewer", enabled: true },
  { id: "aig-5", rule: "AI agents run with least-privilege identity", env: "all", approval: "—", enabled: true },
];

export interface AuditRow { t: string; user: string; action: string; resource: string; ip: string }
export const AUDIT: AuditRow[] = [
  { t: "12:06", user: "gitops-agent", action: "deployment.pr.created", resource: "PR #214", ip: "agent" },
  { t: "12:05", user: "alex.rivera", action: "policy.updated", resource: "Deny public storage", ip: "10.0.4.12" },
  { t: "12:03", user: "architecture-agent", action: "ai.generate.architecture", resource: "Payments / Infra", ip: "agent" },
  { t: "11:58", user: "taylor.kim", action: "deployment.apply", resource: "staging v127", ip: "10.0.4.51" },
  { t: "11:40", user: "sam.patel", action: "deployment.approve", resource: "prod change-window", ip: "10.0.4.20" },
  { t: "11:21", user: "alex.rivera", action: "auth.login.mfa", resource: "session", ip: "10.0.4.12" },
];

export interface TokenRow { name: string; type: string; scopes: string; created: string; lastUsed: string }
export const TOKENS: TokenRow[] = [
  { name: "ci-deploy", type: "Service Account", scopes: "deployments:deploy, pipelines:read", created: "2026-04-02", lastUsed: "5m ago" },
  { name: "alex-pat", type: "Personal Access Token", scopes: "projects:*, terraform:*", created: "2026-05-10", lastUsed: "1h ago" },
  { name: "argocd-bot", type: "Machine Identity", scopes: "gitops:sync", created: "2026-03-18", lastUsed: "2m ago" },
  { name: "mcp-readonly", type: "MCP Access Token", scopes: "read-all", created: "2026-05-20", lastUsed: "1d ago" },
];

export const BILLING = {
  plan: "Enterprise",
  seats: "90 / 120",
  aiSpend: "$418 / mo",
  deployments: "1,240 / mo",
  renews: "2026-07-01",
  usage: [
    { label: "AI requests", value: 84, of: "120k" },
    { label: "Terraform generations", value: 61, of: "5k" },
    { label: "Pipeline executions", value: 47, of: "20k" },
    { label: "Seats", value: 75, of: "120" },
  ],
};

export const ORGS = [
  { name: "Northwind · Platform", workspaces: 6, users: 64, sso: "Microsoft Entra ID", plan: "Enterprise" },
  { name: "Northwind · Data", workspaces: 3, users: 18, sso: "Microsoft Entra ID", plan: "Enterprise" },
  { name: "Acme (sandbox)", workspaces: 1, users: 5, sso: "Google Workspace", plan: "Team" },
];
