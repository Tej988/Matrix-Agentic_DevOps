// Per-kind architecture templates. Each builder returns a NetworkArchitecture
// seeded with services that already exist in the stencil catalog, so icons
// resolve and the validator + Pattern Engine pick up real signals on day one.
//
// Today: rich Azure templates for all four kinds; AWS + GCP fall back to a
// simplified shape per kind so the project still gets a non-empty canvas.
// Extending = add a key to ARCH_KINDS + a builder function — no other code
// changes.
import type { Cloud, NetworkArchitecture, VNet, Subnet } from "../../components/arch-editor/types";

export type ArchitectureKind =
  | "blank"
  | "infrastructure" | "data" | "cicd" | "monitoring" | "security";

export interface ArchKindMeta {
  id: ArchitectureKind;
  label: string;
  description: string;
  defaultName: string;
}

export const ARCH_KINDS: ArchKindMeta[] = [
  { id: "blank",          label: "Blank canvas",     defaultName: "Blank",
    description: "Single VNet + one empty subnet. Pick this for POCs, demos, or any time you only want a couple of resources without enterprise scaffolding." },
  { id: "infrastructure", label: "Infrastructure",   defaultName: "Infrastructure",
    description: "Hub-spoke baseline — empty app spoke + shared services (Key Vault, Log Analytics, Firewall) in the hub. Add workloads to spoke-app." },
  { id: "data",           label: "Data & AI",        defaultName: "Data & AI",
    description: "Lakehouse pattern — object storage + warehouse + ETL + governance + ML/AI endpoints." },
  { id: "cicd",           label: "DevOps CI/CD",     defaultName: "DevOps CI/CD",
    description: "Build + artefact + deploy plane — container registry, runners, secrets vault, scan + sign." },
  { id: "monitoring",     label: "Monitoring",       defaultName: "Monitoring",
    description: "Observability stack — central logs + metrics + traces + alerts + dashboards + retention." },
  { id: "security",       label: "Security",         defaultName: "Security",
    description: "Defence-in-depth — edge firewall + WAF + bastion + identity + DDoS + audit + secret store." },
];

// ─── Small constructors ─────────────────────────────────────────────────────
const svc = (name: string, kind: Subnet["services"][number]["kind"], pe = false): Subnet["services"][number] =>
  ({ name, kind, private_endpoint: pe });

const subnet = (name: string, cidr: string, purpose: Subnet["purpose"], services: Subnet["services"] = []): Subnet =>
  ({ name, cidr, purpose, services });

const vnet = (
  name: string, region: string, cidr: string, role: VNet["role"], cloud: Cloud, subnets: Subnet[],
): VNet => ({ name, region, cidr, role, cloud, subnets });

// ─── Azure templates ────────────────────────────────────────────────────────
function azureRegion(): string { return "UK South"; }
function azureHub(extras: Subnet["services"] = []): VNet {
  return vnet("hub-vnet", azureRegion(), "10.0.0.0/16", "hub", "azure", [
    subnet("snet-firewall", "10.0.0.0/26", "firewall", [svc("Azure Firewall", "security")]),
    subnet("snet-gateway", "10.0.1.0/24", "gateway", [svc("Application Gateway", "network")]),
    subnet("snet-management", "10.0.2.0/26", "management", [svc("Azure Bastion", "security"), ...extras]),
    subnet("snet-shared", "10.0.3.0/24", "shared", [svc("Key Vault", "security", true), svc("Log Analytics", "monitoring")]),
  ]);
}

function azureData(): NetworkArchitecture {
  return {
    topology_pattern: "hub-spoke",
    vnets: [
      azureHub([svc("Defender for Cloud", "security")]),
      vnet("spoke-data", azureRegion(), "10.1.0.0/16", "spoke-data", "azure", [
        subnet("snet-data", "10.1.0.0/24", "data", [
          svc("ADLS Gen2", "storage", true),
          svc("Azure Synapse Analytics", "data", true),
          svc("Azure Databricks", "data", true),
        ]),
        subnet("snet-integration", "10.1.1.0/24", "app", [
          svc("Azure Data Factory", "integration", true),
          svc("Event Hubs", "integration", true),
        ]),
        subnet("snet-pe", "10.1.2.0/24", "private-endpoint", [
          svc("Microsoft Purview", "data"),
        ]),
      ]),
    ],
    connections: [
      { from_vnet: "spoke-data", to_vnet: "hub-vnet", kind: "peering", description: "data plane → shared services" },
    ],
    dns_strategy: "Private DNS zones for ADLS, Synapse, Databricks. Hub-resolved.",
    connectivity_strategy: "Hub-spoke with central firewall + private endpoints on every data service.",
    security_controls: ["Customer-managed keys via Key Vault", "Purview lineage", "Defender for Cloud", "Private endpoints everywhere"],
    assumptions: ["Single primary region; DR is a P1 extension.", "Compute lives in spoke-app — out of scope for this canvas."],
  };
}

