// Agents API surface — pre-sales + planning agents that take free-text
// input and return structured output. Keeps the typed contract close
// to the backend (matrix_mado/modules/agents/schemas.py).

import { api } from "./client";

export type ServiceCategory =
  | "compute" | "data" | "ai" | "storage" | "security"
  | "networking" | "observability" | "integration" | "ai-foundry";

export type ServicePlacement = "hub" | "spoke" | "either" | "standalone";

export interface ExtractedService {
  name: string;
  category: ServiceCategory;
  placement: ServicePlacement;
  environments: string[];   // "all" | "dev" | "qa" | "uat" | "staging" | "prod"
  count: number;
  reason: string;
}

export interface ServiceExtraction {
  services: ExtractedService[];
  topology_hint: "hub-spoke" | "single-vnet" | "public" | "unspecified";
  detected_environments: string[];
  /** Disaster-recovery region when the brief asks for DR. Empty
   *  string when not requested. DR is a region property, NOT a new
   *  env — the canvas mirrors the primary hub-spoke topology into
   *  this region and peers them. */
  dr_region: string;
  notes: string;
}

export interface ExtractServicesResponse {
  extraction: ServiceExtraction;
  usage: { input_tokens: number; output_tokens: number; cost_usd?: number };
}

/** LLM-driven service extraction for the Planning surface.
 *
 *  Handles aliases (acr → Azure Container Registry, keyvault →
 *  Azure Key Vault, waf → Application Gateway (WAF v2), apim → API
 *  Management), reads hub-vs-spoke placement from sentence structure,
 *  and emits per-env mapping when the brief lists Dev/UAT/Prod with
 *  different services in each.
 *
 *  Callers should fall back to the deterministic regex detector
 *  (`detectNamedServices` in plan-gen.ts) when this throws — keeps
 *  the Planning surface usable when Foundry is offline. */
export async function extractServicesFromObjective(
  objective: string,
  cloud: "azure" | "aws" | "gcp",
): Promise<ServiceExtraction> {
  const res = await api.post<ExtractServicesResponse>(
    "/api/agents/extract-services",
    { objective, cloud },
  );
  return res.extraction;
}
