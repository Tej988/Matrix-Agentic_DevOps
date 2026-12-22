// Live infrastructure resources monitored by the Platform Watch module.
// Each resource has a current status; some have active issues with AI fix
// availability flagged.

import type { LiveResource } from "../components/ui/live-resource";

export const ADF_PIPELINES: LiveResource[] = [
  {
    id: "adf_001",
    kind: "ADF Pipeline",
    name: "pl_sap_bw_daily_delta",
    scope: "adf-northwind-prod · UK South · linked: SAP-BW-PROD",
    status: "incident",
    stat: { label: "Last run", value: "FAILED · 14m ago" },
    trend: [98, 100, 100, 96, 100, 0, 0],
    issue: {
      headline: "Linked service auth failed: Key Vault secret rotation broke ref. AI can re-bind.",
      aiCanFix: true,
      confidence: 0.93,
    },
  },
  {
    id: "adf_002",
    kind: "ADF Pipeline",
    name: "pl_oracle_ebs_ingestion",
    scope: "adf-northwind-prod · UK South · linked: ORA-EBS-PROD",
    status: "healthy",
    stat: { label: "Runs / day", value: "12" },
    trend: [100, 100, 100, 100, 100, 100, 100],
  },
  {
    id: "adf_003",
    kind: "ADF Pipeline",
    name: "pl_obiee_data_ingestion1",
    scope: "adf-northwind-prod · UK South",
    status: "degraded",
    stat: { label: "Latency p95", value: "21m ↑" },
    trend: [12, 13, 11, 14, 17, 18, 21],
    issue: {
      headline: "Activity duration drifted up 78% over 7d. Likely IR-side throttling.",
      aiCanFix: false,
    },
  },
  {
    id: "adf_004",
    kind: "ADF Pipeline",
    name: "pl_sftp_csv_daily_load",
    scope: "adf-northwind-prod · UK South",
    status: "healthy",
    stat: { label: "Files / day", value: "248" },
    trend: [240, 245, 252, 248, 251, 246, 248],
  },
];

export const DATABRICKS_RESOURCES: LiveResource[] = [
  {
    id: "dbw_001",
    kind: "Databricks Workspace",
    name: "adb-northwind-prd",
    scope: "Premium · UK South · UC enabled",
    status: "healthy",
    stat: { label: "Active jobs", value: "8 / 12" },
    trend: [10, 12, 11, 9, 10, 8, 8],
  },
  {
    id: "dbw_002",
    kind: "DAB Job",
    name: "lakehouse_bronze_to_silver",
    scope: "adb-northwind-prd · cluster-pool-app",
    status: "incident",
    stat: { label: "Last run", value: "FAILED 6m ago" },
    trend: [100, 100, 95, 90, 100, 100, 0],
    issue: {
      headline: "Cluster cold-start timeout (180s exceeded). AI can resize pool min_idle.",
      aiCanFix: true,
      confidence: 0.88,
    },
  },
  {
    id: "dbw_003",
    kind: "DLT Pipeline",
    name: "silver_curated_orders",
    scope: "adb-northwind-prd",
    status: "healthy",
    stat: { label: "Records / hr", value: "4.2M" },
    trend: [4.0, 4.1, 4.2, 4.0, 4.3, 4.1, 4.2],
  },
  {
    id: "dbw_004",
    kind: "Cluster Pool",
    name: "cluster-pool-app",
    scope: "adb-northwind-prd · D8s_v5",
    status: "degraded",
    stat: { label: "Idle time", value: "32% (high)" },
    trend: [22, 24, 28, 26, 30, 31, 32],
    issue: {
      headline: "Idle 32% over 7d ($1820/mo waste). FinOps recommends pause-resume schedule.",
      aiCanFix: false,
    },
  },
];

export const AKS_RESOURCES: LiveResource[] = [
  {
    id: "aks_001",
    kind: "AKS Cluster",
    name: "aks-app-1",
    scope: "rg-northwind-prod · UK South · 1.30",
    status: "incident",
    stat: { label: "Nodes", value: "8 / 8 (was 3)" },
    trend: [3, 3, 3, 3, 8, 8, 8],
    issue: {
      headline: "Auto-scaler stuck: scaled 3→8 at 02:14 UTC, never scaled back. AI can reset HPA.",
      aiCanFix: true,
      confidence: 0.91,
    },
  },
  {
    id: "aks_002",
    kind: "Deployment",
    name: "payments-api · prod",
    scope: "aks-app-1 · ns:app1",
    status: "healthy",
    stat: { label: "Pods", value: "6 / 6 ready" },
    trend: [6, 6, 6, 6, 6, 6, 6],
  },
  {
    id: "aks_003",
    kind: "Deployment",
    name: "orders-svc · prod",
    scope: "aks-app-1 · ns:app1",
    status: "degraded",
    stat: { label: "Pods", value: "4 / 6 ready" },
    trend: [6, 6, 6, 5, 4, 4, 4],
    issue: {
      headline: "2 pods in CrashLoopBackOff (envvar SECRET_KEY missing). AI guides human (T2 fix risky).",
      aiCanFix: false,
    },
  },
];

