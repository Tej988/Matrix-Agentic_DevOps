// Compliance framework catalog — the closed set of regulator / vendor
// initiatives the Policy Studio can wire up. Each row carries the
// identifier that the cloud's policy engine expects on the wire:
//
//   • Azure rows carry `builtInId` — the GUID of a built-in Policy Set
//     Definition (initiative). The emitter substitutes it into
//     `/providers/Microsoft.Authorization/policySetDefinitions/<GUID>`
//     on an `azurerm_management_group_policy_assignment` block.
//   • AWS rows carry `packName` — the short slug of an AWS Config
//     conformance pack template shipped by AWS. The emitter wires that
//     into an `aws_config_conformance_pack` with the YAML in
//     `conformance-packs/<slug>.yaml`.
//
// Control counts are approximate, sourced from the published
// initiative pages on learn.microsoft.com and the conformance-pack
// templates in the aws-config-rules GitHub repo. They drift over time —
// treat them as "scale", not "exact".
//
// GCP is intentionally absent today. Leaving the seam: every cloud
// arm checks `cloud === "azure"` / `cloud === "aws"`, never a default
// branch — so adding a `gcp` arm later is a localised change here +
// in policy-emit.ts.

import type { Cloud } from "../../components/arch-editor/types";

export interface PolicyFramework {
  /** Stable id used as a localStorage key + emit slug. */
  id: string;
  /** Human-readable name shown on the framework card. */
  name: string;
  cloud: Cloud;
  /** Short tagline rendered in the card body. */
  description: string;
  /** Authority that publishes the initiative (Microsoft, AWS, CIS…). */
  publisher: string;
  /** Approximate number of controls in the initiative. */
  controls: number;
  /** Azure-only: GUID of the built-in policy set definition. */
  builtInId?: string;
  /** AWS-only: conformance-pack template slug. */
  packName?: string;
  /** Public docs anchor — opens in a new tab from the card. */
  docsUrl?: string;
  /** Coarse domain bucket used by the framework grid filter. */
  category: "general" | "regulatory" | "industry";
}

