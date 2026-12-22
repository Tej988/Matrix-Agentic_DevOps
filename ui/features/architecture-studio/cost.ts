// Per-SKU pricing rules. Replaces the v1 flat per-kind table.
//
// Inputs:  the live NetworkService (carries `config` from the
//          resource form) + the schema's default-config (so missing
//          fields fall back deterministically).
//
// Outputs: a { monthlyUsd, basis } pair. `basis` is human-readable
//          and surfaces in the UI tooltip so the user knows where
//          the number came from ("AKS D4s_v5 × 3 nodes · 730h/mo").
//
// Numbers below are *list prices* (USD, monthly = hourly × 730h)
// pulled from the public Azure / AWS / GCP price tables. They are
// REASONABLE ESTIMATES for List + East US / us-east-1 — they will
// drift from a real invoice for reserved instances, savings plans,
// region multipliers, and consumption-only services (Lambda, Cosmos
// serverless, BigQuery on-demand, etc) where the cost depends on
// usage we can't model from the canvas alone.
//
// For consumption-only services we report a "POC baseline" — a
// reasonable demo number plus an explicit '(usage-based)' suffix in
// the basis so the user knows it's notional.

import type { Cloud, ConfigValue, NetworkService, ServiceKind } from "../../components/arch-editor/types";
import { resolveSchema, defaultConfig } from "./resource-schemas";

export interface PricedService {
  monthlyUsd: number;
  basis: string;
}

const HOURS_PER_MONTH = 730;

// ─── Azure SKU prices (East US, list, $/hour unless noted) ───────────
// Sources: Azure Pricing Calculator (public list prices, snapshot of 2026-01).
// Conservative round numbers — these are demo defaults, not invoices.

// VM hourly prices used by AKS node pools + VM service.
const VM_HOURLY: Record<string, number> = {
  Standard_B2s:    0.04,
  Standard_D2s_v5: 0.10,
  Standard_D4s_v5: 0.19,
  Standard_D8s_v5: 0.38,
  Standard_E4s_v5: 0.25,
};

// PostgreSQL Flexible Server SKU hourly prices.
const POSTGRES_HOURLY: Record<string, number> = {
  B_Standard_B1ms:    0.034,
  GP_Standard_D2s_v3: 0.20,
  GP_Standard_D4s_v3: 0.40,
};

// SQL Database tier monthly fixed prices.
const SQL_MONTHLY: Record<string, number> = {
  Basic:          5,
  S0:             15,
  S3:             150,
  GP_S_Gen5_2:    180,
  BC_Gen5_2:      820,
};

// App Service Plan SKU hourly (assumes Linux). When users name an
// App Service we assume P1v3 unless overridden.
const APP_SERVICE_HOURLY: Record<string, number> = {
  B1:  0.018,
  S1:  0.10,
  P1v3:0.30,
  P2v3:0.60,
};

// Storage Account tier monthly per GB (hot LRS baseline). The schema
// doesn't carry a configured size so we assume a small POC default
// of 100 GB.
const STORAGE_PER_GB_LRS = 0.018; // hot LRS, East US

// Key Vault Standard / Premium fixed monthly. Premium is HSM-backed.
const KEY_VAULT_MONTHLY: Record<string, number> = {
  standard: 1,
  premium:  3,
};

// Databricks SKU base monthly (POC-sized workspace; real cost scales
// with DBU consumption).
const DATABRICKS_BASE_MONTHLY: Record<string, number> = {
  trial:    0,
  standard: 150,
  premium:  300,
};

// App Gateway / WAF v2 hourly per instance (capacity × hourly).
const APP_GATEWAY_HOURLY: Record<string, number> = {
  Standard_v2: 0.246,
  WAF_v2:      0.443,
};


// ─── Public API ─────────────────────────────────────────────────────

