// Estimate vs Actual comparison — bridges Stage 7's deterministic
// estimator with the live cloud-billing feed. The two data sources
// name services differently:
//
//   • Estimator uses pricing-table row `type` values ("Databricks",
//     "Azure Kubernetes Service", "Storage Account", …) sourced from
//     Matrix's static SKU table.
//   • Azure Cost Management returns ServiceName as advertised in
//     the customer's bill ("Azure Databricks", "Azure Kubernetes
//     Service", "Storage", …). AWS Cost Explorer returns the SDK
//     canonical name ("Amazon EC2", "AWS Lambda", …).
//
// This module normalizes both sides and matches by substring so a
// row like "Databricks" in the estimator lines up with "Azure
// Databricks" from Cost Management, and "Kubernetes Service" lines
// up with "Amazon EKS". Unmatched estimator rows are grouped under
// "(other — estimate only)"; unmatched live rows under "(other —
// billed only)". No hand-written mapping table.
//
// Returned rows are sorted by `actualUsd` descending — the FinOps
// audience cares about their biggest live line items first, not the
// biggest estimate.

import type { CostEstimate } from "./estimator";
import type { LiveSpendReport } from "../../lib/api/cost";

export interface DeltaRow {
  service: string;
  /** Aggregated estimator output for this service across all envs. */
  estimateUsd: number;
  /** Aggregated live billing for this service across the window. */
  actualUsd: number;
  /** actualUsd − estimateUsd. Positive = over budget. */
  deltaUsd: number;
  /** deltaUsd / estimateUsd. `null` when estimateUsd = 0 (service
   *  billed but never estimated — new resource, or missing pricing
   *  row). Caller renders `NEW` badge in that case. */
  deltaPct: number | null;
  /** Whether both sides had a value for this service. `estimate-only`
   *  = the arch predicted spend but the bill doesn't show it (unused
   *  resource, or freshly deployed). `actual-only` = the bill shows
   *  it but the arch didn't include it (drift). `both` = matched
   *  successfully. */
  match: "both" | "estimate-only" | "actual-only";
}

/** Normalize a service name for matching:
 *   • lowercase
 *   • drop provider prefixes ("azure", "amazon", "aws", "microsoft.")
 *   • drop common suffix words ("service", "services")
 *   • collapse whitespace + non-alphanumerics to single spaces
 *
 *  The result is compared with substring containment (either side
 *  can be a prefix of the other) — good enough for the ~30 services
 *  in the pricing table without hand-crafted alias rules. */
function normalize(name: string): string {
  return name
    .toLowerCase()
    .replace(/^microsoft\./g, "")
    .replace(/\b(azure|amazon|aws)\b/g, "")
    .replace(/\b(service|services)\b/g, "")
    .replace(/[^a-z0-9]+/g, " ")
    .trim();
}

/** Substring-both-ways match. Two strings match if one contains the
 *  other AND the shorter one is at least 4 chars (so "s3" doesn't
 *  wildcard-match "storage account", "sql", etc). */
function matches(a: string, b: string): boolean {
  const short = a.length <= b.length ? a : b;
  const long = a.length <= b.length ? b : a;
  if (short.length < 4) return short === long;
  return long.includes(short);
}

/** Aggregate the estimator's per-resource output by service type,
 *  summing across envs. Uses `type` as the grouping key — that's the
 *  pricing-table row name, matches the granularity Cost Management /
 *  Cost Explorer group by. */
function estimateByService(estimate: CostEstimate): Map<string, number> {
  const acc = new Map<string, number>();
  for (const r of estimate.perResource) {
    if (r.unknown) continue;                    // no valid price, skip
    if (!r.type || r.monthlyUsd <= 0) continue;
    acc.set(r.type, (acc.get(r.type) ?? 0) + r.monthlyUsd);
  }
  return acc;
}

/** Aggregate the live report by service name. Cost Management can
 *  return the same service across multiple resource groups; this
 *  flattens to one row per service. */
function actualByService(live: LiveSpendReport): Map<string, number> {
  const acc = new Map<string, number>();
  for (const s of live.by_service) {
    if (s.monthly_usd <= 0) continue;
    acc.set(s.service, (acc.get(s.service) ?? 0) + s.monthly_usd);
  }
  return acc;
}

