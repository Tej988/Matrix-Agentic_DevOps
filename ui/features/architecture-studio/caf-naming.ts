// CAF-compliant resource naming. Single source of truth so the canvas,
// the Terraform emitter, and (eventually) the Composer all show the
// same resolved names.
//
// Microsoft CAF pattern:
//   <resource-type>-<workload>-<environment>-<region-short>-<seq>
// Example: rg-acme-payments-prod-eastus-001
//
// `seq` defaults to `001` until we have a "deploy this stack multiple
// times" use case — then it becomes a user-supplied increment.
import type { EnvId } from "./environments";

// Azure region → short slug. Source of truth: Azure ARM region names
// (https://learn.microsoft.com/en-us/azure/cloud-adoption-framework/ready/azure-best-practices/resource-abbreviations#regions).
// Extend as new regions are wired into the canvas.
const REGION_SHORT: Record<string, string> = {
  "East US":          "eastus",
  "East US 2":        "eastus2",
  "West US":          "westus",
  "West US 2":        "westus2",
  "West US 3":        "westus3",
  "Central US":       "centralus",
  "North Central US": "ncus",
  "South Central US": "scus",
  "West Central US":  "wcus",
  "Canada Central":   "canadac",
  "Canada East":      "canadae",
  "Brazil South":     "brazils",
  "North Europe":     "northeu",
  "West Europe":      "westeu",
  "UK South":         "uksouth",
  "UK West":          "ukwest",
  "France Central":   "francec",
  "Germany West Central": "germanywc",
  "Switzerland North":"swissn",
  "Norway East":      "norwaye",
  "Sweden Central":   "swedenc",
  "East Asia":        "eastasia",
  "Southeast Asia":   "seasia",
  "Australia East":   "auseast",
  "Japan East":       "japane",
  "Japan West":       "japanw",
  "Korea Central":    "koreac",
  "Central India":    "centralindia",
  "South India":      "southindia",
  "West India":       "westindia",
  "UAE North":        "uaen",
  "South Africa North":"sanorth",
};

export function regionShort(region: string | undefined): string {
  if (!region) return "eastus";
  if (REGION_SHORT[region]) return REGION_SHORT[region];
  // Fallback: the region name is already a slug like "eastus" — keep it.
  return region.toLowerCase().replace(/[^a-z0-9]+/g, "");
}

export function cafSlug(s: string): string {
  return s.toLowerCase()
    .replace(/[^a-z0-9-]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .replace(/-{2,}/g, "-") || "workload";
}

function envShort(env: EnvId): string {
  // Already short-ish but force lowercase.
  return env.toLowerCase();
}

interface CafCtx {
  workload: string;          // project / vnet slug
  env: EnvId;
  region: string | undefined;
  seq?: string;              // default "001"
}

function suffix(ctx: CafCtx): string {
  const seq = ctx.seq ?? "001";
  return `${cafSlug(ctx.workload)}-${envShort(ctx.env)}-${regionShort(ctx.region)}-${seq}`;
}

// Shorter suffix without region/seq — used for RG names where the
// region is already captured by Azure's `location` attribute on the
// resource. Keeps RG names readable: `rg-acme-prod` instead of
// `rg-acme-prod-eastus-001`. (Other resources still need the longer
// suffix because they live IN an RG and may have multiple instances.)
function shortSuffix(ctx: CafCtx): string {
  return `${cafSlug(ctx.workload)}-${envShort(ctx.env)}`;
}

// ─── Per-resource generators ─────────────────────────────────────────
// Naming abbreviations follow the CAF table linked above; resources
// with hard length / charset limits get a compressed form.

export function cafRg(ctx: CafCtx): string {
  // RG location lives in the `location` attribute — no need to also
  // bake the region into the name. Same for seq: an RG is a container,
  // not a thing you tend to multi-instance side-by-side.
  return `rg-${shortSuffix(ctx)}`;
}

export function cafVnet(ctx: CafCtx): string {
  return `vnet-${suffix(ctx)}`;
}

export function cafSubnet(ctx: CafCtx, purpose: string): string {
  return `snet-${cafSlug(ctx.workload)}-${cafSlug(purpose)}-${envShort(ctx.env)}`;
}

export function cafNsg(ctx: CafCtx, purpose: string): string {
  return `nsg-${cafSlug(ctx.workload)}-${cafSlug(purpose)}-${envShort(ctx.env)}`;
}

export function cafKeyVault(ctx: CafCtx): string {
  // KV is 3-24 chars, alphanumeric + dashes. Compress workload + env + seq.
  const compressed = `kv-${cafSlug(ctx.workload).replace(/-/g, "").slice(0, 12)}-${envShort(ctx.env)}-${ctx.seq ?? "001"}`;
  return compressed.slice(0, 24);
}

export function cafStorageAccount(ctx: CafCtx): string {
  // SA is 3-24 chars, lowercase alphanumeric ONLY (no dashes).
  const sluglet = cafSlug(ctx.workload).replace(/-/g, "");
  const compressed = `st${sluglet}${envShort(ctx.env)}${ctx.seq ?? "001"}`;
  return compressed.replace(/[^a-z0-9]/g, "").slice(0, 24);
}

export function cafAks(ctx: CafCtx): string {
  return `aks-${suffix(ctx)}`;
}

export function cafAppGateway(ctx: CafCtx): string {
  return `agw-${suffix(ctx)}`;
}

export function cafFirewall(ctx: CafCtx): string {
  return `afw-${suffix(ctx)}`;
}

export function cafLogAnalytics(ctx: CafCtx): string {
  return `log-${suffix(ctx)}`;
}

// Generic — for the resources we don't have a dedicated helper for yet.
// Caller passes the resource-type abbreviation (e.g. "redis", "psql").
export function cafGeneric(typeAbbr: string, ctx: CafCtx): string {
  return `${typeAbbr}-${suffix(ctx)}`;
}
