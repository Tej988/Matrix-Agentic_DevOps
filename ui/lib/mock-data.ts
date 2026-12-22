// Mock data for the FinOps page (ui/pages/finops.tsx). The original
// version of this file held a ~750-line demo bundle for the
// pre-redesign prototype — module cards, recent-activity feeds, KPIs,
// pre-sales fixtures, PR lists, RCA reports, approval queues, audit
// entries. Almost all of it was dead by the time the new feature
// modules shipped (each module now ships with its own colocated
// data file under `ui/features/<module>/<module>-data.ts`).
//
// Cleanup commit kept only what the live `pages/finops.tsx` reads:
// the recommendations list, the cost-by-service breakdown, the daily
// spend series, and the anomaly feed. Everything else was removed.

export interface FinopsRecommendation {
  id: string;
  title: string;
  resource: string;
  category: "right-size" | "tier-change" | "schedule" | "reserved-instance" | "idle" | "delete";
  monthlySavingUsd: number;
  confidence: number;
  effort: "one-click" | "PR" | "manual" | "procurement";
  risk: "none" | "dev-only" | "review" | "commitment";
  evidence: string[];
  actionPreview: string;
}

export const FINOPS_RECOMMENDATIONS: FinopsRecommendation[] = [
  {
    id: "fop_001",
    title: "Right-size aks-app-1 node pool (D8s_v5 → D4s_v5)",
    resource: "rg-northwind-prod / aks-app-1 / nodepool-app",
    category: "right-size",
    monthlySavingUsd: 487,
    confidence: 0.91,
    effort: "PR",
    risk: "dev-only",
    evidence: [
      "CPU p95 over 21d = 22%",
      "Memory p95 over 21d = 31%",
      "No throttling events in observation window",
      "Workload schedule stable (no peak >50%)",
    ],
    actionPreview: `module "aks_nodepool_app" {
  source     = "./modules/aks-nodepool"
- vm_size    = "Standard_D8s_v5"
+ vm_size    = "Standard_D4s_v5"
  min_count  = 2
  max_count  = 6
}`,
  },
  {
    id: "fop_002",
    title: "Switch stsapadflogs to Cool storage tier",
    resource: "rg-northwind-data / stsapadflogs",
    category: "tier-change",
    monthlySavingUsd: 126,
    confidence: 0.95,
    effort: "one-click",
    risk: "none",
    evidence: [
      "0 reads in last 60 days",
      "Writes: 4 MB/day (append-only)",
      "Used as ADF activity log archive",
      "Total size: 312 GB · all blobs > 30d old",
    ],
    actionPreview: `azurerm_storage_account.stsapadflogs:
- access_tier = "Hot"
+ access_tier = "Cool"`,
  },
  {
    id: "fop_003",
    title: "Pause synapse-pool-warehouse outside business hours",
    resource: "rg-northwind-data / synws-prod / sqlpool-warehouse",
    category: "schedule",
    monthlySavingUsd: 1820,
    confidence: 0.87,
    effort: "PR",
    risk: "review",
    evidence: [
      "0 queries between 18:00–07:00 UK over 30d",
      "95% queries between 09:00–17:00 weekdays",
      "Currently paid 24/7 at DW400c",
      "Resume time: ≈ 60s (acceptable for first morning user)",
    ],
    actionPreview: `# new schedule
schedule:
  pause:  "0 18 * * 1-5"
  resume: "0 7  * * 1-5"
  weekend: paused`,
  },
  {
    id: "fop_004",
    title: "Increase Reserved Instance coverage 38% → 75%",
    resource: "subscription / sub-northwind-prod",
    category: "reserved-instance",
    monthlySavingUsd: 2340,
    confidence: 0.82,
    effort: "procurement",
    risk: "commitment",
    evidence: [
      "AKS + App Service baseline stable for 90+ days",
      "Forecasted growth: +8% next quarter (well within RI sizing)",
      "Current pay-as-you-go burn: $6,160/mo",
      "1-year RI savings: 38% effective",
    ],
    actionPreview: `Recommended RI plan (1-year, no upfront):
  • 6× D4s_v5  (AKS app pool)
  • 2× D8s_v5  (AKS data pool)
  • 4× P1v3    (App Service Premium)
Annual commitment: ≈ $84k · estimated saving: $28k`,
  },
  {
    id: "fop_005",
    title: "Delete idle dev cluster aks-dev-archived",
    resource: "rg-northwind-dev / aks-dev-archived",
    category: "idle",
    monthlySavingUsd: 312,
    confidence: 0.99,
    effort: "one-click",
    risk: "review",
    evidence: [
      "Last deploy: 2025-12-04 (5 months ago)",
      "Last user activity: 2026-01-18 (3 months ago)",
      "Owner: ex-employee (HR record closed 2026-02-01)",
      "No prod dependency",
    ],
    actionPreview: `Resources to remove:
  • azurerm_kubernetes_cluster.aks_dev_archived
  • azurerm_log_analytics_workspace.la_dev_archived
  • azurerm_storage_account.stdevarchived (392 MB)`,
  },
  {
    id: "fop_006",
    title: "Right-size Cosmos throughput for cosmos-events (1000 RU/s → 400 RU/s autoscale)",
    resource: "rg-northwind-prod / cosmos-events",
    category: "right-size",
    monthlySavingUsd: 78,
    confidence: 0.84,
    effort: "PR",
    risk: "dev-only",
    evidence: [
      "Peak RU consumption: 320 RU/s",
      "Average RU consumption: 110 RU/s",
      "Currently provisioned at fixed 1000 RU/s",
      "Autoscale 100–400 covers peak with 25% headroom",
    ],
    actionPreview: `azurerm_cosmosdb_sql_container.events:
- throughput = 1000
+ autoscale_settings { max_throughput = 400 }`,
  },
];

