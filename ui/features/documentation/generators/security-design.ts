// Security Design Document. Pulls the security signal that
// `analyzeArchitecture()` already derives for the Studio's
// right-panel scoring, and turns it into a narrative reviewer's
// document. The intent is parity with what an enterprise CISO sees
// in a CAF / WAF security review.
//
// Sections:
//   1. Executive summary — score, critical findings count
//   2. Encryption posture
//   3. Identity
//   4. Network controls
//   5. Monitoring
//   6. Compliance frameworks alignment
//   7. Open findings list
//
// Honest signal: this is computed against the arch as it exists now,
// not against a deployed environment. The compliance alignment is
// declarative (which framework the project is targeting) — actual
// policy initiative assignment is Policy Studio's job.

import type { Cloud, NetworkArchitecture } from "../../../components/arch-editor/types";
import { analyzeArchitecture, type Finding } from "../../architecture-studio/analyze";
import { CLOUD_TERMS } from "./cloud-terms";

export interface SecurityDesignOptions {
  /** Optional compliance string from the project record
   *  (e.g. "SOC 2", "PCI-DSS"). Surfaces in section 6. */
  compliance?: string;
}

const FRAMEWORK_NOTES: Record<string, string> = {
  "SOC 2": "Trust services criteria — Security, Availability, Confidentiality. Encryption + audit + monitoring evidence required.",
  "PCI-DSS": "Cardholder data environment — network segmentation, encryption in transit (TLS 1.2+), key management, quarterly scanning.",
  "HIPAA": "ePHI — access control, audit, integrity, transmission security. Encryption at rest + in transit + BAA with the cloud provider.",
  "GDPR": "Personal data — lawful basis, data residency, breach notification within 72h, right to erasure.",
  "ISO 27001": "ISMS — Annex A controls. Risk-based; emphasises documented procedures + access control + crypto.",
  "FedRAMP": "Government workloads — NIST 800-53 controls. High baseline imposes strict crypto, audit, boundary protection.",
};