export function priceFor(svc: NetworkService, cloud: Cloud): PricedService {
  const schema = resolveSchema(svc, cloud);
  const cfg = { ...defaultConfig(schema), ...(svc.config ?? {}) };

  // Match by stencil-catalog key when known. We re-resolve via
  // lookupStencil but resolveSchema already did it under the hood;
  // the cleanest route is to pattern-match on the service name.
  const n = svc.name.toLowerCase();

  if (cloud === "azure") {
    if (/kubernetes|aks/.test(n))           return priceAks(cfg);
    if (/app service|web app/.test(n))      return priceAppService(cfg);
    if (/functions/.test(n))                return { monthlyUsd: 20, basis: "Functions consumption plan (POC baseline · usage-based)" };
    if (/virtual machine|^vm$| vm /.test(n))return priceVm(cfg);
    if (/sql database|mssql|azure sql/.test(n)) return priceSql(cfg);
    if (/postgres/.test(n))                  return pricePostgres(cfg);
    if (/cosmos/.test(n))                    return priceCosmos(cfg);
    if (/redis/.test(n))                     return { monthlyUsd: 50, basis: "Azure Cache for Redis Basic C1 (POC baseline)" };
    if (/storage account|adls|blob/.test(n)) return priceStorage(cfg);
    if (/key vault/.test(n))                 return priceKeyVault(cfg);
    if (/openai|gpt/.test(n))                return priceOpenAi(cfg);
    if (/ai foundry/.test(n))                return { monthlyUsd: 60, basis: "Azure AI Foundry hub baseline (usage-based deployments)" };
    if (/ai search|cognitive search/.test(n))return priceAiSearch(cfg);
    if (/databricks/.test(n))                return priceDatabricks(cfg);
    if (/synapse/.test(n))                   return { monthlyUsd: 250, basis: "Synapse workspace + small dedicated SQL pool (POC baseline)" };
    if (/data factory|adf/.test(n))           return { monthlyUsd: 80, basis: "ADF managed IR + small pipeline activity (usage-based)" };
    if (/purview/.test(n))                   return { monthlyUsd: 320, basis: "Purview account baseline (≥4 vCore capacity)" };
    if (/application gateway|app gateway|waf/.test(n)) return priceAppGateway(cfg);
    if (/log analytics/.test(n))             return { monthlyUsd: 50, basis: "Log Analytics ~20 GB/mo ingest @ $2.30/GB" };
    if (/container registry|acr/.test(n))    return priceContainerRegistry(cfg);
    if (/service bus/.test(n))               return { monthlyUsd: 10, basis: "Service Bus Standard tier (base messaging unit)" };
    if (/container app/.test(n))             return { monthlyUsd: 35, basis: "Container Apps Consumption + Dedicated (POC baseline · usage-based)" };
    if (/firewall/.test(n))                  return { monthlyUsd: 920, basis: "Azure Firewall Standard (1.25/hr × 730h)" };
    if (/bastion/.test(n))                   return { monthlyUsd: 140, basis: "Azure Bastion Basic (0.19/hr × 730h)" };
    if (/vpn gateway/.test(n))               return { monthlyUsd: 140, basis: "VPN Gateway VpnGw1 (0.19/hr × 730h)" };
    if (/expressroute/.test(n))              return { monthlyUsd: 300, basis: "ExpressRoute gateway baseline" };
  } else if (cloud === "aws") {
    if (/eks/.test(n))                       return { monthlyUsd: 73 + (2 * 30), basis: "EKS control plane $73/mo + 2× t3.medium nodes" };
    if (/ec2|virtual machine/.test(n))       return { monthlyUsd: 30, basis: "EC2 t3.medium (0.0416/hr × 730h)" };
    if (/lambda/.test(n))                    return { monthlyUsd: 5, basis: "Lambda POC baseline (usage-based)" };
    if (/rds|aurora/.test(n))                return { monthlyUsd: 60, basis: "RDS db.t3.medium PostgreSQL (0.082/hr × 730h)" };
    if (/redshift/.test(n))                  return { monthlyUsd: 200, basis: "Redshift ra3.xlplus 1-node (0.275/hr × 730h)" };
    if (/dynamodb/.test(n))                  return { monthlyUsd: 5, basis: "DynamoDB on-demand POC baseline (usage-based)" };
    if (/s3/.test(n))                        return { monthlyUsd: 3, basis: "S3 Standard ~100 GB @ $0.023/GB + requests" };
    if (/elasticache/.test(n))               return { monthlyUsd: 50, basis: "ElastiCache cache.t3.micro (0.069/hr × 730h × 1 node)" };
    if (/sagemaker/.test(n))                 return { monthlyUsd: 150, basis: "SageMaker Studio + 1 ml.t3.medium (POC baseline)" };
    if (/bedrock/.test(n))                   return { monthlyUsd: 40, basis: "Bedrock POC baseline (usage-based per token)" };
    if (/alb|elastic load balancing/.test(n))return { monthlyUsd: 22, basis: "ALB ($0.0225/hr × 730h)" };
    if (/waf/.test(n))                       return { monthlyUsd: 25, basis: "AWS WAF web ACL + 1M requests" };
    if (/kms/.test(n))                       return { monthlyUsd: 1, basis: "KMS CMK $1/mo + small request volume" };
    if (/cloudwatch/.test(n))                return { monthlyUsd: 10, basis: "CloudWatch logs + metrics POC baseline" };
  } else {
    // gcp
    if (/gke|google kubernetes/.test(n))     return { monthlyUsd: 73 + (2 * 25), basis: "GKE control plane $73/mo + 2× e2-medium nodes" };
    if (/cloud run/.test(n))                 return { monthlyUsd: 5, basis: "Cloud Run POC baseline (usage-based)" };
    if (/cloud sql/.test(n))                 return { monthlyUsd: 50, basis: "Cloud SQL db-n1-standard-1 (0.069/hr × 730h)" };
    if (/cloud storage|gcs/.test(n))         return { monthlyUsd: 2, basis: "Cloud Storage Standard ~100 GB @ $0.020/GB" };
    if (/bigquery/.test(n))                  return { monthlyUsd: 5, basis: "BigQuery on-demand POC baseline (usage-based)" };
    if (/vertex/.test(n))                    return { monthlyUsd: 100, basis: "Vertex AI Workbench + endpoint baseline (usage-based)" };
    if (/cloud kms/.test(n))                 return { monthlyUsd: 1, basis: "Cloud KMS $0.06/key/mo + small usage" };
    if (/cloud monitoring/.test(n))          return { monthlyUsd: 5, basis: "Cloud Monitoring POC baseline" };
  }

  // Last-resort fallback — flat per-kind, marked as such so the
  // tooltip doesn't pretend it's a real price.
  return priceByKindFallback(svc.kind);
}


