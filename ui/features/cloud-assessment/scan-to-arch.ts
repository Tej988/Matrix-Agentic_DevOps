// Project a DiscoveredResource[] (from a scan) onto the existing
// NetworkArchitecture shape so the Studio + Catalog + Kubernetes
// all read the discovered topology unchanged.
//
// Heuristics for v1:
//   • Group VNets by name (one per discovered virtualNetworks resource);
//     resources whose `vnet` field points at one land in that VNet.
//   • Subnets default to the resource's `subnet` field; missing →
//     bucket into a 'snet-default' subnet so the Studio renders
//     them clustered, not orphaned.
//   • Resources without a vnet bucket into a synthetic 'global'
//     VNet so AKS / SQL / Cosmos / etc. (which often don't carry
//     a network reference in the generic ARM listing) still appear.
//   • Service kind is inferred from the Azure resource-type via a
//     small mapping table — matches the stencil-catalog kinds the
//     Studio already understands.
import type {
  NetworkArchitecture, VNet, Subnet, NetworkService, ServiceKind,
} from "../../components/arch-editor/types";
import type { DiscoveredResource } from "./cloud-assessment-types";

// Top-30 Azure resource types → ServiceKind. Anything unknown falls
// back to "compute" so the Studio still renders rather than throwing.
const AZURE_KIND_MAP: Record<string, ServiceKind> = {
  "Microsoft.Network/virtualNetworks":       "network",
  "Microsoft.Network/networkSecurityGroups": "security",
  "Microsoft.Network/azureFirewalls":        "security",
  "Microsoft.Network/bastionHosts":          "security",
  "Microsoft.Network/applicationGateways":   "network",
  "Microsoft.Network/loadBalancers":         "network",
  "Microsoft.Network/publicIPAddresses":     "network",
  "Microsoft.ContainerService/managedClusters": "compute",
  "Microsoft.ContainerRegistry/registries":  "compute",
  "Microsoft.Web/sites":                     "compute",
  "Microsoft.Web/serverfarms":               "compute",
  "Microsoft.Compute/virtualMachines":       "compute",
  "Microsoft.Compute/virtualMachineScaleSets":"compute",
  "Microsoft.ApiManagement/service":         "integration",
  "Microsoft.Sql/servers":                   "data",
  "Microsoft.Sql/servers/databases":         "data",
  "Microsoft.DocumentDB/databaseAccounts":   "data",
  "Microsoft.Cache/Redis":                   "data",
  "Microsoft.DBforPostgreSQL/servers":       "data",
  "Microsoft.DBforMySQL/servers":            "data",
  "Microsoft.Databricks/workspaces":         "data",
  "Microsoft.Storage/storageAccounts":       "storage",
  "Microsoft.KeyVault/vaults":               "security",
  "Microsoft.ManagedIdentity/userAssignedIdentities": "security",
  "Microsoft.OperationalInsights/workspaces":"monitoring",
  "Microsoft.Insights/components":           "monitoring",
  "Microsoft.CognitiveServices/accounts":    "ai",
};

const RESOURCE_PROVIDER_TO_TFTYPE: Record<string, string> = {
  "Microsoft.Network/virtualNetworks":       "azurerm_virtual_network",
  "Microsoft.Network/networkSecurityGroups": "azurerm_network_security_group",
  "Microsoft.Network/azureFirewalls":        "azurerm_firewall",
  "Microsoft.Network/bastionHosts":          "azurerm_bastion_host",
  "Microsoft.Network/applicationGateways":   "azurerm_application_gateway",
  "Microsoft.Network/loadBalancers":         "azurerm_lb",
  "Microsoft.Network/publicIPAddresses":     "azurerm_public_ip",
  "Microsoft.ContainerService/managedClusters": "azurerm_kubernetes_cluster",
  "Microsoft.ContainerRegistry/registries":  "azurerm_container_registry",
  "Microsoft.Web/sites":                     "azurerm_linux_web_app",
  "Microsoft.Web/serverfarms":               "azurerm_service_plan",
  "Microsoft.Compute/virtualMachines":       "azurerm_linux_virtual_machine",
  "Microsoft.Compute/virtualMachineScaleSets":"azurerm_linux_virtual_machine_scale_set",
  "Microsoft.ApiManagement/service":         "azurerm_api_management",
  "Microsoft.Sql/servers":                   "azurerm_mssql_server",
  "Microsoft.Sql/servers/databases":         "azurerm_mssql_database",
  "Microsoft.DocumentDB/databaseAccounts":   "azurerm_cosmosdb_account",
  "Microsoft.Cache/Redis":                   "azurerm_redis_cache",
  "Microsoft.Storage/storageAccounts":       "azurerm_storage_account",
  "Microsoft.KeyVault/vaults":               "azurerm_key_vault",
  "Microsoft.ManagedIdentity/userAssignedIdentities": "azurerm_user_assigned_identity",
  "Microsoft.OperationalInsights/workspaces":"azurerm_log_analytics_workspace",
  "Microsoft.Insights/components":           "azurerm_application_insights",
  "Microsoft.CognitiveServices/accounts":    "azurerm_cognitive_account",
};

