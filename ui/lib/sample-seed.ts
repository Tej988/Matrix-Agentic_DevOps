// Idempotent first-run sample-data seeder. Runs once after authentication
// when a fresh-login workspace would otherwise be empty. Two demo projects
// with real(istic) architectures, a few catalog-derivable services, cloud-
// connect mocks (so Cloud Assessment lights up with findings + inventory
// immediately), and a few demo notifications.
//
// Plays nicely with manual user data: if the projects store already has
// projects, the seeder still flips its sentinel so it never overwrites
// real work. Re-seed escape hatch lives on window.matrix.seedReset() —
// see the bottom of the file.
//
// Storage contract:
//   localStorage["matrix.seeded"] = "v1"   sentinel; bail on re-entry.
//
// Per the Beast Mode Tier A plan — Commit 1 (non-negotiable).
import {
  listProjects, createProject, addArchitecture,
  setActiveProjectId, updatePlan, setPlanLocked,
} from "./projects";
import type { NetworkArchitecture } from "../components/arch-editor/types";
import type {
  ConnectionInfo, ScanStatusInfo, DiscoveredResource,
} from "../features/cloud-assessment/cloud-assessment-types";
import { pushNotification } from "../features/notifications/notifications-store";

const SEEDED_KEY = "matrix.seeded";
const SEEDED_VAL = "v1";

// ── localStorage keys owned by the cloud-connect offline mock (see
//    ui/lib/api/cloud-connect.ts). They're now per-project so each
//    workspace owns its own scans + inventory; the seed splits Azure
//    fixtures into payments-platform and AWS into data-lakehouse. ─────
const ccConnKey = (projectId: string) => `mado.cloudConnect.${projectId}.connections.v1`;
const ccScanKey = (projectId: string) => `mado.cloudConnect.${projectId}.scans.v1`;
const ccInvKey  = (projectId: string) => `mado.cloudConnect.${projectId}.inventory.v1`;

// ── Architecture fixtures ────────────────────────────────────────────
function paymentsPlatformArch(): NetworkArchitecture {
  return {
    topology_pattern: "hub-spoke",
    dns_strategy: "Private DNS zones + forwarder to corp resolver",
    connectivity_strategy: "ExpressRoute → hub firewall → spokes",
    security_controls: [
      "Private endpoints on all data services",
      "Defender for Cloud at Standard tier",
      "Customer-managed keys via Key Vault",
      "Diagnostic settings → Log Analytics",
    ],
    assumptions: [
      "PCI-DSS scope is limited to the AKS + data spoke",
      "Hub VNet hosts shared egress + ExpressRoute gateway",
      "DR region is West Europe; AKS multi-region active-passive",
    ],
    vnets: [
      {
        name: "hub-vnet", region: "eastus", cidr: "10.0.0.0/16", role: "hub", cloud: "azure",
        subnets: [
          {
            name: "AzureFirewallSubnet", cidr: "10.0.1.0/26", purpose: "firewall",
            services: [
              { name: "afw-hub", kind: "security", private_endpoint: false, tfType: "azurerm_firewall" },
            ],
          },
          {
            name: "snet-gateway", cidr: "10.0.2.0/27", purpose: "gateway",
            services: [
              { name: "expressroute-gw", kind: "network", private_endpoint: false, tfType: "azurerm_virtual_network_gateway" },
            ],
          },
        ],
      },
      {
        name: "spoke-app-vnet", region: "eastus", cidr: "10.10.0.0/16", role: "spoke-app", cloud: "azure",
        subnets: [
          {
            name: "snet-app", cidr: "10.10.1.0/24", purpose: "app",
            services: [
              { name: "aks-payments-prod", kind: "compute", private_endpoint: false, tfType: "azurerm_kubernetes_cluster" },
              { name: "appgw-payments",   kind: "network", private_endpoint: false, tfType: "azurerm_application_gateway" },
            ],
          },
          {
            name: "snet-pe", cidr: "10.10.2.0/24", purpose: "private-endpoint",
            services: [
              { name: "acrpaymentsprod", kind: "compute", private_endpoint: true, tfType: "azurerm_container_registry" },
            ],
          },
        ],
      },
      {
        name: "spoke-data-vnet", region: "eastus", cidr: "10.20.0.0/16", role: "spoke-data", cloud: "azure",
        subnets: [
          {
            name: "snet-data", cidr: "10.20.1.0/24", purpose: "data",
            services: [
              { name: "sql-payments-prod",    kind: "data",     private_endpoint: true,  tfType: "azurerm_mssql_server" },
              { name: "cosmos-payments-events", kind: "data",   private_endpoint: true,  tfType: "azurerm_cosmosdb_account" },
              { name: "redis-payments",       kind: "data",     private_endpoint: true,  tfType: "azurerm_redis_cache" },
              { name: "kv-payments-prod",     kind: "security", private_endpoint: true,  tfType: "azurerm_key_vault" },
              { name: "stpaymentsdata",       kind: "storage",  private_endpoint: true,  tfType: "azurerm_storage_account" },
            ],
          },
        ],
      },
    ],
    connections: [
      { from_vnet: "spoke-app-vnet",  to_vnet: "hub-vnet", kind: "peering", description: "App → hub egress" },
      { from_vnet: "spoke-data-vnet", to_vnet: "hub-vnet", kind: "peering", description: "Data → hub egress" },
    ],
  };
}

