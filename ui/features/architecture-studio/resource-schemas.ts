// Per-resource configuration schemas → best-practice Terraform.
//
// Each cloud service maps to a real Terraform resource type and a list of
// editable parameters (with types, requiredness, best-practice defaults, and
// help). The Architecture Studio renders these as a form (ResourceForm.tsx);
// the same schema drives Terraform generation (terraform-gen.ts) so what the
// user fills in is exactly what lands in the .tf file.
//
// Coverage: deep schemas for the headline Azure/AWS/GCP services below; every
// other catalogued service falls back to a sensible per-kind generic schema, so
// dropping ANY resource onto the canvas still opens a form. To extend: add a
// stencil-key entry to SCHEMAS — no other code changes.
import type { Cloud, ConfigValue, NetworkService, ServiceKind } from "../../components/arch-editor/types";
import { lookupStencil } from "../../components/arch-editor/stencil-catalog";

// 2026-06-25: added `multiselect` so resources that contain sub-resources
// (Azure OpenAI model deployments, AKS node pools, Cosmos APIs, Service
// Bus queues, etc.) can expose a list-of-strings picker without the
// schema collapsing into a wall of booleans. Value is stored as
// comma-separated string in ConfigValue + parsed at form-render +
// terraform-gen time.
export type FieldType = "text" | "number" | "boolean" | "select" | "password" | "multiselect";

export interface SchemaField {
  id: string;                 // terraform attribute name (also config key)
  label: string;
  type: FieldType;
  required?: boolean;
  default?: ConfigValue;
  options?: string[];         // for select
  help?: string;
  group?: string;             // section in the form
  bestPractice?: boolean;     // tag the default as a hardening/best-practice choice
  /** When true, the field's value is stored in config and drives the
   *  block() / extra() / resolveTfType() callbacks but is NOT emitted
   *  as a raw `id = value` HCL attribute. Used for "logical" fields
   *  like `os_type` (picks Linux vs Windows VM resource), `access_model`
   *  (composes `rbac_authorization_enabled`), `vnet_injection` (drives
   *  the custom_parameters block), etc. — fields that select shape
   *  rather than mapping 1:1 to a Terraform attribute. */
  skipEmit?: boolean;
  /** Optional predicate — when present, the field is only shown in the
   *  form (and its default seeded) when this returns true for the
   *  current config. Used for branchy schemas like VM auth (SSH vs
   *  Password) where the password input shouldn't appear unless the
   *  user picked the Password path. */
  showIf?: (cfg: Record<string, ConfigValue>) => boolean;
}

export interface TfContext {
  cloud: Cloud;
  resourceName: string;       // terraform local resource name (sanitised)
  displayName: string;        // the resource's `name` attribute value
  vnetName: string;
  subnetName: string;
  subnetPurpose: string;
  // Azure-only: the HCL expression to use for `resource_group_name`.
  // FLAT/PUBLIC layouts pass `"azurerm_resource_group.this.name"`
  // because the RG is inline. MODULAR layouts leave this undefined and
  // we fall through to `module.network_<vnet>.resource_group_name`,
  // which matches the module block emitted by terraform-gen.ts.
  resourceGroupRef?: string;
  // Azure-only: the HCL expression for this resource's subnet_id.
  // FLAT passes `"azurerm_subnet.<sn>.id"`; MODULAR leaves undefined
  // and falls through to `module.network_<vnet>.subnet_ids["<sn>"]`.
  // Used by emitters that produce companion NICs / private endpoints.
  subnetRef?: string;
}

export interface ResourceSchema {
  tfType: string;
  doc: string;
  fields: SchemaField[];
  /** Set by genericSchema() so tfResourceBlock can emit a clearly-commented
   *  placeholder block instead of broken HCL. The previous behaviour — emit
   *  the resource with whatever fields the generic schema happens to include
   *  — produced `azurerm_mssql_database` blocks without `server_id` which
   *  fail `terraform plan` outright. A commented placeholder lets the rest
   *  of the canvas deploy and gives the user a clear next-action. */
  placeholder?: boolean;
  /** Extra nested HCL inside the resource block (best-practice blocks). */
  block?: (cfg: Record<string, ConfigValue>, ctx: TfContext) => string;
  /** Companion sibling resources emitted after the main block (e.g. S3 hardening). */
  extra?: (cfg: Record<string, ConfigValue>, ctx: TfContext) => string;
  /** Omit the auto-emitted `name = "..."` line (resource has no name attr). */
  noName?: boolean;
  /** Dynamic resource type — lets a single schema route to a different
   *  TF resource based on config (e.g. VM picks
   *  azurerm_linux_virtual_machine vs azurerm_windows_virtual_machine
   *  off `os_type`). Falls back to the static `tfType` when absent. */
  resolveTfType?: (cfg: Record<string, ConfigValue>) => string;
  /** Optional per-resource sanitizer for the `name = "..."` attribute.
   *  Some Azure resources have stricter charset/length rules than the
   *  canvas allows: VM names can't contain spaces, Storage Account
   *  names must be lowercase alphanumeric, etc. When set, this maps
   *  the user-typed displayName to a valid Azure name. */
  sanitizeName?: (displayName: string) => string;
}

const MAIN = "Main parameters";
const NET = "Networking";
const SEC = "Security";