export const POLICY_FRAMEWORKS: PolicyFramework[] = [
  // ── Azure built-in initiatives ────────────────────────────────────
  {
    id: "azure-mcsb",
    name: "Microsoft Cloud Security Benchmark",
    cloud: "azure",
    description:
      "Microsoft's default security baseline across identity, network, data, logging, and posture. Auto-selected on every new subscription via Defender for Cloud.",
    publisher: "Microsoft",
    controls: 235,
    builtInId: "1f3afdf9-d0c9-4c3d-847f-89da613e70a8",
    docsUrl: "https://learn.microsoft.com/en-us/security/benchmark/azure/overview",
    category: "general",
  },
  {
    id: "azure-iso27001",
    name: "ISO 27001:2013",
    cloud: "azure",
    description:
      "Information Security Management System controls — the audit baseline most enterprise customers ask for first.",
    publisher: "ISO",
    controls: 460,
    builtInId: "89c6cddc-1c73-4ac1-b19c-54d1a15a42f2",
    docsUrl: "https://learn.microsoft.com/en-us/azure/governance/policy/samples/iso-27001",
    category: "regulatory",
  },
  {
    id: "azure-pci-dss-321",
    name: "PCI DSS 3.2.1",
    cloud: "azure",
    description:
      "Payment Card Industry Data Security Standard. Required for any workload that touches cardholder data.",
    publisher: "PCI Security Standards Council",
    controls: 270,
    builtInId: "496eeda9-8f2f-4d5e-8dfd-204f0a92ed41",
    docsUrl: "https://learn.microsoft.com/en-us/azure/governance/policy/samples/pci-dss-3-2-1",
    category: "industry",
  },
  {
    id: "azure-nist-800-53-r5",
    name: "NIST SP 800-53 R5",
    cloud: "azure",
    description:
      "US federal control catalog — the backbone of FedRAMP and DoD compliance baselines.",
    publisher: "NIST",
    controls: 1024,
    builtInId: "179d1daa-458f-4e47-8086-2a68d0d6c38f",
    docsUrl: "https://learn.microsoft.com/en-us/azure/governance/policy/samples/nist-sp-800-53-r5",
    category: "regulatory",
  },
  {
    id: "azure-cis-1-4",
    name: "CIS Microsoft Azure Foundations v1.4",
    cloud: "azure",
    description:
      "Center for Internet Security hardening benchmark for the Azure platform — identity, storage, network, logging.",
    publisher: "CIS",
    controls: 140,
    builtInId: "c3f5c4d9-9a1d-4a99-878b-3d5f57ea1c5d",
    docsUrl: "https://learn.microsoft.com/en-us/azure/governance/policy/samples/cis-azure-1-4-0",
    category: "general",
  },
  {
    id: "azure-hipaa-hitrust",
    name: "HIPAA HITRUST",
    cloud: "azure",
    description:
      "Healthcare data protection — Health Insurance Portability and Accountability Act mapped through HITRUST.",
    publisher: "HITRUST Alliance",
    controls: 670,
    builtInId: "a169a624-5599-4385-a696-c8d643089fab",
    docsUrl: "https://learn.microsoft.com/en-us/azure/governance/policy/samples/hipaa-hitrust-9-2",
    category: "industry",
  },
  {
    id: "azure-fedramp-moderate",
    name: "FedRAMP Moderate",
    cloud: "azure",
    description:
      "US Federal Risk and Authorization Management Program — Moderate baseline (~325 controls) required for federal SaaS.",
    publisher: "FedRAMP PMO",
    controls: 325,
    builtInId: "e95f5a9f-57ad-4d03-bb0b-b1d16db93693",
    docsUrl: "https://learn.microsoft.com/en-us/azure/governance/policy/samples/fedramp-moderate",
    category: "regulatory",
  },

  // ── AWS Config conformance packs ──────────────────────────────────
  {
    id: "aws-foundational-bp",
    name: "AWS Foundational Security Best Practices",
    cloud: "aws",
    description:
      "AWS-published baseline aligned with Security Hub's foundational standard. Default starting point for new accounts.",
    publisher: "AWS",
    controls: 215,
    packName: "Operational-Best-Practices-for-AWS-Foundational-Security-Best-Practices",
    docsUrl: "https://docs.aws.amazon.com/config/latest/developerguide/aws-foundational-security-best-practices.html",
    category: "general",
  },
  {
    id: "aws-cis-1-4",
    name: "CIS AWS Foundations Benchmark v1.4",
    cloud: "aws",
    description:
      "CIS hardening benchmark for AWS — IAM, CloudTrail, networking, monitoring. The CIS-aligned conformance pack.",
    publisher: "CIS",
    controls: 60,
    packName: "Operational-Best-Practices-for-CIS-AWS-v1.4-Level1",
    docsUrl: "https://docs.aws.amazon.com/config/latest/developerguide/operational-best-practices-for-cis-aws-v1.4-l1.html",
    category: "general",
  },
  {
    id: "aws-nist-800-53-r5",
    name: "NIST 800-53 Rev. 5 Operational Best Practices",
    cloud: "aws",
    description:
      "AWS conformance pack mapped to NIST 800-53 R5 — the same federal control catalogue, AWS Config rule form.",
    publisher: "AWS · NIST",
    controls: 415,
    packName: "Operational-Best-Practices-for-NIST-800-53-rev-5",
    docsUrl: "https://docs.aws.amazon.com/config/latest/developerguide/operational-best-practices-for-nist-800-53_rev_5.html",
    category: "regulatory",
  },
  {
    id: "aws-pci-dss-321",
    name: "PCI DSS 3.2.1 Operational Best Practices",
    cloud: "aws",
    description:
      "Payment Card Industry baseline for AWS — same standard as the Azure entry, expressed as Config rules.",
    publisher: "AWS · PCI SSC",
    controls: 90,
    packName: "Operational-Best-Practices-for-PCI-DSS-3.2.1",
    docsUrl: "https://docs.aws.amazon.com/config/latest/developerguide/operational-best-practices-for-pci-dss.html",
    category: "industry",
  },
  {
    id: "aws-hipaa",
    name: "HIPAA Security Operational Best Practices",
    cloud: "aws",
    description:
      "Healthcare workloads — AWS Config rules mapped to HIPAA Security Rule safeguards.",
    publisher: "AWS",
    controls: 110,
    packName: "Operational-Best-Practices-for-HIPAA-Security",
    docsUrl: "https://docs.aws.amazon.com/config/latest/developerguide/operational-best-practices-for-hipaa_security.html",
    category: "industry",
  },
];

