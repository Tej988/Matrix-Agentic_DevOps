// Cost-optimization recommendations — five kinds, all driven off the
// estimator's per-resource breakdown. Each one is a real $ saving the
// operator can quote in a finops review:
//
//   1. rightsizing       — drop to a smaller SKU when the pricing
//                          entry exposes one. Savings = (current −
//                          smaller) × number of envs where it applies.
//   2. reserved_instance — commit to a 1-year reservation when monthly
//                          spend > $50. Savings = monthly × riDiscount.
//                          3-year RI suggested only above a higher
//                          threshold ($200/mo).
//   3. savings_plan (AWS) — when total compute spend on AWS > $500/mo,
//                          suggest an AWS Compute Savings Plan @ ~22%.
//   4. lifecycle         — for storage accounts / S3, suggest
//                          hot→cool@30d + cool→archive@90d; typical
//                          customer savings ~40% of storage spend.
//   5. shutdown_schedule — non-prod compute / data running 24/7 can be
//                          shut off-hours. We assume 9-hour workday ×
//                          5 days = 45/168 hours used → save ~60% of
//                          non-prod compute cost.
//
// Each recommendation carries an `action` field (one verb-led
// sentence) and a `rationale` (why this is a real saving) so the UI
// shows operators the WHY, not just the $.

import type { Cloud, NetworkArchitecture } from "../../components/arch-editor/types";
import type { CostEstimate, Env } from "./estimator";

export type RecommendationKind =
  | "rightsizing"
  | "reserved_instance"
  | "savings_plan"
  | "lifecycle"
  | "shutdown_schedule";

export interface Recommendation {
  /** Stable id used as a React key + for deep linking. */
  id: string;
  kind: RecommendationKind;
  /** Resource name as it appears on the canvas (or a bundle label for
   *  cross-resource savings plans). */
  resource: string;
  /** Net monthly saving the operator would realise. */
  monthlySavingsUsd: number;
  /** One-sentence WHY this is a real saving. */
  rationale: string;
  /** One verb-led ACTION the operator can take ("Resize AKS node pool
   *  to Standard_D2s_v5..."). */
  action: string;
}

// Thresholds — single source of truth so the Methodology tab can quote them.
const RI_MIN_MONTHLY = 50;
const RI_3YEAR_MIN_MONTHLY = 200;
const SAVINGS_PLAN_MIN_MONTHLY = 500;
const SAVINGS_PLAN_DISCOUNT = 0.22;
const LIFECYCLE_SAVINGS_RATE = 0.40;
const SHUTDOWN_SAVINGS_RATE = 0.60;

/** Build the recommendation list from the estimator output. The arch
 *  parameter is currently informational — the estimator already
 *  flattened it. We keep it on the signature so future logic
 *  (per-VNet aggregation, region-aware suggestions) can hook in
 *  without breaking callers. */