function azureCicd(): NetworkArchitecture {
  return {
    topology_pattern: "hub-spoke",
    vnets: [
      azureHub(),
      vnet("spoke-cicd", azureRegion(), "10.2.0.0/16", "spoke-shared", "azure", [
        subnet("snet-runners", "10.2.0.0/24", "app", [
          svc("Azure Functions", "compute"),
          svc("Azure Container Apps", "compute"),
        ]),
        subnet("snet-artifacts", "10.2.1.0/24", "data", [
          svc("Storage Account", "storage", true),
          svc("Azure Container Registry", "storage", true),
        ]),
        subnet("snet-pe", "10.2.2.0/24", "private-endpoint", [
          svc("Key Vault", "security", true),
        ]),
      ]),
    ],
    connections: [
      { from_vnet: "spoke-cicd", to_vnet: "hub-vnet", kind: "peering", description: "runners reach shared services" },
    ],
    dns_strategy: "Private DNS for ACR + Storage. Hub-resolved.",
    connectivity_strategy: "Self-hosted runners in spoke-cicd; artefacts + registry private-endpointed; secrets in central Key Vault.",
    security_controls: ["Workload identity for runners", "Container image signing + scan", "Branch-policy gated deploys", "Audit trail to Log Analytics"],
    assumptions: ["GitHub / Azure DevOps source-of-truth.", "Tenant SSO already configured."],
  };
}

function azureMonitoring(): NetworkArchitecture {
  return {
    topology_pattern: "hub-spoke",
    vnets: [
      azureHub(),
      vnet("spoke-observability", azureRegion(), "10.3.0.0/16", "spoke-shared", "azure", [
        subnet("snet-monitoring", "10.3.0.0/24", "shared", [
          svc("Log Analytics", "monitoring"),
          svc("Application Insights", "monitoring"),
          svc("Azure Monitor", "monitoring"),
        ]),
        subnet("snet-archive", "10.3.1.0/24", "data", [
          svc("Storage Account", "storage", true),
        ]),
        subnet("snet-pe", "10.3.2.0/24", "private-endpoint", [
          svc("Defender for Cloud", "security"),
        ]),
      ]),
    ],
    connections: [
      { from_vnet: "spoke-observability", to_vnet: "hub-vnet", kind: "peering", description: "ingest from hub" },
    ],
    dns_strategy: "Private Link scope so workloads ship logs over the private backbone.",
    connectivity_strategy: "Centralised observability — every workload spoke peers to here for log + metric + trace ingest.",
    security_controls: ["AMPLS (private link)", "RBAC on workspace", "365-day retention", "Defender continuous export"],
    assumptions: ["Telemetry budget set; cap alerts in P1."],
  };
}

// Blank — single VNet + single empty subnet. The agent + the human
// build the rest. Used for POCs / demos / "I just want 2 services"
// requests so the user doesn't get handed a 12-service data platform.
function azureBlank(): NetworkArchitecture {
  return {
    topology_pattern: "single-vnet",
    vnets: [
      vnet("vnet-poc", azureRegion(), "10.0.0.0/16", "single", "azure", [
        subnet("snet-app", "10.0.0.0/24", "app", []),
      ]),
    ],
    connections: [],
    dns_strategy: "Azure-provided DNS — swap to private DNS zones when private-endpoint resources land.",
    connectivity_strategy: "Single VNet · public endpoints by default. Add a firewall + private endpoints when the architecture grows past a POC.",
    security_controls: [],
    assumptions: ["POC scope — no enterprise governance baked in."],
  };
}

// Infrastructure — minimal hub + empty app spoke. The hub keeps
// the standard shared services (Key Vault, Log Analytics) so the
// user has a sensible home for secrets + logs, but the app spoke
// is intentionally empty so the agent doesn't preload Synapse /
// ADF / Purview etc.
function azureInfrastructure(): NetworkArchitecture {
  return {
    topology_pattern: "hub-spoke",
    vnets: [
      azureHub(),
      vnet("spoke-app", azureRegion(), "10.1.0.0/16", "spoke-app", "azure", [
        subnet("snet-app", "10.1.0.0/24", "app", []),
        subnet("snet-pe", "10.1.1.0/24", "private-endpoint", []),
      ]),
    ],
    connections: [
      { from_vnet: "spoke-app", to_vnet: "hub-vnet", kind: "peering", description: "app plane → shared services" },
    ],
    dns_strategy: "Private DNS zones in the hub; spoke-resolved.",
    connectivity_strategy: "Hub-spoke with central firewall + Key Vault + Log Analytics in the hub. App spoke starts empty — services added per workload.",
    security_controls: ["Customer-managed keys via Key Vault", "Diagnostic logs to Log Analytics", "Firewall + Bastion in hub"],
    assumptions: ["Workloads land in spoke-app — none assumed yet."],
  };
}

