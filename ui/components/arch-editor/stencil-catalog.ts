// Frontend mirror of backend stencil catalogs for Azure, AWS, and GCP.
// Keep this list in sync with the backend YAMLs — the validator there is
// the ultimate source of truth for "is this service name allowed", but the
// alias resolution here must agree, otherwise users see "saved" but the
// validator flags UNKNOWN_SERVICE.

import type { Cloud, ServiceKind, SubnetPurpose } from "./types";

export type StencilEntry = {
  key: string;
  cloud: Cloud;
  display: string;
  aliases: string[];
  kind: ServiceKind;
  defaultSubnetPurpose: SubnetPurpose;
};

export const CLOUD_LABEL: Record<Cloud, string> = {
  azure: "Azure",
  aws: "AWS",
  gcp: "GCP",
};

export const CLOUD_COLOR: Record<Cloud, string> = {
  azure: "#0078d4",
  aws: "#ff9900",
  gcp: "#4285f4",
};

// ─── Azure ───────────────────────────────────────────────────────────
const AZURE: StencilEntry[] = [
  { key: "app_service", cloud: "azure", display: "App Service", aliases: ["azure app service", "appservice", "web app"], kind: "compute", defaultSubnetPurpose: "app" },
  { key: "app_service_environment", cloud: "azure", display: "App Service Environment", aliases: ["ase", "asev3"], kind: "compute", defaultSubnetPurpose: "app" },
  { key: "aks", cloud: "azure", display: "Azure Kubernetes Service", aliases: ["aks", "kubernetes service"], kind: "compute", defaultSubnetPurpose: "app" },
  { key: "container_apps", cloud: "azure", display: "Azure Container Apps", aliases: ["container apps", "aca"], kind: "compute", defaultSubnetPurpose: "app" },
  { key: "container_instances", cloud: "azure", display: "Azure Container Instances", aliases: ["aci"], kind: "compute", defaultSubnetPurpose: "app" },
  { key: "container_registry", cloud: "azure", display: "Azure Container Registry", aliases: ["acr", "container registry", "azure container registry"], kind: "storage", defaultSubnetPurpose: "app" },
  { key: "functions", cloud: "azure", display: "Azure Functions", aliases: ["functions", "function app"], kind: "compute", defaultSubnetPurpose: "app" },
  { key: "vm", cloud: "azure", display: "Virtual Machine", aliases: ["vm", "azure vm"], kind: "compute", defaultSubnetPurpose: "app" },
  { key: "vmss", cloud: "azure", display: "Virtual Machine Scale Set", aliases: ["vmss"], kind: "compute", defaultSubnetPurpose: "app" },
  { key: "sap_on_azure", cloud: "azure", display: "SAP on Azure VMs", aliases: ["sap-on-azure"], kind: "compute", defaultSubnetPurpose: "app" },
  { key: "sql_database", cloud: "azure", display: "Azure SQL Database", aliases: ["sql database", "azure sql"], kind: "data", defaultSubnetPurpose: "data" },
  { key: "sql_managed_instance", cloud: "azure", display: "SQL Managed Instance", aliases: ["sql mi"], kind: "data", defaultSubnetPurpose: "data" },
  { key: "cosmos_db", cloud: "azure", display: "Azure Cosmos DB", aliases: ["cosmosdb", "cosmos"], kind: "data", defaultSubnetPurpose: "data" },
  { key: "postgresql", cloud: "azure", display: "Azure Database for PostgreSQL", aliases: ["postgres"], kind: "data", defaultSubnetPurpose: "data" },
  { key: "mysql", cloud: "azure", display: "Azure Database for MySQL", aliases: ["mysql"], kind: "data", defaultSubnetPurpose: "data" },
  { key: "databricks", cloud: "azure", display: "Azure Databricks", aliases: ["databricks"], kind: "data", defaultSubnetPurpose: "data" },
  { key: "synapse", cloud: "azure", display: "Azure Synapse Analytics", aliases: ["synapse"], kind: "data", defaultSubnetPurpose: "data" },
  { key: "fabric", cloud: "azure", display: "Microsoft Fabric", aliases: ["fabric"], kind: "data", defaultSubnetPurpose: "data" },
  { key: "redis", cloud: "azure", display: "Azure Cache for Redis", aliases: ["redis"], kind: "data", defaultSubnetPurpose: "data" },
  { key: "purview", cloud: "azure", display: "Microsoft Purview", aliases: ["purview"], kind: "data", defaultSubnetPurpose: "data" },
  { key: "data_factory", cloud: "azure", display: "Azure Data Factory", aliases: ["adf"], kind: "integration", defaultSubnetPurpose: "data" },
  { key: "event_hubs", cloud: "azure", display: "Event Hubs", aliases: ["eventhubs"], kind: "integration", defaultSubnetPurpose: "data" },
  { key: "service_bus", cloud: "azure", display: "Service Bus", aliases: ["service bus"], kind: "integration", defaultSubnetPurpose: "app" },
  { key: "storage_account", cloud: "azure", display: "Storage Account", aliases: ["storage", "blob storage"], kind: "storage", defaultSubnetPurpose: "data" },
  { key: "adls_gen2", cloud: "azure", display: "ADLS Gen2", aliases: ["adls"], kind: "storage", defaultSubnetPurpose: "data" },
  { key: "netapp_files", cloud: "azure", display: "Azure NetApp Files", aliases: ["anf"], kind: "storage", defaultSubnetPurpose: "data" },
  { key: "azure_openai", cloud: "azure", display: "Azure OpenAI", aliases: ["aoai"], kind: "ai", defaultSubnetPurpose: "ai-foundry" },
  { key: "ai_foundry", cloud: "azure", display: "Azure AI Foundry", aliases: ["ai studio"], kind: "ai", defaultSubnetPurpose: "ai-foundry" },
  { key: "ai_search", cloud: "azure", display: "Azure AI Search", aliases: ["cognitive search"], kind: "ai", defaultSubnetPurpose: "ai-foundry" },
  { key: "azure_ml", cloud: "azure", display: "Azure Machine Learning", aliases: ["azure ml"], kind: "ai", defaultSubnetPurpose: "ai-foundry" },
  { key: "key_vault", cloud: "azure", display: "Key Vault", aliases: ["kv"], kind: "security", defaultSubnetPurpose: "shared" },
  { key: "azure_firewall", cloud: "azure", display: "Azure Firewall", aliases: ["azfw"], kind: "security", defaultSubnetPurpose: "firewall" },
  { key: "ddos_protection", cloud: "azure", display: "DDoS Protection", aliases: ["ddos"], kind: "security", defaultSubnetPurpose: "shared" },
  { key: "defender_for_cloud", cloud: "azure", display: "Defender for Cloud", aliases: ["mdc"], kind: "security", defaultSubnetPurpose: "shared" },
  { key: "bastion", cloud: "azure", display: "Azure Bastion", aliases: ["bastion"], kind: "security", defaultSubnetPurpose: "management" },
  { key: "application_gateway", cloud: "azure", display: "Application Gateway", aliases: ["appgw", "waf"], kind: "network", defaultSubnetPurpose: "app" },
  { key: "front_door", cloud: "azure", display: "Azure Front Door", aliases: ["afd"], kind: "network", defaultSubnetPurpose: "shared" },
  { key: "api_management", cloud: "azure", display: "API Management", aliases: ["apim"], kind: "integration", defaultSubnetPurpose: "app" },
  { key: "load_balancer", cloud: "azure", display: "Load Balancer", aliases: ["lb"], kind: "network", defaultSubnetPurpose: "app" },
  { key: "vpn_gateway", cloud: "azure", display: "VPN Gateway", aliases: ["vpn"], kind: "network", defaultSubnetPurpose: "gateway" },
  { key: "expressroute_gateway", cloud: "azure", display: "ExpressRoute Gateway", aliases: ["expressroute"], kind: "network", defaultSubnetPurpose: "gateway" },
  { key: "private_endpoint", cloud: "azure", display: "Private Endpoint", aliases: ["pe", "private link"], kind: "network", defaultSubnetPurpose: "private-endpoint" },
  { key: "private_dns", cloud: "azure", display: "Private DNS Zone", aliases: ["private dns"], kind: "network", defaultSubnetPurpose: "shared" },
  { key: "log_analytics", cloud: "azure", display: "Log Analytics Workspace", aliases: ["law"], kind: "monitoring", defaultSubnetPurpose: "shared" },
  { key: "app_insights", cloud: "azure", display: "Application Insights", aliases: ["appinsights"], kind: "monitoring", defaultSubnetPurpose: "shared" },
  { key: "monitor", cloud: "azure", display: "Azure Monitor", aliases: ["azure monitor"], kind: "monitoring", defaultSubnetPurpose: "shared" },
];

