// Public surface of the cost-optimization module. Other modules
// (notably DeployReport) consume `estimateCost` + `buildRecommendations`
// directly via `import { ... } from "../cost-optimization"`.

export { estimateCost, ESTIMATOR_CONSTANTS } from "./estimator";
export type { CostEstimate, Env, CostResourceLine } from "./estimator";

export {
  buildRecommendations,
  RECOMMENDATION_KINDS,
  RECOMMENDATION_CONSTANTS,
} from "./recommendations";
export type { Recommendation, RecommendationKind } from "./recommendations";

export { PRICING, PRICING_COUNTS, lookupPrice } from "./pricing-table";
export type { PriceEntry, ResourceFamily } from "./pricing-table";

// Default export: the route component. Lets main.tsx do
// `import CostOptimization from "../features/cost-optimization"`
// or pick named members via the same module specifier.
export { default } from "./CostOptimization";