export function compareEstimateToActual(
  estimate: CostEstimate,
  live: LiveSpendReport,
): DeltaRow[] {
  const est = estimateByService(estimate);
  const act = actualByService(live);

  // Track which live entries we've already consumed so the fallback
  // "actual-only" pass at the end doesn't double-count them.
  const consumed = new Set<string>();
  const rows: DeltaRow[] = [];

  for (const [estService, estUsd] of est) {
    const estNorm = normalize(estService);
    // Find best matching live service — the LONGEST match wins so
    // "Azure Kubernetes Service" beats "Azure" when the estimator
    // looked up "Kubernetes Service".
    let bestLive: string | null = null;
    let bestLen = 0;
    for (const actService of act.keys()) {
      if (consumed.has(actService)) continue;
      const actNorm = normalize(actService);
      if (matches(estNorm, actNorm)) {
        const overlap = Math.min(estNorm.length, actNorm.length);
        if (overlap > bestLen) {
          bestLive = actService;
          bestLen = overlap;
        }
      }
    }
    if (bestLive) {
      consumed.add(bestLive);
      const actualUsd = act.get(bestLive) ?? 0;
      const deltaUsd = actualUsd - estUsd;
      rows.push({
        service: bestLive,
        estimateUsd: round(estUsd),
        actualUsd: round(actualUsd),
        deltaUsd: round(deltaUsd),
        deltaPct: estUsd > 0 ? round(deltaUsd / estUsd, 4) : null,
        match: "both",
      });
    } else {
      rows.push({
        service: estService,
        estimateUsd: round(estUsd),
        actualUsd: 0,
        deltaUsd: round(-estUsd),
        deltaPct: -1,
        match: "estimate-only",
      });
    }
  }

  // Anything left in the live feed we didn't match against an estimate
  // row — genuine "drift" (services running in prod that the arch
  // doesn't know about, or that the pricing table doesn't cover).
  for (const [actService, actUsd] of act) {
    if (consumed.has(actService)) continue;
    rows.push({
      service: actService,
      estimateUsd: 0,
      actualUsd: round(actUsd),
      deltaUsd: round(actUsd),
      deltaPct: null,
      match: "actual-only",
    });
  }

  // FinOps sorts by biggest live line-items first. Estimate-only
  // rows have actualUsd=0 so they naturally fall to the bottom.
  rows.sort((a, b) => b.actualUsd - a.actualUsd);
  return rows;
}

function round(n: number, decimals = 2): number {
  const p = Math.pow(10, decimals);
  return Math.round(n * p) / p;
}

/** Convenience: run `compareEstimateToActual` and roll up totals so
 *  the summary card can render "You budgeted $4,120 · billed $4,530
 *  · +9.9% ($410) over" without the panel doing its own math. */
export interface DeltaSummary {
  totalEstimateUsd: number;
  totalActualUsd: number;
  deltaUsd: number;
  deltaPct: number | null;
  overCount: number;    // rows where actual > estimate * 1.05
  underCount: number;   // rows where actual < estimate * 0.95
  driftCount: number;   // actual-only rows (running but not in arch)
}

export function summarizeDelta(rows: DeltaRow[]): DeltaSummary {
  const totalEstimateUsd = round(rows.reduce((s, r) => s + r.estimateUsd, 0));
  const totalActualUsd = round(rows.reduce((s, r) => s + r.actualUsd, 0));
  const deltaUsd = round(totalActualUsd - totalEstimateUsd);
  const deltaPct = totalEstimateUsd > 0 ? round(deltaUsd / totalEstimateUsd, 4) : null;
  const overCount = rows.filter((r) => r.match === "both" && r.actualUsd > r.estimateUsd * 1.05).length;
  const underCount = rows.filter((r) => r.match === "both" && r.actualUsd < r.estimateUsd * 0.95).length;
  const driftCount = rows.filter((r) => r.match === "actual-only").length;
  return { totalEstimateUsd, totalActualUsd, deltaUsd, deltaPct, overCount, underCount, driftCount };
}