function dataLakehouseArch(): NetworkArchitecture {
  return {
    topology_pattern: "single-vnet",
    dns_strategy: "Route 53 private hosted zones",
    connectivity_strategy: "S3 gateway endpoint + interior subnets",
    security_controls: [
      "Glue + Lambda execution roles scoped per dataset",
      "S3 default encryption (SSE-KMS) + bucket policies",
      "AWS Config rules + GuardDuty enabled",
    ],
    assumptions: [
      "Daily batch ingestion via EventBridge schedule",
      "QuickSight reads through Athena over Iceberg tables",
      "Data lake is the SOC 2 scope boundary for analytics",
    ],
    vnets: [
      {
        name: "vpc-lakehouse", region: "us-east-1", cidr: "10.30.0.0/16", role: "single", cloud: "aws",
        subnets: [
          {
            name: "subnet-app", cidr: "10.30.1.0/24", purpose: "app",
            services: [
              { name: "fn-ingest-transform",  kind: "compute",     private_endpoint: false, tfType: "aws_lambda_function" },
              { name: "glue-bronze-jobs",     kind: "data",        private_endpoint: false, tfType: "aws_glue_job" },
              { name: "eventbridge-schedule", kind: "integration", private_endpoint: false, tfType: "aws_cloudwatch_event_rule" },
            ],
          },
          {
            name: "subnet-data", cidr: "10.30.2.0/24", purpose: "data",
            services: [
              { name: "lakehouse-bronze", kind: "storage", private_endpoint: false, tfType: "aws_s3_bucket" },
              { name: "lakehouse-silver", kind: "storage", private_endpoint: false, tfType: "aws_s3_bucket" },
              { name: "lakehouse-gold",   kind: "storage", private_endpoint: false, tfType: "aws_s3_bucket" },
              { name: "athena-workgroup", kind: "data",    private_endpoint: false, tfType: "aws_athena_workgroup" },
              { name: "quicksight",       kind: "ai",      private_endpoint: false, tfType: "aws_quicksight_data_source" },
            ],
          },
        ],
      },
    ],
    connections: [],
  };
}

// ── Cloud-connect mocks ──────────────────────────────────────────────
// These mirror the offline mock-fixture shape from lib/api/cloud-connect.ts
// so when the user opens Cloud Assessment, the views light up against
// real(istic) data without needing the backend up.

function makeAzureConnection(): ConnectionInfo {
  return {
    id: "cc_azure_demo_payments",
    label: "Azure · payments-prod",
    cloud: "azure",
    auth_kind: "azure_sp",
    status: "connected",
    scope_summary: "Subscription · payments-prod (sub: 0000…)",
    last_tested_at: new Date(Date.now() - 1000 * 60 * 18).toISOString(), // 18m ago
    last_scanned_at: new Date(Date.now() - 1000 * 60 * 9).toISOString(), //  9m ago
    detail: "Read-only Service Principal — sample data.",
  };
}