export function buildRecommendations(
  _arch: NetworkArchitecture | null,
  cloud: Cloud,
  estimate: CostEstimate,
): Recommendation[] {
  const recs: Recommendation[] = [];

  // Group lines by (resource name, env) so we can produce one
  // recommendation per resource instead of one per env-line.
  // The estimator emits 4 lines per service (DEV/QA/UAT/PROD); we
  // collapse them here for cleaner output.
  const byResource = new Map<string, typeof estimate.perResource>();
  for (const line of estimate.perResource) {
    if (line.unknown) continue;
    const k = `${line.name}|${line.stencilKey ?? "?"}`;
    if (!byResource.has(k)) byResource.set(k, []);
    byResource.get(k)!.push(line);
  }

  for (const [, lines] of byResource) {
    const first = lines[0];
    if (!first.priceEntry) continue;
    const price = first.priceEntry;
    const prod = lines.find((l) => l.env === "PROD");
    const prodMonthly = prod?.monthlyUsd ?? 0;
    const allEnvsMonthly = lines.reduce((s, l) => s + l.monthlyUsd, 0);

    // ── 1. Rightsizing ────────────────────────────────────────
    if (price.smallerSku && prodMonthly > 0) {
      const ratio = price.smallerSku.monthlyUsdPerUnit / price.monthlyUsdPerUnit;
      // Scale the smaller SKU's cost the same way the estimator did,
      // then subtract from current total.
      const smallerTotal = allEnvsMonthly * ratio;
      const saving = round2(allEnvsMonthly - smallerTotal);
      if (saving > 5) {
        recs.push({
          id: `rightsize:${first.name}`,
          kind: "rightsizing",
          resource: first.name,
          monthlySavingsUsd: saving,
          rationale: `Current SKU "${price.defaultSku}" is over-provisioned for typical ${price.resourceFamily} workloads; "${price.smallerSku.sku}" handles the same load when CPU/mem headroom is below 40%.`,
          action: `Resize ${first.name} from "${price.defaultSku}" to "${price.smallerSku.sku}" (across all envs).`,
        });
      }
    }

    // ── 2. Reserved instance ──────────────────────────────────
    // Only applies when the entry has an RI discount AND we're
    // talking about a sustained workload (PROD monthly > $50).
    if (price.riDiscount && prodMonthly > RI_MIN_MONTHLY) {
      const oneYearSaving = round2(prodMonthly * price.riDiscount.oneYear);
      recs.push({
        id: `ri-1y:${first.name}`,
        kind: "reserved_instance",
        resource: first.name,
        monthlySavingsUsd: oneYearSaving,
        rationale: `${first.name} runs 24/7 in PROD ($${prodMonthly.toFixed(0)}/mo on-demand). A 1-year ${cloud === "azure" ? "Azure Reserved Instance" : "AWS Reserved Instance"} commit unlocks ~${Math.round(price.riDiscount.oneYear * 100)}% off list.`,
        action: `Purchase a 1-year ${cloud === "azure" ? "RI" : "RI"} for "${price.defaultSku}" via ${cloud === "azure" ? "Azure Cost Management" : "AWS Cost Explorer"}.`,
      });
      if (prodMonthly > RI_3YEAR_MIN_MONTHLY) {
        const threeYearSaving = round2(prodMonthly * price.riDiscount.threeYear);
        recs.push({
          id: `ri-3y:${first.name}`,
          kind: "reserved_instance",
          resource: first.name,
          monthlySavingsUsd: threeYearSaving,
          rationale: `Sustained PROD workload (${prodMonthly.toFixed(0)}/mo) is a fit for a 3-year commit; convertible RIs preserve SKU-swap flexibility.`,
          action: `Upgrade to a 3-year convertible RI for "${price.defaultSku}" (commitment > $${RI_3YEAR_MIN_MONTHLY}/mo threshold met).`,
        });
      }
    }

    // ── 4. Lifecycle (storage only) ───────────────────────────
    if (price.resourceFamily === "storage") {
      const saving = round2(allEnvsMonthly * LIFECYCLE_SAVINGS_RATE);
      if (saving > 1) {
        recs.push({
          id: `lifecycle:${first.name}`,
          kind: "lifecycle",
          resource: first.name,
          monthlySavingsUsd: saving,
          rationale: `${price.resourceFamily === "storage" ? "Object storage" : "Storage"} access patterns concentrate on recent data; transitioning warm data to cool/archive after a fixed age cuts storage cost by ~${Math.round(LIFECYCLE_SAVINGS_RATE * 100)}%.`,
          action: cloud === "azure"
            ? `Add lifecycle policy on "${first.name}": Hot → Cool @ 30 days, Cool → Archive @ 90 days.`
            : `Attach S3 lifecycle rule on "${first.name}": Standard → Standard-IA @ 30 days, IA → Glacier Deep Archive @ 90 days.`,
        });
      }
    }

    // ── 5. Shutdown schedule (non-prod compute + data) ────────
    // Applies when DEV+QA+UAT spend on this resource > $30/mo
    // (otherwise the savings are immaterial and the suggestion is
    // operational noise).
    if (price.resourceFamily === "compute" || price.resourceFamily === "data") {
      const nonProdMonthly = lines
        .filter((l) => l.env !== "PROD")
        .reduce((s, l) => s + l.monthlyUsd, 0);
      if (nonProdMonthly > 30) {
        const saving = round2(nonProdMonthly * SHUTDOWN_SAVINGS_RATE);
        recs.push({
          id: `shutdown:${first.name}`,
          kind: "shutdown_schedule",
          resource: first.name,
          monthlySavingsUsd: saving,
          rationale: `Non-prod ${price.resourceFamily} sees ~45 productive hours/week (9h × 5d) but runs 24/7. Off-hours shutdown reclaims ~${Math.round(SHUTDOWN_SAVINGS_RATE * 100)}% of non-prod spend.`,
          action: cloud === "azure"
            ? `Schedule "${first.name}" DEV/QA/UAT to auto-stop weeknights 20:00–07:00 + all weekend (Azure Automation runbook).`
            : `Schedule "${first.name}" DEV/QA/UAT instances to auto-stop via EventBridge + Lambda (weeknights + weekends).`,
        });
      }
    }
  }

  // ── 3. Savings plan (AWS, bundle across all compute) ──────
  if (cloud === "aws") {
    const computeTotal = estimate.perResource
      .filter((l) => l.family === "compute" && !l.unknown && l.env === "PROD")
      .reduce((s, l) => s + l.monthlyUsd, 0);
    if (computeTotal > SAVINGS_PLAN_MIN_MONTHLY) {
      const saving = round2(computeTotal * SAVINGS_PLAN_DISCOUNT);
      recs.push({
        id: `sp:compute`,
        kind: "savings_plan",
        resource: "AWS Compute (bundle)",
        monthlySavingsUsd: saving,
        rationale: `Aggregate AWS PROD compute spend is $${computeTotal.toFixed(0)}/mo (above the $${SAVINGS_PLAN_MIN_MONTHLY} threshold). A 1-year Compute Savings Plan applies a ~${Math.round(SAVINGS_PLAN_DISCOUNT * 100)}% discount across EC2/Fargate/Lambda without locking in specific SKUs.`,
        action: `Commit to a 1-year AWS Compute Savings Plan covering $${Math.round(computeTotal * 0.8)}/mo (80% of current spend, leaving headroom).`,
      });
    }
  }

  // ── Sort: biggest savings first. ──────────────────────────
  recs.sort((a, b) => b.monthlySavingsUsd - a.monthlySavingsUsd);
  return recs;
}

