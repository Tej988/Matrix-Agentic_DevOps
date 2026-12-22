// Environment overlay presets. Switching environments changes sizing/scaling/
// policy/cost WITHOUT changing topology (spec: DEV/QA/UAT/PROD).
export type EnvId = "DEV" | "QA" | "UAT" | "PROD";

export interface EnvPreset {
  id: EnvId;
  label: string;
  /** Cost multiplier applied to the base estimate. */
  costFactor: number;
  sizing: string;
  replicas: string;
  /** Extra policy posture enforced in higher environments. */
  policies: string[];
}

export const ENVIRONMENTS: EnvPreset[] = [
  { id: "DEV",  label: "Dev",  costFactor: 0.35, sizing: "minimal", replicas: "1",    policies: ["relaxed egress"] },
  { id: "QA",   label: "QA",   costFactor: 0.55, sizing: "small",   replicas: "2",    policies: ["basic guardrails"] },
  { id: "UAT",  label: "UAT",  costFactor: 0.8,  sizing: "medium",  replicas: "2–3",  policies: ["prod-like policies"] },
  { id: "PROD", label: "Prod", costFactor: 1.0,  sizing: "HA",      replicas: "3+",   policies: ["full CAF + WAF", "change-window gating"] },
];

export const envById = (id: EnvId): EnvPreset => ENVIRONMENTS.find((e) => e.id === id) ?? ENVIRONMENTS[3];

/** Fuzzy-resolve a free-form environment name (e.g. "Development",
 *  "qa", "Staging") to one of the four typed EnvId values. Used when
 *  the user has named their env something other than the canonical
 *  "DEV"/"QA"/"UAT"/"PROD" but we still need its cost factor. Falls
 *  back to PROD so the worst-case (most expensive) shows when we
 *  genuinely can't tell. */
export function envIdFromName(envName: string | null | undefined): EnvId {
    const u = (envName ?? "").toUpperCase().trim();
    if (u.startsWith("DEV") || u === "D") return "DEV";
    if (u.startsWith("QA") || u.startsWith("TEST")) return "QA";
    if (u.startsWith("UAT") || u.startsWith("STAG") || u.startsWith("PRE")) return "UAT";
    return "PROD";
}

/** Shortcut: free-form env name → matching cost factor. */
export const envCostFactorFromName = (envName: string | null | undefined): number =>
    envById(envIdFromName(envName)).costFactor;
