// Module registry — the single source of truth for "what modules exist".
// Drives the sidebar AND the route table (see main.tsx). Adding a Mission-Control
// module = one entry here + a feature component. Mirrors the backend module manifest
// (docs/redesign/04-modules + 09-frontend-redesign.md).
import {
  Sparkles, Network, Boxes, Workflow, GitBranch, Activity,
  FileCheck2, Cloud, Inbox, Shield, LayoutDashboard, Rocket, Scale,
  DollarSign, FileText, Gauge,
  type LucideIcon,
} from "lucide-react";

export type ModuleStage = "ga" | "beta" | "alpha" | "planned";
export type ModuleGroup = "Workspace" | "Build" | "Govern" | "Deliver";
// Two-mode product split — ``hybrid`` was retired. Modules listed
// under ``modes`` are visible in exactly that journey's sidebar.
export type ModuleMode = "build" | "operate";

/** v2 sidebar section the module renders under.
 *  - "projects":  pinned at the top, visible in every mode (the entry home).
 *  - "build":     only when active mode = build.
 *  - "operate":   only when active mode = operate.
 *  - "always-on": persistent group below the active-mode group (approvals,
 *                 security, gitops — used in both journeys). */
export type SidebarSection = "projects" | "build" | "operate" | "always-on";

export interface ModuleDef {
  id: string;
  label: string;
  icon: LucideIcon;
  /** Route path (absolute). The AI Workspace is the home ("/"). */
  route: string;
  stage: ModuleStage;
  group: ModuleGroup;
  /** Short positioning line, shown on placeholders + tooltips. */
  blurb: string;
  /** Reference product it feels like. */
  feelsLike: string;
  /** Which workspace modes this module shows up in. Sidebar filters
   *  by the active workspace's mode; ``"hybrid"`` includes every
   *  module (the power-user view). */
  modes: ModuleMode[];
  /** v2 sidebar section. Defaults derived from ``modes`` if not set. */
  section?: SidebarSection;
  /** Optional agent-identity color token name (e.g. "infra", "l1ops").
   *  Drives the color-dot next to the nav item. Falls back to brand
   *  purple when unset. */
  accent?: "infra" | "cicd" | "quality" | "security" | "l1ops" | "finops" | "governance" | "brand" | "monitoring";
}