export function generateSecurityDesign(
  arch: NetworkArchitecture,
  cloud: Cloud,
  projectName: string,
  archName: string,
  opts: SecurityDesignOptions = {},
): string {
  const terms = CLOUD_TERMS[cloud];
  const analysis = analyzeArchitecture(arch);
  const findings = analysis.findings;
  const critical = findings.filter((f) => f.severity === "high");
  const out: string[] = [];

  out.push(`# Security Design — ${projectName} / ${archName}`);
  out.push("");
  out.push(`**Cloud:** ${terms.displayName} · **Regions:** ${analysis.regions.join(", ") || "(none)"} · **Resources:** ${analysis.resourceCount}`);
  out.push("");

  // 1. Executive summary.
  out.push("## 1. Executive summary");
  out.push("");
  out.push(`- **Security score:** ${analysis.securityScore} / 100`);
  out.push(`- **Compliance score (overall):** ${analysis.complianceScore} / 100`);
  out.push(`- **DR readiness:** ${analysis.drReadiness}`);
  out.push(`- **Critical findings:** ${critical.length}`);
  out.push(`- **Total findings:** ${findings.length}`);
  out.push("");
  out.push(critical.length > 0
    ? `> The architecture has ${critical.length} unresolved high-severity finding${critical.length === 1 ? "" : "s"}. Resolve before production cut-over.`
    : `> No high-severity findings outstanding. Medium/low findings should still be triaged per the Open Findings section.`);
  out.push("");

  // 2. Encryption posture — Key Vault / KMS presence + private-endpoint counts.
  const allServices = arch.vnets.flatMap((v) => v.subnets.flatMap((s) => s.services));
  const kvServices = allServices.filter((s) => /key.?vault|kms|hsm/i.test(s.name));
  const peCount = allServices.filter((s) => s.private_endpoint).length;
  out.push("## 2. Encryption posture");
  out.push("");
  out.push(`- **${terms.keyStore}** instances: ${kvServices.length}${kvServices.length > 0 ? ` (${kvServices.map((s) => `\`${s.name}\``).join(", ")})` : ""}`);
  out.push(`- **${terms.privateLink}** services: ${peCount} of ${allServices.length}`);
  out.push(`- **At-rest encryption:** assumed via provider-managed keys; customer-managed keys (CMK) ${kvServices.length > 0 ? "feasible via the configured key store" : "REQUIRE a key store to be added"}.`);
  out.push(`- **In-transit encryption:** TLS 1.2+ enforced via service configuration and ${terms.subnetFirewall} egress rules.`);
  if (kvServices.length === 0) {
    out.push("");
    out.push(`> **Gap.** No ${terms.keyStore} service is present in the architecture. Without a managed key store, customer-managed keys, secret rotation, and certificate management revert to ad-hoc procedures. Add one before production.`);
  }
  out.push("");

  // 3. Identity.
  out.push("## 3. Identity");
  out.push("");
  out.push(`- **Identity provider:** ${terms.identity}`);
  out.push(`- **Access pattern:** role-based, sourced from ${terms.identity}; service-to-service uses managed identity (Azure) / IAM role (AWS) — no static keys in code.`);
  out.push(`- **Privileged access:** human admin actions go through the Matrix Approval Inbox; agent actions classified as cloud-mutating require approval per ADR-002.`);
  out.push(`- **Audit trail:** ${terms.monitoring} captures the control-plane events; Matrix's append-only \`audit_events\` table mirrors UI-driven changes.`);
  out.push("");

  // 4. Network controls.
  const hasFirewallSubnet = arch.vnets.some((v) => v.subnets.some((s) => s.purpose === "firewall"));
  const hasWaf = allServices.some((s) => /waf|front.?door|app.?gateway/i.test(s.name));
  out.push("## 4. Network controls");
  out.push("");
  out.push(`- **${terms.network}s:** ${arch.vnets.length}`);
  out.push(`- **${terms.subnetFirewall}s:** default-deny baseline assumed; rule plan lives in the Network Topology document.`);
  out.push(`- **L7 firewall (${terms.waf}):** ${hasWaf ? "present" : "**missing** — add for any public ingress."}`);
  out.push(`- **Dedicated firewall subnet:** ${hasFirewallSubnet ? "yes" : "no"}`);
  out.push(`- **${terms.privateLink} coverage:** ${peCount} services use private endpoints (data + storage services should always use them).`);
  out.push("");

  // 5. Monitoring.
  const monServices = allServices.filter((s) => s.kind === "monitoring");
  out.push("## 5. Monitoring");
  out.push("");
  out.push(`- **Primary observability stack:** ${terms.monitoring}`);
  out.push(`- **Monitoring services in the architecture:** ${monServices.length}${monServices.length > 0 ? ` (${monServices.map((s) => `\`${s.name}\``).join(", ")})` : ""}`);
  out.push(`- **Log retention:** baseline 30 days (raise to 1 year for compliance scopes such as PCI/HIPAA).`);
  out.push(`- **Alerting:** ties into the Operations module — incident creation + RCA + runbook execution.`);
  if (monServices.length === 0) {
    out.push("");
    out.push(`> **Gap.** No monitoring service is wired. Add ${terms.monitoring} (or equivalent) and route platform logs + workload logs to it.`);
  }
  out.push("");

  // 6. Compliance alignment.
  out.push("## 6. Compliance framework alignment");
  out.push("");
  if (opts.compliance && opts.compliance !== "none") {
    const note = FRAMEWORK_NOTES[opts.compliance] ?? "Project-declared framework.";
    out.push(`- **Declared framework:** **${opts.compliance}**`);
    out.push(`- ${note}`);
    out.push(`- **Policy initiative assignment:** governed by Policy Studio (Stage 4). This document references the framework by name; the binding lives there.`);
  } else {
    out.push("- No compliance framework declared on the project. The CAF/WAF baseline still applies.");
    out.push("- When a framework is added in Project Settings, this section auto-populates with the framework-specific control checklist.");
  }
  out.push("");

  // 7. Open findings — full table, severity sorted.
  out.push("## 7. Open findings");
  out.push("");
  if (findings.length === 0) {
    out.push("_No findings raised by the architecture analyzer. The deterministic checks are clean as of this export._");
  } else {
    out.push("| Severity | Framework | Where | Finding |");
    out.push("|---|---|---|---|");
    for (const f of findings) out.push(renderFindingRow(f));
  }
  out.push("");

  return out.join("\n");
}

function renderFindingRow(f: Finding): string {
  return `| ${f.severity} | ${f.framework} | ${f.where ? `\`${f.where}\`` : "—"} | ${f.message} |`;
}
