// Static realistic 2026 list prices (East US / us-east-1 reference).
//
// We deliberately ship STATIC pricing rather than a live fetch. Reasons:
//   1. Demo honesty. Live SKU pricing through the Azure Retail / AWS
//      Pricing APIs requires CORS-friendly auth and isn't deterministic
//      per environment; an unreachable API on stage is a worse demo than
//      a defensible static estimate.
//   2. Operators dispute exact $ figures all the time. We need
//      order-of-magnitude correctness; the methodology section in the
//      module surfaces every assumption so the conversation is
//      "is this within 20%?", not "where did this come from?".
//   3. List price, no negotiated discount, no spot, no support. The
//      reservation / savings-plan recommendations in
//      `recommendations.ts` are computed off these list prices.
//
// Each entry's `notes` field carries the assumption (region, hours,
// SKU baseline, etc) so the Methodology tab can quote it verbatim.
//
// GCP is intentionally absent — left for the next pass when GCP joins
// the cost story. The schema is identical so adding entries is purely
// additive; estimator.ts is cloud-aware and falls back to
// `unknownResources` rather than crashing on a missing cloud.

export type ResourceFamily =
  | "compute" | "data" | "storage" | "ai"
  | "network" | "security" | "integration" | "monitoring";

export interface PriceEntry {
  /** Cloud this entry applies to. AWS + Azure today; GCP is a TODO seam. */
  cloud: "azure" | "aws";
  /** Matches the canonical key in `arch-editor/stencil-catalog.ts`. The
   *  estimator does the `lookupStencil(svc.name).key` resolution. */
  stencilKey: string;
  /** Cost-grouping family — drives top-resources panel and rightsizing
   *  buckets. Roughly aligned with `ServiceKind` from types.ts but with
   *  an explicit `data` vs `storage` split so storage lifecycle
   *  recommendations can target the right entries. */
  resourceFamily: ResourceFamily;
  /** The baseline SKU we're pricing — quoted in the Methodology view. */
  defaultSku: string;
  /** Monthly USD per `unit`. The estimator multiplies by env-scaled
   *  service count (and PROD = 1.0× for compute/data, 0.5× for
   *  storage; see env-scaling notes in estimator.ts). */
  monthlyUsdPerUnit: number;
  /** What "one unit" means. The estimator currently treats every
   *  service node as one unit unless it can extract a config-driven
   *  count from `svc.config` (node_count, capacity, etc) — for v1 the
   *  simpler unit-per-node model is honest and predictable. */
  unit: "node-month" | "instance-month" | "gb-month" | "request-million" | "fixed";
  /** Surfaced in the Methodology tab — pricing assumption per entry. */
  notes?: string;
  /** Reserved-instance / committed-use discounts. Recommendations.ts
   *  multiplies the entry's monthly by `oneYear` (e.g. 0.30 = 30% off
   *  list when committed for 1 year). Three-year discounts are
   *  recommended only above a higher monthly-spend threshold. */
  riDiscount?: { oneYear: number; threeYear: number };
  /** Smaller SKU candidate — fuels rightsizing recommendations.
   *  Savings = monthlyUsdPerUnit - smallerSku.monthlyUsdPerUnit. */
  smallerSku?: { sku: string; monthlyUsdPerUnit: number };
}