// ─────────────────────────────────────────────────────────────────────────────
// Deep schemas, keyed by stencil catalog `key`.
// ─────────────────────────────────────────────────────────────────────────────
const SCHEMAS: Record<string, ResourceSchema> = {
  // ── Azure ──────────────────────────────────────────────────────────
  aks: {
    tfType: "azurerm_kubernetes_cluster",
    doc: "Managed Kubernetes (AKS) cluster. System node pool is configured inline; additional user node pools (workload / spot / GPU) are emitted as sibling `azurerm_kubernetes_cluster_node_pool` resources via the multi-select below.",
    fields: [
      { id: "dns_prefix", label: "DNS prefix", type: "text", required: true, default: "aks", group: MAIN, help: "DNS prefix for the cluster's API server." },
      { id: "kubernetes_version", label: "Kubernetes version", type: "text", default: "1.30", group: MAIN, help: "Pin a specific version (e.g. 1.30, 1.29). Leave blank to default to the AKS region's latest." },
      // ── SYSTEM node pool (inline default_node_pool block) ──
      { id: "system_node_count", label: "System pool — node count", type: "number", default: 3, group: MAIN, help: "Nodes in the system pool. AKS reserves these for kube-system / CoreDNS / metrics-server." },
      { id: "system_vm_size", label: "System pool — VM size", type: "select", default: "Standard_D4s_v5", options: ["Standard_D2s_v5", "Standard_D4s_v5", "Standard_D8s_v5", "Standard_E4s_v5"], group: MAIN },
      { id: "system_enable_auto_scaling", label: "System pool — autoscaling", type: "boolean", default: false, group: MAIN, help: "When on, system pool scales between min_count and max_count instead of staying fixed." },
      // ── ADDITIONAL node pools — multi-select, emits one per pick ──
      { id: "extra_node_pools", label: "Extra node pools", type: "multiselect",
        default: "",
        options: [
          "workload-general",   // general-purpose D4s_v5
          "workload-memory",    // memory-heavy E8s_v5
          "workload-compute",   // compute-heavy F8s_v2
          "workload-spot",      // spot D4s_v5 — cheap, can be evicted
          "workload-gpu",       // NC6s_v3 GPU
          "workload-arm64",     // ARM Ampere D4ps_v5
        ],
        group: MAIN, skipEmit: true,
        help: "Each picked pool becomes a sibling azurerm_kubernetes_cluster_node_pool. Sizes + spot/on-demand flags are baked into the pool name. Override per-pool in the .tf file if you need custom sizing.",
      },
      // ── ADDONS — multi-select, drives the various enable_* + addon blocks ──
      { id: "addons", label: "Cluster add-ons", type: "multiselect",
        default: "azure-policy,workload-identity",
        options: [
          "azure-policy",       // azure_policy_enabled
          "workload-identity",  // workload_identity_enabled + oidc_issuer_enabled
          "key-vault-csi",      // key_vault_secrets_provider block
          "monitor-oms",        // oms_agent block (Log Analytics)
          "open-service-mesh",  // open_service_mesh_enabled
          "image-cleaner",      // image_cleaner_enabled
        ],
        group: SEC, skipEmit: true, bestPractice: true,
        help: "Production-grade defaults: azure-policy + workload-identity. Add key-vault-csi to mount secrets without storing them on disk. Add monitor-oms when a Log Analytics workspace is on the canvas.",
      },
      { id: "network_plugin", label: "Network plugin", type: "select", default: "azure", options: ["azure", "kubenet", "azure-cni-overlay"], group: NET, bestPractice: true,
        help: "azure = full CNI, every pod gets a VNet IP. kubenet = bridge-network, smaller IP footprint. azure-cni-overlay = pods on a private overlay, only nodes use VNet IPs (recommended for large clusters)." },
      { id: "private_cluster_enabled", label: "Private cluster", type: "boolean", default: true, group: SEC, bestPractice: true, help: "Private API server — no public endpoint. Required for production." },
      { id: "rbac_enabled", label: "AAD RBAC", type: "boolean", default: true, group: SEC, bestPractice: true, help: "Use Azure AD for k8s RBAC instead of local accounts." },
    ],
    block: (cfg) => {
      const autoScale = cfg.system_enable_auto_scaling === true || String(cfg.system_enable_auto_scaling) === "true";
      const addonsRaw = String(cfg.addons ?? "").split(",").map((s) => s.trim()).filter(Boolean);
      const addons = new Set(addonsRaw);
      const parts: string[] = [];
      // System pool
      parts.push(
        "default_node_pool {\n" +
        `  name       = "system"\n` +
        `  vm_size    = ${str(cfg.system_vm_size, "Standard_D4s_v5")}\n` +
        (autoScale
          ? `  enable_auto_scaling = true\n  min_count = ${num(cfg.system_node_count, 3)}\n  max_count = ${num(cfg.system_node_count, 3) + 2}\n`
          : `  node_count = ${num(cfg.system_node_count, 3)}\n`
        ) +
        "}"
      );
      // Identity — always system-assigned by default; workload-identity addon
      // also flips the oidc_issuer + workload_identity flags below.
      parts.push("identity {\n  type = \"SystemAssigned\"\n}");
      // Addon-driven properties
      if (addons.has("azure-policy"))      parts.push("azure_policy_enabled    = true");
      if (addons.has("workload-identity")) parts.push("workload_identity_enabled = true\noidc_issuer_enabled       = true");
      if (addons.has("image-cleaner"))     parts.push("image_cleaner_enabled  = true");
      if (addons.has("open-service-mesh")) parts.push("open_service_mesh_enabled = true");
      if (addons.has("key-vault-csi"))     parts.push("key_vault_secrets_provider {\n  secret_rotation_enabled = true\n}");
      if (addons.has("monitor-oms"))       parts.push("oms_agent {\n  # Wire log_analytics_workspace_id from a Log Analytics resource on the canvas.\n  log_analytics_workspace_id = null\n}");
      // RBAC + AAD integration
      const rbac = cfg.rbac_enabled === true || cfg.rbac_enabled === undefined || String(cfg.rbac_enabled) === "true";
      parts.push(`role_based_access_control_enabled = ${rbac}`);
      // Network plugin
      const netPlugin = String(cfg.network_plugin ?? "azure");
      parts.push(`network_profile {\n  network_plugin = ${JSON.stringify(netPlugin)}\n}`);
      return parts.join("\n");
    },
    extra: (cfg, ctx) => {
      // One sibling azurerm_kubernetes_cluster_node_pool per picked
      // "extra_node_pools" entry. Each pool has a curated VM size +
      // spot/on-demand + GPU/ARM flag derived from its name.
      const raw = String(cfg.extra_node_pools ?? "").trim();
      if (!raw) return "";
      const picks = raw.split(",").map((s) => s.trim()).filter(Boolean);
      if (picks.length === 0) return "";
      // Pool catalogue — name → spec. Keep VM sizes + counts conservative
      // so the user gets a working baseline they can tune up in .tf.
      const CATALOG: Record<string, { size: string; count: number; spot: boolean; taint?: string; mode: "User" }> = {
        "workload-general":  { size: "Standard_D4s_v5",  count: 2, spot: false, mode: "User" },
        "workload-memory":   { size: "Standard_E8s_v5",  count: 2, spot: false, mode: "User" },
        "workload-compute":  { size: "Standard_F8s_v2",  count: 2, spot: false, mode: "User" },
        "workload-spot":     { size: "Standard_D4s_v5",  count: 2, spot: true,  mode: "User", taint: "kubernetes.azure.com/scalesetpriority=spot:NoSchedule" },
        "workload-gpu":      { size: "Standard_NC6s_v3", count: 1, spot: false, mode: "User", taint: "nvidia.com/gpu=present:NoSchedule" },
        "workload-arm64":    { size: "Standard_D4ps_v5", count: 2, spot: false, mode: "User" },
      };
      return picks.map((pool) => {
        const spec = CATALOG[pool];
        if (!spec) return "";
        const resName = `${ctx.resourceName}_${tfSlug(pool)}`;
        const poolName = pool.replace(/-/g, "").slice(0, 12);  // AKS limits node pool names to lowercase alphanumeric, ≤12 chars
        const lines: string[] = [];
        lines.push(`resource "azurerm_kubernetes_cluster_node_pool" "${resName}" {`);
        lines.push(`  name                  = ${JSON.stringify(poolName)}`);
        lines.push(`  kubernetes_cluster_id = azurerm_kubernetes_cluster.${ctx.resourceName}.id`);
        lines.push(`  vm_size               = ${JSON.stringify(spec.size)}`);
        lines.push(`  node_count            = ${spec.count}`);
        lines.push(`  mode                  = ${JSON.stringify(spec.mode)}`);
        if (spec.spot) {
          lines.push(`  priority              = "Spot"`);
          lines.push(`  eviction_policy       = "Delete"`);
          lines.push(`  spot_max_price        = -1  # pay up to on-demand`);
        }
        if (spec.taint) {
          lines.push(`  node_taints = [${JSON.stringify(spec.taint)}]`);
        }
        lines.push(`  tags = { managed_by = "matrix", pool_kind = ${JSON.stringify(pool)} }`);
        lines.push(`}`);
        return lines.join("\n");
      }).filter(Boolean).join("\n\n");
    },
  },
  app_service: {
    tfType: "azurerm_linux_web_app",
    doc: "Linux App Service (web app).",
    fields: [
      { id: "https_only", label: "HTTPS only", type: "boolean", default: true, group: SEC, bestPractice: true },
      { id: "runtime", label: "Runtime stack", type: "select", default: "NODE|20-lts", options: ["NODE|20-lts", "PYTHON|3.12", "DOTNETCORE|8.0", "JAVA|21"], group: MAIN },
      { id: "always_on", label: "Always on", type: "boolean", default: true, group: MAIN },
    ],
    block: (cfg) =>
      `site_config {\n  always_on              = ${bool(cfg.always_on, true)}\n  minimum_tls_version    = "1.2"\n  ftps_state             = "Disabled"\n  application_stack {\n    # ${str(cfg.runtime, "NODE|20-lts")}\n  }\n}\nidentity {\n  type = "SystemAssigned"\n}`,
  },
  functions: {
    tfType: "azurerm_linux_function_app",
    doc: "Serverless Azure Functions (Linux).",
    fields: [
      { id: "runtime", label: "Runtime", type: "select", default: "python", options: ["python", "node", "dotnet", "java"], group: MAIN },
      { id: "https_only", label: "HTTPS only", type: "boolean", default: true, group: SEC, bestPractice: true },
    ],
    block: () => `site_config {\n  minimum_tls_version = "1.2"\n}\nidentity {\n  type = "SystemAssigned"\n}`,
  },
  vm: {
    tfType: "azurerm_linux_virtual_machine",
    doc: "Linux or Windows virtual machine — schema routes to the right Terraform resource type based on OS. Emits a companion NIC + (for Linux+SSH) auto-generated tls_private_key so the deploy works without any pre-existing SSH file on the runner.",
    resolveTfType: (cfg) =>
      String(cfg.os_type ?? "Linux") === "Windows"
        ? "azurerm_windows_virtual_machine"
        : "azurerm_linux_virtual_machine",
    // Azure VM names: 1–64 chars Linux, 1–15 chars Windows, charset
    // alphanumeric + dots/dashes/underscores. Spaces from the canvas
    // display name ("Virtual Machine") would fail validation. Cap at
    // 15 for cross-OS safety + trim trailing punctuation Azure rejects.
    sanitizeName: (name) =>
      (name
        .replace(/[^A-Za-z0-9._-]+/g, "-")   // invalid chars → dash
        .replace(/-{2,}/g, "-")              // collapse repeats
        .replace(/^[-._]+|[-._]+$/g, "")     // trim edges
        .slice(0, 15)                        // Windows max length
        .replace(/[-._]+$/g, "")             // re-trim after slice
      ) || "vm-default",
    fields: [
      { id: "os_type", label: "OS type", type: "select", required: true, default: "Linux", options: ["Linux", "Windows"], group: MAIN, skipEmit: true, help: "Picks azurerm_linux_virtual_machine vs azurerm_windows_virtual_machine." },
      { id: "size", label: "VM size", type: "select", required: true, default: "Standard_D2s_v5", options: ["Standard_B2s", "Standard_D2s_v5", "Standard_D4s_v5", "Standard_E4s_v5"], group: MAIN },
      { id: "admin_username", label: "Admin username", type: "text", required: true, default: "azureuser", group: MAIN },
      {
        id: "authentication_type", label: "Authentication", type: "select", required: true,
        default: "SSH key", options: ["SSH key", "Password"], group: SEC, skipEmit: true, bestPractice: true,
        help: "SSH key recommended for Linux; Password is the common path for Windows.",
      },
      // Only shown when Password auth is selected (showIf). Emitted
      // inline in the block callback below — NOT via the generic field
      // iterator, hence skipEmit.
      {
        id: "admin_password", label: "Admin password", type: "password",
        default: "", group: SEC, skipEmit: true,
        showIf: (cfg) => String(cfg.authentication_type ?? "SSH key") === "Password",
        help: "12+ chars, mix of upper/lower/digit/symbol. Azure rejects weak passwords (e.g. \"password\", \"admin123\").",
      },
      // skipEmit because os_disk_type is consumed inside the os_disk
      // nested block in `block()` below — emitting it at the top level
      // would surface as `Unsupported argument` from the azurerm
      // provider.
      { id: "os_disk_type", label: "OS disk type", type: "select", default: "Premium_LRS", options: ["Standard_LRS", "StandardSSD_LRS", "Premium_LRS"], group: MAIN, bestPractice: true, skipEmit: true },
      // Default OFF because the `Microsoft.Compute/EncryptionAtHost`
      // feature is OPT-IN at the subscription level — fresh subs reject
      // VMs that set this true with a clear "feature not registered"
      // error. Operator can enable per-VM after running:
      //   az feature register --namespace Microsoft.Compute --name EncryptionAtHostPreview
      //   az feature show     --namespace Microsoft.Compute --name EncryptionAtHostPreview
      //   az provider register --namespace Microsoft.Compute
      { id: "encryption_at_host_enabled", label: "Encryption at host", type: "boolean", default: false, group: SEC, bestPractice: true, help: "Subscription must register Microsoft.Compute/EncryptionAtHostPreview before enabling. Off by default to avoid runtime rejection." },
    ],
    block: (cfg, ctx) => {
      const auth = String(cfg.authentication_type ?? "SSH key");
      const osType = String(cfg.os_type ?? "Linux");
      const out: string[] = [];
      // network_interface_ids is REQUIRED — points at the NIC emitted
      // by the `extra` callback below.
      out.push(`network_interface_ids = [azurerm_network_interface.${ctx.resourceName}_nic.id]`);
      // source_image_reference is REQUIRED (or source_image_id, or
      // os_managed_disk_id — we go with the marketplace image path).
      // Defaults: Ubuntu 22.04 LTS Gen2 for Linux, Windows Server 2022
      // Datacenter Gen2 for Windows. Customers needing a custom image
      // edit the generated TF (a `source_image` field on the canvas
      // is a follow-up slice).
      if (osType === "Windows") {
        out.push(
          `source_image_reference {\n` +
          `  publisher = "MicrosoftWindowsServer"\n` +
          `  offer     = "WindowsServer"\n` +
          `  sku       = "2022-datacenter-azure-edition"\n` +
          `  version   = "latest"\n` +
          `}`
        );
      } else {
        out.push(
          `source_image_reference {\n` +
          `  publisher = "Canonical"\n` +
          `  offer     = "0001-com-ubuntu-server-jammy"\n` +
          `  sku       = "22_04-lts-gen2"\n` +
          `  version   = "latest"\n` +
          `}`
        );
      }
      out.push(`os_disk {\n  caching              = "ReadWrite"\n  storage_account_type = ${str(cfg.os_disk_type, "Premium_LRS")}\n}`);
      if (osType === "Linux" && auth === "SSH key") {
        // Reference the auto-generated tls_private_key emitted in `extra`.
        out.push(`admin_ssh_key {\n  username   = ${str(cfg.admin_username, "azureuser")}\n  public_key = tls_private_key.${ctx.resourceName}_ssh.public_key_openssh\n}`);
        out.push(`disable_password_authentication = true`);
      } else {
        // Password path — emit the user-entered password inline. The
        // `# pragma: allowlist secret` comment is for downstream
        // secret-scanners (gitleaks/trufflehog) so the generated TF
        // doesn't block a PR push. Customers wanting real prod
        // security should switch to AKV reference (handled in a
        // follow-up slice).
        const pw = String(cfg.admin_password ?? "").trim();
        if (pw) {
          out.push(`admin_password = ${JSON.stringify(pw)} # pragma: allowlist secret`);
        } else {
          // No password entered — emit a TODO so terraform plan fails
          // with a clear message instead of a cryptic var lookup.
          out.push(`admin_password = "" # TODO: set the Admin password in the form (Security group)`);
        }
        if (osType === "Linux") {
          out.push(`disable_password_authentication = false`);
        }
      }
      return out.join("\n");
    },
    extra: (cfg, ctx) => {
      // Subnet ref: FLAT supplies an `azurerm_subnet.*.id`; MODULAR
      // falls through to the module's subnet_ids map keyed by name.
      const subnetRef = ctx.subnetRef
        ?? `module.network_${tfSlug(ctx.vnetName)}.subnet_ids[${JSON.stringify(ctx.subnetName)}]`;
      const rgRef = ctx.resourceGroupRef
        ?? `module.network_${tfSlug(ctx.vnetName)}.resource_group_name`;
      const auth = String(cfg.authentication_type ?? "SSH key");
      const osType = String(cfg.os_type ?? "Linux");
      const out: string[] = [];

      // The NIC's `name=` attribute is rejected by Azure if it contains
      // spaces — same charset rules as VMs (alphanumeric + `._-`).
      // Re-apply the same sanitisation the main VM block uses so a
      // canvas-typed "Virtual Machine" yields a valid NIC name.
      const safeDisplayName = ctx.displayName
        .replace(/[^A-Za-z0-9._-]+/g, "-")
        .replace(/-{2,}/g, "-")
        .replace(/^[-._]+|[-._]+$/g, "") || "vm-default";

      // NIC companion (every VM needs one — Azure has no equivalent of
      // EC2's implicit NIC).
      out.push(
        `resource "azurerm_network_interface" "${ctx.resourceName}_nic" {\n` +
        `  name                = "${safeDisplayName}-nic"\n` +
        `  location            = var.location\n` +
        `  resource_group_name = ${rgRef}\n` +
        `  ip_configuration {\n` +
        `    name                          = "internal"\n` +
        `    subnet_id                     = ${subnetRef}\n` +
        `    private_ip_address_allocation = "Dynamic"\n` +
        `  }\n` +
        `}`
      );

      // Auto-generated SSH key for Linux+SSH — saves the user from
      // needing an `~/.ssh/id_rsa.pub` on the terraform runner. Private
      // key is emitted as a sensitive output so they can retrieve it
      // with `terraform output -raw <resource>_ssh_private_key`.
      if (osType === "Linux" && auth === "SSH key") {
        out.push(
          `resource "tls_private_key" "${ctx.resourceName}_ssh" {\n` +
          `  algorithm = "RSA"\n` +
          `  rsa_bits  = 4096\n` +
          `}`
        );
        out.push(
          `output "${ctx.resourceName}_ssh_private_key" {\n` +
          `  description = "SSH private key for ${ctx.displayName} — retrieve with: terraform output -raw ${ctx.resourceName}_ssh_private_key"\n` +
          `  value       = tls_private_key.${ctx.resourceName}_ssh.private_key_pem\n` +
          `  sensitive   = true\n` +
          `}`
        );
      }

      return out.join("\n\n");
    },
  },
  sql_database: {
    tfType: "azurerm_mssql_database",
    doc: "Azure SQL Database.",
    noName: false,
    fields: [
      { id: "sku_name", label: "SKU", type: "select", default: "S0", options: ["Basic", "S0", "S3", "GP_S_Gen5_2", "BC_Gen5_2"], group: MAIN },
      { id: "max_size_gb", label: "Max size (GB)", type: "number", default: 32, group: MAIN },
      { id: "zone_redundant", label: "Zone redundant", type: "boolean", default: true, group: MAIN, bestPractice: true },
    ],
  },
  postgresql: {
    tfType: "azurerm_postgresql_flexible_server",
    doc: "Azure Database for PostgreSQL (Flexible Server).",
    fields: [
      { id: "sku_name", label: "SKU", type: "select", default: "GP_Standard_D2s_v3", options: ["B_Standard_B1ms", "GP_Standard_D2s_v3", "GP_Standard_D4s_v3"], group: MAIN },
      { id: "version", label: "Postgres version", type: "select", default: "16", options: ["14", "15", "16"], group: MAIN },
      { id: "storage_mb", label: "Storage (MB)", type: "number", default: 32768, group: MAIN },
      { id: "high_availability", label: "Zone-redundant HA", type: "boolean", default: true, group: MAIN, bestPractice: true },
    ],
    block: (cfg) => (bool(cfg.high_availability, true) === "true" ? `high_availability {\n  mode = "ZoneRedundant"\n}` : ""),
  },
  cosmos_db: {
    tfType: "azurerm_cosmosdb_account",
    doc: "Azure Cosmos DB account. Pick the API kind (SQL / Mongo / Cassandra / Gremlin / Table) and the databases you want pre-provisioned; each selected DB becomes a sibling azurerm_cosmosdb_*_database resource so terraform owns them end-to-end.",
    fields: [
      { id: "offer_type", label: "Offer type", type: "select", default: "Standard", options: ["Standard"], group: MAIN, help: "Standard is the only billable tier today. Serverless is opt-in via capabilities below." },
      { id: "api_kind", label: "API kind", type: "select", default: "SQL",
        options: ["SQL", "MongoDB", "Cassandra", "Gremlin", "Table"],
        group: MAIN, skipEmit: true, required: true,
        help: "Cosmos accounts are single-API. SQL = NoSQL document. MongoDB = drop-in for existing Mongo apps. Cassandra = wide-column. Gremlin = graph. Table = key-value (Storage Tables compatible)." },
      { id: "consistency_level", label: "Consistency", type: "select", default: "Session",
        options: ["Strong", "BoundedStaleness", "Session", "ConsistentPrefix", "Eventual"],
        group: MAIN,
        help: "Session = good default for app workloads (per-session consistency). Strong = global linearizability (expensive). Eventual = cheapest, weakest." },
      // ── DATABASE PRE-SEED — multi-select, emits one *_database per name ──
      { id: "databases", label: "Databases to pre-provision", type: "multiselect",
        default: "appdb",
        options: ["appdb", "userdb", "eventdb", "configdb", "auditdb", "metricsdb"],
        group: MAIN, skipEmit: true,
        help: "Pick the databases you want created on first apply. Each becomes a sibling azurerm_cosmosdb_*_database resource (the * matches the API kind above). Per-database throughput defaults to autoscale 4K RU/s; override in .tf if you need provisioned throughput.",
      },
      { id: "default_throughput_max_rus", label: "Per-database max RU/s (autoscale)", type: "number", default: 4000,
        group: MAIN, skipEmit: true,
        help: "Autoscale ceiling for each pre-provisioned database. Cosmos charges for 10% of the max even when idle, so don't oversize. 4000 = ~$24/mo idle, ~$240/mo at peak." },
      // ── CAPABILITIES — multi-select for serverless / free tier / etc ──
      { id: "capabilities", label: "Account capabilities", type: "multiselect",
        default: "",
        options: ["EnableServerless", "EnableMongo16MBDocumentSupport", "EnableTable", "EnableGremlin", "EnableCassandra", "EnableNoSQLVectorSearch"],
        group: MAIN, skipEmit: true, bestPractice: true,
        help: "EnableServerless flips billing to pay-per-request (great for low-traffic / spiky workloads, breaks autoscale). EnableNoSQLVectorSearch adds vector index support for RAG. Other Enable* are auto-set based on the API kind picker.",
      },
      { id: "automatic_failover_enabled", label: "Automatic failover", type: "boolean", default: true, group: SEC, bestPractice: true, help: "When a region goes hard down, Cosmos fails over without operator intervention. Required for multi-region accounts." },
      { id: "public_network_access_enabled", label: "Public network access", type: "boolean", default: false, group: SEC, bestPractice: true, help: "Off for prod (pair with a private endpoint). On for dev — easier to connect from your laptop." },
    ],
    block: (cfg) => {
      const apiKind = String(cfg.api_kind ?? "SQL");
      const capsRaw = String(cfg.capabilities ?? "").split(",").map((s) => s.trim()).filter(Boolean);
      const caps = new Set(capsRaw);
      // Auto-add the capability matching the API kind — Cosmos requires
      // it for non-SQL kinds.
      if (apiKind === "MongoDB")   caps.add("EnableMongo");
      if (apiKind === "Cassandra") caps.add("EnableCassandra");
      if (apiKind === "Gremlin")   caps.add("EnableGremlin");
      if (apiKind === "Table")     caps.add("EnableTable");
      // Mongo API uses kind = "MongoDB" on the account itself; others
      // use kind = "GlobalDocumentDB" + a capability flag.
      const kindLine = apiKind === "MongoDB"
        ? `kind = "MongoDB"`
        : `kind = "GlobalDocumentDB"`;
      const lines: string[] = [
        kindLine,
        `consistency_policy {\n  consistency_level = ${str(cfg.consistency_level, "Session")}\n}`,
        `geo_location {\n  location          = var.location\n  failover_priority = 0\n}`,
      ];
      for (const c of caps) {
        lines.push(`capabilities {\n  name = ${JSON.stringify(c)}\n}`);
      }
      return lines.join("\n");
    },
    extra: (cfg, ctx) => {
      const apiKind = String(cfg.api_kind ?? "SQL");
      const raw = String(cfg.databases ?? "").trim();
      if (!raw) return "";
      const dbs = raw.split(",").map((s) => s.trim()).filter(Boolean);
      if (dbs.length === 0) return "";
      const maxRus = Number(cfg.default_throughput_max_rus ?? 4000);
      // API-kind → resource type for the per-DB resource.
      const RES_BY_API: Record<string, string> = {
        "SQL":       "azurerm_cosmosdb_sql_database",
        "MongoDB":   "azurerm_cosmosdb_mongo_database",
        "Cassandra": "azurerm_cosmosdb_cassandra_keyspace",
        "Gremlin":   "azurerm_cosmosdb_gremlin_database",
        "Table":     "azurerm_cosmosdb_table",
      };
      const resType = RES_BY_API[apiKind] ?? "azurerm_cosmosdb_sql_database";
      const accountRef = `azurerm_cosmosdb_account.${ctx.resourceName}.name`;
      const accountRgRef = `azurerm_cosmosdb_account.${ctx.resourceName}.resource_group_name`;
      return dbs.map((db) => {
        const dbRes = `${ctx.resourceName}_db_${tfSlug(db)}`;
        return [
          `resource "${resType}" "${dbRes}" {`,
          `  name                = ${JSON.stringify(db)}`,
          `  resource_group_name = ${accountRgRef}`,
          `  account_name        = ${accountRef}`,
          `  autoscale_settings {`,
          `    max_throughput = ${maxRus}`,
          `  }`,
          `}`,
        ].join("\n");
      }).join("\n\n");
    },
  },
  redis: {
    tfType: "azurerm_redis_cache",
    doc: "Azure Cache for Redis.",
    fields: [
      { id: "capacity", label: "Capacity", type: "number", default: 1, group: MAIN },
      { id: "family", label: "Family", type: "select", default: "C", options: ["C", "P"], group: MAIN },
      { id: "sku_name", label: "SKU", type: "select", default: "Standard", options: ["Basic", "Standard", "Premium"], group: MAIN },
      { id: "minimum_tls_version", label: "Min TLS", type: "select", default: "1.2", options: ["1.0", "1.1", "1.2"], group: SEC, bestPractice: true },
    ],
  },
  service_bus: {
    tfType: "azurerm_servicebus_namespace",
    doc: "Azure Service Bus namespace. The namespace is just a container; the messaging entities (queues, topics, subscriptions) are siblings emitted from the multi-selects below. Pick the queues + topics your workload needs so the deployed resource matches the architecture.",
    fields: [
      { id: "sku", label: "SKU", type: "select", required: true, default: "Standard", options: ["Basic", "Standard", "Premium"], group: MAIN,
        help: "Basic = queues only, no topics/subscriptions. Standard = queues + topics + subs (most workloads). Premium = dedicated capacity + private endpoint + larger payloads (256KB → 100MB)." },
      { id: "capacity", label: "Premium capacity (messaging units)", type: "number", default: 1, group: MAIN,
        help: "Only used when SKU=Premium. Each unit ≈ 1000 messages/sec sustained. Ignored for Basic/Standard.", showIf: (cfg) => String(cfg.sku ?? "") === "Premium" },
      // ── QUEUES — multi-pick, emits one azurerm_servicebus_queue each ──
      { id: "queues", label: "Queues", type: "multiselect",
        default: "",
        options: ["work-items", "emails", "notifications", "uploads", "exports", "billing-events", "audit-events", "deadletter"],
        group: MAIN, skipEmit: true,
        help: "Each picked name becomes a sibling azurerm_servicebus_queue. Defaults: 1 GB max size, no partitioning, 14-day TTL. Override per-queue in the .tf file if you need sessions / dedup / different sizing.",
      },
      // ── TOPICS + SUBSCRIPTIONS — multi-pick, each topic gets an "all" sub ──
      { id: "topics", label: "Topics", type: "multiselect",
        default: "",
        options: ["domain-events", "integration-events", "user-events", "system-events", "telemetry"],
        group: MAIN, skipEmit: true,
        help: "Each picked topic becomes a sibling azurerm_servicebus_topic + a default 'all' subscription so consumers can subscribe immediately. Standard/Premium SKU required for topics. Add more subscriptions per topic in the .tf file.",
      },
      { id: "zone_redundant", label: "Zone redundant", type: "boolean", default: false, group: SEC, bestPractice: false,
        help: "Premium SKU only. Replicates across availability zones for HA. ~30% cost increase.", showIf: (cfg) => String(cfg.sku ?? "") === "Premium" },
      { id: "minimum_tls_version", label: "Min TLS", type: "select", default: "1.2", options: ["1.0", "1.1", "1.2"], group: SEC, bestPractice: true },
      { id: "public_network_access_enabled", label: "Public network access", type: "boolean", default: false, group: SEC, bestPractice: true,
        help: "Off for prod (pair with a private endpoint, Premium SKU required for PE). On for dev." },
    ],
    extra: (cfg, ctx) => {
      const sku = String(cfg.sku ?? "Standard");
      const parts: string[] = [];
      const nsRef = `azurerm_servicebus_namespace.${ctx.resourceName}.id`;
      // Queues — work on every SKU.
      const queuesRaw = String(cfg.queues ?? "").trim();
      if (queuesRaw) {
        const queues = queuesRaw.split(",").map((s) => s.trim()).filter(Boolean);
        for (const q of queues) {
          const safe = q.replace(/[^a-zA-Z0-9._-]/g, "-").replace(/^-+|-+$/g, "");
          if (!safe) continue;
          const resName = `${ctx.resourceName}_queue_${tfSlug(safe)}`;
          parts.push(
            `resource "azurerm_servicebus_queue" "${resName}" {\n` +
            `  name         = ${JSON.stringify(safe)}\n` +
            `  namespace_id = ${nsRef}\n` +
            `  max_size_in_megabytes              = 1024\n` +
            `  default_message_ttl                = "P14D"\n` +
            `  dead_lettering_on_message_expiration = true\n` +
            `  partitioning_enabled               = false\n` +
            `}`
          );
        }
      }
      // Topics + a default subscription — only on Standard/Premium.
      const topicsRaw = String(cfg.topics ?? "").trim();
      if (topicsRaw && sku !== "Basic") {
        const topics = topicsRaw.split(",").map((s) => s.trim()).filter(Boolean);
        for (const t of topics) {
          const safe = t.replace(/[^a-zA-Z0-9._-]/g, "-").replace(/^-+|-+$/g, "");
          if (!safe) continue;
          const topicRes = `${ctx.resourceName}_topic_${tfSlug(safe)}`;
          const subRes = `${ctx.resourceName}_sub_${tfSlug(safe)}_all`;
          parts.push(
            `resource "azurerm_servicebus_topic" "${topicRes}" {\n` +
            `  name         = ${JSON.stringify(safe)}\n` +
            `  namespace_id = ${nsRef}\n` +
            `  max_size_in_megabytes = 1024\n` +
            `  default_message_ttl   = "P14D"\n` +
            `  partitioning_enabled  = false\n` +
            `}`
          );
          parts.push(
            `resource "azurerm_servicebus_subscription" "${subRes}" {\n` +
            `  name               = "all"\n` +
            `  topic_id           = azurerm_servicebus_topic.${topicRes}.id\n` +
            `  max_delivery_count = 10\n` +
            `  dead_lettering_on_message_expiration = true\n` +
            `}`
          );
        }
      }
      return parts.join("\n\n");
    },
  },
  storage_account: {
    tfType: "azurerm_storage_account",
    doc: "Storage account (blob/file/queue/table). Names are globally unique on a shared DNS zone, must be lowercase alphanumeric, 3–24 chars — we sanitize the displayName and pad with a short random suffix so two customers picking the same canvas name don't collide. Containers are emitted as sibling resources via the multi-select below.",
    fields: [
      { id: "account_tier", label: "Tier", type: "select", default: "Standard", options: ["Standard", "Premium"], group: MAIN, help: "Standard = general purpose v2 (most workloads). Premium = page blobs / SSD-backed (databases, low-latency apps)." },
      { id: "account_replication_type", label: "Replication", type: "select", default: "GRS", options: ["LRS", "ZRS", "GRS", "RAGRS", "GZRS"], group: MAIN, bestPractice: true, help: "LRS = single-zone (cheapest). ZRS = zone-redundant. GRS = geo-redundant (writes replicated cross-region). GZRS = both. Pick GRS for prod data." },
      { id: "access_tier", label: "Default access tier", type: "select", default: "Hot", options: ["Hot", "Cool"], group: MAIN, help: "Hot = frequent access (higher storage cost, lower transaction cost). Cool = infrequent access (cheaper storage, pricier reads/writes). Set per container below to override." },
      // ── CONTAINERS — multi-select, emits one azurerm_storage_container each ──
      { id: "containers", label: "Containers to provision", type: "multiselect",
        default: "data",
        options: ["data", "logs", "exports", "backups", "uploads", "media", "artifacts", "archive", "staging", "tfstate"],
        group: MAIN, skipEmit: true,
        help: "Each picked container becomes a sibling azurerm_storage_container. Access defaults to 'private' (no anonymous access). Override per-container in the .tf file if you need 'blob' or 'container' public access.",
      },
      { id: "min_tls_version", label: "Min TLS", type: "select", default: "TLS1_2", options: ["TLS1_0", "TLS1_1", "TLS1_2"], group: SEC, bestPractice: true },
      { id: "https_traffic_only_enabled", label: "HTTPS only", type: "boolean", default: true, group: SEC, bestPractice: true },
      { id: "public_network_access_enabled", label: "Public network access", type: "boolean", default: false, group: SEC, bestPractice: true, help: "Off for prod (pair with a private endpoint). On for dev — required to upload from your laptop." },
      { id: "soft_delete_retention_days", label: "Blob soft-delete (days)", type: "number", default: 7, group: SEC, bestPractice: true, skipEmit: true, help: "Recover accidentally-deleted blobs within this window. 0 to disable; Microsoft recommends ≥7 for prod." },
    ],
    // Like ACR (line 374) — we own the `name` line so we can splice
    // in a random_string suffix for global uniqueness. The displayName
    // is sanitized to its alphanumeric core (lowercase) and capped at
    // 16 chars; the remaining 8 chars go to the suffix → total ≤ 24.
    noName: true,
    block: (cfg, ctx) => {
      const softDelete = Number(cfg.soft_delete_retention_days ?? 7);
      const blobProps = softDelete > 0
        ? `blob_properties {\n  versioning_enabled = true\n  delete_retention_policy {\n    days = ${softDelete}\n  }\n  container_delete_retention_policy {\n    days = ${softDelete}\n  }\n}`
        : `blob_properties {\n  versioning_enabled = true\n}`;
      return `name = "\${substr(replace(lower("${ctx.displayName}"), "/[^a-z0-9]/", ""), 0, 16)}\${random_string.${ctx.resourceName}_suffix.result}"\n${blobProps}`;
    },
    extra: (cfg, ctx) => {
      const parts: string[] = [];
      // Random suffix for global SA uniqueness (unchanged from before)
      parts.push(
        `resource "random_string" "${ctx.resourceName}_suffix" {\n` +
        `  length  = 8\n` +
        `  special = false\n` +
        `  upper   = false\n` +
        `  numeric = true\n` +
        `}`
      );
      // One azurerm_storage_container per picked name. References the
      // parent SA via .name (containers attach by name, not by id).
      const raw = String(cfg.containers ?? "").trim();
      if (raw) {
        const containers = raw.split(",").map((s) => s.trim().toLowerCase()).filter(Boolean);
        for (const container of containers) {
          // Containers must match `^[a-z0-9](-?[a-z0-9])*$`, 3–63 chars.
          // Sanitize defensively even though our menu values are clean.
          const safe = container.replace(/[^a-z0-9-]/g, "-").replace(/^-+|-+$/g, "");
          if (!safe) continue;
          const resName = `${ctx.resourceName}_container_${tfSlug(safe)}`;
          parts.push(
            `resource "azurerm_storage_container" "${resName}" {\n` +
            `  name                  = ${JSON.stringify(safe)}\n` +
            `  storage_account_name  = azurerm_storage_account.${ctx.resourceName}.name\n` +
            `  container_access_type = "private"\n` +
            `}`
          );
        }
      }
      return parts.join("\n\n");
    },
  },
  container_registry: {
    tfType: "azurerm_container_registry",
    doc: "Azure Container Registry — private OCI registry for container images, Helm charts, OCI artifacts. Name is auto-suffixed with a random_string so two customers picking the same display name don't collide globally.",
    // We OWN the name attribute via the `block` callback below so we
    // can splice in a `random_string` interpolation — ACR names share
    // a global DNS namespace and the literal user-typed name will
    // collide the moment two customers pick the same word. `noName`
    // tells the renderer to skip its auto-emitted `name = "..."` line.
    noName: true,
    fields: [
      // sku is REQUIRED by the provider. Without it, terraform plan
      // fails with "The argument "sku" is required".
      { id: "sku", label: "SKU", type: "select", required: true, default: "Standard", options: ["Basic", "Standard", "Premium"], group: MAIN, help: "Basic = dev only. Standard = prod-grade. Premium = geo-replication, private endpoint, content trust." },
      { id: "admin_enabled", label: "Admin user", type: "boolean", default: false, group: SEC, bestPractice: true, help: "Admin user enables basic-auth pulls. Disable in prod — use AAD / managed identity instead." },
      { id: "public_network_access_enabled", label: "Public network access", type: "boolean", default: true, group: SEC, bestPractice: false, help: "Set false for Premium SKU + private endpoint deployments." },
      { id: "anonymous_pull_enabled", label: "Anonymous pull", type: "boolean", default: false, group: SEC, bestPractice: true, help: "Public read access without auth. Default off." },
      { id: "data_endpoint_enabled", label: "Dedicated data endpoint", type: "boolean", default: false, group: MAIN, help: "Premium SKU only. Enables a dedicated data-plane endpoint." },
    ],
    // The `name` attribute is emitted FROM inside the resource block via
    // a random_string interpolation. Format: `acr` + lowercase env +
    // 8-char random alnum. Globally unique by construction (36^8 = 2.8
    // trillion combos). Renders e.g. `acrprodk3n9z2x1`.
    block: (_cfg, ctx) =>
      `name = "acr\${lower(var.environment)}\${random_string.${ctx.resourceName}_suffix.result}"`,
    // Companion random_string resource. `keepers = {}` empty so the
    // suffix is stable across plans (won't churn unless the resource
    // itself is recreated). When customer wants a new name, they
    // `terraform taint random_string.<rn>_suffix`.
    extra: (_cfg, ctx) =>
      `resource "random_string" "${ctx.resourceName}_suffix" {\n` +
      `  length  = 8\n` +
      `  special = false\n` +
      `  upper   = false\n` +
      `  numeric = true\n` +
      `}`,
  },
  adls_gen2: {
    tfType: "azurerm_storage_account",
    doc: "ADLS Gen2 (HNS storage account). Like `storage_account`, the name must be globally unique on a shared DNS zone — lowercase alphanumeric, 3–24 chars — so the displayName is sanitized + padded with a random_string suffix. Without this users hit `name (\"ADLS-Gen2\") can only consist of lowercase letters and numbers` at terraform plan time.",
    fields: [
      { id: "account_tier", label: "Tier", type: "select", required: true, default: "Standard", options: ["Standard", "Premium"], group: MAIN },
      { id: "account_replication_type", label: "Replication", type: "select", required: true, default: "ZRS", options: ["LRS", "ZRS", "GRS", "GZRS"], group: MAIN, bestPractice: true, help: "ZRS = zone-redundant in-region. GZRS / GRS = geo-redundant. LRS is cheapest but single-zone." },
      {
        id: "access_tier", label: "Access tier", type: "select", required: true,
        default: "Hot", options: ["Hot", "Cool"], group: MAIN,
        help: "Hot = frequent access (default). Cool = infrequent access, lower storage cost / higher read cost.",
      },
      {
        id: "is_hns_enabled", label: "Namespace type", type: "select", required: true,
        default: "Hierarchical", options: ["Hierarchical", "Flat"], group: MAIN, bestPractice: true, skipEmit: true,
        help: "Hierarchical = true ADLS Gen2 (POSIX-style paths, atomic rename, RBAC on directories). Flat = classic blob storage.",
      },
      // Container pre-seed — mirrors the storage_account schema so
      // ADLS deployments come with the standard data-lake filesystems.
      { id: "containers", label: "Containers (filesystems)", type: "multiselect",
        default: "raw,curated,exports",
        options: ["raw", "curated", "exports", "bronze", "silver", "gold", "landing", "archive", "checkpoints"],
        group: MAIN, skipEmit: true,
        help: "Each picked name becomes a sibling azurerm_storage_data_lake_gen2_filesystem (the ADLS-aware container resource). Defaults match the medallion + landing-zone conventions most lakehouses use.",
      },
      { id: "min_tls_version", label: "Min TLS", type: "select", default: "TLS1_2", options: ["TLS1_0", "TLS1_1", "TLS1_2"], group: SEC, bestPractice: true },
      { id: "https_traffic_only_enabled", label: "HTTPS only", type: "boolean", default: true, group: SEC, bestPractice: true },
      { id: "public_network_access_enabled", label: "Public network access", type: "boolean", default: false, group: SEC, bestPractice: true, help: "Off for prod (pair with a private endpoint). On for dev — easier to upload from a laptop." },
    ],
    // Same naming strategy as `storage_account` — we own the `name`
    // line via `block` so we can splice in the random_string suffix
    // for global uniqueness. `noName: true` tells the renderer to
    // skip its auto-emitted `name = "<displayName>"` line so we don't
    // collide with our own.
    noName: true,
    block: (cfg, ctx) => {
      const hns = String(cfg.is_hns_enabled ?? "Hierarchical") === "Hierarchical";
      // SA name: substr(replace(lower(displayName), non-alnum, ""), 0, 16) + 8 random chars = ≤24 chars
      const namePart = `name = "\${substr(replace(lower("${ctx.displayName}"), "/[^a-z0-9]/", ""), 0, 16)}\${random_string.${ctx.resourceName}_suffix.result}"`;
      return `${namePart}\nis_hns_enabled = ${hns}`;
    },
    extra: (cfg, ctx) => {
      const parts: string[] = [];
      // Random suffix for global SA uniqueness.
      parts.push(
        `resource "random_string" "${ctx.resourceName}_suffix" {\n` +
        `  length  = 8\n` +
        `  special = false\n` +
        `  upper   = false\n` +
        `  numeric = true\n` +
        `}`
      );
      const raw = String(cfg.containers ?? "").trim();
      if (raw) {
        const containers = raw.split(",").map((s) => s.trim().toLowerCase()).filter(Boolean).map((c) => ({
          original: c,
          safe: c.replace(/[^a-z0-9-]/g, "-").replace(/^-+|-+$/g, ""),
        })).filter((c) => c.safe);
        if (containers.length > 0) {
          // ── Data-plane RBAC ──
          //
          // `azurerm_storage_data_lake_gen2_filesystem` hits the DFS data
          // plane. The Service Principal that created the storage
          // account has Owner/Contributor on the CONTROL plane, but
          // NOT `Storage Blob Data Contributor` on the data plane —
          // so without this grant, terraform apply fails with:
          //
          //   Error: checking for existence of existing File System
          //     "raw" in Account "..." 403 (This request is not
          //     authorized to perform this operation.)
          //
          // Fix: grant the SP that role on the storage account, then
          // sleep ~60s for AAD propagation before the filesystem
          // resources hit the data plane. `time_sleep` requires the
          // `hashicorp/time` provider, which is in required_providers
          // for the Azure path.
          parts.push(
            `resource "azurerm_role_assignment" "${ctx.resourceName}_dfs_rbac" {\n` +
            `  scope                = azurerm_storage_account.${ctx.resourceName}.id\n` +
            `  role_definition_name = "Storage Blob Data Contributor"\n` +
            `  principal_id         = data.azurerm_client_config.current.object_id\n` +
            `}`
          );
          parts.push(
            `resource "time_sleep" "${ctx.resourceName}_rbac_propagation" {\n` +
            `  depends_on      = [azurerm_role_assignment.${ctx.resourceName}_dfs_rbac]\n` +
            `  create_duration = "60s"\n` +
            `}`
          );
          // One azurerm_storage_data_lake_gen2_filesystem per picked
          // container — ADLS-aware variant of azurerm_storage_container
          // that creates filesystem-style containers with hierarchical
          // namespace support. depends_on the time_sleep so the data
          // plane call doesn't race the RBAC grant.
          for (const { safe } of containers) {
            const resName = `${ctx.resourceName}_fs_${tfSlug(safe)}`;
            parts.push(
              `resource "azurerm_storage_data_lake_gen2_filesystem" "${resName}" {\n` +
              `  name               = ${JSON.stringify(safe)}\n` +
              `  storage_account_id = azurerm_storage_account.${ctx.resourceName}.id\n` +
              `  depends_on         = [time_sleep.${ctx.resourceName}_rbac_propagation]\n` +
              `}`
            );
          }
        }
      }
      return parts.join("\n\n");
    },
  },
  key_vault: {
    tfType: "azurerm_key_vault",
    doc: "Key Vault (secrets, keys, certificates). Each picked secret name becomes a sibling azurerm_key_vault_secret with a placeholder value — operators run `terraform import` or update the value later. Pre-seeding the secret names means apps + Helm charts can be wired against the vault on day 1 without waiting for ops.",
    fields: [
      { id: "sku_name", label: "SKU", type: "select", required: true, default: "standard", options: ["standard", "premium"], group: MAIN, help: "Premium = HSM-backed keys + extra throughput." },
      {
        id: "access_model", label: "Access model", type: "select", required: true,
        default: "RBAC", options: ["RBAC", "Access Policies"], group: SEC, skipEmit: true, bestPractice: true,
        help: "RBAC is the recommended model — Azure AD-driven, integrates with Conditional Access + PIM. Access Policies is the legacy per-principal allowlist.",
      },
      // ── SECRETS pre-seed — multi-select common app secret names ──
      { id: "secrets", label: "Pre-seed secret names", type: "multiselect",
        default: "",
        options: [
          "db-connection-string",
          "db-password",
          "redis-connection-string",
          "storage-account-key",
          "api-key-openai",
          "api-key-anthropic",
          "api-key-stripe",
          "jwt-signing-key",
          "encryption-key",
          "smtp-password",
          "github-token",
          "azure-devops-pat",
        ],
        group: MAIN, skipEmit: true,
        help: "Each picked name becomes a sibling azurerm_key_vault_secret. The value is set to a placeholder ('REPLACE_ME_VIA_TF_IMPORT_OR_CLI'); operators update via `az keyvault secret set` or `terraform import` once the real secret material is ready.",
      },
      { id: "purge_protection_enabled", label: "Purge protection", type: "boolean", default: true, group: SEC, bestPractice: true, help: "Once on, you can't disable it — and deleted secrets survive the soft-delete window. Required for prod compliance." },
      { id: "soft_delete_retention_days", label: "Soft-delete retention (days)", type: "number", default: 90, group: SEC, bestPractice: true },
      { id: "public_network_access_enabled", label: "Public network access", type: "boolean", default: false, group: SEC, bestPractice: true, help: "Off for prod (private endpoint). On for dev — lets ops run `az keyvault` from their laptop." },
    ],
    block: (cfg) => {
      const rbac = String(cfg.access_model ?? "RBAC") === "RBAC";
      return [
        `tenant_id                  = data.azurerm_client_config.current.tenant_id`,
        `rbac_authorization_enabled = ${rbac}`,
      ].join("\n");
    },
    extra: (cfg, ctx) => {
      const raw = String(cfg.secrets ?? "").trim();
      if (!raw) return "";
      const secrets = raw.split(",").map((s) => s.trim()).filter(Boolean);
      if (secrets.length === 0) return "";
      const kvRef = `azurerm_key_vault.${ctx.resourceName}.id`;
      return secrets.map((secret) => {
        const safe = secret.replace(/[^a-zA-Z0-9-]/g, "-").replace(/^-+|-+$/g, "");
        if (!safe) return "";
        const resName = `${ctx.resourceName}_secret_${tfSlug(safe)}`;
        return [
          `resource "azurerm_key_vault_secret" "${resName}" {`,
          `  name         = ${JSON.stringify(safe)}`,
          `  value        = "REPLACE_ME_VIA_TF_IMPORT_OR_CLI"`,
          `  key_vault_id = ${kvRef}`,
          `  # Placeholder — update the value via:`,
          `  #   az keyvault secret set --vault-name <kv> --name ${safe} --value <real-value>`,
          `  # or terraform import azurerm_key_vault_secret.${resName} <secret-id>`,
          `  lifecycle {`,
          `    ignore_changes = [value, tags]`,
          `  }`,
          `}`,
        ].join("\n");
      }).filter(Boolean).join("\n\n");
    },
  },
  azure_openai: {
    tfType: "azurerm_cognitive_account",
    doc: "Azure OpenAI account (Cognitive Services container) + one azurerm_cognitive_deployment per picked model. The account itself is just a wrapper; deployments are where the real work + cost lives — pick what you actually need so the deployed resource matches the architecture.",
    fields: [
      { id: "kind", label: "Kind", type: "select", default: "OpenAI", options: ["OpenAI"], group: MAIN, required: true,
        help: "Cognitive Services account kind. OpenAI is the only kind that hosts GPT/embedding deployments. Required by the azurerm provider — must be emitted as a real attribute." },
      // Account-level SKU. Microsoft only ships S0 today for the OpenAI
      // kind — per-deployment SKU is where Standard / Global / Provisioned
      // are picked (below).
      { id: "sku_name", label: "Account SKU", type: "select", default: "S0", options: ["S0"], group: MAIN,
        help: "Azure currently exposes a single account-tier SKU for kind=OpenAI. Cost + throughput choices live on each deployment, not the account." },
      { id: "custom_subdomain_name", label: "Custom subdomain", type: "text", default: "", group: MAIN,
        help: "Optional vanity DNS name. Required if you front the account with a private endpoint." },
      // ── MODEL DEPLOYMENTS — multi-pick, emits one azurerm_cognitive_deployment each ──
      { id: "models", label: "Model deployments", type: "multiselect",
        default: "gpt-4o,text-embedding-3-large",
        options: [
          // Chat / completion
          "gpt-4o", "gpt-4o-mini", "gpt-4-turbo", "gpt-4", "gpt-35-turbo",
          // Reasoning
          "o1", "o1-mini", "o3-mini",
          // Embeddings
          "text-embedding-3-large", "text-embedding-3-small", "text-embedding-ada-002",
          // Image / audio
          "dall-e-3", "whisper", "tts",
        ],
        group: MAIN, skipEmit: true, bestPractice: true,
        help: "Pick every model your workload needs. Each becomes a deployable resource (azurerm_cognitive_deployment) under the account. Capacity below applies to ALL picked models — override per-deployment in the .tf file if you need uneven sizing.",
      },
      { id: "deployment_sku", label: "Deployment SKU", type: "select", default: "Standard",
        options: ["Standard", "GlobalStandard", "ProvisionedManaged", "DataZoneStandard"],
        group: MAIN, skipEmit: true,
        help: "Standard = pay-per-token. GlobalStandard = multi-region throughput pool. ProvisionedManaged = reserved capacity (predictable cost). DataZoneStandard = EU/US data residency.",
      },
      { id: "deployment_capacity", label: "Capacity per deployment (K TPM)", type: "number", default: 10,
        group: MAIN, skipEmit: true,
        help: "Tokens-per-minute, in thousands. E.g. 10 = 10K TPM. Microsoft's default region quota is usually 30–150K TPM per model; check your sub's limits.",
      },
      { id: "public_network_access_enabled", label: "Public network access", type: "boolean", default: false, group: SEC, bestPractice: true,
        help: "Disable + add a private endpoint for prod. Public endpoint is fine for dev / experimentation." },
    ],
    block: (cfg) => {
      // Wire the custom subdomain when supplied — required for PE.
      const sub = String(cfg.custom_subdomain_name ?? "").trim();
      return sub ? `custom_subdomain_name = ${JSON.stringify(sub)}` : "";
    },
    extra: (cfg, ctx) => {
      // One azurerm_cognitive_deployment per picked model. Reads
      // `models` (comma-separated), `deployment_sku`, and
      // `deployment_capacity` from the form config.
      const raw = String(cfg.models ?? "").trim();
      if (!raw) return "";
      const models = raw.split(",").map((s) => s.trim()).filter(Boolean);
      if (models.length === 0) return "";
      const sku = String(cfg.deployment_sku ?? "Standard");
      const capacity = Number(cfg.deployment_capacity ?? 10);
      const accountRef = `azurerm_cognitive_account.${ctx.resourceName}.id`;
      // Per-model version pins. Use the latest stable from Microsoft's
      // model catalog so the deployment is reproducible (auto-updating
      // versions surprise-break workloads on minor capability shifts).
      const VERSIONS: Record<string, { format: string; version: string }> = {
        "gpt-4o":                  { format: "OpenAI", version: "2024-11-20" },
        "gpt-4o-mini":             { format: "OpenAI", version: "2024-07-18" },
        "gpt-4-turbo":             { format: "OpenAI", version: "2024-04-09" },
        "gpt-4":                   { format: "OpenAI", version: "0613" },
        "gpt-35-turbo":            { format: "OpenAI", version: "0125" },
        "o1":                      { format: "OpenAI", version: "2024-12-17" },
        "o1-mini":                 { format: "OpenAI", version: "2024-09-12" },
        "o3-mini":                 { format: "OpenAI", version: "2025-01-31" },
        "text-embedding-3-large":  { format: "OpenAI", version: "1" },
        "text-embedding-3-small":  { format: "OpenAI", version: "1" },
        "text-embedding-ada-002":  { format: "OpenAI", version: "2" },
        "dall-e-3":                { format: "OpenAI", version: "3.0" },
        "whisper":                 { format: "OpenAI", version: "001" },
        "tts":                     { format: "OpenAI", version: "001" },
      };
      return models.map((model) => {
        const meta = VERSIONS[model] ?? { format: "OpenAI", version: "latest" };
        // Sanitize the deployment resource name — TF identifiers can't
        // have dots or dashes inside `azurerm_cognitive_deployment.<name>`.
        const depRes = `${ctx.resourceName}_${tfSlug(model)}`;
        return [
          `resource "azurerm_cognitive_deployment" "${depRes}" {`,
          `  name                 = ${JSON.stringify(model)}`,
          `  cognitive_account_id = ${accountRef}`,
          `  model {`,
          `    format  = ${JSON.stringify(meta.format)}`,
          `    name    = ${JSON.stringify(model)}`,
          `    version = ${JSON.stringify(meta.version)}`,
          `  }`,
          `  sku {`,
          `    name     = ${JSON.stringify(sku)}`,
          `    capacity = ${capacity}`,
          `  }`,
          `}`,
        ].join("\n");
      }).join("\n\n");
    },
  },
  databricks: {
    tfType: "azurerm_databricks_workspace",
    doc: "Azure Databricks workspace (analytics + Spark + lakehouse).",
    fields: [
      { id: "sku", label: "Workspace SKU", type: "select", required: true, default: "premium", options: ["standard", "premium", "trial"], group: MAIN, bestPractice: true, help: "Premium unlocks RBAC, AAD passthrough, IP access lists." },
      {
        id: "vnet_injection", label: "VNet injection", type: "boolean", default: true,
        group: NET, bestPractice: true, skipEmit: true,
        help: "Inject the workspace into the project VNet. Uses snet-<env>-databricks-public + -private (the canvas reserves them automatically for Databricks).",
      },
      {
        id: "private_endpoint", label: "Private endpoint (UI/API)", type: "boolean", default: false,
        group: NET, bestPractice: true, skipEmit: true,
        help: "Add an azurerm_private_endpoint so the workspace UI + API are reachable only via private IPs. Requires a `snet-private-endpoints` subnet on the canvas — flip on once that's reserved.",
      },
      { id: "managed_resource_group_name", label: "Managed RG name", type: "text", default: "", group: MAIN, help: "Auto-derived if blank." },
      { id: "public_network_access_enabled", label: "Public network access", type: "boolean", default: false, group: SEC, bestPractice: true },
      { id: "infrastructure_encryption_enabled", label: "Infra encryption", type: "boolean", default: true, group: SEC, bestPractice: true },
    ],
    block: (cfg, ctx) => {
      const inject = cfg.vnet_injection === true || String(cfg.vnet_injection) === "true";
      if (!inject) return "";
      const vnetMod = `module.network_${tfSlug(ctx.vnetName)}`;
      // The NSG association resources are emitted as siblings in
      // `extra` below; reference them directly here. We can't go
      // through the module because the shared network module only
      // exposes vnet_id / resource_group_name / subnet_ids.
      return [
        `custom_parameters {`,
        `  virtual_network_id                                   = ${vnetMod}.vnet_id`,
        `  public_subnet_name                                   = "snet-databricks-public"`,
        `  private_subnet_name                                  = "snet-databricks-private"`,
        `  public_subnet_network_security_group_association_id  = azurerm_subnet_network_security_group_association.${ctx.resourceName}_pub.id`,
        `  private_subnet_network_security_group_association_id = azurerm_subnet_network_security_group_association.${ctx.resourceName}_priv.id`,
        `}`,
      ].join("\n");
    },
    extra: (cfg, ctx) => {
      const inject = cfg.vnet_injection === true || String(cfg.vnet_injection) === "true";
      const vnetMod = `module.network_${tfSlug(ctx.vnetName)}`;
      const out: string[] = [];

      // VNet-injection requires NSG + per-subnet associations. The
      // network module doesn't ship these (it owns the VNet + subnets
      // only), so we emit them next to the workspace.
      if (inject) {
        out.push(
          `resource "azurerm_network_security_group" "${ctx.resourceName}_nsg" {\n` +
          `  name                = "nsg-${ctx.resourceName}"\n` +
          `  location            = var.location\n` +
          `  resource_group_name = ${vnetMod}.resource_group_name\n` +
          `  tags = { managed_by = "matrix" }\n` +
          `}`,
        );
        out.push(
          `resource "azurerm_subnet_network_security_group_association" "${ctx.resourceName}_pub" {\n` +
          `  subnet_id                 = ${vnetMod}.subnet_ids["snet-databricks-public"]\n` +
          `  network_security_group_id = azurerm_network_security_group.${ctx.resourceName}_nsg.id\n` +
          `}`,
        );
        out.push(
          `resource "azurerm_subnet_network_security_group_association" "${ctx.resourceName}_priv" {\n` +
          `  subnet_id                 = ${vnetMod}.subnet_ids["snet-databricks-private"]\n` +
          `  network_security_group_id = azurerm_network_security_group.${ctx.resourceName}_nsg.id\n` +
          `}`,
        );
      }

      // Private endpoint is opt-in. Requires a `snet-private-endpoints`
      // subnet on the canvas — we look it up via the same subnet_ids
      // map. If the user enabled PE without that subnet, terraform
      // plan will tell them which key is missing.
      const wantPe = cfg.private_endpoint === true || String(cfg.private_endpoint) === "true";
      if (wantPe) {
        out.push(
          `resource "azurerm_private_endpoint" "${ctx.resourceName}_pe" {\n` +
          `  name                = "${ctx.displayName}-pe"\n` +
          `  location            = var.location\n` +
          `  resource_group_name = ${vnetMod}.resource_group_name\n` +
          `  subnet_id           = ${vnetMod}.subnet_ids["snet-private-endpoints"]\n` +
          `  private_service_connection {\n` +
          `    name                           = "${ctx.resourceName}-psc"\n` +
          `    private_connection_resource_id = azurerm_databricks_workspace.${ctx.resourceName}.id\n` +
          `    is_manual_connection           = false\n` +
          `    subresource_names              = ["databricks_ui_api"]\n` +
          `  }\n` +
          `}`,
        );
      }

      return out.join("\n\n");
    },
  },
  synapse: {
    tfType: "azurerm_synapse_workspace",
    doc: "Azure Synapse Analytics workspace (data warehouse + Spark).",
    fields: [
      { id: "sql_administrator_login", label: "SQL admin login", type: "text", default: "synapseadmin", group: MAIN },
      { id: "public_network_access_enabled", label: "Public network access", type: "boolean", default: false, group: SEC, bestPractice: true },
      { id: "managed_virtual_network_enabled", label: "Managed VNet", type: "boolean", default: true, group: SEC, bestPractice: true },
    ],
  },
  data_factory: {
    tfType: "azurerm_data_factory",
    doc: "Azure Data Factory (orchestration + ETL).",
    fields: [
      { id: "public_network_enabled", label: "Public network access", type: "boolean", default: false, group: SEC, bestPractice: true },
      { id: "managed_virtual_network_enabled", label: "Managed VNet", type: "boolean", default: true, group: SEC, bestPractice: true },
    ],
  },
  purview: {
    tfType: "azurerm_purview_account",
    doc: "Microsoft Purview (data governance + catalog).",
    fields: [
      { id: "public_network_enabled", label: "Public network access", type: "boolean", default: false, group: SEC, bestPractice: true },
      { id: "managed_resource_group_name", label: "Managed RG name", type: "text", default: "", group: MAIN, help: "Auto-derived if blank." },
    ],
  },
  ai_foundry: {
    tfType: "azurerm_ai_services",
    doc: "Azure AI Foundry / AI Services hub.",
    fields: [
      { id: "sku_name", label: "SKU", type: "select", default: "S0", options: ["F0", "S0"], group: MAIN },
      { id: "public_network_access", label: "Public network access", type: "select", default: "Disabled", options: ["Enabled", "Disabled"], group: SEC, bestPractice: true },
    ],
  },
  ai_search: {
    tfType: "azurerm_search_service",
    doc: "Azure AI Search (semantic + vector search).",
    fields: [
      { id: "sku", label: "SKU", type: "select", default: "standard", options: ["free", "basic", "standard", "standard2", "standard3"], group: MAIN, bestPractice: true },
      { id: "replica_count", label: "Replicas", type: "number", default: 1, group: MAIN },
      { id: "partition_count", label: "Partitions", type: "number", default: 1, group: MAIN },
      { id: "public_network_access_enabled", label: "Public network access", type: "boolean", default: false, group: SEC, bestPractice: true },
    ],
  },
  application_gateway: {
    tfType: "azurerm_application_gateway",
    doc: "Application Gateway / WAF v2. The provider requires sku + gateway_ip_configuration + frontend_ip_configuration + frontend_port + backend_address_pool + backend_http_settings + http_listener + request_routing_rule blocks; we emit all of them inline so the resource validates without further user input. A sibling azurerm_public_ip is also emitted (the gateway needs a public frontend IP).",
    fields: [
      // All sku fields are `skipEmit: true` — they drive the sku block
      // in the `block` callback below, not raw top-level attributes
      // (the provider rejects `sku_name = "WAF_v2"` at the top level).
      { id: "sku_name", label: "SKU", type: "select", default: "WAF_v2", options: ["Standard_v2", "WAF_v2"], group: MAIN, bestPractice: true, skipEmit: true,
        help: "WAF_v2 = web application firewall + scaling. Standard_v2 = no WAF. v1 SKUs are deprecated." },
      { id: "capacity", label: "Capacity (instances)", type: "number", default: 2, group: MAIN, skipEmit: true,
        help: "Number of gateway instances. Ignored when autoscale is enabled below." },
      { id: "waf_mode", label: "WAF mode", type: "select", default: "Prevention", options: ["Detection", "Prevention"], group: SEC, bestPractice: true, skipEmit: true,
        help: "Detection = log only. Prevention = block matching requests. Detection is the safe default for first deploys (no false-positive outages); flip to Prevention once you've validated rules.", showIf: (cfg) => String(cfg.sku_name ?? "WAF_v2") === "WAF_v2" },
    ],
    block: (cfg, ctx) => {
      const skuName = String(cfg.sku_name ?? "WAF_v2");
      const skuTier = skuName;  // For v2 SKUs, name and tier match
      const capacity = Number(cfg.capacity ?? 2);
      const wafMode = String(cfg.waf_mode ?? "Prevention");
      // Subnet for the gateway. Prefer the FLAT subnetRef (already
      // qualified to the resource it belongs to); fall back to the
      // MODULAR module.network_<vnet>.subnet_ids["<subnet>"] form.
      const subnetExpr = ctx.subnetRef
        ?? `module.network_${tfSlug(ctx.vnetName)}.subnet_ids[${JSON.stringify(ctx.subnetName)}]`;
      // Public IP — emitted as a sibling resource in `extra` below.
      // Reference the resource here; the `id` chain is stable.
      const pipRef = `azurerm_public_ip.${ctx.resourceName}_pip.id`;
      const isWaf = skuName === "WAF_v2";
      const lines: string[] = [];
      lines.push(`sku {`);
      lines.push(`  name     = ${JSON.stringify(skuName)}`);
      lines.push(`  tier     = ${JSON.stringify(skuTier)}`);
      lines.push(`  capacity = ${capacity}`);
      lines.push(`}`);
      lines.push(`gateway_ip_configuration {`);
      lines.push(`  name      = "gw-ipcfg"`);
      lines.push(`  subnet_id = ${subnetExpr}`);
      lines.push(`}`);
      lines.push(`frontend_ip_configuration {`);
      lines.push(`  name                 = "frontend-public"`);
      lines.push(`  public_ip_address_id = ${pipRef}`);
      lines.push(`}`);
      lines.push(`frontend_port {`);
      lines.push(`  name = "port-80"`);
      lines.push(`  port = 80`);
      lines.push(`}`);
      lines.push(`backend_address_pool {`);
      lines.push(`  name = "default-pool"`);
      lines.push(`}`);
      lines.push(`backend_http_settings {`);
      lines.push(`  name                  = "http-80"`);
      lines.push(`  cookie_based_affinity = "Disabled"`);
      lines.push(`  port                  = 80`);
      lines.push(`  protocol              = "Http"`);
      lines.push(`  request_timeout       = 30`);
      lines.push(`}`);
      lines.push(`http_listener {`);
      lines.push(`  name                           = "listener-http"`);
      lines.push(`  frontend_ip_configuration_name = "frontend-public"`);
      lines.push(`  frontend_port_name             = "port-80"`);
      lines.push(`  protocol                       = "Http"`);
      lines.push(`}`);
      lines.push(`request_routing_rule {`);
      lines.push(`  name                       = "default-rule"`);
      lines.push(`  rule_type                  = "Basic"`);
      lines.push(`  http_listener_name         = "listener-http"`);
      lines.push(`  backend_address_pool_name  = "default-pool"`);
      lines.push(`  backend_http_settings_name = "http-80"`);
      lines.push(`  priority                   = 100`);
      lines.push(`}`);
      if (isWaf) {
        lines.push(`waf_configuration {`);
        lines.push(`  enabled          = true`);
        lines.push(`  firewall_mode    = ${JSON.stringify(wafMode)}`);
        lines.push(`  rule_set_type    = "OWASP"`);
        lines.push(`  rule_set_version = "3.2"`);
        lines.push(`}`);
      }
      return lines.join("\n");
    },
    extra: (_cfg, ctx) => {
      // Public IP — required by the frontend_ip_configuration above.
      const rgRef = ctx.resourceGroupRef
        ?? `module.network_${tfSlug(ctx.vnetName)}.resource_group_name`;
      return [
        `resource "azurerm_public_ip" "${ctx.resourceName}_pip" {`,
        `  name                = "pip-${ctx.resourceName}"`,
        `  location            = var.location`,
        `  resource_group_name = ${rgRef}`,
        `  allocation_method   = "Static"`,
        `  sku                 = "Standard"`,
        `}`,
      ].join("\n");
    },
  },
  log_analytics: {
    tfType: "azurerm_log_analytics_workspace",
    doc: "Log Analytics workspace (observability).",
    fields: [
      { id: "sku", label: "SKU", type: "select", default: "PerGB2018", options: ["PerGB2018", "CapacityReservation"], group: MAIN },
      { id: "retention_in_days", label: "Retention (days)", type: "number", default: 90, group: MAIN, bestPractice: true },
    ],
  },

  // ── AWS ────────────────────────────────────────────────────────────
  eks: {
    tfType: "aws_eks_cluster",
    doc: "Elastic Kubernetes Service cluster.",
    fields: [
      { id: "version", label: "Kubernetes version", type: "text", default: "1.29", group: MAIN },
      { id: "endpoint_private_access", label: "Private endpoint", type: "boolean", default: true, group: SEC, bestPractice: true },
      { id: "endpoint_public_access", label: "Public endpoint", type: "boolean", default: false, group: SEC, bestPractice: true },
    ],
    block: (cfg) =>
      `role_arn = aws_iam_role.eks.arn\nvpc_config {\n  subnet_ids              = values(module.network_${"VNET"}.subnet_ids)\n  endpoint_private_access = ${bool(cfg.endpoint_private_access, true)}\n  endpoint_public_access  = ${bool(cfg.endpoint_public_access, false)}\n}`,
  },
  ec2: {
    tfType: "aws_instance",
    doc: "EC2 instance.",
    noName: true,
    fields: [
      { id: "instance_type", label: "Instance type", type: "select", required: true, default: "t3.medium", options: ["t3.micro", "t3.small", "t3.medium", "m6i.large", "c6i.large"], group: MAIN },
      { id: "ami", label: "AMI id", type: "text", required: true, default: "ami-0abcdef1234567890", group: MAIN, help: "Region-specific AMI; replace with a current one." },
      { id: "monitoring", label: "Detailed monitoring", type: "boolean", default: true, group: MAIN, bestPractice: true },
    ],
    block: () => `root_block_device {\n  encrypted   = true\n  volume_type = "gp3"\n}\nmetadata_options {\n  http_tokens = "required"\n}`,
  },
  rds: {
    tfType: "aws_db_instance",
    doc: "RDS managed database.",
    noName: true,
    fields: [
      { id: "engine", label: "Engine", type: "select", default: "postgres", options: ["postgres", "mysql", "mariadb", "sqlserver- se"], group: MAIN },
      { id: "instance_class", label: "Instance class", type: "select", default: "db.t3.medium", options: ["db.t3.micro", "db.t3.medium", "db.m6i.large"], group: MAIN },
      { id: "allocated_storage", label: "Storage (GB)", type: "number", default: 50, group: MAIN },
      { id: "multi_az", label: "Multi-AZ", type: "boolean", default: true, group: MAIN, bestPractice: true },
      { id: "storage_encrypted", label: "Storage encrypted", type: "boolean", default: true, group: SEC, bestPractice: true },
    ],
  },
  s3: {
    tfType: "aws_s3_bucket",
    doc: "S3 bucket (with hardening companions).",
    noName: true,
    fields: [
      { id: "bucket", label: "Bucket name", type: "text", required: true, default: "", group: MAIN, help: "Globally-unique bucket name." },
      { id: "versioning", label: "Versioning", type: "boolean", default: true, group: MAIN, bestPractice: true },
      { id: "block_public_access", label: "Block public access", type: "boolean", default: true, group: SEC, bestPractice: true },
    ],
    extra: (cfg, ctx) => {
      const rn = ctx.resourceName;
      const parts: string[] = [];
      if (bool(cfg.versioning, true) === "true") {
        parts.push(`resource "aws_s3_bucket_versioning" "${rn}" {\n  bucket = aws_s3_bucket.${rn}.id\n  versioning_configuration {\n    status = "Enabled"\n  }\n}`);
      }
      parts.push(`resource "aws_s3_bucket_server_side_encryption_configuration" "${rn}" {\n  bucket = aws_s3_bucket.${rn}.id\n  rule {\n    apply_server_side_encryption_by_default {\n      sse_algorithm = "aws:kms"\n    }\n  }\n}`);
      if (bool(cfg.block_public_access, true) === "true") {
        parts.push(`resource "aws_s3_bucket_public_access_block" "${rn}" {\n  bucket                  = aws_s3_bucket.${rn}.id\n  block_public_acls       = true\n  block_public_policy     = true\n  ignore_public_acls      = true\n  restrict_public_buckets = true\n}`);
      }
      return parts.join("\n\n");
    },
  },
  lambda: {
    tfType: "aws_lambda_function",
    doc: "Lambda function.",
    noName: true,
    fields: [
      { id: "function_name", label: "Function name", type: "text", required: true, default: "fn", group: MAIN },
      { id: "runtime", label: "Runtime", type: "select", default: "python3.12", options: ["python3.12", "nodejs20.x", "java21", "dotnet8"], group: MAIN },
      { id: "memory_size", label: "Memory (MB)", type: "number", default: 256, group: MAIN },
      { id: "timeout", label: "Timeout (s)", type: "number", default: 30, group: MAIN },
    ],
    block: () => `role    = aws_iam_role.lambda.arn\nhandler = "main.handler"\ntracing_config {\n  mode = "Active"\n}`,
  },
  dynamodb: {
    tfType: "aws_dynamodb_table",
    doc: "DynamoDB table.",
    fields: [
      { id: "billing_mode", label: "Billing mode", type: "select", default: "PAY_PER_REQUEST", options: ["PAY_PER_REQUEST", "PROVISIONED"], group: MAIN, bestPractice: true },
      { id: "hash_key", label: "Hash key", type: "text", required: true, default: "id", group: MAIN },
    ],
    block: (cfg) =>
      `attribute {\n  name = ${str(cfg.hash_key, "id")}\n  type = "S"\n}\npoint_in_time_recovery {\n  enabled = true\n}\nserver_side_encryption {\n  enabled = true\n}`,
  },
  elasticache: {
    tfType: "aws_elasticache_cluster",
    doc: "ElastiCache cluster.",
    fields: [
      { id: "engine", label: "Engine", type: "select", default: "redis", options: ["redis", "memcached"], group: MAIN },
      { id: "node_type", label: "Node type", type: "select", default: "cache.t3.medium", options: ["cache.t3.micro", "cache.t3.medium", "cache.m6g.large"], group: MAIN },
      { id: "num_cache_nodes", label: "Node count", type: "number", default: 1, group: MAIN },
    ],
  },
  alb: {
    tfType: "aws_lb",
    doc: "Application Load Balancer.",
    fields: [
      { id: "load_balancer_type", label: "Type", type: "select", default: "application", options: ["application", "network"], group: MAIN },
      { id: "internal", label: "Internal", type: "boolean", default: false, group: NET },
      { id: "enable_deletion_protection", label: "Deletion protection", type: "boolean", default: true, group: SEC, bestPractice: true },
    ],
  },

  // ── GCP (lighter) ────────────────────────────────────────────────
  gke: {
    tfType: "google_container_cluster",
    doc: "Google Kubernetes Engine cluster.",
    fields: [
      { id: "location", label: "Location", type: "text", default: "us-central1", group: MAIN },
      { id: "initial_node_count", label: "Initial node count", type: "number", default: 3, group: MAIN },
      { id: "enable_private_nodes", label: "Private nodes", type: "boolean", default: true, group: SEC, bestPractice: true },
    ],
  },
  cloud_sql: {
    tfType: "google_sql_database_instance",
    doc: "Cloud SQL instance.",
    fields: [
      { id: "database_version", label: "Version", type: "select", default: "POSTGRES_16", options: ["POSTGRES_15", "POSTGRES_16", "MYSQL_8_0"], group: MAIN },
      { id: "tier", label: "Tier", type: "select", default: "db-custom-2-7680", options: ["db-f1-micro", "db-custom-2-7680", "db-custom-4-15360"], group: MAIN },
    ],
  },
  cloud_storage: {
    tfType: "google_storage_bucket",
    doc: "Cloud Storage bucket.",
    fields: [
      { id: "location", label: "Location", type: "text", default: "US", group: MAIN },
      { id: "storage_class", label: "Storage class", type: "select", default: "STANDARD", options: ["STANDARD", "NEARLINE", "COLDLINE"], group: MAIN },
      { id: "uniform_bucket_level_access", label: "Uniform access", type: "boolean", default: true, group: SEC, bestPractice: true },
    ],
  },
};

