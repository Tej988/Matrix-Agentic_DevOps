// Shared types for the Modernization Discovery module. Mirrors the
// Pydantic shapes we'll wire on the backend agents (modules/modernization/
// schemas.py) — kept in sync manually for now.
import type { Cloud, IacFormat } from "../../lib/projects";
import type { NetworkArchitecture } from "../../components/arch-editor/types";

export type SourceEnvironment = "azure" | "aws" | "gcp" | "on-prem";

/** What the user feeds into the module. */
export interface ModernizationIntake {
  source: SourceEnvironment;
  target_cloud: Cloud;
  target_iac: IacFormat;
  description: string;
  /** Uploaded files (Terraform state, CSV inventory, raw HCL/YAML, JSON exports). */
  files: { name: string; content: string }[];
  constraints: {
    compliance?: string;
    regions?: string;
    scale?: string;
  };
  hint?: string;        // optional customer / system name
}

/** Output 1 — dependency graph of the existing system. */
export interface DepMapNode {
  id: string;
  type: string;         // "web" | "api" | "db" | "queue" | "cache" | "storage" | "auth" | ...
  label: string;
  layer: string;        // "presentation" | "application" | "data" | "platform" | "security"
  technology?: string;  // e.g. "nginx", "Postgres 11", "Kafka 2.8"
}
export interface DepMapEdge {
  from: string;
  to: string;
  kind: string;         // "http" | "sql" | "queue" | "cache" | "iam" | "uses" | ...
  label?: string;
}
export interface DependencyMap {
  nodes: DepMapNode[];
  edges: DepMapEdge[];
  assumptions: string[];
}

/** Output 2 — phased modernization plan. */
export type Effort = "low" | "medium" | "high";
export type Risk = "low" | "medium" | "high";
export interface RoadmapPhase {
  name: string;
  goal: string;
  why: string;
  components_targeted: string[];
  effort: Effort;
  risk: Risk;
  dependencies?: string[];
  gains: string[];
  kpi?: string;
}
export interface ModernizationRoadmap {
  phases: RoadmapPhase[];
  assumptions: string[];
  success_criteria: string[];
}

/** Output 3 — target landing-zone architecture (same shape the Studio renders). */
export type ModernizationLandingZone = NetworkArchitecture;

/** Bundle returned by the discover endpoint / offline synthesizer. */
export interface DiscoverResult {
  intake: ModernizationIntake;
  dependencyMap: DependencyMap;
  roadmap: ModernizationRoadmap;
  landingZone: ModernizationLandingZone;
  /** Where the outputs came from — useful for telemetry + UI badges. */
  source: "ai" | "offline";
}
