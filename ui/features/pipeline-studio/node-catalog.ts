// Pipeline Studio node catalog — every block the user can drag onto
// the canvas. Grouped by category for the palette. Each entry has
// the icon, label, default config schema, and YAML emitter hints
// for the (deferred) GitHub Actions / Azure DevOps / GitLab CI
// exporters in Phase 2.1.
import type { LucideIcon } from "lucide-react";
import {
  GitBranch, GitMerge, Calendar,
  Hammer, Package, Boxes,
  TestTube, Beaker, FileCheck2,
  Shield, ShieldAlert, ShieldCheck, Bug, Lock, FileSearch,
  FileCode, Terminal, Activity as ActivityIcon,
  Rocket, ArrowRight, Layers,
  UserCheck, Bell,
  Gauge as GaugeIcon, LineChart,
} from "lucide-react";

export type PipelineCategory =
  | "source" | "build" | "test" | "security"
  | "infra" | "deploy" | "approval" | "observability";

export interface PipelineNodeDef {
  /** Stable key — used in stored canvas JSON. */
  key: string;
  category: PipelineCategory;
  label: string;
  blurb: string;
  icon: LucideIcon;
  /** Form fields shown in the right config drawer. */
  fields?: Array<{
    id: string;
    label: string;
    type: "text" | "select" | "boolean";
    default?: string | boolean;
    options?: string[];
  }>;
  /** Whether this node typically blocks the pipeline on failure
   *  (Security gates, Approvals). Drives the default edge color. */
  blocking?: boolean;
}

export const PIPELINE_CATEGORIES: { id: PipelineCategory; label: string; accent: string }[] = [
  { id: "source",        label: "Source",         accent: "var(--color-agent-cicd)" },
  { id: "build",         label: "Build",          accent: "var(--color-agent-infra)" },
  { id: "test",          label: "Test",           accent: "var(--color-agent-quality)" },
  { id: "security",      label: "Security",       accent: "var(--color-agent-security)" },
  { id: "infra",         label: "Infrastructure", accent: "var(--color-agent-infra)" },
  { id: "deploy",        label: "Deploy",         accent: "var(--color-status-purple)" },
  { id: "approval",      label: "Approval",       accent: "var(--color-agent-l1ops)" },
  { id: "observability", label: "Observability",  accent: "var(--color-agent-quality)" },
];

