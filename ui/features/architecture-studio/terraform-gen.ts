// One-way generator: NetworkArchitecture → a best-practice, MODULAR Terraform
// project (multiple files, a reusable network module, remote state backend,
// variables/outputs separated). Deterministic; runs on every canvas edit.
// (Bidirectional HCL→canvas is deferred per the plan.)
import type { Cloud, NetworkArchitecture, NetworkService } from "../../components/arch-editor/types";
import type { EnvId } from "./environments";
import { cafRg } from "./caf-naming";
import { lookupStencil } from "../../components/arch-editor/stencil-catalog";
import { tfResourceBlock, resolveEmittedTfType } from "./resource-schemas";
import { emitGovernanceTf } from "../governance/policy-emit";
import { emitAzurePrivateEndpoint, unsupportedPrivateEndpointNote } from "./private-endpoints";
import { loadPolicyOverrides } from "../governance/policy-store";

export interface TfFile { path: string; content: string }

const PROVIDER_SRC: Record<Cloud, { name: string; source: string }> = {
  azure: { name: "azurerm", source: "hashicorp/azurerm" },
  aws:   { name: "aws",     source: "hashicorp/aws" },
  gcp:   { name: "google",  source: "hashicorp/google" },
};

function tfName(s: string): string {
  return s.toLowerCase().replace(/[^a-z0-9]+/g, "_").replace(/^_+|_+$/g, "") || "resource";
}

// ─── Auto-reserved subnets for VNet-injected services ──────────────────────
//
// Some Azure services REQUIRE specific named subnets in the host VNet —
// Databricks VNet injection needs `snet-databricks-public` + `-private`,
// the workspace's `custom_parameters` references them by name. The canvas
// doesn't ask the user to draw these (they're an implementation detail
// of vnet_injection); we synthesize them at TF-gen time so the module's
// `subnets` map has them when the workspace's NSG associations look them
// up.
//
// CIDR allocation: we slice the VNet's address space at high octets
// (.250 / .251 / .252 …) so we don't collide with the user's
// hand-drawn subnets which typically allocate from .0/.1/.2/… upward.
// If a user explicitly picks one of these /24s, that's a collision —
// rare enough for the demo path, can be revisited with a CIDR planner.

interface SyntheticSubnet {
  name: string;
  cidr: string;
  purpose: string;
  /** Azure subnet delegation target — e.g. "Microsoft.Databricks/workspaces".
   *  Databricks (and a handful of other PaaS services) requires the VNet-
   *  injected subnets to carry a delegation block, otherwise the workspace
   *  apply fails with "required public subnet delegation … not found". */
  delegation?: string;
}

function deriveVnetPrefix(vnetCidr: string): string | null {
  // "10.0.0.0/16" → "10.0", "192.168.0.0/16" → "192.168", "172.16.0.0/12" → null (heuristic skip).
  const m = /^(\d+)\.(\d+)\./.exec(vnetCidr || "");
  if (!m) return null;
  return `${m[1]}.${m[2]}`;
}

function autoReservedSubnets(vnet: NetworkArchitecture["vnets"][number]): SyntheticSubnet[] {
  const extras: SyntheticSubnet[] = [];
  const prefix = deriveVnetPrefix(vnet.cidr);
  if (!prefix) return extras;
  const existing = new Set(vnet.subnets.map((s) => s.name));

  // Databricks VNet injection — only when at least one workspace on this
  // VNet has vnet_injection enabled (default true).
  const services: NetworkService[] = vnet.subnets.flatMap((s) => s.services);
  const wantsDatabricks = services.some((svc) => {
    if (lookupStencil(svc.name)?.key !== "databricks") return false;
    const inj = svc.config?.vnet_injection;
    return inj === undefined || inj === true || String(inj) === "true";
  });
  if (wantsDatabricks) {
    // Both subnets MUST carry `Microsoft.Databricks/workspaces`
    // delegation, or the workspace apply fails with
    // "required public subnet delegation … not found".
    const dbxDelegation = "Microsoft.Databricks/workspaces";
    if (!existing.has("snet-databricks-public")) {
      extras.push({ name: "snet-databricks-public",  cidr: `${prefix}.250.0/24`, purpose: "data", delegation: dbxDelegation });
    }
    if (!existing.has("snet-databricks-private")) {
      extras.push({ name: "snet-databricks-private", cidr: `${prefix}.251.0/24`, purpose: "data", delegation: dbxDelegation });
    }
  }
  return extras;
}