/** Frameworks scoped to a single cloud — used by the Studio grid. */
export function frameworksForCloud(cloud: Cloud): PolicyFramework[] {
  return POLICY_FRAMEWORKS.filter((f) => f.cloud === cloud);
}

/** Look up by id; undefined if the id is stale / from a different version. */
export function findFramework(id: string): PolicyFramework | undefined {
  return POLICY_FRAMEWORKS.find((f) => f.id === id);
}

// ── Native primitives reference data ─────────────────────────────────
//
// Static lists used by the Native Primitives sub-tab. Keeping them
// here (rather than inline in PolicyStudio.tsx) so the emitter can
// import the same constants and stay in sync.

/** Required-tag keys we surface as defaults on the Tag Standards form.
 *  Customers freely add/remove via the UI. */
export const DEFAULT_REQUIRED_TAGS = [
  "environment",
  "owner",
  "cost-center",
  "data-classification",
];

/** Built-in Azure RBAC roles offered in the RBAC builder dropdown.
 *  Customers can also type a custom role definition id. */
export const AZURE_BUILT_IN_ROLES = [
  "Reader",
  "Contributor",
  "Owner",
  "User Access Administrator",
  "Network Contributor",
  "Storage Blob Data Reader",
  "Storage Blob Data Contributor",
  "Key Vault Reader",
  "Key Vault Secrets User",
  "Key Vault Administrator",
  "Monitoring Reader",
  "Security Reader",
];

/** Common AWS managed-policy ARNs — same role as the Azure list above. */
export const AWS_BUILT_IN_POLICIES = [
  "arn:aws:iam::aws:policy/ReadOnlyAccess",
  "arn:aws:iam::aws:policy/PowerUserAccess",
  "arn:aws:iam::aws:policy/AdministratorAccess",
  "arn:aws:iam::aws:policy/SecurityAudit",
  "arn:aws:iam::aws:policy/AmazonS3ReadOnlyAccess",
  "arn:aws:iam::aws:policy/AmazonS3FullAccess",
  "arn:aws:iam::aws:policy/CloudWatchReadOnlyAccess",
  "arn:aws:iam::aws:policy/AWSKeyManagementServicePowerUser",
];

/** Resource-type targets surfaced in the Defender baseline checkboxes
 *  (Azure) and Security Hub standards (AWS). */
export const DEFENDER_PLANS_AZURE = [
  { key: "VirtualMachines", label: "Virtual Machines" },
  { key: "AppServices", label: "App Services" },
  { key: "StorageAccounts", label: "Storage Accounts" },
  { key: "SqlServers", label: "SQL Servers" },
  { key: "KeyVaults", label: "Key Vaults" },
  { key: "Containers", label: "Containers (AKS + ACR)" },
  { key: "Arm", label: "ARM (control plane)" },
  { key: "Dns", label: "DNS" },
];

export const SECURITY_HUB_STANDARDS_AWS = [
  { key: "aws-foundational",  label: "AWS Foundational Security Best Practices" },
  { key: "cis-1-4",           label: "CIS AWS Foundations Benchmark v1.4" },
  { key: "pci-dss",           label: "PCI DSS v3.2.1" },
  { key: "nist-800-53-r5",    label: "NIST 800-53 Rev. 5" },
];
