// AI Security Agent API client.
//
// Read-only in slice 1 — surfaces policy + recent classification
// decisions to the Policy viewer in the UI. Mutations land in slice 2
// when YAML policy upload + per-tenant overrides ship.
import { api, ApiError } from "./client";

export type Verdict = "allow" | "escalate" | "deny";
export type Severity = "low" | "medium" | "high" | "critical";
export type Env = "dev" | "staging" | "prod";

export interface PolicyRule {
  name: string;
  verdict: Verdict;
  rationale: string;
  agent: string | null;
  action_contains: string | null;
  target_contains: string | null;
  severity_at_least: Severity | null;
  env: Env | null;
}

export interface Policy {
  name: string;
  default_verdict: Verdict;
  rules: PolicyRule[];
}

export interface ClassificationResult {
  id: string;
  ts: string;            // ISO-8601
  agent: string;
  action_type: string;
  target: string;
  severity: Severity;
  env: Env | null;
  verdict: Verdict;
  matched_rule: string | null;
  rationale: string;
}

const OFFLINE_POLICY: Policy = {
  name: "default (offline mock)",
  default_verdict: "escalate",
  rules: [
    {
      name: "prod-writes-need-approval",
      verdict: "escalate",
      rationale: "Production-environment writes always require human review.",
      agent: null, action_contains: null, target_contains: null,
      severity_at_least: null, env: "prod",
    },
    {
      name: "critical-needs-approval",
      verdict: "escalate",
      rationale: "Critical-severity actions need a human in the loop.",
      agent: null, action_contains: null, target_contains: null,
      severity_at_least: "critical", env: null,
    },
    {
      name: "dev-writes-auto-allow",
      verdict: "allow",
      rationale: "Dev-environment writes are auto-allowed at low/medium severity.",
      agent: null, action_contains: null, target_contains: null,
      severity_at_least: "low", env: "dev",
    },
  ],
};

export async function getPolicy(): Promise<Policy> {
  try {
    return await api.get<Policy>("/api/security-agent/policy");
  } catch (err) {
    if (err instanceof ApiError && (err.status === 401 || err.status === 403)) throw err;
    return OFFLINE_POLICY;
  }
}

export async function getDecisions(limit = 50): Promise<ClassificationResult[]> {
  try {
    return await api.get<ClassificationResult[]>(`/api/security-agent/decisions?limit=${limit}`);
  } catch (err) {
    if (err instanceof ApiError && (err.status === 401 || err.status === 403)) throw err;
    return [];
  }
}
