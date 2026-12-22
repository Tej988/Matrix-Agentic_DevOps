// TypeScript mirror of backend/matrix_mado/modules/sre/schemas.py. Kept
// in lock-step manually for now — when the API changes, both files move.
import type { NetworkArchitecture } from "../../components/arch-editor/types";

export type Severity = "SEV1" | "SEV2" | "SEV3" | "SEV4";
export type Likelihood = "high" | "medium" | "low";

export interface SREIncident {
  description: string;
  severity?: Severity;
  started_at?: string;
  affected_components_hint?: string[];
  recent_events?: string[];
}

export interface ImpactedComponent {
  name: string;
  where: string;
  confidence: number;
  why: string;
}

export interface TriageResult {
  severity_assessed: Severity;
  impacted: ImpactedComponent[];
  blast_radius_summary: string;
  assumptions: string[];
}

export interface RcaHypothesis {
  title: string;
  likelihood: Likelihood;
  evidence: string[];
  probe_next: string;
}

export interface RcaHypotheses {
  ranked: RcaHypothesis[];
  assumptions: string[];
}

export interface MitigationStep {
  order: number;
  action: string;
  why: string;
  rollback: string;
}

export interface SLOImpact {
  slo: string;
  impact: string;
  recommended_action: string;
}

export interface MitigationPlan {
  immediate: MitigationStep[];
  runbook_markdown: string;
  escalation: string;
  slo_impact: SLOImpact[];
  confidence: Likelihood;
}

export interface SREAnalysis {
  incident: SREIncident;
  triage: TriageResult;
  rca: RcaHypotheses;
  mitigation: MitigationPlan;
  /** Telemetry — was this a real LLM run or the offline fallback? */
  source: "ai" | "offline";
}

export interface SREAnalyzeRequest {
  incident: SREIncident;
  arch: NetworkArchitecture;
}
