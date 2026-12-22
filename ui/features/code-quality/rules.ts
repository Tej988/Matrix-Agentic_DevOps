// Extensible quality + security rule engine for IaC and CI/CD.
//
// EXTENSIBILITY: a rule is a plain object. To add a check, append one entry to
// IAC_RULES or CICD_RULES — no other code changes. Each rule is a pure
// predicate over a normalized context (derived in scan.ts), so rules never
// parse raw HCL/YAML and stay deterministic + testable. This mirrors how
// tfsec/Checkov/OPA (IaC) and actionlint/pipeline-policy (CI/CD) gate code.

export type QualitySeverity = "critical" | "high" | "medium" | "low" | "info";
export type QualityCategory = "iac" | "cicd";

// One finding shape used across every scanner (context-rules, TF-string,
// backend) — kept here so `tf-scan.ts` and `scan.ts` can both import
// it without a circular dependency.
export interface QualityFinding {
  ruleId: string;
  title: string;
  category: QualityCategory;
  severity: QualitySeverity;
  framework: string;
  rationale: string;
  remediation: string;
  status: "pass" | "fail";
}

export const SEVERITY_WEIGHT: Record<QualitySeverity, number> = {
  critical: 25, high: 14, medium: 7, low: 3, info: 0,
};
export const SEVERITY_ORDER: QualitySeverity[] = ["critical", "high", "medium", "low", "info"];

/** Normalized facts about the generated infrastructure (from the architecture). */
export interface IacContext {
  cloud: string;
  totalServices: number;
  hasWaf: boolean;
  hasMonitoring: boolean;
  hasSecretStore: boolean;        // Key Vault / KMS
  publicServices: string[];       // services reachable without a private endpoint
  multiRegion: boolean;
  hasBackup: boolean;
  encryptionAtRest: boolean;
  remoteState: boolean;           // backend.tf present
  stateLocking: boolean;          // dynamodb/blob lease
  tagged: boolean;                // resources carry environment/tier tags
  pinnedProviderVersions: boolean;
  natGatewayCount: number;
}

/** Normalized facts about the CI/CD pipeline. */
export interface CicdContext {
  provider: string;               // GitHub Actions / GitLab / Azure DevOps
  stages: string[];
  hasTests: boolean;
  hasSecurityScan: boolean;       // Checkov/tfsec/Trivy step
  hasApprovalGate: boolean;
  pinnedActions: boolean;         // actions pinned to SHA, not @latest
  leastPrivilegeToken: boolean;   // permissions: read-only by default
  secretsViaStore: boolean;       // secrets from a vault, not plaintext env
  cachesDependencies: boolean;
  hasManualDeployToProd: boolean; // prod requires human + change window
  notifiesOnFailure: boolean;
}

export interface QualityRule<C> {
  id: string;
  title: string;
  category: QualityCategory;
  severity: QualitySeverity;
  framework: string;
  rationale: string;
  remediation: string;
  /** True = compliant (passes). False = a finding is raised. */
  passes: (ctx: C) => boolean;
}