// ─── Azure (East US, list, 730h/month basis) ─────────────────────────
//
// Sources cross-checked against the Azure pricing calculator on
// 2026-06-29. Values are rounded to defensible ballparks rather than
// quoted to the cent; the calculator itself varies the same numbers
// by region by 5-15%.
const AZURE: PriceEntry[] = [
  {
    cloud: "azure", stencilKey: "aks", resourceFamily: "compute",
    defaultSku: "Standard_D4s_v5 · 3 nodes", monthlyUsdPerUnit: 480,
    unit: "node-month",
    notes: "AKS control plane free in Standard tier; node pool of 3× D4s_v5 @ ~$160/node/mo (East US, 730h).",
    riDiscount: { oneYear: 0.32, threeYear: 0.55 },
    smallerSku: { sku: "Standard_D2s_v5 · 3 nodes", monthlyUsdPerUnit: 240 },
  },
  {
    cloud: "azure", stencilKey: "app_service", resourceFamily: "compute",
    defaultSku: "P1v3 · Linux", monthlyUsdPerUnit: 145,
    unit: "instance-month",
    notes: "App Service Premium v3 P1v3 (2 vCPU / 8 GB) Linux, East US, 730h.",
    riDiscount: { oneYear: 0.28, threeYear: 0.51 },
    smallerSku: { sku: "P0v3", monthlyUsdPerUnit: 73 },
  },
  {
    cloud: "azure", stencilKey: "app_service_environment", resourceFamily: "compute",
    defaultSku: "ASEv3 · I1v2 stamp", monthlyUsdPerUnit: 1020,
    unit: "fixed",
    notes: "App Service Environment v3 stamp fee + 1× I1v2 instance. Fixed regardless of inner app count.",
    riDiscount: { oneYear: 0.30, threeYear: 0.55 },
  },
  {
    cloud: "azure", stencilKey: "functions", resourceFamily: "compute",
    defaultSku: "Premium EP1", monthlyUsdPerUnit: 168,
    unit: "instance-month",
    notes: "Functions Premium EP1 (1 vCPU / 3.5 GB), 730h. Consumption SKU would be near-zero but unsuitable for VNet-integrated production.",
    riDiscount: { oneYear: 0.20, threeYear: 0.40 },
    smallerSku: { sku: "Consumption", monthlyUsdPerUnit: 12 },
  },
  {
    cloud: "azure", stencilKey: "container_apps", resourceFamily: "compute",
    defaultSku: "Consumption · 1 vCPU · 2 GB · always-on", monthlyUsdPerUnit: 75,
    unit: "instance-month",
    notes: "ACA consumption with min-replicas=1 to avoid cold start, 730h × $0.000024/vCPU-s × 2.",
  },
  {
    cloud: "azure", stencilKey: "container_instances", resourceFamily: "compute",
    defaultSku: "1 vCPU · 1.5 GB · always-on", monthlyUsdPerUnit: 51,
    unit: "instance-month",
    notes: "ACI 1 vCPU / 1.5 GB Linux, 730h. Per-second billing; we assume always-on.",
  },
  {
    cloud: "azure", stencilKey: "vm", resourceFamily: "compute",
    defaultSku: "Standard_D4s_v5", monthlyUsdPerUnit: 175,
    unit: "instance-month",
    notes: "Standard_D4s_v5 (4 vCPU / 16 GB) Linux PAYG, East US, 730h.",
    riDiscount: { oneYear: 0.35, threeYear: 0.60 },
    smallerSku: { sku: "Standard_D2s_v5", monthlyUsdPerUnit: 88 },
  },
  {
    cloud: "azure", stencilKey: "vmss", resourceFamily: "compute",
    defaultSku: "Standard_D4s_v5 · 3 instances", monthlyUsdPerUnit: 525,
    unit: "instance-month",
    notes: "VMSS of 3× D4s_v5; reservations apply per-instance.",
    riDiscount: { oneYear: 0.35, threeYear: 0.60 },
    smallerSku: { sku: "Standard_D2s_v5 · 3", monthlyUsdPerUnit: 264 },
  },
  {
    cloud: "azure", stencilKey: "sql_database", resourceFamily: "data",
    defaultSku: "S3 · 100 DTU", monthlyUsdPerUnit: 150,
    unit: "instance-month",
    notes: "Azure SQL DB DTU model, Standard S3 (100 DTU, 250 GB). vCore model differs by ~10%.",
    riDiscount: { oneYear: 0.27, threeYear: 0.47 },
    smallerSku: { sku: "S1 · 20 DTU", monthlyUsdPerUnit: 30 },
  },
  {
    cloud: "azure", stencilKey: "sql_managed_instance", resourceFamily: "data",
    defaultSku: "GP · 4 vCore · 32 GB", monthlyUsdPerUnit: 730,
    unit: "instance-month",
    notes: "SQL Managed Instance General Purpose, 4 vCore Gen5, includes 32 GB storage.",
    riDiscount: { oneYear: 0.30, threeYear: 0.55 },
  },
  {
    cloud: "azure", stencilKey: "postgresql", resourceFamily: "data",
    defaultSku: "Flexible · B_Standard_B2ms", monthlyUsdPerUnit: 88,
    unit: "instance-month",
    notes: "Postgres Flexible Server burstable B2ms (2 vCPU / 8 GB), 32 GB premium storage.",
    riDiscount: { oneYear: 0.28, threeYear: 0.51 },
    smallerSku: { sku: "B1ms", monthlyUsdPerUnit: 31 },
  },
  {
    cloud: "azure", stencilKey: "mysql", resourceFamily: "data",
    defaultSku: "Flexible · B_Standard_B2ms", monthlyUsdPerUnit: 88,
    unit: "instance-month",
    notes: "MySQL Flexible Server burstable B2ms, 32 GB storage.",
    riDiscount: { oneYear: 0.28, threeYear: 0.51 },
    smallerSku: { sku: "B1ms", monthlyUsdPerUnit: 31 },
  },
  {
    cloud: "azure", stencilKey: "cosmos_db", resourceFamily: "data",
    defaultSku: "400 RU/s provisioned · multi-region off", monthlyUsdPerUnit: 24,
    unit: "instance-month",
    notes: "Cosmos DB SQL API, 400 RU/s baseline (~$0.008/100 RU/s/hr × 730h). Multi-region writes would 3-5× this.",
    riDiscount: { oneYear: 0.20, threeYear: 0.40 },
  },
  {
    cloud: "azure", stencilKey: "redis", resourceFamily: "data",
    defaultSku: "C1 Standard · 1 GB", monthlyUsdPerUnit: 75,
    unit: "instance-month",
    notes: "Azure Cache for Redis C1 Standard (1 GB).",
    riDiscount: { oneYear: 0.20, threeYear: 0.40 },
    smallerSku: { sku: "C0 Standard · 250 MB", monthlyUsdPerUnit: 17 },
  },
  {
    cloud: "azure", stencilKey: "databricks", resourceFamily: "data",
    defaultSku: "Premium · Standard_DS3_v2 · 4 worker DBU", monthlyUsdPerUnit: 1850,
    unit: "instance-month",
    notes: "Databricks Premium workspace, jobs cluster on 4× DS3_v2, ~50% utilisation, includes DBU + VM cost.",
    riDiscount: { oneYear: 0.32, threeYear: 0.55 },
  },
  {
    cloud: "azure", stencilKey: "synapse", resourceFamily: "data",
    defaultSku: "DW100c · serverless on", monthlyUsdPerUnit: 1150,
    unit: "instance-month",
    notes: "Synapse dedicated SQL pool DW100c (~$1.20/h) + minor serverless SQL query cost.",
    riDiscount: { oneYear: 0.30, threeYear: 0.50 },
  },
  {
    cloud: "azure", stencilKey: "storage_account", resourceFamily: "storage",
    defaultSku: "LRS Hot · 500 GB", monthlyUsdPerUnit: 11,
    unit: "gb-month",
    notes: "Storage Account StorageV2 LRS hot tier, 500 GB @ $0.021/GB/mo. Excludes egress + transaction ops.",
  },
  {
    cloud: "azure", stencilKey: "adls_gen2", resourceFamily: "storage",
    defaultSku: "LRS Hot · 1 TB", monthlyUsdPerUnit: 21,
    unit: "gb-month",
    notes: "ADLS Gen2 hierarchical namespace, LRS hot, 1 TB @ $0.021/GB. Excludes namespace ops cost (~$0.05/M).",
  },
  {
    cloud: "azure", stencilKey: "container_registry", resourceFamily: "storage",
    defaultSku: "Premium", monthlyUsdPerUnit: 50,
    unit: "instance-month",
    notes: "ACR Premium tier fixed price (~$1.667/day) — required for geo-replication + private link.",
  },
  {
    cloud: "azure", stencilKey: "azure_openai", resourceFamily: "ai",
    defaultSku: "S0 · GPT-4o · 1M prompt + 200K completion tokens/day", monthlyUsdPerUnit: 420,
    unit: "request-million",
    notes: "Azure OpenAI S0 PAYG, GPT-4o blended $2.50/M input + $10/M output assumed at 1M+200K daily.",
  },
  {
    cloud: "azure", stencilKey: "ai_foundry", resourceFamily: "ai",
    defaultSku: "Hub · Standard", monthlyUsdPerUnit: 290,
    unit: "instance-month",
    notes: "AI Foundry hub baseline (workspace + storage + key vault); excludes model deployments.",
  },
  {
    cloud: "azure", stencilKey: "ai_search", resourceFamily: "ai",
    defaultSku: "Standard S1 · 1 replica · 1 partition", monthlyUsdPerUnit: 250,
    unit: "instance-month",
    notes: "AI Search S1 baseline (~$0.34/hr × 730h). Scaling SUs is linear.",
    riDiscount: { oneYear: 0.25, threeYear: 0.45 },
  },
  {
    cloud: "azure", stencilKey: "key_vault", resourceFamily: "security",
    defaultSku: "Standard · 100K ops", monthlyUsdPerUnit: 3,
    unit: "instance-month",
    notes: "Key Vault standard tier; $0.03 per 10K transactions, plus HSM keys would add ~$1/key/mo.",
  },
  {
    cloud: "azure", stencilKey: "azure_firewall", resourceFamily: "security",
    defaultSku: "Standard", monthlyUsdPerUnit: 920,
    unit: "fixed",
    notes: "Azure Firewall Standard ($1.25/hr) + data processing assumed at 1 TB/mo ($0.016/GB).",
    smallerSku: { sku: "Basic", monthlyUsdPerUnit: 295 },
  },
  {
    cloud: "azure", stencilKey: "bastion", resourceFamily: "security",
    defaultSku: "Standard", monthlyUsdPerUnit: 144,
    unit: "fixed",
    notes: "Azure Bastion Standard (~$0.20/hr × 730h). Basic SKU is cheaper but lacks scale units.",
    smallerSku: { sku: "Basic", monthlyUsdPerUnit: 102 },
  },
  {
    cloud: "azure", stencilKey: "application_gateway", resourceFamily: "network",
    defaultSku: "WAF_v2 · 2 capacity units", monthlyUsdPerUnit: 270,
    unit: "instance-month",
    notes: "App Gateway WAF_v2 fixed ($0.443/hr) + 2 capacity units ($0.0144/CU-hr). Excludes data processing.",
  },
  {
    cloud: "azure", stencilKey: "front_door", resourceFamily: "network",
    defaultSku: "Premium · 1 endpoint · 100 GB egress", monthlyUsdPerUnit: 365,
    unit: "fixed",
    notes: "Front Door Premium base ($330/mo) + ~$0.20/GB outbound at modest volume.",
  },
  {
    cloud: "azure", stencilKey: "vpn_gateway", resourceFamily: "network",
    defaultSku: "VpnGw2", monthlyUsdPerUnit: 360,
    unit: "instance-month",
    notes: "VPN Gateway VpnGw2 (~$0.49/hr × 730h). Active-active doubles it.",
    smallerSku: { sku: "VpnGw1", monthlyUsdPerUnit: 140 },
  },
  {
    cloud: "azure", stencilKey: "expressroute_gateway", resourceFamily: "network",
    defaultSku: "Standard", monthlyUsdPerUnit: 365,
    unit: "instance-month",
    notes: "ER Gateway Standard SKU. Excludes the circuit cost itself (separately billed by carrier).",
  },
  {
    cloud: "azure", stencilKey: "load_balancer", resourceFamily: "network",
    defaultSku: "Standard · 1 rule", monthlyUsdPerUnit: 21,
    unit: "instance-month",
    notes: "Standard LB ~$0.025/hr base + $0.005/rule/hr × 730h. Basic LB free but EOL Sep 2025.",
  },
  {
    cloud: "azure", stencilKey: "api_management", resourceFamily: "integration",
    defaultSku: "Developer · 1 unit", monthlyUsdPerUnit: 50,
    unit: "instance-month",
    notes: "APIM Developer SKU — no SLA. Standard would be ~$700/mo; Premium ~$2900/mo per unit.",
    smallerSku: { sku: "Consumption", monthlyUsdPerUnit: 3 },
  },
  {
    cloud: "azure", stencilKey: "service_bus", resourceFamily: "integration",
    defaultSku: "Standard · 1M ops", monthlyUsdPerUnit: 11,
    unit: "request-million",
    notes: "Service Bus Standard tier, includes 12.5M ops/mo. Premium ~$685/MU/mo.",
  },
  {
    cloud: "azure", stencilKey: "event_hubs", resourceFamily: "integration",
    defaultSku: "Standard · 1 TU", monthlyUsdPerUnit: 22,
    unit: "instance-month",
    notes: "Event Hubs Standard, 1 throughput unit (~$0.03/hr). Capture would add a few $.",
  },
  {
    cloud: "azure", stencilKey: "data_factory", resourceFamily: "integration",
    defaultSku: "ADF · 100 pipeline runs + 5 IR-hr", monthlyUsdPerUnit: 95,
    unit: "instance-month",
    notes: "ADF orchestration $1/1k activity runs + integration runtime; assumes modest weekday workload.",
  },
  {
    cloud: "azure", stencilKey: "log_analytics", resourceFamily: "monitoring",
    defaultSku: "Pay-as-you-go · 30 GB/mo ingest · 30d retention", monthlyUsdPerUnit: 75,
    unit: "gb-month",
    notes: "Log Analytics ~$2.30/GB ingested + free 5 GB. Commitment tiers cheaper at scale.",
  },
  {
    cloud: "azure", stencilKey: "app_insights", resourceFamily: "monitoring",
    defaultSku: "30 GB/mo telemetry", monthlyUsdPerUnit: 70,
    unit: "gb-month",
    notes: "App Insights uses Log Analytics under the hood; assumes 30 GB telemetry.",
  },
];

