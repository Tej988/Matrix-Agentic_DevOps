// Shared types for the interactive arch editor.
// These mirror the Pydantic schemas in backend/matrix_mado/modules/pre_sales/schemas.py.
// Keep them aligned manually for now — the auto-save endpoint validates the
// payload server-side, so any drift will surface as a 422.

export type Cloud = "azure" | "aws" | "gcp";

export type ServiceKind =
  | "compute" | "data" | "storage" | "security"
  | "network" | "ai"  | "integration" | "monitoring";

export type SubnetPurpose =
  | "app" | "data" | "private-endpoint" | "firewall"
  | "gateway" | "ai-foundry" | "shared" | "management";

export type VNetRole =
  | "hub" | "spoke-data" | "spoke-app" | "spoke-ai" | "spoke-shared" | "single";

export type ConnectionKind =
  | "peering" | "expressroute" | "vpn" | "private-link" | "internet";

export type TopologyPattern =
  | "hub-spoke" | "single-vnet" | "multi-region-hub-spoke" | "vwan";

/** A filled-in resource parameter value (drives the generated Terraform). */
export type ConfigValue = string | number | boolean;

export type NetworkService = {
  name: string;
  kind: ServiceKind;
  private_endpoint: boolean;
  /** Terraform resource type this maps to (e.g. "azurerm_kubernetes_cluster").
   *  Defaults are resolved from the stencil/schema registry when absent. */
  tfType?: string;
  /** User-filled parameters keyed by schema field id → value. Optional so
   *  arch JSONs created before resource forms still validate. */
  config?: Record<string, ConfigValue>;
  /** Per-node appearance overrides (set via the Resource editor's
   *  Appearance section). Visual-only — does not affect IaC generation,
   *  catalog derivation, or validation. */
  appearance?: NodeAppearance;
};

/** Visual overrides for an individual service node. All fields are
 *  optional; when absent the per-kind defaults in
 *  components/arch-editor/nodes/ServiceNode.tsx apply.
 *
 *  - `tint`: one of the named accent colours (purple/info/pass/...)
 *    OR an arbitrary hex string. The renderer picks a background
 *    + foreground that contrast against the chosen accent.
 *  - `badge`: short text shown as a chip on the node (max ~10 chars).
 *    Used for ad-hoc team annotations ("HOT", "PCI", "DR-only"). */
export interface NodeAppearance {
  tint?: string;
  badge?: string;
}

export type Subnet = {
  name: string;
  cidr: string;
  purpose: SubnetPurpose;
  services: NetworkService[];
};

export type VNet = {
  name: string;
  region: string;
  cidr: string;
  role: VNetRole;
  subnets: Subnet[];
  /** Which cloud this network lives in. Defaults to "azure" for backward
   *  compat with arch JSONs created before multi-cloud support landed. */
  cloud?: Cloud;
  /** **Azure-only** — the Resource Group this VNet belongs to.
   *  Designer redesign D3: lets the canvas group Azure VNets by RG and
   *  the IaC generator emit ``azurerm_resource_group`` blocks. Optional
   *  + cloud-aware: AWS/GCP architectures leave this undefined. */
  resource_group?: string;
};

export type Connection = {
  from_vnet: string;
  to_vnet: string;
  kind: ConnectionKind;
  description: string;
  /** G2 #12 — when true, render arrow heads on BOTH ends. Used for
   *  peerings + private-links that are inherently bidirectional. */
  bidirectional?: boolean;
};

export type NetworkArchitecture = {
  topology_pattern: TopologyPattern;
  vnets: VNet[];
  connections: Connection[];
  dns_strategy: string;
  connectivity_strategy: string;
  security_controls: string[];
  assumptions: string[];
  /** Public-mode flag — when true, render services as free-floating
   *  nodes (no VNet/subnet container in the canvas) AND emit the
   *  Terraform as a flat resource list with NO virtual network. The
   *  VNet/subnet entries in `vnets` are still preserved as a schema
   *  scaffold (services must structurally live in a subnet) but
   *  every downstream consumer treats them as invisible. Used for
   *  POC briefs with networking=none + no compute services that
   *  actually need a subnet binding. */
  public_mode?: boolean;
  /** Terraform emission style.
   *
   *   • `"modular"` (default when unset) — the enterprise-shape
   *     layout: `main.tf` + `services.tf` + `outputs.tf` +
   *     `backend.tf` + `modules/network/`. This is what a DevOps
   *     engineer expects and what most house styles enforce.
   *   • `"flat"` — everything inlined into a single `main.tf`.
   *     Reasonable for a scratch POC and cheaper to read at a
   *     glance; opt in by setting this field explicitly.
   *
   *  `public_mode: true` always overrides to flat (no VNet to
   *  modularise). Independent of `topology_pattern` — the topology
   *  is a canvas-layout concern, not a code-layout concern. */
  terraform_layout?: "modular" | "flat";
};

export type ValidationIssue = {
  severity: "error" | "warning";
  code: string;
  message: string;
};

export type ValidationReport = {
  ok: boolean;
  issues: ValidationIssue[];
  summary: Record<string, number>;
};

// ── Streaming validation (AS C1) ───────────────────────────────────
//
// Mirrors the backend's ``ValidationFinding`` + ``ValidationTarget``
// in ``backend/matrix_mado/modules/agents/schemas.py``. Each finding
// streamed from ``POST /api/agents/network/validate/stream`` carries
// a structured ``target`` so the canvas can render the badge on the
// affected element (vnet container border, service node badge,
// connection edge underline).

export type ValidationSeverity = "error" | "warning" | "info";

export type ValidationTargetKind =
  | "vnet" | "subnet" | "service" | "connection" | "global";

export type ValidationTarget = {
  kind: ValidationTargetKind;
  vnet?: string | null;
  subnet?: string | null;
  service?: string | null;
  service_index?: number | null;
  connection_index?: number | null;
};

export type ValidationFinding = {
  severity: ValidationSeverity;
  code: string;
  message: string;
  target: ValidationTarget;
};

// Selection in the editor's right-side edit panel.
export type Selection =
  | { kind: "vnet"; vnetName: string }
  | { kind: "subnet"; vnetName: string; subnetName: string }
  | { kind: "service"; vnetName: string; subnetName: string; serviceIndex: number }
  | { kind: "connection"; index: number }
  | null;

export type SaveStatus =
  | { state: "idle" }
  | { state: "saving" }
  | { state: "saved"; ok: boolean; errorCount: number }
  | { state: "error"; message: string };