// ── IaC rules ───────────────────────────────────────────────────────────
export const IAC_RULES: QualityRule<IacContext>[] = [
  { id: "IAC001", title: "Web tier protected by a WAF", category: "iac", severity: "high", framework: "Well-Architected · Security",
    rationale: "Public ingress without a Web Application Firewall is exposed to OWASP Top-10 attacks.",
    remediation: "Front public services with Application Gateway+WAF (Azure), ALB+AWS WAF (AWS), or Cloud Armor (GCP).",
    passes: (c) => c.hasWaf },
  { id: "IAC002", title: "No services with public exposure", category: "iac", severity: "critical", framework: "CIS · Network",
    rationale: "Data/compute services reachable from the public internet dramatically widen the attack surface.",
    remediation: "Enable private endpoints / private link and restrict ingress to the WAF subnet.",
    passes: (c) => c.publicServices.length === 0 },
  { id: "IAC003", title: "Secrets stored in a managed key store", category: "iac", severity: "high", framework: "CIS · Data Protection",
    rationale: "Secrets and keys must live in a managed vault, not in app config or state.",
    remediation: "Provision Key Vault (Azure) / KMS + Secrets Manager (AWS) / Cloud KMS (GCP) and reference secrets by URI.",
    passes: (c) => c.hasSecretStore },
  { id: "IAC004", title: "Encryption at rest enabled", category: "iac", severity: "high", framework: "PCI-DSS · 3.4",
    rationale: "Stored data must be encrypted at rest to meet most compliance frameworks.",
    remediation: "Enable CMK-backed encryption on storage, databases, and disks.",
    passes: (c) => c.encryptionAtRest },
  { id: "IAC005", title: "Observability is provisioned", category: "iac", severity: "medium", framework: "Well-Architected · Operational Excellence",
    rationale: "Without centralized logs/metrics you cannot detect incidents or prove compliance.",
    remediation: "Add Log Analytics (Azure) / CloudWatch (AWS) / Cloud Monitoring (GCP) and wire diagnostic settings.",
    passes: (c) => c.hasMonitoring },
  { id: "IAC006", title: "Multi-region disaster recovery", category: "iac", severity: "medium", framework: "Well-Architected · Reliability",
    rationale: "A single-region design has no recovery path for a regional outage.",
    remediation: "Add a paired DR region with replication and a documented RTO/RPO.",
    passes: (c) => c.multiRegion },
  { id: "IAC007", title: "Backups configured", category: "iac", severity: "medium", framework: "Well-Architected · Reliability",
    rationale: "Stateful tiers without backups risk unrecoverable data loss.",
    remediation: "Enable automated backups / point-in-time restore on databases and storage.",
    passes: (c) => c.hasBackup },
  { id: "IAC008", title: "Remote state with locking", category: "iac", severity: "high", framework: "Terraform · Best Practice",
    rationale: "Local or unlocked state causes drift and concurrent-apply corruption.",
    remediation: "Use a remote backend (azurerm/s3/gcs) with state locking (blob lease / DynamoDB).",
    passes: (c) => c.remoteState && c.stateLocking },
  { id: "IAC009", title: "Provider versions pinned", category: "iac", severity: "low", framework: "Terraform · Supply Chain",
    rationale: "Unpinned providers make builds non-reproducible and vulnerable to breaking upgrades.",
    remediation: "Pin required_providers with a version constraint and commit the lockfile.",
    passes: (c) => c.pinnedProviderVersions },
  { id: "IAC010", title: "Resources are tagged", category: "iac", severity: "low", framework: "FinOps · Allocation",
    rationale: "Untagged resources break cost allocation, ownership, and lifecycle policies.",
    remediation: "Apply a mandatory tag set (environment, owner, cost-center) via a default_tags / policy.",
    passes: (c) => c.tagged },
  { id: "IAC011", title: "NAT gateway sprawl", category: "iac", severity: "low", framework: "FinOps · Efficiency",
    rationale: "Excess NAT gateways are a common silent cost; one per AZ is usually enough.",
    remediation: "Consolidate egress through shared NAT gateways and review per-AZ need.",
    passes: (c) => c.natGatewayCount <= 2 },
];

// ── CI/CD rules ─────────────────────────────────────────────────────────
export const CICD_RULES: QualityRule<CicdContext>[] = [
  { id: "CICD001", title: "Security scanning in the pipeline", category: "cicd", severity: "high", framework: "DevSecOps · Shift-Left",
    rationale: "IaC/code must be scanned (Checkov/tfsec/Trivy) before it can reach an environment.",
    remediation: "Add a scan stage that fails the build on high-severity findings.",
    passes: (c) => c.hasSecurityScan },
  { id: "CICD002", title: "Automated tests run before deploy", category: "cicd", severity: "high", framework: "CI · Quality Gate",
    rationale: "Deploying without tests removes the safety net for regressions.",
    remediation: "Add a test stage gating the deploy; fail fast on test failure.",
    passes: (c) => c.hasTests },
  { id: "CICD003", title: "Production deploy is gated", category: "cicd", severity: "critical", framework: "Change Management",
    rationale: "Unattended prod deploys violate separation-of-duties and change control.",
    remediation: "Require a manual approval + change window (2 reviewers) before prod apply.",
    passes: (c) => c.hasApprovalGate && c.hasManualDeployToProd },
  { id: "CICD004", title: "Actions pinned to a commit SHA", category: "cicd", severity: "high", framework: "Supply Chain · SLSA",
    rationale: "Floating tags (@v4/@latest) let a compromised action run with your credentials.",
    remediation: "Pin third-party actions to a full commit SHA and enable Dependabot for them.",
    passes: (c) => c.pinnedActions },
  { id: "CICD005", title: "Least-privilege workflow token", category: "cicd", severity: "medium", framework: "DevSecOps · Least Privilege",
    rationale: "A default read-write token over-grants the pipeline.",
    remediation: "Set permissions: read-all at the top and elevate per-job only where needed.",
    passes: (c) => c.leastPrivilegeToken },
  { id: "CICD006", title: "Secrets sourced from a vault", category: "cicd", severity: "critical", framework: "CIS · Secrets",
    rationale: "Plaintext secrets in env/yaml leak into logs and history.",
    remediation: "Pull secrets at runtime from OIDC + a secret store; never echo them.",
    passes: (c) => c.secretsViaStore },
  { id: "CICD007", title: "Dependency caching enabled", category: "cicd", severity: "low", framework: "CI · Efficiency",
    rationale: "Uncached dependency installs waste minutes and money on every run.",
    remediation: "Cache the package/provider directories keyed on the lockfile hash.",
    passes: (c) => c.cachesDependencies },
  { id: "CICD008", title: "Failure notifications wired", category: "cicd", severity: "low", framework: "Operational Excellence",
    rationale: "Silent pipeline failures delay incident response.",
    remediation: "Notify the owning team (Slack/Teams/email) on failed runs.",
    passes: (c) => c.notifiesOnFailure },
];

export const ALL_RULE_COUNT = IAC_RULES.length + CICD_RULES.length;