// ─── AWS (us-east-1, list, 730h/month basis) ─────────────────────────
const AWS: PriceEntry[] = [
  {
    cloud: "aws", stencilKey: "ec2", resourceFamily: "compute",
    defaultSku: "m5.large · Linux on-demand", monthlyUsdPerUnit: 70,
    unit: "instance-month",
    notes: "m5.large $0.096/hr × 730h, Linux on-demand, us-east-1.",
    riDiscount: { oneYear: 0.40, threeYear: 0.62 },
    smallerSku: { sku: "t3.medium", monthlyUsdPerUnit: 30 },
  },
  {
    cloud: "aws", stencilKey: "eks", resourceFamily: "compute",
    defaultSku: "Control plane + 3× m5.large", monthlyUsdPerUnit: 283,
    unit: "node-month",
    notes: "EKS cluster $0.10/hr ($73/mo) + 3× m5.large node group ($210/mo).",
    riDiscount: { oneYear: 0.40, threeYear: 0.62 },
    smallerSku: { sku: "Control plane + 3× t3.medium", monthlyUsdPerUnit: 163 },
  },
  {
    cloud: "aws", stencilKey: "ecs", resourceFamily: "compute",
    defaultSku: "ECS on Fargate · 1 vCPU · 2 GB · 1 task", monthlyUsdPerUnit: 36,
    unit: "instance-month",
    notes: "Fargate $0.04048/vCPU-hr + $0.004445/GB-hr × 730h, 1 task always-on.",
  },
  {
    cloud: "aws", stencilKey: "fargate", resourceFamily: "compute",
    defaultSku: "1 vCPU · 2 GB · 1 task", monthlyUsdPerUnit: 36,
    unit: "instance-month",
    notes: "Same Fargate pricing as ECS; standalone Fargate stencil for ECS task-only flows.",
  },
  {
    cloud: "aws", stencilKey: "lambda", resourceFamily: "compute",
    defaultSku: "1M requests · 400K GB-s", monthlyUsdPerUnit: 8,
    unit: "request-million",
    notes: "Lambda $0.20/M req + $0.0000166667/GB-s; assumes 1M req × 1 GB × 400 ms avg.",
  },
  {
    cloud: "aws", stencilKey: "batch", resourceFamily: "compute",
    defaultSku: "Managed compute env · m5.large × 50% utilisation", monthlyUsdPerUnit: 35,
    unit: "instance-month",
    notes: "Batch itself free; underlying EC2 (m5.large) priced at half-month equivalent.",
  },
  {
    cloud: "aws", stencilKey: "rds", resourceFamily: "data",
    defaultSku: "Postgres · db.m5.large · 100 GB gp3 · Single-AZ", monthlyUsdPerUnit: 156,
    unit: "instance-month",
    notes: "RDS Postgres db.m5.large $0.192/hr + 100 GB gp3 $0.115/GB. Multi-AZ ~2×.",
    riDiscount: { oneYear: 0.40, threeYear: 0.65 },
    smallerSku: { sku: "db.t3.medium · 100 GB", monthlyUsdPerUnit: 72 },
  },
  {
    cloud: "aws", stencilKey: "aurora", resourceFamily: "data",
    defaultSku: "Postgres · db.r6g.large · 100 GB storage", monthlyUsdPerUnit: 220,
    unit: "instance-month",
    notes: "Aurora Postgres db.r6g.large ($0.25/hr) + ~$0.10/GB storage × 100 GB. I/O extra.",
    riDiscount: { oneYear: 0.38, threeYear: 0.60 },
  },
  {
    cloud: "aws", stencilKey: "dynamodb", resourceFamily: "data",
    defaultSku: "On-demand · 10M reads + 1M writes · 25 GB", monthlyUsdPerUnit: 18,
    unit: "request-million",
    notes: "DynamoDB on-demand $0.25/M reads + $1.25/M writes + $0.25/GB. Provisioned + auto-scaling typically cheaper at scale.",
  },
  {
    cloud: "aws", stencilKey: "elasticache", resourceFamily: "data",
    defaultSku: "Redis · cache.t3.medium · 1 node", monthlyUsdPerUnit: 50,
    unit: "instance-month",
    notes: "ElastiCache Redis cache.t3.medium $0.068/hr. Cluster mode multiplies by node count.",
    riDiscount: { oneYear: 0.30, threeYear: 0.55 },
    smallerSku: { sku: "cache.t3.micro", monthlyUsdPerUnit: 12 },
  },
  {
    cloud: "aws", stencilKey: "redshift", resourceFamily: "data",
    defaultSku: "dc2.large · 2 nodes", monthlyUsdPerUnit: 365,
    unit: "instance-month",
    notes: "Redshift dc2.large $0.25/node/hr × 2 nodes. RA3 nodes price-per-node ~3× but with separate storage.",
    riDiscount: { oneYear: 0.42, threeYear: 0.67 },
  },
  {
    cloud: "aws", stencilKey: "documentdb", resourceFamily: "data",
    defaultSku: "db.r6g.large · 1 instance · 100 GB", monthlyUsdPerUnit: 230,
    unit: "instance-month",
    notes: "DocumentDB db.r6g.large $0.277/hr + ~$0.10/GB-mo storage.",
    riDiscount: { oneYear: 0.40, threeYear: 0.65 },
  },
  {
    cloud: "aws", stencilKey: "s3", resourceFamily: "storage",
    defaultSku: "Standard · 1 TB · 1M PUT + 10M GET", monthlyUsdPerUnit: 28,
    unit: "gb-month",
    notes: "S3 Standard $0.023/GB-mo + $0.005/1k PUT + $0.0004/1k GET. Lifecycle to IA at 30d would cut ~40%.",
  },
  {
    cloud: "aws", stencilKey: "ebs", resourceFamily: "storage",
    defaultSku: "gp3 · 500 GB", monthlyUsdPerUnit: 40,
    unit: "gb-month",
    notes: "EBS gp3 $0.08/GB-mo for storage; baseline IOPS/throughput included.",
  },
  {
    cloud: "aws", stencilKey: "efs", resourceFamily: "storage",
    defaultSku: "Standard · 200 GB", monthlyUsdPerUnit: 60,
    unit: "gb-month",
    notes: "EFS Standard $0.30/GB-mo. IA tier (after 30 days) drops to $0.025/GB-mo.",
  },
  {
    cloud: "aws", stencilKey: "glacier", resourceFamily: "storage",
    defaultSku: "Deep Archive · 1 TB", monthlyUsdPerUnit: 1,
    unit: "gb-month",
    notes: "S3 Glacier Deep Archive $0.00099/GB-mo. Retrieval fees can dominate at scale.",
  },
  {
    cloud: "aws", stencilKey: "alb", resourceFamily: "network",
    defaultSku: "ALB · 1 LCU avg", monthlyUsdPerUnit: 22,
    unit: "instance-month",
    notes: "ALB $0.0225/hr fixed + $0.008/LCU-hr; assumes 1 LCU average.",
  },
  {
    cloud: "aws", stencilKey: "cloudfront", resourceFamily: "network",
    defaultSku: "100 GB egress · 1M requests", monthlyUsdPerUnit: 9,
    unit: "gb-month",
    notes: "CloudFront $0.085/GB first 10 TB to NA/EU + $0.01/10k HTTPS req. Free tier covers 1 TB/mo.",
  },
  {
    cloud: "aws", stencilKey: "route53", resourceFamily: "network",
    defaultSku: "1 hosted zone · 1M queries", monthlyUsdPerUnit: 1,
    unit: "fixed",
    notes: "Route 53 $0.50/zone/mo + $0.40/M queries. Health checks extra.",
  },
  {
    cloud: "aws", stencilKey: "api_gateway", resourceFamily: "integration",
    defaultSku: "REST · 5M calls", monthlyUsdPerUnit: 18,
    unit: "request-million",
    notes: "API Gateway REST $3.50/M calls; HTTP API ~70% cheaper.",
  },
  {
    cloud: "aws", stencilKey: "iam", resourceFamily: "security",
    defaultSku: "IAM (free)", monthlyUsdPerUnit: 0,
    unit: "fixed",
    notes: "IAM has no service charge — listed here so the estimator doesn't tag it as unknown.",
  },
  {
    cloud: "aws", stencilKey: "kms", resourceFamily: "security",
    defaultSku: "1 CMK · 100K ops", monthlyUsdPerUnit: 4,
    unit: "instance-month",
    notes: "KMS $1/CMK/mo + $0.03/10k requests; assumes 100k ops.",
  },
  {
    cloud: "aws", stencilKey: "secrets_manager", resourceFamily: "security",
    defaultSku: "1 secret · 10K rotations", monthlyUsdPerUnit: 1,
    unit: "instance-month",
    notes: "Secrets Manager $0.40/secret/mo + $0.05/10k API calls.",
  },
  {
    cloud: "aws", stencilKey: "waf", resourceFamily: "security",
    defaultSku: "1 web ACL · 10M req · 2 rules", monthlyUsdPerUnit: 17,
    unit: "instance-month",
    notes: "WAF $5/ACL + $1/rule + $0.60/M requests. AWS Shield Standard included; Advanced separate.",
  },
  {
    cloud: "aws", stencilKey: "sagemaker", resourceFamily: "ai",
    defaultSku: "ml.t3.medium real-time endpoint", monthlyUsdPerUnit: 41,
    unit: "instance-month",
    notes: "SageMaker real-time inference ml.t3.medium $0.056/hr × 730h. Training/notebooks priced separately.",
  },
  {
    cloud: "aws", stencilKey: "bedrock", resourceFamily: "ai",
    defaultSku: "Claude Haiku · 50M input + 10M output tokens", monthlyUsdPerUnit: 75,
    unit: "request-million",
    notes: "Bedrock on-demand Haiku $0.25/M input + $1.25/M output; rough demo-month volume.",
  },
  {
    cloud: "aws", stencilKey: "sns", resourceFamily: "integration",
    defaultSku: "1M publishes + 10M HTTP deliveries", monthlyUsdPerUnit: 6,
    unit: "request-million",
    notes: "SNS $0.50/M publishes + $0.60/M HTTP deliveries.",
  },
  {
    cloud: "aws", stencilKey: "sqs", resourceFamily: "integration",
    defaultSku: "Standard · 10M requests", monthlyUsdPerUnit: 4,
    unit: "request-million",
    notes: "SQS Standard $0.40/M requests (first 1M free). FIFO 25% more.",
  },
  {
    cloud: "aws", stencilKey: "eventbridge", resourceFamily: "integration",
    defaultSku: "1M custom events", monthlyUsdPerUnit: 1,
    unit: "request-million",
    notes: "EventBridge $1/M custom events; AWS-source events free.",
  },
  {
    cloud: "aws", stencilKey: "step_functions", resourceFamily: "integration",
    defaultSku: "Standard · 100k state transitions", monthlyUsdPerUnit: 3,
    unit: "request-million",
    notes: "Step Functions Standard $25/M transitions; Express workflows cheaper for high-throughput.",
  },
  {
    cloud: "aws", stencilKey: "cloudwatch", resourceFamily: "monitoring",
    defaultSku: "10 GB logs + 100 custom metrics", monthlyUsdPerUnit: 35,
    unit: "gb-month",
    notes: "CloudWatch $0.50/GB ingest + $0.30/metric/mo. Long-retention logs to S3 are cheaper.",
  },
  {
    cloud: "aws", stencilKey: "cloudtrail", resourceFamily: "monitoring",
    defaultSku: "Management events (free) + 1 trail data events", monthlyUsdPerUnit: 10,
    unit: "gb-month",
    notes: "CloudTrail management events free; data events $0.10/100k. Storage is separate S3 charge.",
  },
  {
    cloud: "aws", stencilKey: "direct_connect", resourceFamily: "network",
    defaultSku: "1 Gbps dedicated port", monthlyUsdPerUnit: 219,
    unit: "instance-month",
    notes: "Direct Connect dedicated 1 Gbps $0.30/hr × 730h + outbound data transfer extra.",
  },
];