// Slim registry — per founder direction (2026-05-31), strip the
// product down to a minimal feature set per mode. Six modules
// retired: Modernization Discovery, Software Catalog, Knowledge,
// Software Templates, Security & Governance, Agent Control Tower.
// Their concepts either fold into other surfaces (catalog ⊂
// architecture, knowledge ⊂ Matrix AI's RAG, agent-control-tower
// ⊂ approval-row audit) or are deferred until a real customer
// asks for them.
//
// Today's surface:
//   • Build   — Projects · Architecture Studio · Infrastructure
//               Composer · Pipeline Studio · Code Quality · GitOps
//   • Operate — Operations · IT Management · Cloud Assessment ·
//               GitOps (shared for hotfix PRs)
//
// Matrix AI is the global bottom-right launcher, not a sidebar
// entry. Settings + Admin live in the user menu.
export const MODULES: ModuleDef[] = [
  // ── PROJECTS (pinned top, every mode) ──
  {
    id: "ai-workspace", label: "Projects", icon: Sparkles, route: "/",
    stage: "beta", group: "Workspace",
    blurb: "Create a project, plan it with AI, then open it in the Architecture Studio.",
    feelsLike: "Project hub for cloud engineering",
    modes: ["build", "operate"], section: "projects", accent: "brand",
  },
  {
    id: "overview", label: "Overview", icon: LayoutDashboard, route: "/overview",
    stage: "beta", group: "Workspace",
    blurb: "Mission control — KPIs, live agent activity, governance scorecard, AI recommendations.",
    feelsLike: "Linear inbox × Vercel dashboard",
    modes: ["build", "operate"], section: "projects", accent: "brand",
  },

  // ── BUILD journey ──
  {
    id: "architecture-studio", label: "Architecture Studio", icon: Network, route: "/architecture",
    stage: "beta", group: "Build",
    blurb: "AI-generated, drag-drop multi-cloud architecture with live CAF validation.",
    feelsLike: "Figma for cloud architecture",
    modes: ["build"], section: "build", accent: "infra",
  },
  {
    id: "infra-composer", label: "Infra Studio", icon: Boxes, route: "/infrastructure",
    stage: "alpha", group: "Build",
    blurb: "Auto-loaded Terraform, simulation, validation, and the deploy hand-off (Push to Git or Infra Agent). The lifecycle hub for the architecture you just designed.",
    feelsLike: "Terraform Studio + sandbox + deploy gate",
    modes: ["build"], section: "build", accent: "infra",
  },
  {
    id: "pipeline-studio", label: "Pipeline Studio", icon: Workflow, route: "/pipelines",
    stage: "alpha", group: "Build",
    blurb: "Visual CI/CD builder across GitHub Actions, GitLab, Azure DevOps, and Jenkins.",
    feelsLike: "Visual CI/CD builder + AI",
    modes: ["build"], section: "build", accent: "cicd",
  },
  {
    id: "code-quality", label: "Code Quality", icon: FileCheck2, route: "/code-quality",
    stage: "beta", group: "Build",
    blurb: "Extensible quality + security gates for IaC and CI/CD pipelines — tfsec/Checkov/OPA-style rules, scored.",
    feelsLike: "ESLint + SonarQube for infrastructure",
    modes: ["build"], section: "build", accent: "quality",
  },

  // ── OPERATE journey ──
  {
    id: "operations", label: "Operations", icon: Activity, route: "/operations",
    stage: "beta", group: "Deliver",
    blurb: "AI incident analysis — triage, RCA, mitigation, runbook execution. Drift + self-heal next.",
    feelsLike: "On-call SRE that never sleeps",
    modes: ["operate"], section: "operate", accent: "l1ops",
  },
  // IT Management was retired from the sidebar 2026-06-25 — the
  // ticket inbox + change-management surface was 90% mock with one
  // orchestration call. Concept lives on in Operations + Approvals;
  // bring it back when ServiceNow ingestion is real. Route still
  // redirects (main.tsx) so direct URLs don't 404.
  {
    id: "cloud-assessment", label: "Cloud Assessment", icon: Cloud, route: "/cloud-assessment",
    stage: "alpha", group: "Workspace",
    blurb: "Connect Azure + AWS, scan live inventory, surface risk + cost + compliance findings, and codify clickops resources via Terraform import.",
    feelsLike: "Live cloud digital twin + auto-codification",
    modes: ["operate"], section: "operate", accent: "infra",
  },

  // ── ALWAYS-ON (visible regardless of mode) ──
  {
    id: "approvals", label: "Approvals", icon: Inbox, route: "/approvals",
    stage: "alpha", group: "Workspace",
    blurb: "Decide on cloud-mutating agent actions. Inbox-style HITL queue per ADR-004 — Approve, Deny, or let it time out.",
    feelsLike: "Genie ZeroOps × Jira queue",
    modes: ["build", "operate"], section: "always-on", accent: "l1ops",
  },
  {
    id: "deployments", label: "Deployments", icon: Rocket, route: "/deployments",
    stage: "alpha", group: "Deliver",
    blurb: "Every cloud-deploy attempt with its live lifecycle — pending → approved → running → success/failed. Click through to the approval that fired it.",
    feelsLike: "Vercel deploys × Argo CD timeline",
    modes: ["build", "operate"], section: "always-on", accent: "cicd",
  },
  {
    id: "gitops-hub", label: "GitOps & Deployment", icon: GitBranch, route: "/gitops",
    stage: "alpha", group: "Deliver",
    blurb: "PR generation, environment promotion, drift detection, and rollback.",
    feelsLike: "AI-native deployment control plane",
    modes: ["build", "operate"], section: "always-on", accent: "cicd",
  },
  // Governance — Stage 4 of MATRIX. Real Policy Studio that emits real
  // Terraform: frameworks (ISO/PCI/NIST/CIS/CAF) + custom policies +
  // native primitives (RBAC, naming, tags, locks, budgets, Defender) +
  // the runtime gate (the old /security folded in). 2026-06-30.
  {
    id: "governance", label: "Governance", icon: Scale, route: "/governance",
    stage: "alpha", group: "Govern",
    blurb: "Author policy, emit Terraform, gate runtime — frameworks, custom rules, RBAC, tags, locks, budgets, Defender.",
    feelsLike: "Azure Policy × OPA × audit log",
    modes: ["build", "operate"], section: "always-on", accent: "governance",
  },
  // Cost Optimization — Stage 7 of MATRIX. Per-architecture estimate
  // across DEV/QA/UAT/PROD + rightsizing + RI/SP + lifecycle + shutdown
  // schedule recs. Real pricing table for Azure + AWS. 2026-06-30.
  {
    id: "cost-optimization", label: "Cost Optimization", icon: DollarSign, route: "/cost",
    stage: "beta", group: "Govern",
    blurb: "Real spend, savings, and 5y TCO. Rightsizing, reservations, savings plans, lifecycle, off-hours shutdown.",
    feelsLike: "FinOps console × Azure Advisor",
    modes: ["build", "operate"], section: "always-on", accent: "finops",
  },
  // Observability — the "see it, then fix it" surface. Health +
  // active alerts + rules + activity, ranked into insights, Apply
  // files an Approval Inbox row with the alert-rule Terraform diff.
  // 2026-07-16.
  {
    id: "observability", label: "Observability", icon: Gauge, route: "/observability",
    stage: "alpha", group: "Govern",
    blurb: "Live Azure Resource Health, active alerts, activity feed. Ranks missing coverage / alert fatigue / stale rules → files GitOps PRs via Approvals.",
    feelsLike: "Datadog + PagerDuty for Azure, minus the invoice",
    modes: ["build", "operate"], section: "always-on", accent: "monitoring",
  },
  // Documentation — Stage 8 of MATRIX. Auto-generated arch diagram +
  // network topology + security design + operational runbook + DR
  // runbook + knowledge transfer doc. Doc pack download. 2026-06-30.
  {
    id: "documentation", label: "Documentation", icon: FileText, route: "/docs",
    stage: "alpha", group: "Deliver",
    blurb: "Auto-generated architecture diagram, topology, security design, and operational + DR runbooks for the active architecture.",
    feelsLike: "Living docs that follow your canvas",
    modes: ["build", "operate"], section: "always-on", accent: "brand",
  },
];