// AWS resource-type strings are already the Terraform resource names
// (`aws_instance`, `aws_s3_bucket`, …). The scanner emits them directly,
// so the only mapping table we need is kind → ServiceKind.
const AWS_KIND_MAP: Record<string, ServiceKind> = {
  aws_vpc:               "network",
  aws_subnet:            "network",
  aws_security_group:    "security",
  aws_lb:                "network",
  aws_alb_listener:      "network",
  aws_route53_zone:      "network",
  aws_instance:          "compute",
  aws_eks_cluster:       "compute",
  aws_ecs_cluster:       "compute",
  aws_lambda_function:   "compute",
  aws_db_instance:       "data",
  aws_rds_cluster:       "data",
  aws_dynamodb_table:    "data",
  aws_elasticache_replication_group: "data",
  aws_s3_bucket:         "storage",
  aws_kms_key:           "security",
  aws_iam_role:          "security",
  aws_iam_user:          "security",
  aws_cloudwatch_log_group: "monitoring",
  aws_cloudfront_distribution: "network",
};

const DEFAULT_CIDR = "10.0.0.0/16";

/** Resolve a discovered resource's ServiceKind + Terraform type using
 *  the cloud-specific tables above. */
function resolveKindAndTf(r: DiscoveredResource): { kind: ServiceKind; tfType?: string } {
  if (r.cloud === "aws") {
    return { kind: AWS_KIND_MAP[r.kind] ?? "compute", tfType: r.kind.startsWith("aws_") ? r.kind : undefined };
  }
  return {
    kind: AZURE_KIND_MAP[r.kind] ?? "compute",
    tfType: RESOURCE_PROVIDER_TO_TFTYPE[r.kind],
  };
}

/** A resource is a "network container" (VNet/VPC) — gets its own
 *  bucket rather than landing inside another. */
function isNetworkContainer(r: DiscoveredResource): boolean {
  return r.kind === "Microsoft.Network/virtualNetworks" || r.kind === "aws_vpc";
}

export function projectScanToArchitecture(resources: DiscoveredResource[]): NetworkArchitecture {
  const vnets = new Map<string, VNet>();
  // Pre-create explicit network containers first so VNet/VPC metadata
  // is right before resources land in them. Azure and AWS containers
  // share the namespace — name clashes are unlikely in practice (Azure
  // uses kebab-case, AWS uses vpc-* prefixes), and where they do clash
  // we fold them into one container which is fine for visualisation.
  for (const r of resources) {
    if (!isNetworkContainer(r)) continue;
    if (vnets.has(r.name)) continue;
    vnets.set(r.name, {
      name: r.name,
      region: r.region || "global",
      cidr: DEFAULT_CIDR,
      role: r.name.includes("hub") ? "hub" : r.name.includes("data") ? "spoke-data" : r.name.includes("app") ? "spoke-app" : "single",
      cloud: r.cloud,
      subnets: [],
    });
  }
  // Ensure a fallback bucket for orphan resources.
  if (!vnets.size) {
    vnets.set("discovered", {
      name: "discovered", region: "global", cidr: DEFAULT_CIDR,
      role: "single", cloud: "azure", subnets: [],
    });
  }

  // Walk the rest and route into subnets.
  for (const r of resources) {
    if (isNetworkContainer(r)) continue;
    if (r.kind === "ScanError") continue;
    const { kind, tfType } = resolveKindAndTf(r);
    const vnetName = (r.vnet && vnets.has(r.vnet)) ? r.vnet : (vnets.has("global") ? "global" : Array.from(vnets.keys())[0]);
    const vnet = vnets.get(vnetName)!;
    const subnetName = r.subnet || `snet-${kind}`;
    let subnet = vnet.subnets.find((s) => s.name === subnetName);
    if (!subnet) {
      const purposeMap: Record<ServiceKind, Subnet["purpose"]> = {
        compute: "app",
        data: "data",
        storage: "data",
        network: "shared",
        ai: "ai-foundry",
        security: "shared",
        integration: "app",
        monitoring: "shared",
      };
      subnet = { name: subnetName, cidr: "10.0.1.0/24", purpose: purposeMap[kind], services: [] };
      vnet.subnets.push(subnet);
    }
    const svc: NetworkService = {
      name: r.name,
      kind,
      private_endpoint: !r.public,
      ...(tfType ? { tfType } : {}),
    };
    subnet.services.push(svc);
  }

  return {
    topology_pattern: vnets.size > 1 ? "hub-spoke" : "single-vnet",
    vnets: Array.from(vnets.values()),
    connections: deriveConnections(vnets),
    dns_strategy: "Discovered from cloud scan — refine as needed.",
    connectivity_strategy: "Discovered from cloud scan — refine as needed.",
    security_controls: [],
    assumptions: ["Topology projected from a cloud scan; subnet CIDRs are placeholders until refined."],
  };
}

function deriveConnections(vnets: Map<string, VNet>): NetworkArchitecture["connections"] {
  const hub = Array.from(vnets.values()).find((v) => v.role === "hub");
  if (!hub) return [];
  const conns: NetworkArchitecture["connections"] = [];
  for (const v of vnets.values()) {
    if (v.name === hub.name) continue;
    conns.push({
      from_vnet: v.name,
      to_vnet: hub.name,
      kind: "peering",
      description: `Spoke ${v.name} peered to hub (inferred from scan).`,
    });
  }
  return conns;
}