// ─── AWS ─────────────────────────────────────────────────────────────
const AWS: StencilEntry[] = [
  { key: "ec2", cloud: "aws", display: "Amazon EC2", aliases: ["ec2", "elastic compute"], kind: "compute", defaultSubnetPurpose: "app" },
  { key: "lambda", cloud: "aws", display: "AWS Lambda", aliases: ["lambda"], kind: "compute", defaultSubnetPurpose: "app" },
  { key: "ecs", cloud: "aws", display: "Amazon ECS", aliases: ["ecs"], kind: "compute", defaultSubnetPurpose: "app" },
  { key: "eks", cloud: "aws", display: "Amazon EKS", aliases: ["eks"], kind: "compute", defaultSubnetPurpose: "app" },
  { key: "fargate", cloud: "aws", display: "AWS Fargate", aliases: ["fargate"], kind: "compute", defaultSubnetPurpose: "app" },
  { key: "batch", cloud: "aws", display: "AWS Batch", aliases: ["batch"], kind: "compute", defaultSubnetPurpose: "app" },
  { key: "lightsail", cloud: "aws", display: "Amazon Lightsail", aliases: ["lightsail"], kind: "compute", defaultSubnetPurpose: "app" },
  { key: "s3", cloud: "aws", display: "Amazon S3", aliases: ["s3", "simple storage"], kind: "storage", defaultSubnetPurpose: "data" },
  { key: "ebs", cloud: "aws", display: "Amazon EBS", aliases: ["ebs", "elastic block store"], kind: "storage", defaultSubnetPurpose: "data" },
  { key: "efs", cloud: "aws", display: "Amazon EFS", aliases: ["efs", "elastic file system"], kind: "storage", defaultSubnetPurpose: "data" },
  { key: "glacier", cloud: "aws", display: "S3 Glacier", aliases: ["glacier"], kind: "storage", defaultSubnetPurpose: "data" },
  { key: "rds", cloud: "aws", display: "Amazon RDS", aliases: ["rds"], kind: "data", defaultSubnetPurpose: "data" },
  { key: "dynamodb", cloud: "aws", display: "Amazon DynamoDB", aliases: ["dynamodb", "dynamo"], kind: "data", defaultSubnetPurpose: "data" },
  { key: "aurora", cloud: "aws", display: "Amazon Aurora", aliases: ["aurora"], kind: "data", defaultSubnetPurpose: "data" },
  { key: "redshift", cloud: "aws", display: "Amazon Redshift", aliases: ["redshift"], kind: "data", defaultSubnetPurpose: "data" },
  { key: "elasticache", cloud: "aws", display: "Amazon ElastiCache", aliases: ["elasticache"], kind: "data", defaultSubnetPurpose: "data" },
  { key: "documentdb", cloud: "aws", display: "Amazon DocumentDB", aliases: ["documentdb"], kind: "data", defaultSubnetPurpose: "data" },
  { key: "vpc", cloud: "aws", display: "Amazon VPC", aliases: ["vpc"], kind: "network", defaultSubnetPurpose: "shared" },
  { key: "cloudfront", cloud: "aws", display: "Amazon CloudFront", aliases: ["cloudfront", "cdn"], kind: "network", defaultSubnetPurpose: "shared" },
  { key: "route53", cloud: "aws", display: "Amazon Route 53", aliases: ["route53"], kind: "network", defaultSubnetPurpose: "shared" },
  { key: "alb", cloud: "aws", display: "Elastic Load Balancing", aliases: ["alb", "elb", "load balancer"], kind: "network", defaultSubnetPurpose: "app" },
  { key: "api_gateway", cloud: "aws", display: "Amazon API Gateway", aliases: ["api gateway"], kind: "integration", defaultSubnetPurpose: "app" },
  { key: "direct_connect", cloud: "aws", display: "AWS Direct Connect", aliases: ["direct connect"], kind: "network", defaultSubnetPurpose: "gateway" },
  { key: "iam", cloud: "aws", display: "AWS IAM", aliases: ["iam"], kind: "security", defaultSubnetPurpose: "shared" },
  { key: "kms", cloud: "aws", display: "AWS KMS", aliases: ["kms"], kind: "security", defaultSubnetPurpose: "shared" },
  { key: "secrets_manager", cloud: "aws", display: "AWS Secrets Manager", aliases: ["secrets manager"], kind: "security", defaultSubnetPurpose: "shared" },
  { key: "waf", cloud: "aws", display: "AWS WAF", aliases: ["aws waf"], kind: "security", defaultSubnetPurpose: "shared" },
  { key: "shield", cloud: "aws", display: "AWS Shield", aliases: ["shield"], kind: "security", defaultSubnetPurpose: "shared" },
  { key: "sagemaker", cloud: "aws", display: "Amazon SageMaker", aliases: ["sagemaker"], kind: "ai", defaultSubnetPurpose: "ai-foundry" },
  { key: "bedrock", cloud: "aws", display: "Amazon Bedrock", aliases: ["bedrock"], kind: "ai", defaultSubnetPurpose: "ai-foundry" },
  { key: "sns", cloud: "aws", display: "Amazon SNS", aliases: ["sns"], kind: "integration", defaultSubnetPurpose: "app" },
  { key: "sqs", cloud: "aws", display: "Amazon SQS", aliases: ["sqs"], kind: "integration", defaultSubnetPurpose: "app" },
  { key: "eventbridge", cloud: "aws", display: "Amazon EventBridge", aliases: ["eventbridge"], kind: "integration", defaultSubnetPurpose: "app" },
  { key: "step_functions", cloud: "aws", display: "AWS Step Functions", aliases: ["step functions"], kind: "integration", defaultSubnetPurpose: "app" },
  { key: "cloudwatch", cloud: "aws", display: "Amazon CloudWatch", aliases: ["cloudwatch"], kind: "monitoring", defaultSubnetPurpose: "shared" },
  { key: "cloudtrail", cloud: "aws", display: "AWS CloudTrail", aliases: ["cloudtrail"], kind: "monitoring", defaultSubnetPurpose: "shared" },
];

