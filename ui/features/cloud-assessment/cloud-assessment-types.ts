// TypeScript mirror of backend/matrix_mado/modules/cloud_connect/schemas.py.
// Kept in lock-step manually for now — when the API changes, both files
// move. Same arrangement as features/operations/sre-types.ts and
// features/knowledge/knowledge-types.ts.

export type CloudKind = "azure" | "aws";
export type ConnectionStatus = "draft" | "connected" | "auth_failed" | "scope_failed" | "error";
export type ScanStatus = "queued" | "running" | "done" | "failed";
export type Severity = "info" | "warn" | "high" | "critical";
export type FindingDomain = "risk" | "cost" | "compliance";

export interface KeyValue { key: string; value: string }

// ── Auth payloads (discriminated union) ────────────────────────────────────
export interface AzureSpAuth {
  kind: "azure_sp";
  tenant_id: string;
  client_id: string;
  client_secret: string;
  subscription_id: string;
}

export interface AwsAccessKeyAuth {
  kind: "aws_access_key";
  access_key_id: string;
  secret_access_key: string;
  default_region: string;
}

export interface AwsAssumeRoleAuth {
  kind: "aws_assume_role";
  role_arn: string;
  external_id: string;
  default_region: string;
}

export type AuthPayload = AzureSpAuth | AwsAccessKeyAuth | AwsAssumeRoleAuth;
export type AuthKind = AuthPayload["kind"];

// ── Connections ────────────────────────────────────────────────────────────
export interface ConnectionDraft {
  label: string;
  cloud: CloudKind;
  auth: AuthPayload;
}

export interface ConnectionInfo {
  id: string;
  label: string;
  cloud: CloudKind;
  auth_kind: AuthKind;
  status: ConnectionStatus;
  scope_summary: string;
  last_tested_at: string | null;
  last_scanned_at: string | null;
  detail: string;
  /** Non-secret scope identifiers surfaced by the backend so cost /
   *  governance / drift queries can target the right subscription /
   *  account without re-decrypting the auth payload. Kind-specific
   *  and mutually exclusive: Azure sub id OR AWS default region.
   *  Both are safe to expose (subscription ids appear in every ARM
   *  URL; regions are trivially public). */
  subscription_id?: string | null;
  default_region?: string | null;
}

export interface ConnectionList {
  connections: ConnectionInfo[];
}

export interface ConnectionTestResult {
  ok: boolean;
  status: ConnectionStatus;
  scope_summary: string;
  detail: string;
}

// ── Discovered resource (Phase 2+) ─────────────────────────────────────────
export interface DiscoveredResource {
  id: string;
  cloud: CloudKind;
  kind: string;
  name: string;
  region: string;
  vnet: string | null;
  subnet: string | null;
  public: boolean;
  encrypted: boolean | null;
  last_modified: string | null;
  tags: KeyValue[];
  raw_fields: KeyValue[];
}

// ── Assessment (Phase 4) ───────────────────────────────────────────────────
export interface AssessmentFinding {
  id: string;
  rule_id: string;
  domain: FindingDomain;
  severity: Severity;
  title: string;
  detail: string;
  resource_id: string;
  remediation_hint: string;
  impact: KeyValue[];
}

export interface AssessmentReport {
  scan_id: string;
  findings: AssessmentFinding[];
  high_severity_count: number;
  cost_saving_usd_per_month: number;
  compliance_gaps_count: number;
  executive_summary: string;
}

// ── Scan + Imports (Phase 2+) ──────────────────────────────────────────────
export interface ScanRequest {
  connection_ids: string[];
  regions?: string[];
}

export interface ScanStatusInfo {
  id: string;
  status: ScanStatus;
  connection_ids: string[];
  started_at: string;
  finished_at: string | null;
  resource_count: number;
  finding_count: number;
  detail: string;
}

export interface ScanInventory {
  scan_id: string;
  resources: DiscoveredResource[];
}

export interface ImportBundleFile {
  path: string;
  content: string;
  language: "hcl" | "markdown";
}

export interface ImportBundle {
  scan_id: string;
  files: ImportBundleFile[];
  primary: string;
  resource_count: number;
  notes: string;
}