// Generic Terraform type by (cloud, kind) for resources without a deep schema.
const GENERIC_TYPE: Record<Cloud, Partial<Record<ServiceKind, string>>> = {
  azure: { compute: "azurerm_linux_web_app", data: "azurerm_mssql_database", storage: "azurerm_storage_account", security: "azurerm_key_vault", network: "azurerm_network_security_group", ai: "azurerm_cognitive_account", integration: "azurerm_servicebus_namespace", monitoring: "azurerm_monitor_diagnostic_setting" },
  aws: { compute: "aws_instance", data: "aws_db_instance", storage: "aws_s3_bucket", security: "aws_kms_key", network: "aws_security_group", ai: "aws_sagemaker_endpoint", integration: "aws_sqs_queue", monitoring: "aws_cloudwatch_log_group" },
  gcp: { compute: "google_compute_instance", data: "google_sql_database_instance", storage: "google_storage_bucket", security: "google_kms_crypto_key", network: "google_compute_firewall", ai: "google_vertex_ai_endpoint", integration: "google_pubsub_topic", monitoring: "google_logging_metric" },
};

/** A sensible generic form for any catalogued service without a deep schema. */
function genericSchema(cloud: Cloud, kind: ServiceKind): ResourceSchema {
  const tfType = GENERIC_TYPE[cloud][kind] ?? `${cloud}_resource`;
  const fields: SchemaField[] = [
    { id: "sku", label: "SKU / tier / size", type: "text", default: "", group: MAIN, help: "Service tier or instance size (optional)." },
  ];
  if (kind === "data" || kind === "storage") {
    fields.push({ id: "encryption_enabled", label: "Encryption at rest", type: "boolean", default: true, group: SEC, bestPractice: true });
  }
  if (kind === "compute" || kind === "ai") {
    fields.push({ id: "public_network_access", label: "Public network access", type: "boolean", default: false, group: SEC, bestPractice: true });
  }
  return { tfType, doc: `${kind} resource (generic schema — extend in resource-schemas.ts).`, fields, placeholder: true };
}

