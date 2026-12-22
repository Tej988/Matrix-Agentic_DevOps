// Scanner: derive normalized contexts (from the architecture + a representative
// pipeline), run every rule, and score the result. Pure + deterministic.
import type { Cloud, NetworkArchitecture } from "../../components/arch-editor/types";
import { lookupStencil } from "../../components/arch-editor/stencil-catalog";
import type { TfFile } from "../architecture-studio/terraform-gen";
import { scanTfFiles, type TfFinding } from "./tf-scan";
import {
  IAC_RULES, CICD_RULES, SEVERITY_WEIGHT, SEVERITY_ORDER,
  type IacContext, type CicdContext, type QualityRule, type QualitySeverity,
  type QualityFinding,
} from "./rules";
// Stage 4 (Policy Studio) bridge — customer-authored overrides take
// effect HERE so the scan that gates deploys reflects what the user
// configured in Governance → Policy Studio. Read-only access via two
// pure helpers; no React state, safe to import from a pure module.
import { loadPolicyOverrides, isRuleDisabled, effectiveSeverity, type PolicyOverrides } from "../governance/policy-store";
// Re-export so existing imports (e.g. CodeQuality.tsx) keep working.
export type { QualityFinding } from "./rules";

export interface ScanResult {
  score: number;            // 0–100
  grade: string;            // A–F
  findings: QualityFinding[]; // failures only (context-rules)
  passes: QualityFinding[];   // passing rules
  total: number;
  passed: number;
  bySeverity: Record<QualitySeverity, number>; // failure counts (combined)
  iacScore: number;
  cicdScore: number;
  tfFindings: TfFinding[];    // HCL-string findings — line-aware, deep-linkable
  tfScore: number;            // 0..100, deducted only by tfFindings
  tfFiles: number;            // how many .tf files were scanned (0 if none)
}

const WAF_KEYS = new Set(["application_gateway", "azure_firewall", "waf", "alb", "cloud_load_balancing", "cloud_armor"]);
const MON_KEYS = new Set(["log_analytics", "cloudwatch", "cloud_monitoring"]);
const SEC_KEYS = new Set(["key_vault", "kms", "cloud_kms"]);

export function buildIacContext(arch: NetworkArchitecture, cloud: Cloud): IacContext {
  const services = arch.vnets.flatMap((v) => v.subnets.flatMap((s) => s.services.map((svc) => ({ svc, subnet: s }))));
  const keyOf = (name: string) => lookupStencil(name)?.key ?? "";
  const nameHas = (n: string, ...kw: string[]) => kw.some((k) => n.toLowerCase().includes(k));

  const hasWaf = services.some(({ svc }) => WAF_KEYS.has(keyOf(svc.name)) || nameHas(svc.name, "waf", "firewall", "gateway", "load bal"));
  const hasMonitoring = services.some(({ svc }) => MON_KEYS.has(keyOf(svc.name)) || nameHas(svc.name, "monitor", "log analytics", "cloudwatch"));
  const hasSecretStore = services.some(({ svc }) => SEC_KEYS.has(keyOf(svc.name)) || nameHas(svc.name, "key vault", "kms"));
  const publicServices = services
    .filter(({ svc }) => !svc.private_endpoint && svc.kind !== "network")
    .map(({ svc }) => svc.name);
  const regions = new Set(arch.vnets.map((v) => v.region));
  const multiRegion = regions.size > 1 || arch.topology_pattern.includes("multi-region");
  const hasBackup = services.some(({ svc }) => nameHas(svc.name, "backup", "recovery", "vault recovery"));
  const natGatewayCount = services.filter(({ svc }) => nameHas(svc.name, "nat")).length;

  return {
    cloud,
    totalServices: services.length,
    hasWaf,
    hasMonitoring,
    hasSecretStore,
    publicServices,
    multiRegion,
    hasBackup,
    encryptionAtRest: hasSecretStore,   // CMK-backed encryption proxied by a key store
    remoteState: true,                   // generator emits backend.tf
    stateLocking: true,                  // azurerm blob lease / s3+dynamodb / gcs
    tagged: true,                        // generator tags every resource
    pinnedProviderVersions: true,        // required_providers carries a constraint
    natGatewayCount,
  };
}

/** A representative GitHub Actions pipeline context with realistic gaps. */
export function buildCicdContext(_cloud: Cloud): CicdContext {
  return {
    provider: "GitHub Actions",
    stages: ["build", "test", "scan", "approve", "deploy"],
    hasTests: true,
    hasSecurityScan: true,
    hasApprovalGate: true,
    pinnedActions: false,        // uses @v4 floating tags — finding
    leastPrivilegeToken: true,
    secretsViaStore: true,
    cachesDependencies: false,   // no provider cache — finding
    hasManualDeployToProd: true,
    notifiesOnFailure: false,    // no failure notification — finding
  };
}