export const PIPELINE_NODES: PipelineNodeDef[] = [
  // ── Source ─────────────────────────────────────────────────────
  { key: "src.git_checkout", category: "source", label: "Git checkout", blurb: "Pull source from the configured repo.", icon: GitBranch,
    fields: [
      { id: "repo",   label: "Repository", type: "text", default: "" },
      { id: "branch", label: "Branch",     type: "text", default: "main" },
      { id: "depth",  label: "Depth",      type: "select", default: "1", options: ["1", "10", "full"] },
    ] },
  { key: "src.pr_trigger", category: "source", label: "Pull-request trigger", blurb: "Fire on every PR open / sync.", icon: GitMerge,
    fields: [
      { id: "target", label: "Target branch", type: "text", default: "main" },
    ] },
  { key: "src.cron", category: "source", label: "Scheduled (cron)", blurb: "Run on a cron schedule.", icon: Calendar,
    fields: [
      { id: "cron", label: "Cron expression", type: "text", default: "0 6 * * *" },
    ] },

  // ── Build ──────────────────────────────────────────────────────
  { key: "build.docker", category: "build", label: "Docker build", blurb: "Build + tag a container image.", icon: Boxes,
    fields: [
      { id: "context",    label: "Context",     type: "text", default: "." },
      { id: "dockerfile", label: "Dockerfile",  type: "text", default: "Dockerfile" },
      { id: "tag",        label: "Image tag",   type: "text", default: "ghcr.io/{org}/{repo}:{sha}" },
    ] },
  { key: "build.node", category: "build", label: "npm / yarn install", blurb: "Install Node.js dependencies + build.", icon: Hammer,
    fields: [
      { id: "manager", label: "Package manager", type: "select", default: "bun", options: ["bun", "npm", "pnpm", "yarn"] },
      { id: "script",  label: "Build script",    type: "text",   default: "build" },
    ] },
  { key: "build.maven", category: "build", label: "Maven / Gradle", blurb: "JVM build + artifact.", icon: Package,
    fields: [
      { id: "tool",   label: "Tool",   type: "select", default: "maven", options: ["maven", "gradle"] },
      { id: "goals",  label: "Goals",  type: "text",   default: "clean package" },
    ] },
  { key: "build.dotnet", category: "build", label: "dotnet build", blurb: ".NET build + publish.", icon: Package,
    fields: [
      { id: "configuration", label: "Configuration", type: "select", default: "Release", options: ["Debug", "Release"] },
    ] },

  // ── Test ───────────────────────────────────────────────────────
  { key: "test.unit", category: "test", label: "Unit tests", blurb: "Run the unit test suite.", icon: TestTube,
    fields: [
      { id: "runner", label: "Runner", type: "select", default: "auto", options: ["auto", "jest", "vitest", "pytest", "go test", "mvn test"] },
      { id: "coverage_threshold", label: "Min coverage %", type: "text", default: "80" },
    ] },
  { key: "test.integration", category: "test", label: "Integration tests", blurb: "Spin up deps + run integration suite.", icon: Beaker,
    fields: [
      { id: "deps", label: "Required services", type: "text", default: "postgres, redis" },
    ] },
  { key: "test.contract", category: "test", label: "Contract tests", blurb: "Pact / OpenAPI contract checks.", icon: FileCheck2,
    fields: [
      { id: "tool", label: "Tool", type: "select", default: "pact", options: ["pact", "openapi-diff"] },
    ] },

  // ── Security ───────────────────────────────────────────────────
  { key: "sec.sast", category: "security", label: "SAST", blurb: "Static application security testing.", icon: Shield, blocking: true,
    fields: [
      { id: "tool",     label: "Tool",       type: "select", default: "semgrep", options: ["semgrep", "sonarqube", "snyk-code", "codeql"] },
      { id: "severity", label: "Fail at",    type: "select", default: "HIGH",    options: ["CRITICAL", "HIGH", "MEDIUM", "LOW"] },
    ] },
  { key: "sec.dast", category: "security", label: "DAST", blurb: "Dynamic runtime security scan.", icon: ShieldAlert, blocking: true,
    fields: [
      { id: "tool",   label: "Tool",         type: "select", default: "owasp-zap", options: ["owasp-zap", "burp", "nuclei"] },
      { id: "target", label: "Target URL",   type: "text",   default: "https://staging.example.com" },
    ] },
  { key: "sec.dependency", category: "security", label: "Dependency scan", blurb: "Lockfile + CVE database scan.", icon: Bug, blocking: true,
    fields: [
      { id: "tool", label: "Tool", type: "select", default: "trivy", options: ["trivy", "snyk", "dependabot", "grype"] },
    ] },
  { key: "sec.container", category: "security", label: "Container scan", blurb: "Image layer scan + SBOM.", icon: Boxes, blocking: true,
    fields: [
      { id: "tool",      label: "Tool",      type: "select", default: "trivy", options: ["trivy", "grype", "syft"] },
      { id: "fail_high", label: "Fail on HIGH", type: "boolean", default: true },
    ] },
  { key: "sec.iac", category: "security", label: "IaC scan", blurb: "Terraform / IaC security policy scan.", icon: FileSearch, blocking: true,
    fields: [
      { id: "tool", label: "Tool", type: "select", default: "tfsec", options: ["tfsec", "checkov", "kics", "terrascan"] },
    ] },
  { key: "sec.secrets", category: "security", label: "Secret detection", blurb: "Block committed credentials.", icon: Lock, blocking: true,
    fields: [
      { id: "tool", label: "Tool", type: "select", default: "gitleaks", options: ["gitleaks", "trufflehog"] },
    ] },
  { key: "sec.matrix_agent", category: "security", label: "Matrix Security Agent", blurb: "AI policy enforcement — PASS/WARN/BLOCK.", icon: ShieldCheck, blocking: true,
    fields: [
      { id: "block_on", label: "Block on", type: "select", default: "HIGH", options: ["CRITICAL", "HIGH", "MEDIUM"] },
    ] },

  // ── Infrastructure ─────────────────────────────────────────────
  { key: "infra.tf_plan", category: "infra", label: "Terraform plan", blurb: "Generate + validate the apply plan.", icon: FileCode,
    fields: [
      { id: "workspace", label: "Workspace", type: "text", default: "default" },
      { id: "detailed_exitcode", label: "Detailed exit code", type: "boolean", default: true },
    ] },
  { key: "infra.tf_apply", category: "infra", label: "Terraform apply", blurb: "Apply the validated plan.", icon: Rocket, blocking: true,
    fields: [
      { id: "auto_approve", label: "Auto-approve", type: "boolean", default: false },
    ] },
  { key: "infra.drift", category: "infra", label: "Drift check", blurb: "Diff live cloud state vs IaC.", icon: ActivityIcon,
    fields: [
      { id: "fail_on_drift", label: "Fail on drift", type: "boolean", default: true },
    ] },
  { key: "infra.rollback", category: "infra", label: "Rollback", blurb: "Re-apply the previous stable state.", icon: ArrowRight,
    fields: [
      { id: "to_version", label: "Roll back to", type: "text", default: "previous" },
    ] },
  { key: "infra.script", category: "infra", label: "Shell script", blurb: "Arbitrary shell command (escape hatch).", icon: Terminal,
    fields: [
      { id: "command", label: "Command", type: "text", default: "az login --service-principal" },
    ] },

  // ── Deploy ─────────────────────────────────────────────────────
  { key: "deploy.push_env", category: "deploy", label: "Push to environment", blurb: "Roll the image into a target env.", icon: Rocket,
    fields: [
      { id: "env",      label: "Environment", type: "select", default: "dev", options: ["dev", "qa", "uat", "prod"] },
      { id: "strategy", label: "Strategy",    type: "select", default: "rolling", options: ["rolling", "blue-green", "canary"] },
    ] },
  { key: "deploy.canary", category: "deploy", label: "Canary", blurb: "Gradual rollout with traffic shaping.", icon: Layers,
    fields: [
      { id: "increment", label: "Increment %", type: "text", default: "10" },
      { id: "soak",      label: "Soak (min)",  type: "text", default: "15" },
    ] },
  { key: "deploy.bluegreen", category: "deploy", label: "Blue-Green swap", blurb: "Swap slot when green is healthy.", icon: ArrowRight,
    fields: [
      { id: "health_check", label: "Health URL", type: "text", default: "/health" },
    ] },

  // ── Approval ───────────────────────────────────────────────────
  { key: "approval.human", category: "approval", label: "Human approval", blurb: "Pause until a reviewer approves.", icon: UserCheck, blocking: true,
    fields: [
      { id: "approvers", label: "Approvers",   type: "text",    default: "platform-leads" },
      { id: "sla",       label: "SLA (min)",   type: "text",    default: "60" },
    ] },
  { key: "approval.policy", category: "approval", label: "Policy gate", blurb: "OPA / Rego policy auto-evaluation.", icon: ShieldCheck, blocking: true,
    fields: [
      { id: "policy", label: "Policy bundle", type: "text", default: "ce.matrix.policies" },
    ] },

  // ── Observability ──────────────────────────────────────────────
  { key: "obs.alert", category: "observability", label: "Alert rule", blurb: "Create / update an alert rule.", icon: Bell,
    fields: [
      { id: "name",      label: "Name",       type: "text", default: "high-error-rate" },
      { id: "threshold", label: "Threshold",  type: "text", default: "errors/min > 50" },
    ] },
  { key: "obs.metric", category: "observability", label: "Metric exporter", blurb: "Push deploy metric to monitoring.", icon: GaugeIcon },
  { key: "obs.dashboard", category: "observability", label: "Dashboard", blurb: "Create / update a dashboard tile.", icon: LineChart },
];


export function nodeByKey(key: string): PipelineNodeDef | undefined {
  return PIPELINE_NODES.find((n) => n.key === key);
}


export function categoryAccent(cat: PipelineCategory): string {
  return PIPELINE_CATEGORIES.find((c) => c.id === cat)?.accent ?? "var(--color-status-purple)";
}
