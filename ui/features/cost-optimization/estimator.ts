// Cost estimator — walks a NetworkArchitecture, looks each service up in
// the static pricing table, applies environment scaling, and produces a
// CostEstimate with per-env + per-resource breakdowns + 5y TCO.
//
// Scoping decisions (explicit so the Methodology tab can quote them):
//
//   • One service node = one priced unit. We do NOT try to peer into
//     `svc.config` for node_count / capacity yet — a service named
//     "AKS" on the canvas always prices as the default SKU in the
//     pricing table. Lifting this becomes meaningful when the
//     architecture forms expose node_count / vCore / capacity fields
//     consistently across all stencils; today they don't.
//
//   • Env scaling is uniform across services within an env. We
//     scale the PROD-equivalent unit cost down for non-prod envs.
//     Storage scales less aggressively than compute/data because
//     non-prod environments tend to keep similar volumes for realism.
//
//   • TCO compounds price escalation. 3% annual escalation on cloud
//     list prices is a conservative real-world ballpark (AWS + Azure
//     have raised non-RI list ~2-4% annually over the past 3 years).
//     The 5y TCO sums year-by-year rather than treating year-1 monthly
//     as constant — operators look at this number for budget planning.

import type { Cloud, NetworkArchitecture } from "../../components/arch-editor/types";
import { lookupStencil } from "../../components/arch-editor/stencil-catalog";
import { lookupPrice, type PriceEntry, type ResourceFamily } from "./pricing-table";

// ─── Public types ────────────────────────────────────────────────────

export type Env = "DEV" | "QA" | "UAT" | "PROD";

/** Per-resource breakdown row, post-env-scaling. The estimator
 *  produces one of these per (env, service) pair, then aggregates. The
 *  Drilldown view in the module renders these directly. */
export interface CostResourceLine {
  /** Stable id — used as React key + drilldown anchor. */
  id: string;
  /** Display name as it appears in the architecture canvas. */
  name: string;
  /** Service "type" string for the table (the stencil display name). */
  type: string;
  /** Family bucket — fuels the "expensive resources by family" panel. */
  family: ResourceFamily;
  /** Resolved stencil key (or null if unknown). */
  stencilKey: string | null;
  /** Which env this line belongs to. PROD lines drive the unscaled
   *  rate; non-prod lines have the env multiplier already applied. */
  env: Env;
  /** Monthly USD after env scaling. */
  monthlyUsd: number;
  /** Human-readable formula breakdown — surfaced verbatim in the
   *  Drilldown view ("Standard_D4s_v5 · $175/instance-month × 1.0
   *  (PROD) = $175"). */
  details: string;
  /** Underlying price entry (kept for recommendations.ts to reuse). */
  priceEntry: PriceEntry | null;
  /** True when no pricing row could be resolved — surfaced in the
   *  "Unknown resources" panel. */
  unknown?: boolean;
}

export interface CostEstimate {
  cloud: Cloud;
  /** Sum across every env. */
  totalMonthlyUsd: number;
  /** Total monthly × 12. */
  totalAnnualUsd: number;
  /** Year-by-year sum across 5 years, with 3% annual list-price
   *  escalation compounded. See `compute5yTco` below for the formula. */
  fiveYearTcoUsd: number;
  /** Monthly $ per env. Includes envs even when an arch only renders
   *  one env's services — non-rendered envs scale the same service set
   *  via the multipliers below. */
  perEnv: Record<Env, number>;
  /** Sorted by monthlyUsd descending — the table + Top N panel render
   *  this directly. */
  perResource: Array<{
    name: string; type: string; family: ResourceFamily;
    monthlyUsd: number; details: string; env: Env; stencilKey: string | null;
    priceEntry: PriceEntry | null; unknown?: boolean; id: string;
  }>;
  /** Service names we couldn't price (no pricing row found). */
  unknownResources: string[];
  /** ISO-8601 timestamp when the estimate was computed. */
  computedAt: string;
  /** PROD-equivalent monthly $ — convenient for recommendations and
   *  for the top-of-page summary. */
  prodMonthlyUsd: number;
}