function runRules<C>(rules: QualityRule<C>[], ctx: C, overrides?: PolicyOverrides | null): { fails: QualityFinding[]; passes: QualityFinding[] } {
  const fails: QualityFinding[] = [];
  const passes: QualityFinding[] = [];
  for (const r of rules) {
    // Policy Studio: customer can disable a built-in rule entirely
    // or bump its severity. Disabled rules don't run; bumped rules
    // emit with the new severity so the score reflects intent.
    if (overrides && isRuleDisabled(r.id, overrides)) continue;
    const ok = r.passes(ctx);
    const sev = overrides ? effectiveSeverity(r.id, r.severity, overrides) : r.severity;
    const f: QualityFinding = {
      ruleId: r.id, title: r.title, category: r.category, severity: sev,
      framework: r.framework, rationale: r.rationale, remediation: r.remediation,
      status: ok ? "pass" : "fail",
    };
    (ok ? passes : fails).push(f);
  }
  return { fails, passes };
}

function subScore(fails: QualityFinding[]): number {
  const deducted = fails.reduce((n, f) => n + SEVERITY_WEIGHT[f.severity], 0);
  return Math.max(0, 100 - deducted);
}

function grade(score: number): string {
  return score >= 90 ? "A" : score >= 80 ? "B" : score >= 70 ? "C" : score >= 55 ? "D" : "F";
}

export function scan(iacCtx: IacContext, cicdCtx: CicdContext, tfFiles: TfFile[] = [], projectId?: string | null): ScanResult {
  // Policy Studio overrides — loaded per project. When projectId is
  // null/undefined (sample mode) we run with the defaults. The store
  // is localStorage-backed; cheap to read on every scan.
  const overrides = projectId ? loadPolicyOverrides(projectId, iacCtx.cloud as PolicyOverrides["cloud"]) : null;
  const iac = runRules(IAC_RULES, iacCtx, overrides);
  const cicd = runRules(CICD_RULES, cicdCtx, overrides);

  // Real-Terraform pass — runs only when we have rendered .tf to scan.
  const tf = tfFiles.length > 0 ? scanTfFiles(tfFiles) : { findings: [] as TfFinding[], passes: [] as QualityFinding[] };

  // Context-level findings (architecture object) — kept separate from
  // TfFindings so the UI can surface them differently (no file:line).
  const findings = [...iac.fails, ...cicd.fails];
  const passes = [...iac.passes, ...cicd.passes, ...tf.passes];
  const total = findings.length + passes.length + tf.findings.length;

  const bySeverity = SEVERITY_ORDER.reduce((acc, s) => { acc[s] = 0; return acc; }, {} as Record<QualitySeverity, number>);
  for (const f of findings) bySeverity[f.severity]++;
  for (const f of tf.findings) bySeverity[f.severity]++;

  const iacScore = subScore(iac.fails);
  const cicdScore = subScore(cicd.fails);
  const tfScore = subScore(tf.findings);
  const score = tfFiles.length > 0
    ? Math.round((iacScore + cicdScore + tfScore) / 3)
    : Math.round((iacScore + cicdScore) / 2);

  // Order findings by severity, then category.
  findings.sort((a, b) => SEVERITY_ORDER.indexOf(a.severity) - SEVERITY_ORDER.indexOf(b.severity));
  tf.findings.sort((a, b) => SEVERITY_ORDER.indexOf(a.severity) - SEVERITY_ORDER.indexOf(b.severity));

  return {
    score, grade: grade(score), findings, passes,
    total, passed: passes.length, bySeverity, iacScore, cicdScore,
    tfFindings: tf.findings, tfScore, tfFiles: tfFiles.length,
  };
}

/** Representative pipeline YAML shown in the module (matches buildCicdContext gaps). */
export function samplePipelineYaml(cloud: Cloud): string {
  const tfDir = "infra";
  return [
    "name: infra-ci",
    "on:",
    "  pull_request:",
    "  push: { branches: [main] }",
    "",
    "permissions: read-all          # least-privilege token",
    "",
    "jobs:",
    "  build-test-scan:",
    "    runs-on: ubuntu-latest",
    "    steps:",
    "      - uses: actions/checkout@v4          # TODO: pin to a commit SHA",
    "      - uses: hashicorp/setup-terraform@v3 # TODO: pin to a commit SHA",
    "      - run: terraform -chdir=" + tfDir + " fmt -check",
    "      - run: terraform -chdir=" + tfDir + " validate",
    "      - name: Unit tests",
    "        run: terraform -chdir=" + tfDir + " test",
    "      - name: Security scan (Checkov + tfsec)",
    "        run: |",
    "          checkov -d " + tfDir + " --quiet",
    "          tfsec " + tfDir,
    "      - name: Plan",
    "        run: terraform -chdir=" + tfDir + " plan -out=tfplan",
    "",
    "  deploy-prod:",
    "    needs: build-test-scan",
    "    environment: production           # requires manual approval + change window",
    "    runs-on: ubuntu-latest",
    "    steps:",
    "      - uses: actions/checkout@v4",
    `      - name: Auth to ${cloud.toUpperCase()} via OIDC   # secrets from the vault, not plaintext`,
    "        run: echo \"federated login\"",
    "      - run: terraform -chdir=" + tfDir + " apply tfplan",
    "      # NOTE: no dependency cache; no failure notification configured",
  ].join("\n");
}