/** Resolve the schema for a service (deep if available, else generic). */
export function resolveSchema(svc: NetworkService, cloud: Cloud): ResourceSchema {
  const entry = lookupStencil(svc.name);
  if (entry && SCHEMAS[entry.key]) return SCHEMAS[entry.key];
  const kind = svc.kind ?? entry?.kind ?? "compute";
  return genericSchema(cloud, kind);
}

/** Best-practice defaults from a schema (used to seed config + generation). */
export function defaultConfig(schema: ResourceSchema): Record<string, ConfigValue> {
  const out: Record<string, ConfigValue> = {};
  for (const f of schema.fields) if (f.default !== undefined && f.default !== "") out[f.id] = f.default;
  return out;
}

/** Required schema fields left empty in the current config (for validation). */
export function missingRequired(schema: ResourceSchema, cfg: Record<string, ConfigValue>): SchemaField[] {
  return schema.fields.filter((f) => f.required && (cfg[f.id] === undefined || cfg[f.id] === ""));
}

/** Default name sanitizer applied to every resource whose schema doesn't
 *  ship its own `sanitizeName`. The canvas accepts free-form display
 *  names ("Azure Databricks Workspace") but the Azure REST API rejects
 *  anything but alphanumeric + `_` + `-` for most resource types.
 *  Strategy:
 *    1. Replace any run of non-alphanumeric/non-`_`/non-`-` chars with `-`
 *    2. Collapse repeated hyphens
 *    3. Trim leading/trailing hyphens
 *    4. Cap at 50 chars (loose default; stricter resources override)
 *  Resources with stricter rules (storage account: lowercase ≤24, key
 *  vault: ≤24 alphanumeric+`-`, etc.) still set their own
 *  `sanitizeName` callback in the schema. */