function makeAwsConnection(): ConnectionInfo {
  return {
    id: "cc_aws_demo_lakehouse",
    label: "AWS · lakehouse-prod",
    cloud: "aws",
    auth_kind: "aws_assume_role",
    status: "connected",
    scope_summary: "Account · 123456789012",
    last_tested_at: new Date(Date.now() - 1000 * 60 * 32).toISOString(),
    last_scanned_at: null,
    detail: "Read-only assume-role — sample data.",
  };
}

function azureInventory(): DiscoveredResource[] {
  // Mirrors lib/api/cloud-connect.ts:synthesizeAzure() — a trimmed slice
  // tuned to produce a few high-severity findings the user can see.
  const sub = "00000000-0000-0000-0000-000000000000";
  const make = (
    kind: string, name: string, rg: string, region: string,
    opts: Partial<Omit<DiscoveredResource, "id" | "cloud" | "kind" | "name" | "region">> = {},
  ): DiscoveredResource => ({
    id: `azure:${kind}:/subscriptions/${sub}/resourceGroups/${rg}/providers/${kind}/${name}`,
    cloud: "azure", kind, name, region,
    vnet: opts.vnet ?? null,
    subnet: opts.subnet ?? null,
    public: opts.public ?? false,
    encrypted: opts.encrypted ?? null,
    last_modified: null,
    tags: opts.tags ?? [],
    raw_fields: [{ key: "subscription_id", value: sub }, { key: "resource_group", value: rg }],
  });
  return [
    make("Microsoft.Network/virtualNetworks", "hub-vnet", "rg-payments-network", "eastus", { tags: [{ key: "env", value: "prod" }] }),
    make("Microsoft.Network/azureFirewalls",  "afw-hub",  "rg-payments-network", "eastus", { vnet: "hub-vnet", subnet: "AzureFirewallSubnet", public: true }),
    make("Microsoft.Network/virtualNetworks", "spoke-app-vnet", "rg-payments-app", "eastus"),
    make("Microsoft.ContainerService/managedClusters", "aks-payments-prod", "rg-payments-app", "eastus", { vnet: "spoke-app-vnet", subnet: "snet-app", encrypted: true, tags: [{ key: "env", value: "prod" }, { key: "workload", value: "payments-api" }] }),
    make("Microsoft.ContainerRegistry/registries", "acrpaymentsprod", "rg-payments-app", "eastus", { encrypted: true }),
    make("Microsoft.KeyVault/vaults", "kv-payments-prod", "rg-payments-app", "eastus", { encrypted: true, tags: [{ key: "compliance", value: "pci" }] }),
    make("Microsoft.Sql/servers", "sql-payments-prod", "rg-payments-data", "eastus", { encrypted: true }),
    make("Microsoft.DocumentDB/databaseAccounts", "cosmos-payments-events", "rg-payments-data", "eastus", { encrypted: true }),
    make("Microsoft.Cache/Redis", "redis-payments", "rg-payments-data", "eastus", { encrypted: true }),
    make("Microsoft.Storage/storageAccounts", "stpaymentsdata", "rg-payments-data", "eastus", { encrypted: true }),
    // The two intentional findings — public storage + archived AKS:
    make("Microsoft.Storage/storageAccounts", "stpaymentslogs", "rg-payments-data", "eastus", { public: true, encrypted: false }),
    make("Microsoft.ContainerService/managedClusters", "aks-dev-archived", "rg-payments-dev", "eastus", { encrypted: true, tags: [{ key: "env", value: "dev" }, { key: "status", value: "archived" }] }),
    make("Microsoft.OperationalInsights/workspaces", "log-payments-prod", "rg-payments-shared", "eastus", { encrypted: true }),
    make("Microsoft.Network/virtualNetworks", "hub-vnet-eu", "rg-payments-network", "westeurope"),
    make("Microsoft.ContainerService/managedClusters", "aks-payments-dr", "rg-payments-app-dr", "westeurope", { encrypted: true }),
  ];
}