// ─── Methodology constants ──────────────────────────────────────────

export const RECOMMENDATION_CONSTANTS = {
  riMinMonthly: RI_MIN_MONTHLY,
  ri3yearMinMonthly: RI_3YEAR_MIN_MONTHLY,
  savingsPlanMinMonthly: SAVINGS_PLAN_MIN_MONTHLY,
  savingsPlanDiscount: SAVINGS_PLAN_DISCOUNT,
  lifecycleSavingsRate: LIFECYCLE_SAVINGS_RATE,
  shutdownSavingsRate: SHUTDOWN_SAVINGS_RATE,
};

/** Display labels for the five kinds — used by the Recommendations tab
 *  to group + colour-code rows. Keeping the order stable also keeps
 *  the UI's grouping order stable. */
export const RECOMMENDATION_KINDS: Array<{ kind: RecommendationKind; label: string; accent: string }> = [
  { kind: "rightsizing",       label: "Rightsizing",         accent: "var(--color-status-purple)" },
  { kind: "reserved_instance", label: "Reserved Instance",   accent: "var(--color-status-info)" },
  { kind: "savings_plan",      label: "Savings Plan",        accent: "var(--color-status-info)" },
  { kind: "lifecycle",         label: "Storage Lifecycle",   accent: "var(--color-status-warning)" },
  { kind: "shutdown_schedule", label: "Shutdown Schedule",   accent: "var(--color-status-pass)" },
];

function round2(n: number): number {
  return Math.round(n * 100) / 100;
}

// Re-export Env for callers that want to filter on env in their own UI.
export type { Env };
