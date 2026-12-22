// Lightweight intake-blob analysis for Modernization Discovery. We don't
// reach for a full HCL/JSON parser — we detect resource-type signatures in
// the uploaded text via regex and the free-text description. The output is
// fed to the offline synthesizer (so /modernize is useful even when the
// backend is down) and to the real AI agent as a structured hint.
import type { ModernizationIntake } from "./types";

export interface DetectedResource {
  /** Detected provider type (e.g. "aws_eks_cluster", "azurerm_storage_account"). */
  type: string;
  /** Human-friendly grouping. */
  kind: "compute" | "data" | "storage" | "network" | "security" | "integration" | "ai" | "monitoring" | "other";
  /** A short label for the dep-map. */
  label: string;
}

const PATTERNS: { re: RegExp; type: string; kind: DetectedResource["kind"]; label: string }[] = [
  // AWS
  { re: /aws_eks_cluster/g,        type: "aws_eks_cluster",        kind: "compute",     label: "EKS cluster" },
  { re: /aws_instance|EC2 Instance/g, type: "aws_instance",        kind: "compute",     label: "EC2 instance" },
  { re: /aws_lambda_function/g,    type: "aws_lambda_function",    kind: "compute",     label: "Lambda" },
  { re: /aws_db_instance/g,        type: "aws_db_instance",        kind: "data",        label: "RDS" },
  { re: /aws_dynamodb_table/g,     type: "aws_dynamodb_table",     kind: "data",        label: "DynamoDB" },
  { re: /aws_s3_bucket/g,          type: "aws_s3_bucket",          kind: "storage",     label: "S3 bucket" },
  { re: /aws_elasticache/g,        type: "aws_elasticache",        kind: "data",        label: "ElastiCache" },
  { re: /aws_lb|aws_alb/g,         type: "aws_lb",                 kind: "network",     label: "ALB" },
  { re: /aws_vpc/g,                type: "aws_vpc",                kind: "network",     label: "VPC" },
  { re: /aws_kms_key/g,            type: "aws_kms_key",            kind: "security",    label: "KMS" },
  { re: /aws_sqs_queue/g,          type: "aws_sqs_queue",          kind: "integration", label: "SQS" },
  { re: /aws_cloudwatch_log_group/g, type: "aws_cloudwatch_log_group", kind: "monitoring", label: "CloudWatch" },
  // Azure
  { re: /azurerm_kubernetes_cluster/g, type: "azurerm_kubernetes_cluster", kind: "compute", label: "AKS" },
  { re: /azurerm_(linux|windows)_virtual_machine/g, type: "azurerm_virtual_machine", kind: "compute", label: "VM" },
  { re: /azurerm_(linux|windows)_(web|function)_app/g, type: "azurerm_web_app", kind: "compute", label: "App Service" },
  { re: /azurerm_mssql_database/g, type: "azurerm_mssql_database", kind: "data",        label: "Azure SQL" },
  { re: /azurerm_postgresql_(server|flexible_server)/g, type: "azurerm_postgresql", kind: "data", label: "Postgres" },
  { re: /azurerm_cosmosdb_account/g, type: "azurerm_cosmosdb_account", kind: "data",   label: "Cosmos DB" },
  { re: /azurerm_storage_account/g, type: "azurerm_storage_account", kind: "storage",  label: "Storage Account" },
  { re: /azurerm_key_vault/g,      type: "azurerm_key_vault",      kind: "security",    label: "Key Vault" },
  { re: /azurerm_application_gateway/g, type: "azurerm_application_gateway", kind: "network", label: "App Gateway" },
  { re: /azurerm_virtual_network/g, type: "azurerm_virtual_network", kind: "network",   label: "VNet" },
  { re: /azurerm_cognitive_account|Microsoft.CognitiveServices/g, type: "azurerm_cognitive_account", kind: "ai", label: "Azure OpenAI" },
  // GCP
  { re: /google_container_cluster/g, type: "google_container_cluster", kind: "compute", label: "GKE" },
  { re: /google_compute_instance/g, type: "google_compute_instance", kind: "compute",   label: "Compute Engine" },
  { re: /google_sql_database_instance/g, type: "google_sql_database_instance", kind: "data", label: "Cloud SQL" },
  { re: /google_storage_bucket/g,  type: "google_storage_bucket",  kind: "storage",     label: "Cloud Storage" },
  // Free-text hints (common in legacy descriptions)
  { re: /\bpostgres(ql)?\b/gi,     type: "postgres",               kind: "data",        label: "PostgreSQL" },
  { re: /\bmysql\b/gi,             type: "mysql",                  kind: "data",        label: "MySQL" },
  { re: /\bredis\b/gi,             type: "redis",                  kind: "data",        label: "Redis" },
  { re: /\bkafka\b/gi,             type: "kafka",                  kind: "integration", label: "Kafka" },
  { re: /\brabbitmq\b/gi,          type: "rabbitmq",               kind: "integration", label: "RabbitMQ" },
  { re: /\bnginx\b/gi,             type: "nginx",                  kind: "network",     label: "nginx" },
  { re: /\bkubernetes\b|\bk8s\b/gi, type: "kubernetes",            kind: "compute",     label: "Kubernetes" },
  { re: /\belasticsearch\b/gi,     type: "elasticsearch",          kind: "data",        label: "Elasticsearch" },
];

/** Run every pattern over (file contents + description); de-duplicate. */
export function detectResources(intake: ModernizationIntake): DetectedResource[] {
  const haystack = [
    intake.description,
    ...intake.files.map((f) => f.content),
  ].join("\n");
  const seen = new Set<string>();
  const out: DetectedResource[] = [];
  for (const p of PATTERNS) {
    if (haystack.search(p.re) >= 0 && !seen.has(p.type)) {
      seen.add(p.type);
      out.push({ type: p.type, kind: p.kind, label: p.label });
    }
  }
  return out;
}