export const APP_SERVICE_RESOURCES: LiveResource[] = [
  {
    id: "app_001",
    kind: "App Service",
    name: "payments-web",
    scope: "P1v3 · UK South · slot:prod",
    status: "healthy",
    stat: { label: "Req / min", value: "1,240" },
    trend: [1100, 1150, 1180, 1240, 1220, 1280, 1240],
  },
  {
    id: "app_002",
    kind: "App Service",
    name: "partner-portal",
    scope: "P1v3 · Central India · slot:prod",
    status: "degraded",
    stat: { label: "Latency p95", value: "820 ms ↑" },
    trend: [200, 210, 280, 410, 540, 720, 820],
    issue: {
      headline: "Latency p95 4× baseline since 13:00. New deploy at 12:54 likely cause. AI can rollback slot.",
      aiCanFix: true,
      confidence: 0.84,
    },
  },
  {
    id: "app_003",
    kind: "Function App",
    name: "fn-webhook-receiver",
    scope: "Consumption · UK South",
    status: "healthy",
    stat: { label: "Invocations / hr", value: "8,420" },
    trend: [8200, 8300, 8400, 8350, 8420, 8500, 8420],
  },
];

export const VM_RESOURCES: LiveResource[] = [
  {
    id: "vm_001",
    kind: "VM",
    name: "vm-jump-uksouth",
    scope: "Standard_B2s · UK South",
    status: "healthy",
    stat: { label: "CPU avg", value: "8%" },
    trend: [9, 10, 8, 7, 9, 8, 8],
  },
  {
    id: "vm_002",
    kind: "VM Scale Set",
    name: "vmss-batch-runners",
    scope: "Standard_D4s_v5 × 4 · UK South",
    status: "incident",
    stat: { label: "Disk %", value: "94%" },
    trend: [78, 82, 86, 89, 92, 93, 94],
    issue: {
      headline: "Disk fills in ~6h at current rate. Likely runaway log volume. AI can rotate + truncate.",
      aiCanFix: true,
      confidence: 0.86,
    },
  },
  {
    id: "vm_003",
    kind: "VM",
    name: "vm-bastion",
    scope: "Standard_B1s · UK South",
    status: "paused",
    stat: { label: "State", value: "Stopped (cost saver)" },
    trend: [0, 0, 0, 0, 0, 0, 0],
  },
];

export interface PlatformService {
  id: string;
  name: string;
  resources: LiveResource[];
  description: string;
}

export const PLATFORM_SERVICES: PlatformService[] = [
  { id: "adf",         name: "Azure Data Factory",        resources: ADF_PIPELINES,        description: "Pipelines, datasets, linked services, triggers" },
  { id: "databricks",  name: "Databricks",                resources: DATABRICKS_RESOURCES, description: "Workspaces, DAB jobs, DLT pipelines, cluster pools" },
  { id: "aks",         name: "AKS",                       resources: AKS_RESOURCES,        description: "Clusters, node pools, deployments" },
  { id: "app-service", name: "App Service & Functions",   resources: APP_SERVICE_RESOURCES, description: "Web apps, function apps, slots" },
  { id: "vm",          name: "Compute (VMs)",             resources: VM_RESOURCES,         description: "Virtual machines and scale sets" },
];

// FinOps integration sources
export const FINOPS_SOURCES = [
  { id: "cost",    name: "Azure Cost Management",     apiLabel: "consumption.usage.list", cadence: "every 6h", status: "connected" as const, detail: "Daily spend per resource, tag, subscription" },
  { id: "advisor", name: "Azure Advisor",              apiLabel: "advisor.recommendations.list", cadence: "every 24h", status: "connected" as const, detail: "Cost + reliability recommendations" },
  { id: "monitor", name: "Azure Monitor",              apiLabel: "metrics.list", cadence: "every 1h", status: "connected" as const, detail: "CPU, memory, IOPS, throughput" },
  { id: "ri",      name: "Reservation Recommendations", apiLabel: "consumption.reservation.recommendations", cadence: "weekly", status: "connected" as const, detail: "1y / 3y RI sizing per SKU" },
  { id: "budget",  name: "Azure Budgets",              apiLabel: "consumption.budgets.list", cadence: "real-time", status: "connected" as const, detail: "Budget thresholds + alerts" },
  { id: "tags",    name: "Resource Graph (tags)",      apiLabel: "resources.list", cadence: "every 6h", status: "warning" as const, detail: "Tag coverage 81% — 312 resources untagged" },
];

export const FINOPS_PIPELINE = [
  { id: "ingest",   label: "Ingest",          subLabel: "All sources every 6h",                  icon: "store" as const },
  { id: "store",    label: "Persist",         subLabel: "Postgres + cold blob",                  icon: "store" as const },
  { id: "anomaly",  label: "Anomaly detect",  subLabel: "Rolling-baseline + percentile bands",   icon: "score" as const },
  { id: "rec",      label: "Recommend",       subLabel: "Sonnet 4.6 + playbook catalog",         icon: "process" as const },
  { id: "rank",     label: "Rank",            subLabel: "$ × confidence × (1 − risk)",            icon: "score" as const },
  { id: "notify",   label: "Surface",         subLabel: "Dashboard · Teams · email",             icon: "act" as const },
];

export const FINOPS_OUTPUTS = [
  { id: "dashboard", label: "Live cost dashboard",        subLabel: "Daily, by service / tag / env" },
  { id: "recs",      label: "Ranked optimization list",   subLabel: "$ saving / confidence / effort / risk" },
  { id: "alerts",    label: "Anomaly alerts",             subLabel: "Teams card on threshold breach" },
  { id: "weekly",    label: "Variance report (weekly)",   subLabel: "Estimated vs actual; feeds Architecture & Cost Validator" },
];