function awsInventory(): DiscoveredResource[] {
  // Slimmer slice — the data-lakehouse project is in "Design" stage so
  // a smaller inventory + no findings yet matches the narrative.
  const acct = "123456789012";
  const arn = (kind: string, name: string, region: string): string => {
    switch (kind) {
      case "aws_vpc":         return `arn:aws:ec2:${region}:${acct}:vpc/${name}`;
      case "aws_s3_bucket":   return `arn:aws:s3:::${name}`;
      case "aws_lambda_function": return `arn:aws:lambda:${region}:${acct}:function:${name}`;
      case "aws_glue_job":    return `arn:aws:glue:${region}:${acct}:job/${name}`;
      case "aws_athena_workgroup": return `arn:aws:athena:${region}:${acct}:workgroup/${name}`;
      default:                return `arn:aws:unknown:${region}:${acct}:${kind}/${name}`;
    }
  };
  const make = (
    kind: string, name: string, region: string,
    opts: Partial<Omit<DiscoveredResource, "id" | "cloud" | "kind" | "name" | "region">> = {},
  ): DiscoveredResource => ({
    id: `aws:${kind}:${arn(kind, name, region)}`,
    cloud: "aws", kind, name, region,
    vnet: opts.vnet ?? null, subnet: opts.subnet ?? null,
    public: opts.public ?? false, encrypted: opts.encrypted ?? null,
    last_modified: null, tags: opts.tags ?? [],
    raw_fields: [{ key: "account_id", value: acct }],
  });
  return [
    make("aws_vpc", "vpc-lakehouse-prod", "us-east-1", { tags: [{ key: "env", value: "prod" }] }),
    make("aws_lambda_function", "fn-ingest-transform", "us-east-1", { vnet: "vpc-lakehouse-prod" }),
    make("aws_glue_job", "bronze-ingest", "us-east-1"),
    make("aws_glue_job", "silver-conform", "us-east-1"),
    make("aws_glue_job", "gold-publish", "us-east-1"),
    make("aws_athena_workgroup", "lakehouse-prod", "us-east-1"),
    make("aws_s3_bucket", "lakehouse-bronze", "us-east-1", { encrypted: true }),
    make("aws_s3_bucket", "lakehouse-silver", "us-east-1", { encrypted: true }),
    make("aws_s3_bucket", "lakehouse-gold",   "us-east-1", { encrypted: true }),
  ];
}

function makeAzureScan(connectionId: string, inventoryCount: number): ScanStatusInfo {
  return {
    id: "scan_demo_payments_eastus",
    status: "done",
    connection_ids: [connectionId],
    started_at:  new Date(Date.now() - 1000 * 60 * 11).toISOString(),
    finished_at: new Date(Date.now() - 1000 * 60 *  9).toISOString(),
    resource_count: inventoryCount,
    finding_count: 6, // matches the demo finding count (synthesized live)
    detail: "Sample scan — read-only inventory + findings derived from mock fixtures.",
  };
}

function makeAwsScan(connectionId: string, inventoryCount: number): ScanStatusInfo {
  return {
    id: "scan_demo_lakehouse_use1",
    status: "running",
    connection_ids: [connectionId],
    started_at: new Date(Date.now() - 1000 * 60 * 2).toISOString(),
    finished_at: null,
    resource_count: inventoryCount,
    finding_count: 0,
    detail: "Sample scan still discovering — design-stage workspace.",
  };
}

/** Per-project cloud-connect seed. Each project workspace gets its
 *  own connection + scan + inventory caches so the Cloud Assessment
 *  views never show another project's data (founder restriction).
 *
 *  payments-platform (Azure) → Azure connection + completed scan with
 *    the demo inventory that produces 6 findings.
 *  data-lakehouse (AWS) → AWS connection + an in-progress scan with a
 *    slim inventory and no findings yet (matches the design-stage
 *    narrative). */