/** Aggregate price for a whole architecture. Returns the total +
 *  the per-service breakdown that drives the cost-per-node badge. */
export interface ArchitectureCost {
  monthlyUsd: number;
  perService: Array<{ key: string; label: string; kind: ServiceKind; monthlyUsd: number; basis: string }>;
}

export function priceArchitecture(
  arch: { vnets: Array<{ name: string; cloud?: Cloud; subnets: Array<{ name: string; services: NetworkService[] }> }> },
  defaultCloud: Cloud,
): ArchitectureCost {
  const perService: ArchitectureCost["perService"] = [];
  let total = 0;
  arch.vnets.forEach((v) => {
    v.subnets.forEach((s) => {
      s.services.forEach((svc, k) => {
        const cloud = v.cloud ?? defaultCloud;
        const { monthlyUsd, basis } = priceFor(svc, cloud);
        const key = `svc::${v.name}::${s.name}::${k}`;
        perService.push({ key, label: `${svc.name} (${v.name})`, kind: svc.kind, monthlyUsd, basis });
        total += monthlyUsd;
      });
    });
  });
  return { monthlyUsd: Math.round(total), perService };
}


// ─── Per-service price calculators ──────────────────────────────────

function priceAks(cfg: Record<string, ConfigValue>): PricedService {
  const vmSize = String(cfg.vm_size ?? "Standard_D4s_v5");
  const nodes = Number(cfg.node_count ?? 3);
  const hourly = VM_HOURLY[vmSize] ?? VM_HOURLY.Standard_D4s_v5;
  const monthly = hourly * HOURS_PER_MONTH * nodes;
  return {
    monthlyUsd: Math.round(monthly),
    basis: `AKS ${vmSize} × ${nodes} node${nodes === 1 ? "" : "s"} (${(hourly * HOURS_PER_MONTH).toFixed(0)}/node/mo · control plane free)`,
  };
}

