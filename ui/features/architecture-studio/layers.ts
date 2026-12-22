// Topology layer filter for the Studio canvas (A2). When a layer is
// active, services NOT in that layer get a `dimmed: true` flag in their
// React Flow node data so they fade. VNets / subnets stay full-opacity —
// removing them would re-flow the canvas and disorient the user.
//
// Layers come from existing ServiceKind + subnet purpose; no new model
// shape needed.
import type { NetworkService, Subnet, ServiceKind, SubnetPurpose } from "../../components/arch-editor/types";

export type Layer =
  | "all" | "network" | "security" | "compute" | "data" | "observability" | "gitops";

export const LAYERS: { id: Layer; label: string }[] = [
  { id: "all",           label: "All" },
  { id: "network",       label: "Network" },
  { id: "security",      label: "Security" },
  { id: "compute",       label: "Compute" },
  { id: "data",          label: "Data" },
  { id: "observability", label: "Observability" },
  { id: "gitops",        label: "GitOps" },
];

const KIND_TO_LAYERS: Record<ServiceKind, Layer[]> = {
  compute:     ["compute"],
  data:        ["data"],
  storage:     ["data"],
  ai:          ["compute"],
  security:    ["security"],
  network:     ["network"],
  integration: ["compute"],
  monitoring:  ["observability"],
};

/** True iff this service belongs to the active layer (or layer="all"). */
export function serviceInLayer(svc: NetworkService, layer: Layer): boolean {
  if (layer === "all") return true;
  if (KIND_TO_LAYERS[svc.kind]?.includes(layer)) return true;
  // GitOps doesn't map cleanly to a ServiceKind — match by name as a fallback.
  if (layer === "gitops" && /gitops|argo|flux|github actions|gitlab/i.test(svc.name)) return true;
  // Security ring also includes anything with a private endpoint (defence-in-depth).
  if (layer === "security" && svc.private_endpoint) return true;
  return false;
}

/** Subnets are highlighted by their purpose — useful when a subnet is empty
 *  but you still want to see e.g. the firewall subnet under the Security layer. */
const PURPOSE_TO_LAYERS: Record<SubnetPurpose, Layer[]> = {
  app:                ["compute"],
  data:               ["data"],
  "private-endpoint": ["network", "security"],
  firewall:           ["security", "network"],
  gateway:            ["network"],
  "ai-foundry":       ["compute"],
  shared:             ["security"],
  management:         ["security"],
};
export function subnetInLayer(subnet: Subnet, layer: Layer): boolean {
  if (layer === "all") return true;
  if (PURPOSE_TO_LAYERS[subnet.purpose]?.includes(layer)) return true;
  // A subnet is also "in" a layer if any of its services are.
  return subnet.services.some((s) => serviceInLayer(s, layer));
}