/** Build the full Terraform project as a set of files.
 *
 *  Two layouts:
 *
 *    FLAT  (topology_pattern === "single-vnet")
 *      Everything goes into a single `main.tf` — resource group +
 *      VNet + subnet(s) + every service as a top-level resource
 *      block. No modules/, no services.tf split. Right shape for
 *      POC / strict / minimal architectures where the indirection
 *      of a network module would obscure rather than help.
 *
 *    MODULAR  (default — enterprise shape, always preferred)
 *      The original layout: versions/providers/backend/variables/
 *      tfvars at the root, network module reused per VNet, services
 *      in services.tf, outputs in outputs.tf. This is what DevOps
 *      engineers expect and what house styles enforce, even for a
 *      single-VNet arch. FLAT is opt-in only.
 *
 *  Routing precedence (top wins):
 *    1. `public_mode: true`                → flat (no VNet exists to modularise)
 *    2. `terraform_layout: "flat"` explicit → flat
 *    3. `terraform_layout: "modular"`      → modular
 *    4. unset                              → **modular** (new default, was
 *                                            an is-it-single-vnet heuristic
 *                                            that hid the enterprise shape from
 *                                            operators building small archs) */
export function generateTerraformFiles(arch: NetworkArchitecture, cloud: Cloud, env: EnvId, projectId?: string | null): TfFile[] {
  const wantsFlat =
    arch.public_mode === true
      ? true
      : arch.terraform_layout === "flat";
  const base = wantsFlat
    ? generateFlatProject(arch, cloud, env)
    : generateModularProject(arch, cloud, env);
  // Stage 4 (Policy Studio) — when a project has policy overrides
  // configured, append the governance/*.tf files emitted by the
  // Studio. These ship alongside services.tf in the same bundle, so
  // Push-to-Git / Deploy applies workloads + governance atomically.
  // No-op when projectId is null (sample mode) or no overrides set.
  if (projectId && (cloud === "azure" || cloud === "aws")) {
    try {
      const overrides = loadPolicyOverrides(projectId, cloud);
      const governanceFiles = emitGovernanceTf(overrides);
      if (governanceFiles.length > 0) return [...base, ...governanceFiles];
    } catch {
      // Governance emit is best-effort; never break the core TF bundle.
    }
  }
  return base;
}