export function defaultSanitizeName(displayName: string): string {
  return displayName
    .replace(/[^A-Za-z0-9_-]+/g, "-")
    .replace(/-+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 50) || "resource";
}

// ─── HCL value formatting ─────────────────────────────────────────────
function str(v: ConfigValue | undefined, fallback: string): string { return JSON.stringify(String(v ?? fallback)); }
function num(v: ConfigValue | undefined, fallback: number): string { const n = Number(v); return String(Number.isFinite(n) ? n : fallback); }
function bool(v: ConfigValue | undefined, fallback: boolean): string { return (v === undefined ? fallback : !!v) ? "true" : "false"; }
function hcl(v: ConfigValue, type: FieldType): string {
  if (type === "number") return String(Number(v));
  if (type === "boolean") return v ? "true" : "false";
  return JSON.stringify(String(v));
}
function indent(block: string, pad = "  "): string {
  return block.split("\n").map((l) => (l ? pad + l : l)).join("\n");
}
function tfSlug(s: string): string { return s.toLowerCase().replace(/[^a-z0-9]+/g, "_").replace(/^_+|_+$/g, "") || "resource"; }

/**
 * Emit the Terraform for a configured service: the main resource block (with the
 * user's filled parameters + best-practice defaults + nested blocks) plus any
 * companion hardening resources.
 */
