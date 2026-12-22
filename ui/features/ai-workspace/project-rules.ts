// Extensible project-creation governance rules. Enterprise project provisioning
// must follow naming + ownership + classification standards before a project is
// created. A rule is a plain predicate object (like the Code Quality engine) — add
// one to PROJECT_RULES to extend; no other code changes.
import type { Cloud } from "../../components/arch-editor/types";

export type RuleSeverity = "error" | "warn" | "info";

export interface ProjectDraft {
  name: string;
  cloud: Cloud;
  owner: string;
  dataClass: string;   // public | internal | confidential | restricted
  compliance: string;  // none | SOC 2 | PCI-DSS | HIPAA | GDPR
  region: string;
}

export interface RuleResult { id: string; label: string; severity: RuleSeverity; ok: boolean; detail: string }
export interface ProjectRule {
  id: string;
  label: string;
  severity: RuleSeverity;
  detail: string;
  check: (d: ProjectDraft, ctx: { existingNames: string[] }) => boolean;
}

/** kebab-case: start with a letter, lowercase/digits/hyphens, end alphanumeric. */
export const NAME_RE = /^[a-z][a-z0-9-]{1,38}[a-z0-9]$/;
const RESERVED = new Set(["admin", "api", "system", "matrix", "default", "test"]);

export const PROJECT_RULES: ProjectRule[] = [
  { id: "name-required", label: "Name is required", severity: "error",
    detail: "Enter a project name.", check: (d) => d.name.trim().length > 0 },
  { id: "name-format", label: "Kebab-case name (a–z, 0–9, hyphens)", severity: "error",
    detail: "Lowercase letters, numbers and hyphens; start with a letter — e.g. payments-platform.",
    check: (d) => !d.name.trim() || NAME_RE.test(d.name.trim()) },
  { id: "name-length", label: "Name is 3–40 characters", severity: "error",
    detail: "Keep the name between 3 and 40 characters.",
    check: (d) => { const n = d.name.trim(); return !n || (n.length >= 3 && n.length <= 40); } },
  { id: "name-reserved", label: "Name is not reserved", severity: "error",
    detail: "That name is reserved by the platform — pick another.",
    check: (d) => !RESERVED.has(d.name.trim().toLowerCase()) },
  { id: "name-unique", label: "Name is unique", severity: "error",
    detail: "A project with this name already exists.",
    check: (d, c) => !c.existingNames.includes(d.name.trim().toLowerCase()) },
  { id: "owner", label: "Owner / team assigned", severity: "warn",
    detail: "Assign an owner for accountability + cost allocation.", check: (d) => d.owner.trim().length > 0 },
  { id: "data-class", label: "Data classification set", severity: "warn",
    detail: "Classify data sensitivity so the right guardrails apply.", check: (d) => !!d.dataClass },
  { id: "compliance", label: "Compliance framework selected", severity: "info",
    detail: "Pick a framework (or “none”) so the right policy pack is enforced.", check: (d) => !!d.compliance },
];

export interface ProjectValidation { results: RuleResult[]; ok: boolean; errors: number; warnings: number }
export function validateProject(d: ProjectDraft, existingNames: string[]): ProjectValidation {
  const results = PROJECT_RULES.map((r) => ({ id: r.id, label: r.label, severity: r.severity, ok: r.check(d, { existingNames }), detail: r.detail }));
  return {
    results,
    ok: results.every((r) => r.ok || r.severity !== "error"),
    errors: results.filter((r) => !r.ok && r.severity === "error").length,
    warnings: results.filter((r) => !r.ok && r.severity === "warn").length,
  };
}

export const DATA_CLASSES = ["public", "internal", "confidential", "restricted"];
export const COMPLIANCE_OPTIONS = ["none", "SOC 2", "PCI-DSS", "HIPAA", "GDPR"];

/** Full region catalog per cloud. Top entries are the most-used and
 *  surface first in the dropdown; the rest are the rounded-out list
 *  so users can still pick a non-default region for compliance /
 *  data-residency reasons. */
export const REGION_BY_CLOUD: Record<Cloud, string[]> = {
  azure: [
    "East US", "East US 2", "West US 2", "West US 3",
    "Central US", "South Central US", "North Central US",
    "West Europe", "North Europe", "UK South", "UK West",
    "France Central", "Germany West Central", "Switzerland North",
    "Sweden Central", "Norway East",
    "Central India", "South India", "West India",
    "Southeast Asia", "East Asia",
    "Japan East", "Japan West",
    "Korea Central", "Australia East",
    "UAE North", "South Africa North",
    "Brazil South",
  ],
  aws: [
    "us-east-1", "us-east-2", "us-west-1", "us-west-2",
    "eu-west-1", "eu-west-2", "eu-west-3", "eu-central-1", "eu-north-1",
    "ap-south-1", "ap-south-2",
    "ap-southeast-1", "ap-southeast-2", "ap-southeast-3",
    "ap-northeast-1", "ap-northeast-2", "ap-northeast-3",
    "ap-east-1",
    "me-central-1", "me-south-1",
    "sa-east-1", "ca-central-1", "af-south-1",
  ],
  gcp: [
    "us-central1", "us-east1", "us-east4", "us-east5",
    "us-west1", "us-west2", "us-west3", "us-west4",
    "europe-west1", "europe-west2", "europe-west3", "europe-west4",
    "europe-north1", "europe-southwest1", "europe-central2",
    "asia-south1", "asia-south2",
    "asia-southeast1", "asia-southeast2",
    "asia-east1", "asia-east2",
    "asia-northeast1", "asia-northeast2", "asia-northeast3",
    "australia-southeast1", "australia-southeast2",
    "me-central1", "southamerica-east1",
  ],
};

/** Suggest a compliant kebab-case name from free text. */
export function slugifyName(s: string): string {
  return s.toLowerCase().trim().replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "").slice(0, 40);
}