// ─── Flat layout (POC / strict / single-vnet) ───────────────────────
// Everything inline so the user sees exactly what will be provisioned
// in one file. No 'modules/network/' generic template — that pattern
// was the #1 'this looks like boilerplate' complaint for small archs.
function generateFlatProject(arch: NetworkArchitecture, cloud: Cloud, env: EnvId): TfFile[] {
  const prov = PROVIDER_SRC[cloud];
  const region = arch.vnets[0]?.region ?? (cloud === "aws" ? "us-east-1" : cloud === "gcp" ? "us-central1" : "eastus");
  const header = (f: string) => `# ${f} — generated by Matrix Architecture Studio (${cloud.toUpperCase()} · ${env})\n# Edits are one-way (canvas → Terraform) for now.\n`;

  // `tls` provider goes into required_providers for Azure paths so the
  // VM schema's auto-generated SSH key works without a pre-existing
  // ~/.ssh/id_rsa.pub on the runner.
  // Azure-only side providers:
  //   tls    — auto-generated SSH keys for Linux VMs (no ~/.ssh dependency)
  //   random — globally-unique name suffixes for resources with global
  //            DNS namespaces (ACR, Storage Account, Key Vault, etc.)
  const sideProviders = cloud === "azure"
    ? `\n    tls = {\n      source  = "hashicorp/tls"\n      version = ">= 4.0"\n    }\n    random = {\n      source  = "hashicorp/random"\n      version = ">= 3.6"\n    }\n    time = {\n      source  = "hashicorp/time"\n      version = ">= 0.11"\n    }`
    : "";
  const versions = header("versions.tf") +
    `terraform {\n  required_version = ">= 1.5.0"\n  required_providers {\n    ${prov.name} = {\n      source  = "${prov.source}"\n      version = ">= 3.0"\n    }${sideProviders}\n  }\n}\n`;
  const providers = header("providers.tf") +
    (cloud === "azure"
      ? `provider "azurerm" {\n  features {}\n}\n\n# Tenant + sub context — required by Key Vault, role assignments,\n# and anything that uses RBAC / object IDs derived from the signed-in\n# service principal.\ndata "azurerm_client_config" "current" {}\n`
      : cloud === "aws"
      ? `provider "aws" {\n  region = var.location\n}\n`
      : `provider "google" {\n  region = var.location\n}\n`);
  const variables = header("variables.tf") +
    `variable "location" {\n  description = "Primary region/location."\n  type        = string\n  default     = "${region}"\n}\n\n` +
    `variable "environment" {\n  description = "Deployment environment (DEV/QA/UAT/PROD)."\n  type        = string\n  default     = "${env}"\n}\n`;
  const tfvars = `# ${env} environment values.\nlocation    = "${region}"\nenvironment = "${env}"\n`;

  // ── main.tf — every resource block inline ────────────────────
  const mainLines: string[] = [header("main.tf").trimEnd(), ""];
  const vnet = arch.vnets[0];
  if (!vnet) {
    mainLines.push("# No VNet on the canvas — add resources in Architecture Studio to generate Terraform.");
    return [
      { path: "versions.tf",      content: versions },
      { path: "providers.tf",     content: providers },
      { path: "variables.tf",     content: variables },
      { path: "terraform.tfvars", content: tfvars },
      { path: "main.tf",          content: mainLines.join("\n") },
      { path: "README.md",        content: flatReadme(cloud, env, false) },
    ];
  }
  const vn = tfName(vnet.name);

  // PUBLIC MODE — services float, no networking at all in the TF.
  // For Azure we still need a resource group (services live in one);
  // AWS / GCP don't have an equivalent grouping. Either way: NO VNet,
  // NO subnet, NO firewall, NO peering. Just the resources the user
  // actually asked for.
  if (arch.public_mode) {
    if (cloud === "azure") {
      const rgName = cafRg({ workload: vnet.name || "poc", env, region: vnet.region });
      mainLines.push(`# ── Resource group (services need one) ────────────────`);
      mainLines.push(`resource "azurerm_resource_group" "this" {`);
      mainLines.push(`  name     = "${rgName}"`);
      mainLines.push(`  location = var.location`);
      mainLines.push(`}`);
      mainLines.push("");
    }
    mainLines.push(`# ── Services (PUBLIC MODE — no VNet, no subnet) ───────`);
    const services = vnet.subnets.flatMap((s) =>
      s.services.map((svc) => ({ svc, subnet: s })),
    );
    if (services.length === 0) {
      mainLines.push(`# No services on the canvas yet.`);
    } else {
      for (const { svc, subnet } of services) {
        mainLines.push(tfResourceBlock(svc, {
          cloud: vnet.cloud ?? cloud,
          resourceName: tfName(svc.name),
          displayName: svc.name,
          // No VNet binding in public mode — pass empty strings so
          // the schema knows there's no subnet to wire up.
          vnetName: "",
          subnetName: subnet.name,
          subnetPurpose: subnet.purpose,
          // FLAT/PUBLIC: RG is `azurerm_resource_group.this`, inline.
          resourceGroupRef: "azurerm_resource_group.this.name",
        }));
        mainLines.push("");
      }
    }
    return [
      { path: "versions.tf",      content: versions },
      { path: "providers.tf",     content: providers },
      { path: "variables.tf",     content: variables },
      { path: "terraform.tfvars", content: tfvars },
      { path: "main.tf",          content: mainLines.join("\n") },
      { path: "README.md",        content: flatReadme(cloud, env, true) },
    ];
  }

  if (cloud === "azure") {
    const rgName = cafRg({ workload: vnet.name, env, region: vnet.region });
    mainLines.push(`# ── Resource group + network ─────────────────────────────`);
    mainLines.push(`resource "azurerm_resource_group" "this" {`);
    mainLines.push(`  name     = "${rgName}"`);
    mainLines.push(`  location = var.location`);
    mainLines.push(`}`);
    mainLines.push("");
    mainLines.push(`resource "azurerm_virtual_network" "this" {`);
    mainLines.push(`  name                = "${vnet.name}"`);
    mainLines.push(`  address_space       = ["${vnet.cidr}"]`);
    mainLines.push(`  location            = azurerm_resource_group.this.location`);
    mainLines.push(`  resource_group_name = azurerm_resource_group.this.name`);
    mainLines.push(`  tags = {`);
    mainLines.push(`    environment = var.environment`);
    mainLines.push(`  }`);
    mainLines.push(`}`);
    mainLines.push("");
    for (const subnet of vnet.subnets) {
      const sn = tfName(subnet.name);
      mainLines.push(`resource "azurerm_subnet" "${sn}" {`);
      mainLines.push(`  name                 = "${subnet.name}"`);
      mainLines.push(`  resource_group_name  = azurerm_resource_group.this.name`);
      mainLines.push(`  virtual_network_name = azurerm_virtual_network.this.name`);
      mainLines.push(`  address_prefixes     = ["${subnet.cidr}"]`);
      mainLines.push(`}`);
      mainLines.push("");
    }
  } else if (cloud === "aws") {
    mainLines.push(`# ── VPC + subnets ────────────────────────────────────────`);
    mainLines.push(`resource "aws_vpc" "this" {`);
    mainLines.push(`  cidr_block = "${vnet.cidr}"`);
    mainLines.push(`  tags = {`);
    mainLines.push(`    Name        = "${vnet.name}"`);
    mainLines.push(`    environment = var.environment`);
    mainLines.push(`  }`);
    mainLines.push(`}`);
    mainLines.push("");
    for (const subnet of vnet.subnets) {
      const sn = tfName(subnet.name);
      mainLines.push(`resource "aws_subnet" "${sn}" {`);
      mainLines.push(`  vpc_id     = aws_vpc.this.id`);
      mainLines.push(`  cidr_block = "${subnet.cidr}"`);
      mainLines.push(`  tags       = { Name = "${subnet.name}", purpose = "${subnet.purpose}" }`);
      mainLines.push(`}`);
      mainLines.push("");
    }
  } else {
    mainLines.push(`# ── VPC + subnetworks ────────────────────────────────────`);
    mainLines.push(`resource "google_compute_network" "this" {`);
    mainLines.push(`  name                    = "${vnet.name}"`);
    mainLines.push(`  auto_create_subnetworks = false`);
    mainLines.push(`}`);
    mainLines.push("");
    for (const subnet of vnet.subnets) {
      const sn = tfName(subnet.name);
      mainLines.push(`resource "google_compute_subnetwork" "${sn}" {`);
      mainLines.push(`  name          = "${subnet.name}"`);
      mainLines.push(`  network       = google_compute_network.this.id`);
      mainLines.push(`  ip_cidr_range = "${subnet.cidr}"`);
      mainLines.push(`  region        = var.location`);
      mainLines.push(`}`);
      mainLines.push("");
    }
  }

  // Services — one block per service in the canvas. Each one comes
  // from resource-schemas's tfResourceBlock so the cloud-specific
  // resource type is correct (azurerm_databricks_workspace,
  // azurerm_cognitive_account, etc).
  const services = vnet.subnets.flatMap((s) =>
    s.services.map((svc) => ({ svc, subnet: s })),
  );
  if (services.length > 0) {
    mainLines.push(`# ── Services ────────────────────────────────────────────`);
    for (const { svc, subnet } of services) {
      const resourceName = tfName(svc.name);
      mainLines.push(tfResourceBlock(svc, {
        cloud: vnet.cloud ?? cloud,
        resourceName,
        displayName: svc.name,
        vnetName: vnet.name,
        subnetName: subnet.name,
        subnetPurpose: subnet.purpose,
        // FLAT (non-public): RG + subnet are inline resources, not module outputs.
        resourceGroupRef: "azurerm_resource_group.this.name",
        subnetRef: `azurerm_subnet.${tfName(subnet.name)}.id`,
      }));
      mainLines.push("");
      // If this service asked for a private endpoint AND we're on Azure,
      // emit the full PE + private DNS zone + VNet link trio. Without
      // this, `public_network_access_enabled = false` alone leaves the
      // resource unreachable (DNS resolves to the public IP, which is
      // now blocked). See private-endpoints.ts for the mapping table.
      if (svc.private_endpoint && (vnet.cloud ?? cloud) === "azure") {
        // Resolve the tfType the same way tfResourceBlock does, so the
        // PE's `private_connection_resource_id` reference (`<tf>.<name>.id`)
        // points at the actual resource type we just emitted.
        const tfType = resolveEmittedTfType(svc, vnet.cloud ?? cloud);
        if (tfType) {
          const peBlock = emitAzurePrivateEndpoint({
            resourceName,
            tfType,
            subnetIdExpr: `azurerm_subnet.${tfName(subnet.name)}.id`,
            vnetIdExpr: "azurerm_virtual_network.this.id",
            rgNameExpr: "azurerm_resource_group.this.name",
            locationExpr: "azurerm_resource_group.this.location",
          });
          mainLines.push(peBlock ?? unsupportedPrivateEndpointNote(tfType, resourceName));
          mainLines.push("");
        }
      }
    }
  } else {
    mainLines.push(`# No services on the canvas yet — add resources in Architecture Studio.`);
  }

  return [
    { path: "versions.tf",      content: versions },
    { path: "providers.tf",     content: providers },
    { path: "variables.tf",     content: variables },
    { path: "terraform.tfvars", content: tfvars },
    { path: "main.tf",          content: mainLines.join("\n") },
    { path: "README.md",        content: flatReadme(cloud, env, false) },
  ];
}