// ─── GCP ─────────────────────────────────────────────────────────────
const GCP: StencilEntry[] = [
  { key: "compute_engine", cloud: "gcp", display: "Compute Engine", aliases: ["gce", "compute engine"], kind: "compute", defaultSubnetPurpose: "app" },
  { key: "cloud_run", cloud: "gcp", display: "Cloud Run", aliases: ["cloud run"], kind: "compute", defaultSubnetPurpose: "app" },
  { key: "gke", cloud: "gcp", display: "Google Kubernetes Engine", aliases: ["gke"], kind: "compute", defaultSubnetPurpose: "app" },
  { key: "cloud_functions", cloud: "gcp", display: "Cloud Functions", aliases: ["cloud functions"], kind: "compute", defaultSubnetPurpose: "app" },
  { key: "app_engine", cloud: "gcp", display: "App Engine", aliases: ["app engine"], kind: "compute", defaultSubnetPurpose: "app" },
  { key: "cloud_storage", cloud: "gcp", display: "Cloud Storage", aliases: ["gcs", "cloud storage"], kind: "storage", defaultSubnetPurpose: "data" },
  { key: "cloud_sql", cloud: "gcp", display: "Cloud SQL", aliases: ["cloud sql"], kind: "data", defaultSubnetPurpose: "data" },
  { key: "firestore", cloud: "gcp", display: "Firestore", aliases: ["firestore"], kind: "data", defaultSubnetPurpose: "data" },
  { key: "bigtable", cloud: "gcp", display: "Bigtable", aliases: ["bigtable"], kind: "data", defaultSubnetPurpose: "data" },
  { key: "bigquery", cloud: "gcp", display: "BigQuery", aliases: ["bigquery"], kind: "data", defaultSubnetPurpose: "data" },
  { key: "spanner", cloud: "gcp", display: "Cloud Spanner", aliases: ["spanner"], kind: "data", defaultSubnetPurpose: "data" },
  { key: "memorystore", cloud: "gcp", display: "Memorystore", aliases: ["memorystore"], kind: "data", defaultSubnetPurpose: "data" },
  { key: "gcp_vpc", cloud: "gcp", display: "VPC Network", aliases: ["gcp vpc"], kind: "network", defaultSubnetPurpose: "shared" },
  { key: "cloud_load_balancing", cloud: "gcp", display: "Cloud Load Balancing", aliases: ["cloud load balancer", "glb"], kind: "network", defaultSubnetPurpose: "app" },
  { key: "cloud_cdn", cloud: "gcp", display: "Cloud CDN", aliases: ["cloud cdn"], kind: "network", defaultSubnetPurpose: "shared" },
  { key: "cloud_dns", cloud: "gcp", display: "Cloud DNS", aliases: ["cloud dns"], kind: "network", defaultSubnetPurpose: "shared" },
  { key: "cloud_interconnect", cloud: "gcp", display: "Cloud Interconnect", aliases: ["interconnect"], kind: "network", defaultSubnetPurpose: "gateway" },
  { key: "cloud_vpn", cloud: "gcp", display: "Cloud VPN", aliases: ["cloud vpn"], kind: "network", defaultSubnetPurpose: "gateway" },
  { key: "cloud_iam", cloud: "gcp", display: "Cloud IAM", aliases: ["gcp iam"], kind: "security", defaultSubnetPurpose: "shared" },
  { key: "cloud_kms", cloud: "gcp", display: "Cloud KMS", aliases: ["gcp kms"], kind: "security", defaultSubnetPurpose: "shared" },
  { key: "secret_manager", cloud: "gcp", display: "Secret Manager", aliases: ["gcp secret manager"], kind: "security", defaultSubnetPurpose: "shared" },
  { key: "vertex_ai", cloud: "gcp", display: "Vertex AI", aliases: ["vertex ai"], kind: "ai", defaultSubnetPurpose: "ai-foundry" },
  { key: "gemini", cloud: "gcp", display: "Gemini", aliases: ["gemini"], kind: "ai", defaultSubnetPurpose: "ai-foundry" },
  { key: "vision_ai", cloud: "gcp", display: "Vision AI", aliases: ["vision ai"], kind: "ai", defaultSubnetPurpose: "ai-foundry" },
  { key: "pub_sub", cloud: "gcp", display: "Pub/Sub", aliases: ["pubsub"], kind: "integration", defaultSubnetPurpose: "app" },
  { key: "dataflow", cloud: "gcp", display: "Dataflow", aliases: ["dataflow"], kind: "integration", defaultSubnetPurpose: "data" },
  { key: "dataproc", cloud: "gcp", display: "Dataproc", aliases: ["dataproc"], kind: "data", defaultSubnetPurpose: "data" },
  { key: "composer", cloud: "gcp", display: "Cloud Composer", aliases: ["composer", "airflow"], kind: "integration", defaultSubnetPurpose: "data" },
  { key: "cloud_monitoring", cloud: "gcp", display: "Cloud Monitoring", aliases: ["gcp monitoring"], kind: "monitoring", defaultSubnetPurpose: "shared" },
  { key: "cloud_logging", cloud: "gcp", display: "Cloud Logging", aliases: ["gcp logging"], kind: "monitoring", defaultSubnetPurpose: "shared" },
];