function azureSecurity(): NetworkArchitecture {
  return {
    topology_pattern: "hub-spoke",
    vnets: [
      vnet("hub-security", azureRegion(), "10.0.0.0/16", "hub", "azure", [
        subnet("snet-firewall", "10.0.0.0/26", "firewall", [
          svc("Azure Firewall", "security"),
          svc("DDoS Protection", "security"),
        ]),
        subnet("snet-gateway", "10.0.1.0/24", "gateway", [
          svc("Application Gateway", "network"),
          svc("Azure Front Door", "network"),
        ]),
        subnet("snet-management", "10.0.2.0/26", "management", [
          svc("Azure Bastion", "security"),
        ]),
        subnet("snet-shared", "10.0.3.0/24", "shared", [
          svc("Key Vault", "security", true),
          svc("Defender for Cloud", "security"),
          svc("Log Analytics", "monitoring"),
        ]),
      ]),
    ],
    connections: [],
    dns_strategy: "Private resolver in the hub; spokes use forwarders.",
    connectivity_strategy: "All north-south traffic transits the firewall; east-west defaults to deny.",
    security_controls: ["Azure Firewall Premium with TLS inspection", "WAF v2 on App Gateway", "DDoS Protection Standard", "Defender continuous assessment", "Bastion-only management plane"],
    assumptions: ["Identity (Entra ID) externally provisioned.", "Customer brings their own root certificates for TLS inspection."],
  };
}

// ─── AWS / GCP minimal fallbacks ────────────────────────────────────────────
function awsFallback(name: string, kind: ArchitectureKind): NetworkArchitecture {
  const region = "us-east-1";
  return {
    topology_pattern: "hub-spoke",
    vnets: [
      vnet("hub-vpc", region, "10.0.0.0/16", "hub", "aws", [
        subnet("sn-public", "10.0.0.0/24", "gateway", [svc("ALB", "network")]),
        subnet("sn-private", "10.0.1.0/24", "shared", [svc("AWS KMS", "security"), svc("CloudWatch", "monitoring")]),
      ]),
      vnet(`spoke-${kind}`, region, "10.1.0.0/16", "spoke-app", "aws", [
        subnet("sn-app", "10.1.0.0/24", "app", []),
      ]),
    ],
    connections: [{ from_vnet: `spoke-${kind}`, to_vnet: "hub-vpc", kind: "peering", description: "" }],
    dns_strategy: "Route 53 private zones.",
    connectivity_strategy: "Hub-spoke via Transit Gateway; refine in the Studio.",
    security_controls: [],
    assumptions: [`AWS ${name} template stub — refine in the Studio.`],
  };
}
function gcpFallback(name: string, kind: ArchitectureKind): NetworkArchitecture {
  const region = "us-central1";
  return {
    topology_pattern: "hub-spoke",
    vnets: [
      vnet("host-vpc", region, "10.0.0.0/16", "hub", "gcp", [
        subnet("snet-shared", "10.0.0.0/24", "shared", [svc("Cloud KMS", "security"), svc("Cloud Monitoring", "monitoring")]),
      ]),
      vnet(`spoke-${kind}`, region, "10.1.0.0/16", "spoke-app", "gcp", [
        subnet("snet-app", "10.1.0.0/24", "app", []),
      ]),
    ],
    connections: [{ from_vnet: `spoke-${kind}`, to_vnet: "host-vpc", kind: "peering", description: "" }],
    dns_strategy: "Cloud DNS private zones.",
    connectivity_strategy: "Shared VPC; refine in the Studio.",
    security_controls: [],
    assumptions: [`GCP ${name} template stub — refine in the Studio.`],
  };
}

// ─── Public API ─────────────────────────────────────────────────────────────
export function buildArchitectureFromKind(cloud: Cloud, kind: ArchitectureKind): NetworkArchitecture {
  if (cloud === "azure") {
    switch (kind) {
      case "blank":          return azureBlank();
      case "data":           return azureData();
      case "cicd":           return azureCicd();
      case "monitoring":     return azureMonitoring();
      case "security":       return azureSecurity();
      case "infrastructure": return azureInfrastructure();
      // Unknown kind → empty canvas. Better than handing back a 12-
      // service data platform the user didn't ask for.
      default:               return azureBlank();
    }
  }
  if (cloud === "aws") return awsFallback(ARCH_KINDS.find((k) => k.id === kind)?.label ?? kind, kind);
  return gcpFallback(ARCH_KINDS.find((k) => k.id === kind)?.label ?? kind, kind);
}