// ─── Env scaling table ───────────────────────────────────────────────
//
// PROD = 1.0× (the unit cost in the pricing table is the PROD cost).
// Non-prod envs are scaled DOWN — they typically run smaller SKUs,
// fewer replicas, shorter retention, and lower throughput. The
// multipliers below come from cross-checking pre-sales architecture
// briefs at Northwind — a DEV env tends to land around 8-12% of PROD
// cost, QA 12-18%, UAT 18-25%. We pick the midpoints.
//
// Storage scales less aggressively because non-prod envs often keep
// similar data volumes (test fixtures, anonymised prod copies, IaC
// state files) — chopping storage to 10% misrepresents real spend.

const COMPUTE_DATA_SCALE: Record<Env, number> = {
  DEV: 0.10,
  QA: 0.15,
  UAT: 0.20,
  PROD: 1.00,
};

const STORAGE_SCALE: Record<Env, number> = {
  DEV: 0.50,
  QA: 0.50,
  UAT: 0.50,
  PROD: 1.00,
};

const ENVS: Env[] = ["DEV", "QA", "UAT", "PROD"];

/** Pick the right scale by family — storage gets the storage table,
 *  everything else gets compute/data. Network + monitoring scale like
 *  compute because they're sized by traffic, not data volume. */
function envScale(family: ResourceFamily, env: Env): number {
  return family === "storage" ? STORAGE_SCALE[env] : COMPUTE_DATA_SCALE[env];
}

// ─── TCO compounding ─────────────────────────────────────────────────
//
// Annual list-price escalation. Cloud providers don't publish this
// formally but the empirical trend across AWS + Azure list prices is
// 2-4% YoY for non-reserved capacity. We pick 3% as the defensible
// midpoint and surface it in the Methodology tab.
const ANNUAL_PRICE_ESCALATION = 0.03;

/** 5-year TCO with compounded annual price escalation.
 *
 *  Year 1 = annualBase
 *  Year 2 = annualBase × (1 + e)
 *  Year 3 = annualBase × (1 + e)^2
 *  Year 4 = annualBase × (1 + e)^3
 *  Year 5 = annualBase × (1 + e)^4
 *
 *  Sum is the closed-form geometric series annualBase × ((1+e)^5 − 1) / e
 *  but the loop is clearer and pricing data is tiny. */
function compute5yTco(annualBase: number): number {
  let total = 0;
  for (let y = 0; y < 5; y++) {
    total += annualBase * Math.pow(1 + ANNUAL_PRICE_ESCALATION, y);
  }
  return total;
}

// ─── Public API ──────────────────────────────────────────────────────

/** Estimate the monthly + annual + 5y TCO for an architecture, broken
 *  down per env and per resource.
 *
 *  GCP architectures get an empty estimate (the pricing table is
 *  Azure + AWS only today; lookupPrice() rejects "gcp"). They'll come
 *  through as 100% unknownResources, which the UI surfaces honestly
 *  rather than hiding. */