function writeCloudConnectMocks(paymentsProjectId: string, lakehouseProjectId: string): void {
  // payments-platform · Azure
  {
    const conn = makeAzureConnection();
    const inv = azureInventory();
    const scan = makeAzureScan(conn.id, inv.length);
    const invMap: Record<string, DiscoveredResource[]> = { [scan.id]: inv };
    try { localStorage.setItem(ccConnKey(paymentsProjectId), JSON.stringify([conn])); } catch { /* quota */ }
    try { localStorage.setItem(ccScanKey(paymentsProjectId), JSON.stringify([scan])); } catch { /* quota */ }
    try { localStorage.setItem(ccInvKey(paymentsProjectId),  JSON.stringify(invMap)); } catch { /* quota */ }
  }
  // data-lakehouse · AWS
  {
    const conn = makeAwsConnection();
    const inv = awsInventory();
    const scan = makeAwsScan(conn.id, inv.length);
    const invMap: Record<string, DiscoveredResource[]> = { [scan.id]: inv };
    try { localStorage.setItem(ccConnKey(lakehouseProjectId), JSON.stringify([conn])); } catch { /* quota */ }
    try { localStorage.setItem(ccScanKey(lakehouseProjectId), JSON.stringify([scan])); } catch { /* quota */ }
    try { localStorage.setItem(ccInvKey(lakehouseProjectId),  JSON.stringify(invMap)); } catch { /* quota */ }
  }
}

// ── Sample notifications ─────────────────────────────────────────────
function seedNotifications(): void {
  pushNotification({
    channel: "ai",
    title: "Architecture generated · payments-platform",
    body: "Hub-spoke topology with private endpoints on all data services. PCI-DSS controls applied.",
    link: "/",
  });
  pushNotification({
    channel: "validation",
    title: "Findings ready · payments-platform",
    body: "6 findings — 2 high severity. Public storage account + archived AKS still running.",
    link: "/",
  });
  pushNotification({
    channel: "system",
    title: "Welcome to MATRIX",
    body: "Sample projects seeded. Take the 60-second tour from the help icon any time.",
  });
}

// ── Project seeding ──────────────────────────────────────────────────
function seedPaymentsProject(): string {
  const p = createProject("payments-platform", "azure", {
    iacFormat: "terraform",
    owner: "platform-team",
    dataClass: "restricted",
    compliance: "PCI-DSS",
    region: "eastus",
  });
  // Lock a believable plan so the workspace shows "ProductionReady" feel.
  updatePlan(p.id, {
    objective: "PCI-DSS scoped payments platform on AKS, multi-region active-passive.",
    requirements: {
      workloads: "Stateless API + event processors on AKS; SQL + Cosmos for state.",
      compliance: "PCI-DSS, SOC 2 Type II",
      regions: "Primary: eastus · DR: westeurope",
      scale: "Peak 8k RPS · sustained 1.2k RPS",
      constraints: "No public ingress except App Gateway; CMK on every data tier.",
    },
    content: [
      "## Phase 1 — Networking",
      "Hub-spoke with Azure Firewall in the hub; ExpressRoute for corp egress.",
      "",
      "## Phase 2 — Compute",
      "AKS prod cluster with private endpoint to ACR; App Gateway WAF in front.",
      "",
      "## Phase 3 — Data tier",
      "Azure SQL + Cosmos DB + Redis, all behind private endpoints with CMK.",
      "",
      "## Phase 4 — Observability + governance",
      "Defender for Cloud Standard; diagnostic settings → Log Analytics; policies enforced via Azure Policy.",
    ].join("\n"),
  });
  setPlanLocked(p.id, true);

  // The default "Development" environment already exists. Drop the
  // diagram into it; iacFormat propagates from the project default.
  addArchitecture(p.id, p.environments[0].id, "Networking + AKS", {
    kind: "infrastructure", arch: paymentsPlatformArch(), iacFormat: "terraform",
  });
  return p.id;
}