/** Same tfType-resolution rules `tfResourceBlock` uses internally.
 *  Exposed so callers that need to reference the emitted resource
 *  by tfType (e.g. the private-endpoint helper building a `.id`
 *  reference expression) resolve it identically. Placeholder schemas
 *  still return their `tfType` string; callers can decide whether
 *  to skip. */
export function resolveEmittedTfType(svc: NetworkService, cloud: Cloud): string | undefined {
  const schema = resolveSchema(svc, cloud);
  if (!schema) return svc.tfType;
  const cfg = { ...defaultConfig(schema), ...(svc.config ?? {}) };
  return svc.tfType || schema.resolveTfType?.(cfg) || schema.tfType;
}

export function tfResourceBlock(svc: NetworkService, ctx: TfContext): string {
  const schema = resolveSchema(svc, ctx.cloud);
  const cfg = { ...defaultConfig(schema), ...(svc.config ?? {}) };
  // tfType selection precedence: explicit override on the service
  // (rare) → schema's dynamic resolver (used by VM Linux/Windows) →
  // schema's static tfType.
  const tfType = svc.tfType || schema.resolveTfType?.(cfg) || schema.tfType;
  // Placeholder schemas (from genericSchema) emit a comment-only stub
  // — the generic field set doesn't have the required arguments for
  // most Azure resource types, so a real resource block would fail
  // `terraform plan` (e.g. azurerm_mssql_database needs server_id).
  // The user sees a clear TODO and the rest of the architecture
  // still applies. Add an explicit schema entry in SCHEMAS to make
  // it real.
  if (schema.placeholder) {
    return [
      `# ── TODO: ${svc.name} ──`,
      `# Matrix doesn't ship a deep Terraform schema for "${svc.name}" yet.`,
      `# Add an entry in ui/features/architecture-studio/resource-schemas.ts under SCHEMAS,`,
      `# keyed by the stencil-catalog key, with the required fields for ${tfType}.`,
      `# Skipping resource emission so the rest of the architecture can plan + apply cleanly.`,
    ].join("\n");
  }
  const lines: string[] = [];
  lines.push(`resource "${tfType}" "${ctx.resourceName}" {`);
  if (!schema.noName) {
    // Resources with stricter rules (storage account, key vault, ACR)
    // ship their own sanitizeName; everything else falls back to the
    // default sanitizer so spaces / special chars don't leak into the
    // Azure REST API and trigger 400s at plan time.
    const safeName = schema.sanitizeName
      ? schema.sanitizeName(ctx.displayName)
      : defaultSanitizeName(ctx.displayName);
    lines.push(`  name = ${JSON.stringify(safeName)}`);
  }
  // Azure resources generally need location + resource_group_name wiring.
  if (ctx.cloud === "azure") {
    lines.push(`  location            = var.location`);
    const rgRef = ctx.resourceGroupRef
      ?? `module.network_${tfSlug(ctx.vnetName)}.resource_group_name`;
    lines.push(`  resource_group_name = ${rgRef}`);
  }
  for (const f of schema.fields) {
    // skipEmit fields drive callbacks (block / extra / resolveTfType)
    // but never appear as raw `id = value` lines.
    if (f.skipEmit) continue;
    const v = cfg[f.id];
    if (v === undefined || v === "") {
      if (f.required) lines.push(`  ${f.id} = "" # TODO: required`);
      continue;
    }
    lines.push(`  ${f.id} = ${hcl(v, f.type)}`);
  }
  if (schema.block) {
    const b = schema.block(cfg, ctx).trim();
    if (b) lines.push(indent(b));
  }
  lines.push(`  tags = {`);
  lines.push(`    environment = var.environment`);
  lines.push(`    tier        = "${ctx.subnetPurpose}"`);
  lines.push(`  }`);
  lines.push(`  # network: module.network_${tfSlug(ctx.vnetName)} · subnet "${ctx.subnetName}"`);
  if (svc.private_endpoint) lines.push(`  # private endpoint enabled — no public ingress`);
  lines.push(`}`);

  let out = lines.join("\n");
  if (schema.extra) {
    const e = schema.extra(cfg, ctx).trim();
    if (e) out += "\n\n" + e;
  }
  return out;
}