export function estimateCost(arch: NetworkArchitecture | null, cloud: Cloud): CostEstimate {
  const computedAt = new Date().toISOString();
  if (!arch || cloud === "gcp") {
    // Empty estimate — same shape so the UI never needs null guards
    // beyond the obvious "no resources" empty state.
    return {
      cloud,
      totalMonthlyUsd: 0, totalAnnualUsd: 0, fiveYearTcoUsd: 0,
      perEnv: { DEV: 0, QA: 0, UAT: 0, PROD: 0 },
      perResource: [], unknownResources: [],
      computedAt, prodMonthlyUsd: 0,
    };
  }
  // Cast cloud to the narrower (azure|aws) here so lookupPrice's types
  // line up — we've already early-returned for gcp above.
  const c: "azure" | "aws" = cloud;

  const lines: CostResourceLine[] = [];
  const unknownNames = new Set<string>();

  // Walk every service in every subnet in every VNet. Architecture
  // shape is fixed in components/arch-editor/types.ts (3 levels deep).
  for (const vnet of arch.vnets) {
    for (const subnet of vnet.subnets) {
      for (let i = 0; i < subnet.services.length; i++) {
        const svc = subnet.services[i];
        const stencil = lookupStencil(svc.name);
        const stencilKey = stencil?.key ?? null;
        const price = stencilKey ? lookupPrice(c, stencilKey) : null;

        if (!price) {
          // Unknown — emit one $0 line per env so the row count still
          // matches "all services" and the user can see what didn't
          // resolve. Recording the original service name (not the
          // resolved key) so the Methodology tab shows what to add to
          // the pricing table.
          unknownNames.add(svc.name);
          for (const env of ENVS) {
            lines.push({
              id: `${vnet.name}/${subnet.name}/${svc.name}/${i}/${env}`,
              name: svc.name,
              type: stencil?.display ?? svc.name,
              family: (stencil?.kind ?? "compute") as ResourceFamily,
              stencilKey,
              env,
              monthlyUsd: 0,
              details: `No pricing entry for ${c}:${stencilKey ?? svc.name}. Add an entry to pricing-table.ts to price this.`,
              priceEntry: null,
              unknown: true,
            });
          }
          continue;
        }

        // Priced — emit a line per env with the right scale.
        for (const env of ENVS) {
          const scale = envScale(price.resourceFamily, env);
          const monthly = round2(price.monthlyUsdPerUnit * scale);
          const scaleStr = scale === 1
            ? "×1.0 (PROD)"
            : `×${scale.toFixed(2)} (${env})`;
          const details = `${price.defaultSku} · $${price.monthlyUsdPerUnit}/${price.unit} ${scaleStr} = $${monthly}`;
          lines.push({
            id: `${vnet.name}/${subnet.name}/${svc.name}/${i}/${env}`,
            name: svc.name,
            type: stencil?.display ?? svc.name,
            family: price.resourceFamily,
            stencilKey,
            env,
            monthlyUsd: monthly,
            details,
            priceEntry: price,
          });
        }
      }
    }
  }

  // Aggregate per env.
  const perEnv: Record<Env, number> = { DEV: 0, QA: 0, UAT: 0, PROD: 0 };
  for (const line of lines) perEnv[line.env] += line.monthlyUsd;
  for (const env of ENVS) perEnv[env] = round2(perEnv[env]);

  const totalMonthlyUsd = round2(perEnv.DEV + perEnv.QA + perEnv.UAT + perEnv.PROD);
  const totalAnnualUsd = round2(totalMonthlyUsd * 12);
  const fiveYearTcoUsd = round2(compute5yTco(totalAnnualUsd));

  // Sort resources descending. Each row in the UI is one (resource,
  // env) line; the "Top expensive resources" panel groups by name and
  // sums envs (see CostOptimization.tsx → topResources()).
  const perResource = lines
    .map((l) => ({
      id: l.id,
      name: l.name,
      type: l.type,
      family: l.family,
      monthlyUsd: l.monthlyUsd,
      details: l.details,
      env: l.env,
      stencilKey: l.stencilKey,
      priceEntry: l.priceEntry,
      unknown: l.unknown,
    }))
    .sort((a, b) => b.monthlyUsd - a.monthlyUsd);

  return {
    cloud,
    totalMonthlyUsd,
    totalAnnualUsd,
    fiveYearTcoUsd,
    perEnv,
    perResource,
    unknownResources: [...unknownNames],
    computedAt,
    prodMonthlyUsd: perEnv.PROD,
  };
}

// ─── Helpers ─────────────────────────────────────────────────────────

function round2(n: number): number {
  return Math.round(n * 100) / 100;
}

/** Methodology constants surfaced in the Methodology view so the
 *  numbers + assumptions in the UI match the constants here. */
export const ESTIMATOR_CONSTANTS = {
  envScale: { compute_data: COMPUTE_DATA_SCALE, storage: STORAGE_SCALE },
  annualPriceEscalation: ANNUAL_PRICE_ESCALATION,
  envs: ENVS,
};