function priceVm(cfg: Record<string, ConfigValue>): PricedService {
  const size = String(cfg.size ?? "Standard_D2s_v5");
  const hourly = VM_HOURLY[size] ?? VM_HOURLY.Standard_D2s_v5;
  const monthly = hourly * HOURS_PER_MONTH;
  return {
    monthlyUsd: Math.round(monthly),
    basis: `${size} (${hourly}/hr × ${HOURS_PER_MONTH}h)`,
  };
}

function priceAppService(cfg: Record<string, ConfigValue>): PricedService {
  // The schema doesn't ask for SKU explicitly; assume P1v3 default
  // for a non-throwaway POC. Always-on=false halves it as a proxy
  // for free F1 (since F1 has no real "always on").
  const alwaysOn = (cfg.always_on ?? true) === true;
  const sku = alwaysOn ? "P1v3" : "B1";
  const hourly = APP_SERVICE_HOURLY[sku] ?? APP_SERVICE_HOURLY.P1v3;
  const monthly = hourly * HOURS_PER_MONTH;
  return {
    monthlyUsd: Math.round(monthly),
    basis: `App Service ${sku} Linux (${hourly}/hr × ${HOURS_PER_MONTH}h)`,
  };
}

function priceSql(cfg: Record<string, ConfigValue>): PricedService {
  const sku = String(cfg.sku_name ?? "S0");
  const monthly = SQL_MONTHLY[sku] ?? SQL_MONTHLY.S0;
  return { monthlyUsd: Math.round(monthly), basis: `Azure SQL Database ${sku}` };
}

function pricePostgres(cfg: Record<string, ConfigValue>): PricedService {
  const sku = String(cfg.sku_name ?? "GP_Standard_D2s_v3");
  const hourly = POSTGRES_HOURLY[sku] ?? POSTGRES_HOURLY.GP_Standard_D2s_v3;
  const storageGb = Number(cfg.storage_mb ?? 32768) / 1024;
  const storage = storageGb * 0.115; // GP storage per GB
  const ha = (cfg.high_availability ?? true) === true;
  const baseMonthly = hourly * HOURS_PER_MONTH + storage;
  const monthly = ha ? baseMonthly * 2 : baseMonthly;
  return {
    monthlyUsd: Math.round(monthly),
    basis: `PostgreSQL Flexible ${sku} · ${storageGb.toFixed(0)} GB${ha ? " · zone-redundant HA (×2)" : ""}`,
  };
}

function priceCosmos(cfg: Record<string, ConfigValue>): PricedService {
  // Schema doesn't ask for throughput — assume serverless POC.
  const consistency = String(cfg.consistency_level ?? "Session");
  return { monthlyUsd: 25, basis: `Cosmos DB serverless (POC baseline · ${consistency} consistency · usage-based)` };
}

function priceStorage(cfg: Record<string, ConfigValue>): PricedService {
  const replication = String(cfg.account_replication_type ?? "GRS");
  // Multiplier on the LRS baseline.
  const mult: Record<string, number> = { LRS: 1, ZRS: 1.25, GRS: 2, RAGRS: 2.5, GZRS: 2.6 };
  const sizeGb = 100; // POC default — schema doesn't ask for size
  const monthly = sizeGb * STORAGE_PER_GB_LRS * (mult[replication] ?? 1);
  return {
    monthlyUsd: Math.round(monthly < 1 ? 1 : monthly),
    basis: `Storage Account ${replication} · ${sizeGb} GB hot (${STORAGE_PER_GB_LRS.toFixed(3)}/GB × ${mult[replication] ?? 1}× replication)`,
  };
}