function flatReadme(cloud: Cloud, env: EnvId, publicMode: boolean): string {
  const body = publicMode
    ? `# ${cloud.toUpperCase()} Terraform — ${env}  ·  PUBLIC MODE\n\nNo virtual network, no subnet — just the services you asked for, exposed via their built-in public endpoints. Cheapest, simplest POC shape.\n\n`
    : `# ${cloud.toUpperCase()} Terraform — ${env}\n\nFlat layout (POC / strict scope). Everything inline in \`main.tf\`.\n\n`;
  const tree = publicMode
    ? "```\n.\n├── versions.tf        # required_version + providers\n├── providers.tf       # provider config\n├── variables.tf       # root inputs\n├── terraform.tfvars   # env values\n└── main.tf            # resource group + services (no VNet)\n```\n\n"
    : "```\n.\n├── versions.tf        # required_version + providers\n├── providers.tf       # provider config\n├── variables.tf       # root inputs\n├── terraform.tfvars   # env values\n└── main.tf            # resource group + network + every service\n```\n\n";
  return body + tree +
    "```bash\nterraform init\nterraform plan  -var-file=terraform.tfvars\nterraform apply -var-file=terraform.tfvars\n```\n";
}


// ─── Modular layout (enterprise / multi-vnet) ───────────────────────
function generateModularProject(arch: NetworkArchitecture, cloud: Cloud, env: EnvId): TfFile[] {
  const prov = PROVIDER_SRC[cloud];
  const region = arch.vnets[0]?.region ?? (cloud === "aws" ? "us-east-1" : cloud === "gcp" ? "us-central1" : "eastus");
  const header = (f: string) => `# ${f} — generated by Matrix Architecture Studio (${cloud.toUpperCase()} · ${env})\n# Edits are one-way (canvas → Terraform) for now.\n`;

  // ── versions.tf ──────────────────────────────────────────────
  // `tls` provider added for Azure so VM schema can auto-generate
  // SSH keys (no dependency on a file on the terraform runner).
  // Side providers — see the FLAT layout above for the rationale.
  const sideProvidersM = cloud === "azure"
    ? `\n    tls = {\n      source  = "hashicorp/tls"\n      version = ">= 4.0"\n    }\n    random = {\n      source  = "hashicorp/random"\n      version = ">= 3.6"\n    }\n    time = {\n      source  = "hashicorp/time"\n      version = ">= 0.11"\n    }`
    : "";
  const versions =
    header("versions.tf") +
    `terraform {\n  required_version = ">= 1.5.0"\n  required_providers {\n    ${prov.name} = {\n      source  = "${prov.source}"\n      version = ">= 3.0"\n    }${sideProvidersM}\n  }\n}\n`;

  // ── providers.tf ─────────────────────────────────────────────
  const providers =
    header("providers.tf") +
    (cloud === "azure"
      ? `provider "azurerm" {\n  features {}\n}\n`
      : cloud === "aws"
      ? `provider "aws" {\n  region = var.location\n}\n`
      : `provider "google" {\n  region = var.location\n}\n`);

  // ── backend.tf (placeholder, REWRITTEN by executor at apply) ────
  // We emit a placeholder so the file tree LOOKS complete, but the
  // actual backend block is injected by the TerraformExecutor at
  // apply time pointing at the project's saved (or auto-bootstrapped)
  // Azure Storage Account. Hardcoding "tfstate-rg" / "tfstateprodsa"
  // here was wrong — those resources don't exist in customer subs and
  // `terraform init` would fail before our injection could fix it.
  const backend =
    header("backend.tf") +
    `# This file is rewritten at apply time by Matrix's executor with the\n` +
    `# project's resolved state-backend config. If you run terraform\n` +
    `# locally OUTSIDE the platform, replace the empty terraform block\n` +
    `# below with your own backend "azurerm" {...} pointing at your\n` +
    `# pre-provisioned tfstate storage account.\n` +
    `terraform {\n  # backend "azurerm" {} — injected at apply time\n}\n`;

  // ── variables.tf (root) ──────────────────────────────────────
  const variables =
    header("variables.tf") +
    `variable "location" {\n  description = "Primary region/location."\n  type        = string\n  default     = "${region}"\n}\n\n` +
    `variable "environment" {\n  description = "Deployment environment (DEV/QA/UAT/PROD)."\n  type        = string\n  default     = "${env}"\n}\n`;

  // ── terraform.tfvars ─────────────────────────────────────────
  const tfvars =
    `# ${env} environment values.\nlocation    = "${region}"\nenvironment = "${env}"\n`;

  // ── main.tf (root → network module calls) ────────────────────
  const mainLines: string[] = [header("main.tf").trimEnd(), ""];
  for (const vnet of arch.vnets) {
    const vn = tfName(vnet.name);
    mainLines.push(`module "network_${vn}" {`);
    mainLines.push(`  source      = "./modules/network"`);
    mainLines.push(`  vnet_name   = "${vnet.name}"`);
    if (cloud === "aws") mainLines.push(`  cidr_block  = "${vnet.cidr}"`);
    else mainLines.push(`  address_space = ["${vnet.cidr}"]`);
    mainLines.push(`  location    = var.location`);
    mainLines.push(`  environment = var.environment`);
    mainLines.push(`  subnets = {`);
    for (const s of vnet.subnets) {
      mainLines.push(`    "${s.name}" = { cidr = "${s.cidr}", purpose = "${s.purpose}" }`);
    }
    // Synthesize subnets that VNet-injected services require but the
    // user didn't draw on the canvas (Databricks today; AKS / API
    // Management / Bastion likely follow). Keeps the module input
    // self-contained so consumers don't need ARM-side cross-references.
    for (const extra of autoReservedSubnets(vnet)) {
      const delegation = extra.delegation ? `, delegation = "${extra.delegation}"` : "";
      mainLines.push(`    "${extra.name}" = { cidr = "${extra.cidr}", purpose = "${extra.purpose}"${delegation} }  # auto-reserved`);
    }
    mainLines.push(`  }`);
    mainLines.push(`}`);
    mainLines.push("");
  }
  const main = mainLines.join("\n");

  // ── services.tf (workload resources, referencing module subnets) ─
  // Each service emits a best-practice resource block from its filled-in form
  // config (resource-schemas.ts). Unconfigured services use schema defaults.
  const svcLines: string[] = [header("services.tf").trimEnd(), ""];
  for (const vnet of arch.vnets) {
    const vn = tfName(vnet.name);
    for (const subnet of vnet.subnets) {
      for (const svc of subnet.services) {
        const resourceName = `${vn}_${tfName(svc.name)}`;
        svcLines.push(tfResourceBlock(svc, {
          cloud: vnet.cloud ?? cloud,
          resourceName,
          displayName: svc.name,
          vnetName: vnet.name,
          subnetName: subnet.name,
          subnetPurpose: subnet.purpose,
        }));
        svcLines.push("");
        // Private endpoint fan-out — modular path. Same logic as flat,
        // but the RG / VNet / subnet references come from the network
        // module outputs (network module exports vnet_id, subnet_ids
        // map, resource_group_name — see networkModuleOutputs()).
        if (svc.private_endpoint && (vnet.cloud ?? cloud) === "azure") {
          const tfType = resolveEmittedTfType(svc, vnet.cloud ?? cloud);
          if (tfType) {
            const peBlock = emitAzurePrivateEndpoint({
              resourceName,
              tfType,
              subnetIdExpr: `module.network_${vn}.subnet_ids["${subnet.name}"]`,
              vnetIdExpr: `module.network_${vn}.vnet_id`,
              rgNameExpr: `module.network_${vn}.resource_group_name`,
              locationExpr: "var.location",
            });
            svcLines.push(peBlock ?? unsupportedPrivateEndpointNote(tfType, resourceName));
            svcLines.push("");
          }
        }
      }
    }
  }
  for (const c of arch.connections) {
    svcLines.push(`# connection: ${c.from_vnet} → ${c.to_vnet} (${c.kind})${c.description ? " — " + c.description : ""}`);
  }
  const services = svcLines.join("\n");

  // ── outputs.tf (root) ────────────────────────────────────────
  const outLines: string[] = [header("outputs.tf").trimEnd(), ""];
  for (const vnet of arch.vnets) {
    const vn = tfName(vnet.name);
    outLines.push(`output "${vn}_vnet_id" {`);
    outLines.push(`  description = "ID of the ${vnet.name} network."`);
    outLines.push(`  value       = module.network_${vn}.vnet_id`);
    outLines.push(`}`);
    outLines.push(`output "${vn}_subnet_ids" {`);
    outLines.push(`  value = module.network_${vn}.subnet_ids`);
    outLines.push(`}`);
    outLines.push("");
  }
  const outputs = outLines.join("\n");

  // ── modules/network/* ────────────────────────────────────────
  const modVars = header("modules/network/variables.tf") + networkModuleVariables(cloud);
  const modMain = header("modules/network/main.tf") + networkModuleMain(cloud);
  const modOut = header("modules/network/outputs.tf") + networkModuleOutputs(cloud);

  // ── README.md ────────────────────────────────────────────────
  const readme =
    `# ${cloud.toUpperCase()} Terraform — ${env}\n\nGenerated by Matrix Architecture Studio. Best-practice modular layout:\n\n` +
    "```\n.\n├── versions.tf        # required_version + providers\n├── providers.tf       # provider config\n├── backend.tf         # remote state\n├── variables.tf       # root inputs\n├── terraform.tfvars   # env values\n├── main.tf            # network module calls\n├── services.tf        # workload resources\n├── outputs.tf         # root outputs\n└── modules/\n    └── network/       # reusable VNet + subnets module\n```\n\n" +
    "```bash\nterraform init\nterraform plan  -var-file=terraform.tfvars\nterraform apply -var-file=terraform.tfvars\n```\n";

  return [
    { path: "versions.tf", content: versions },
    { path: "providers.tf", content: providers },
    { path: "backend.tf", content: backend },
    { path: "variables.tf", content: variables },
    { path: "terraform.tfvars", content: tfvars },
    { path: "main.tf", content: main },
    { path: "services.tf", content: services },
    { path: "outputs.tf", content: outputs },
    { path: "modules/network/main.tf", content: modMain },
    { path: "modules/network/variables.tf", content: modVars },
    { path: "modules/network/outputs.tf", content: modOut },
    { path: "README.md", content: readme },
  ];
}