export { tfSlug };


// ─────────────────────────────────────────────────────────────────────────────
// Architecture-wide required-field validation. Run before IaC generation /
// deploy so missing required configs don't ship as `# TODO: required` lines.
// ─────────────────────────────────────────────────────────────────────────────


export interface ConfigValidationError {
  /** Hierarchy locating the offending service in the architecture. */
  vnetName: string;
  subnetName: string;
  serviceName: string;
  fieldId: string;
  fieldLabel: string;
  /** Human-readable message: "Virtual Machine 'vm-dev' is missing OS type." */
  message: string;
}

/** Walk every service in the architecture and report missing required
 *  fields. Result drives the gate that blocks "Quick send to Agent" /
 *  "Push to Repo" when the canvas isn't fully configured.
 *
 *  Empty list = clean. Caller decides whether to render the errors as a
 *  toast, a banner, or block submission.
 */
export function validateArchitectureConfig(
  arch: { vnets: { name: string; subnets: { name: string; services: NetworkService[] }[] }[] },
  cloud: Cloud,
): ConfigValidationError[] {
  const errors: ConfigValidationError[] = [];
  for (const vnet of arch.vnets) {
    for (const subnet of vnet.subnets) {
      for (const svc of subnet.services) {
        const schema = resolveSchema(svc, cloud);
        const cfg = { ...defaultConfig(schema), ...(svc.config ?? {}) };
        for (const field of schema.fields) {
          if (!field.required) continue;
          const v = cfg[field.id];
          if (v === undefined || v === null || (typeof v === "string" && v.trim() === "")) {
            errors.push({
              vnetName: vnet.name,
              subnetName: subnet.name,
              serviceName: svc.name,
              fieldId: field.id,
              fieldLabel: field.label,
              message: `${svc.name}: "${field.label}" is required.`,
            });
          }
        }
      }
    }
  }
  return errors;
}