/** Maps an accent key to its CSS variable. Falls back to brand purple. */
export const ACCENT_VAR: Record<NonNullable<ModuleDef["accent"]>, string> = {
  infra:      "var(--color-agent-infra)",
  cicd:       "var(--color-agent-cicd)",
  quality:    "var(--color-agent-quality)",
  security:   "var(--color-agent-security)",
  l1ops:      "var(--color-agent-l1ops)",
  finops:     "var(--color-agent-finops)",
  governance: "var(--color-agent-governance)",
  brand:      "var(--color-status-purple)",
  monitoring: "var(--color-agent-monitoring)",
};

export function accentForModule(m: ModuleDef): string {
  return ACCENT_VAR[m.accent ?? "brand"];
}

/** v2 ordered sidebar sections — feed-by-mode. */
export const SIDEBAR_SECTIONS_BY_MODE: Record<ModuleMode, SidebarSection[]> = {
  build:   ["projects", "build",   "always-on"],
  operate: ["projects", "operate", "always-on"],
};

export const SIDEBAR_SECTION_LABEL: Record<SidebarSection, string> = {
  projects:    "Projects",
  build:       "Build",
  operate:     "Operate",
  "always-on": "Always-on",
};

/** Modules belonging to a sidebar section. Used by the v2 sidebar. */
export function modulesInSection(section: SidebarSection): ModuleDef[] {
  return MODULES.filter((m) => (m.section ?? "projects") === section);
}

/** Filter the registry for a given workspace mode. Hybrid is gone;
 *  every module is tagged with one or both of ``build`` / ``operate``. */
export function modulesForMode(mode: "build" | "operate"): ModuleDef[] {
  return MODULES.filter((m) => m.modes.includes(mode));
}

export const MODULE_GROUPS: ModuleGroup[] = ["Workspace", "Build", "Govern", "Deliver"];

export function modulesByGroup(group: ModuleGroup): ModuleDef[] {
  return MODULES.filter((m) => m.group === group);
}

export function moduleByRoute(route: string): ModuleDef | undefined {
  return MODULES.find((m) => m.route === route);
}