function priceKeyVault(cfg: Record<string, ConfigValue>): PricedService {
  const sku = String(cfg.sku_name ?? "standard");
  const monthly = KEY_VAULT_MONTHLY[sku] ?? KEY_VAULT_MONTHLY.standard;
  return { monthlyUsd: monthly, basis: `Key Vault ${sku} + small operation volume` };
}

function priceOpenAi(cfg: Record<string, ConfigValue>): PricedService {
  // OpenAI cost is dominated by token consumption — there's no
  // useful "fixed monthly" without a deployment + traffic estimate.
  // For a POC we use a $40 baseline (rough for low-traffic gpt-4o
  // deployments) and mark it usage-based in the tooltip.
  const kind = String(cfg.kind ?? "OpenAI");
  return { monthlyUsd: 40, basis: `Azure OpenAI ${kind} POC baseline (usage-based · ~1M gpt-4o tokens/mo)` };
}

function priceAiSearch(cfg: Record<string, ConfigValue>): PricedService {
  const sku = String(cfg.sku ?? "standard");
  const replicas = Number(cfg.replica_count ?? 1);
  const partitions = Number(cfg.partition_count ?? 1);
  // Standard tier billable unit ≈ $0.336/hr (replicas × partitions).
  const billableUnits = Math.max(1, replicas * partitions);
  const monthly = billableUnits * 0.336 * HOURS_PER_MONTH;
  return {
    monthlyUsd: Math.round(monthly),
    basis: `AI Search ${sku} · ${replicas}r × ${partitions}p = ${billableUnits} SU @ 0.336/hr`,
  };
}

function priceDatabricks(cfg: Record<string, ConfigValue>): PricedService {
  const sku = String(cfg.sku ?? "premium");
  const monthly = DATABRICKS_BASE_MONTHLY[sku] ?? DATABRICKS_BASE_MONTHLY.premium;
  return {
    monthlyUsd: Math.round(monthly),
    basis: `Databricks ${sku} workspace baseline (DBU consumption charged separately)`,
  };
}

// Container Registry SKU fixed monthly prices (Azure list, East US).
// Basic = lowest-cost POC option; Standard/Premium add storage + geo-rep.
const CONTAINER_REGISTRY_MONTHLY: Record<string, number> = {
  Basic:    5,
  Standard: 20,
  Premium:  50,
};

function priceContainerRegistry(cfg: Record<string, ConfigValue>): PricedService {
  // Field name kept tolerant — schemas use `sku`, `sku_name`, or `tier`.
  const sku = String(cfg.sku ?? cfg.sku_name ?? cfg.tier ?? "Standard");
  const monthly = CONTAINER_REGISTRY_MONTHLY[sku] ?? CONTAINER_REGISTRY_MONTHLY.Standard;
  return {
    monthlyUsd: monthly,
    basis: `Container Registry ${sku} tier (fixed monthly + ~included storage)`,
  };
}

function priceAppGateway(cfg: Record<string, ConfigValue>): PricedService {
  const sku = String(cfg.sku_name ?? "WAF_v2");
  const cap = Number(cfg.capacity ?? 2);
  const hourly = APP_GATEWAY_HOURLY[sku] ?? APP_GATEWAY_HOURLY.WAF_v2;
  const monthly = hourly * HOURS_PER_MONTH * cap;
  return {
    monthlyUsd: Math.round(monthly),
    basis: `App Gateway ${sku} × ${cap} instance${cap === 1 ? "" : "s"} (${hourly}/hr each)`,
  };
}


// ─── Fallback ────────────────────────────────────────────────────────

function priceByKindFallback(kind: ServiceKind): PricedService {
  // Conservative defaults for any service that doesn't have a deep
  // pricing rule yet. Marked '(flat-rate estimate)' so the tooltip
  // doesn't pretend the number is real.
  const flat: Record<ServiceKind, number> = {
    compute: 180, data: 60, storage: 10, ai: 60,
    network: 80, security: 5, integration: 30, monitoring: 20,
  };
  const monthly = flat[kind] ?? 50;
  return {
    monthlyUsd: monthly,
    basis: `${kind} service — flat-rate estimate (no per-SKU rule yet)`,
  };
}