function seedLakehouseProject(): string {
  const p = createProject("data-lakehouse", "aws", {
    iacFormat: "terraform",
    owner: "data-platform-team",
    dataClass: "internal",
    compliance: "SOC 2",
    region: "us-east-1",
  });
  updatePlan(p.id, {
    objective: "Three-tier data lakehouse on AWS for analytics + ML enablement.",
    requirements: {
      workloads: "Daily batch ingest from on-prem; Glue → Athena → QuickSight.",
      compliance: "SOC 2 Type II",
      regions: "us-east-1",
      scale: "~50 GB/day ingest, growing 15%/quarter",
      constraints: "All data encrypted at rest; access via IAM + Lake Formation.",
    },
    content: [
      "## Design",
      "Bronze/Silver/Gold S3 layout, Iceberg tables, Glue catalog as the schema source of truth.",
      "",
      "## Open questions",
      "- Should QuickSight reads go through Athena workgroups or direct S3?",
      "- DR posture: cross-region replication on Gold only?",
    ].join("\n"),
  });
  // Plan unlocked → "Design" stage.

  addArchitecture(p.id, p.environments[0].id, "Lakehouse — design", {
    kind: "data", arch: dataLakehouseArch(), iacFormat: "terraform",
  });
  return p.id;
}

// ── Public API ───────────────────────────────────────────────────────
/**
 * Run the seed once. Idempotent:
 *   - bails if matrix.seeded === "v1" (already ran)
 *   - bails if any user project already exists (don't pollute real work)
 *
 * Safe to call on every authenticated mount.
 */
export function seedIfEmpty(): boolean {
  try {
    if (localStorage.getItem(SEEDED_KEY) === SEEDED_VAL) return false;
    if (listProjects().length > 0) {
      // User already has real work — never seed over it, but flip the
      // sentinel so we don't keep re-checking on every render.
      localStorage.setItem(SEEDED_KEY, SEEDED_VAL);
      return false;
    }
    // Two projects + cloud-connect mocks (split per project) +
    // notifications.
    const paymentsId = seedPaymentsProject();
    const lakehouseId = seedLakehouseProject();
    writeCloudConnectMocks(paymentsId, lakehouseId);
    seedNotifications();
    // Land the user on the payments project so the auto-launched tour
    // can route into /p/:id/architecture etc. without an extra click.
    setActiveProjectId(paymentsId);
    localStorage.setItem(SEEDED_KEY, SEEDED_VAL);
    return true;
  } catch (err) {
    // Seeding is a UX nice-to-have — don't ever crash the app from it.
    console.error("Sample seed failed:", err);
    return false;
  }
}

/** Re-seed escape hatch — clears the sentinel + every store the seeder
 *  populated, then runs seedIfEmpty() fresh. Exposed on window.matrix
 *  for demos; not a UI affordance. */
export function seedReset(): void {
  try {
    localStorage.removeItem(SEEDED_KEY);
    localStorage.removeItem("mado.projects.v1");
    localStorage.removeItem("mado.activeProject.v1");
    localStorage.removeItem("mado.activeArch.v1");
    localStorage.removeItem("mado.notifications.v1");
    // Sweep per-project cloud-connect caches AND the legacy v1 keys
    // (left by older sessions before the per-project migration).
    for (const k of Object.keys(localStorage)) {
      if (k.startsWith("mado.cloudConnect.")) localStorage.removeItem(k);
    }
    // Also clear the tour-seen sentinel so the auto-tour fires again.
    localStorage.removeItem("matrix-mado-tour-seen");
  } catch { /* non-fatal */ }
  seedIfEmpty();
  // Force a hard reload so every listener-pattern store re-reads from
  // the now-repopulated localStorage.
  if (typeof window !== "undefined") window.location.assign("/");
}

// Expose seedReset() on window.matrix for offline demo control.
if (typeof window !== "undefined") {
  (window as unknown as { matrix?: Record<string, unknown> }).matrix = {
    ...((window as unknown as { matrix?: Record<string, unknown> }).matrix ?? {}),
    seedReset,
  };
}