export interface CostByService {
  service: string;
  spendUsd: number;
  share: number;
  delta7d: number;
}

export const FINOPS_COST_BY_SERVICE: CostByService[] = [
  { service: "Azure Databricks",        spendUsd: 4280, share: 0.31, delta7d: 0.04 },
  { service: "Azure Synapse Analytics", spendUsd: 2940, share: 0.21, delta7d: -0.02 },
  { service: "Azure Kubernetes Service", spendUsd: 2120, share: 0.15, delta7d: 0.08 },
  { service: "Azure Storage",           spendUsd: 1480, share: 0.11, delta7d: 0.01 },
  { service: "Azure SQL Database",      spendUsd: 1080, share: 0.08, delta7d: 0.0 },
  { service: "App Service",             spendUsd: 740,  share: 0.05, delta7d: -0.01 },
  { service: "Cosmos DB",               spendUsd: 540,  share: 0.04, delta7d: 0.03 },
  { service: "Other",                   spendUsd: 624,  share: 0.05, delta7d: 0.0 },
];

export const FINOPS_DAILY_SPEND = [
  410, 432, 428, 470, 488, 460, 502, 520, 514, 538, 528, 546, 562, 580, 575, 568, 612, 624, 618, 642, 660, 656, 678, 690, 712, 728, 745, 762, 776, 790,
];

export interface FinopsAnomaly {
  id: string;
  ts: string;
  resource: string;
  message: string;
  severity: "warn" | "alert";
}

export const FINOPS_ANOMALIES: FinopsAnomaly[] = [
  {
    id: "an_001",
    ts: new Date(Date.now() - 1000 * 60 * 60 * 3).toISOString(),
    resource: "Azure Kubernetes Service · aks-app-1",
    message: "AKS spend up 41% vs 7-day avg. Cluster scaled from 3→8 nodes at 02:14 UTC and never scaled back.",
    severity: "alert",
  },
  {
    id: "an_002",
    ts: new Date(Date.now() - 1000 * 60 * 60 * 18).toISOString(),
    resource: "New service · Azure OpenAI",
    message: "First-time spend detected: $84/day on OpenAI in eastus2. No tag on resource.",
    severity: "warn",
  },
];