function networkModuleVariables(cloud: Cloud): string {
  // `delegation` is optional — null on every subnet except VNet-injected
  // PaaS targets like Databricks. The Azure module path emits a dynamic
  // block when it's set; other clouds ignore the field.
  const common =
    `variable "vnet_name"   { type = string }\n` +
    `variable "location"    { type = string }\n` +
    `variable "environment" { type = string }\n` +
    `variable "subnets" {\n  description = "Map of subnet name → { cidr, purpose, delegation? }."\n  type = map(object({\n    cidr       = string\n    purpose    = string\n    delegation = optional(string)\n  }))\n}\n`;
  if (cloud === "aws") return `variable "cidr_block" { type = string }\n` + common;
  if (cloud === "gcp") return common;
  return `variable "address_space" { type = list(string) }\n` + common;
}

function networkModuleMain(cloud: Cloud): string {
  if (cloud === "aws") {
    return `resource "aws_vpc" "this" {\n  cidr_block = var.cidr_block\n  tags = {\n    Name        = var.vnet_name\n    environment = var.environment\n  }\n}\n\n` +
      `resource "aws_subnet" "this" {\n  for_each   = var.subnets\n  vpc_id     = aws_vpc.this.id\n  cidr_block = each.value.cidr\n  tags = {\n    Name    = each.key\n    purpose = each.value.purpose\n  }\n}\n`;
  }
  if (cloud === "gcp") {
    return `resource "google_compute_network" "this" {\n  name                    = var.vnet_name\n  auto_create_subnetworks = false\n}\n\n` +
      `resource "google_compute_subnetwork" "this" {\n  for_each      = var.subnets\n  name          = each.key\n  network       = google_compute_network.this.id\n  ip_cidr_range = each.value.cidr\n  region        = var.location\n}\n`;
  }
  // Azure subnet gets a dynamic delegation block. Databricks / Container
  // Instances / App Service / API Management / Bastion + others require
  // it; absent it the workspace/service apply throws "required ... subnet
  // delegation … not found". The block only renders when the input map
  // sets `delegation` for that subnet — most subnets stay clean.
  return `resource "azurerm_resource_group" "this" {\n  name     = "\${var.vnet_name}-rg"\n  location = var.location\n}\n\n` +
    `resource "azurerm_virtual_network" "this" {\n  name                = var.vnet_name\n  address_space       = var.address_space\n  location            = azurerm_resource_group.this.location\n  resource_group_name = azurerm_resource_group.this.name\n  tags = {\n    environment = var.environment\n  }\n}\n\n` +
    `resource "azurerm_subnet" "this" {\n  for_each             = var.subnets\n  name                 = each.key\n  resource_group_name  = azurerm_resource_group.this.name\n  virtual_network_name = azurerm_virtual_network.this.name\n  address_prefixes     = [each.value.cidr]\n\n  dynamic "delegation" {\n    for_each = each.value.delegation == null ? [] : [each.value.delegation]\n    content {\n      name = replace(delegation.value, "/", "-")\n      service_delegation {\n        name    = delegation.value\n        actions = [\n          "Microsoft.Network/virtualNetworks/subnets/join/action",\n          "Microsoft.Network/virtualNetworks/subnets/prepareNetworkPolicies/action",\n          "Microsoft.Network/virtualNetworks/subnets/unprepareNetworkPolicies/action",\n        ]\n      }\n    }\n  }\n}\n`;
}

function networkModuleOutputs(cloud: Cloud): string {
  if (cloud === "aws") {
    return `output "vnet_id"    { value = aws_vpc.this.id }\n` +
      `output "subnet_ids" { value = { for k, s in aws_subnet.this : k => s.id } }\n`;
  }
  if (cloud === "gcp") {
    return `output "vnet_id"    { value = google_compute_network.this.id }\n` +
      `output "subnet_ids" { value = { for k, s in google_compute_subnetwork.this : k => s.id } }\n`;
  }
  return `output "vnet_id"             { value = azurerm_virtual_network.this.id }\n` +
    `output "resource_group_name" { value = azurerm_resource_group.this.name }\n` +
    `output "subnet_ids"          { value = { for k, s in azurerm_subnet.this : k => s.id } }\n`;
}