// ─── TODO: GCP — left for the next pass. The schema is identical and
//   the estimator falls back to `unknownResources` when no entry is
//   found, so adding GCP entries here is purely additive. Stencil
//   keys to populate first: compute_engine, gke, cloud_run,
//   cloud_functions, cloud_storage, cloud_sql, bigquery, spanner,
//   memorystore, gcp_vpc, cloud_load_balancing, cloud_kms, vertex_ai,
//   pub_sub, cloud_monitoring, cloud_logging.

export const PRICING: PriceEntry[] = [...AZURE, ...AWS];

// ─── Lookup index ────────────────────────────────────────────────────
//
// O(1) lookup keyed by `${cloud}:${stencilKey}`. Constructed once at
// module load — PRICING is a static const so this never goes stale.
const BY_KEY: Map<string, PriceEntry> = (() => {
  const m = new Map<string, PriceEntry>();
  for (const e of PRICING) m.set(`${e.cloud}:${e.stencilKey}`, e);
  return m;
})();

export function lookupPrice(cloud: "azure" | "aws", stencilKey: string): PriceEntry | null {
  return BY_KEY.get(`${cloud}:${stencilKey}`) ?? null;
}

/** Counts for the Methodology view. Single source of truth so the UI
 *  doesn't drift from the actual array length. */
export const PRICING_COUNTS = {
  azure: AZURE.length,
  aws: AWS.length,
  total: PRICING.length,
};