export const STENCIL_CATALOG: StencilEntry[] = [...AZURE, ...AWS, ...GCP];

// ─── Lookup index ────────────────────────────────────────────────────

function normalize(s: string): string {
  return s.toLowerCase().replace(/[^a-z0-9]+/g, "");
}

const ALIAS_TO_KEY: Map<string, string> = (() => {
  const m = new Map<string, string>();
  for (const e of STENCIL_CATALOG) {
    // Cloud-prefixed key first wins; then unprefixed; then display; then aliases.
    m.set(normalize(`${e.cloud}_${e.key}`), e.key);
  }
  for (const e of STENCIL_CATALOG) {
    const k = normalize(e.key);
    if (!m.has(k)) m.set(k, e.key);
    const d = normalize(e.display);
    if (!m.has(d)) m.set(d, e.key);
    for (const a of e.aliases) {
      const n = normalize(a);
      if (!m.has(n)) m.set(n, e.key);
    }
  }
  return m;
})();

const BY_KEY: Map<string, StencilEntry> = new Map(
  STENCIL_CATALOG.map((e) => [e.key, e]),
);

/** Resolve any service name (display, alias, key) to a canonical entry, or null.
 *
 *  Two-pass match:
 *    1. Exact normalized match against the index (display / key / aliases).
 *    2. Substring match — find the catalog entry whose display or alias is a
 *       substring of the input. Picks the LONGEST match so "Azure Databricks
 *       Workspace" resolves to "Azure Databricks" (databricks key) rather than
 *       being eaten by a shorter alias.
 *
 *  Pass 2 is critical: the LLM and the AI assistant routinely emit names like
 *  "Azure Databricks Workspace" / "Azure Storage Account v2" / "Cosmos DB
 *  Account" that don't appear verbatim in the catalog but obviously map to a
 *  known stencil. Without this, those fall through to genericSchema() which
 *  emits invalid Terraform (e.g. azurerm_mssql_database with no server_id).
 */
export function lookupStencil(name: string | undefined | null): StencilEntry | null {
  if (!name) return null;
  const n = normalize(name);
  const exact = ALIAS_TO_KEY.get(n);
  if (exact) return BY_KEY.get(exact) ?? null;
  let best: { entry: StencilEntry; len: number } | null = null;
  for (const e of STENCIL_CATALOG) {
    const candidates = [e.display, e.key, ...e.aliases];
    for (const c of candidates) {
      const cn = normalize(c);
      if (cn.length < 4) continue;
      if (n.includes(cn) || cn.includes(n)) {
        if (!best || cn.length > best.len) best = { entry: e, len: cn.length };
      }
    }
  }
  return best?.entry ?? null;
}

/** Vite serves files from /public/* at the root; pick the right cloud folder. */
export function iconUrlFor(name: string | undefined | null): string | null {
  const e = lookupStencil(name);
  if (!e) return null;
  const folder = e.cloud === "azure" ? "azure-icons"
              : e.cloud === "aws" ? "aws-icons"
              : "gcp-icons";
  return `/${folder}/${e.key}.svg`;
}
