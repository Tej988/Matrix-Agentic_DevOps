// Convert NetworkArchitecture <-> react-flow node/edge arrays.
//
// We model the diagram with parent/child grouping:
//   region (group) -> vnet (group) -> subnet (group) -> service (leaf)
// Externals (internet, on-prem) are top-level leaf nodes.
//
// react-flow's `parentId` makes children's positions relative to the parent,
// so when the user drags a VNet, its subnets and services move with it for free.

import { MarkerType, type Edge, type Node } from "@xyflow/react";

import { computeLayout, serviceKey, subnetKey } from "./layout";
import type { ConnectionKind, NetworkArchitecture, ValidationFinding } from "./types";

export type FlowNodeData = Record<string, unknown>;

const ROLE_PALETTE: Record<string, { bg: string; border: string }> = {
  hub:          { bg: "rgba(147,51,234,0.10)", border: "#9333ea" },
  "spoke-data": { bg: "rgba(37,99,235,0.10)",  border: "#2563eb" },
  "spoke-app":  { bg: "rgba(22,163,74,0.10)",  border: "#16a34a" },
  "spoke-ai":   { bg: "rgba(219,39,119,0.10)", border: "#db2777" },
  "spoke-shared": { bg: "rgba(202,138,4,0.10)", border: "#ca8a04" },
  single:       { bg: "rgba(147,51,234,0.10)", border: "#9333ea" },
};

export function archToFlow(
  arch: NetworkArchitecture,
  nodeMeta: Record<string, unknown> = {},
  /** AS C1 close-out (A1): connection-targeted findings, used to
   *  apply red/amber edge styling when a validator finding points at
   *  a specific connection. Pass an empty array (or omit) to render
   *  edges unchanged from the catalog defaults. */
  findings: ValidationFinding[] = [],
): { nodes: Node[]; edges: Edge[] } {
  const plan = computeLayout(arch);
  const nodes: Node[] = [];

  // Pre-compute the worst-severity per connection index so the edge
  // loop below stays O(connections) not O(connections × findings).
  const sevByConnection = new Map<number, "error" | "warning" | "info">();
  for (const f of findings) {
    if (f.target.kind !== "connection") continue;
    if (typeof f.target.connection_index !== "number") continue;
    const prev = sevByConnection.get(f.target.connection_index);
    // error wins over warning wins over info.
    if (prev === "error") continue;
    if (prev === "warning" && f.severity !== "error") continue;
    sevByConnection.set(f.target.connection_index, f.severity);
  }

  // G4 #19 — Resource Group visual containers. Synthesised from the
  // per-VNet ``resource_group`` field (D3): for each unique (region,
  // RG name) pair, compute the bounding box of every VNet that shares
  // it + add padding. Rendered behind VNets via lower zIndex so the
  // existing Region → VNet → Subnet → Service hierarchy stays intact.
  const RG_PAD = 14;
  const RG_HEADER_H = 8; // visual breathing room above VNets
  type RgBucket = { region: string; vnets: string[]; rect: { x: number; y: number; w: number; h: number } | null };
  const rgBuckets = new Map<string, RgBucket>();
  for (const vnet of arch.vnets) {
    if (!vnet.resource_group) continue;
    if ((vnet.cloud ?? "azure") !== "azure") continue; // Azure-only for now
    const key = `${vnet.region}::${vnet.resource_group}`;
    let bucket = rgBuckets.get(key);
    if (!bucket) {
      bucket = { region: vnet.region, vnets: [], rect: null };
      rgBuckets.set(key, bucket);
    }
    bucket.vnets.push(vnet.name);
    const vRect = plan.vnets[vnet.name];
    if (!vRect) continue;
    if (!bucket.rect) {
      bucket.rect = { x: vRect.x, y: vRect.y, w: vRect.w, h: vRect.h };
    } else {
      const minX = Math.min(bucket.rect.x, vRect.x);
      const minY = Math.min(bucket.rect.y, vRect.y);
      const maxX = Math.max(bucket.rect.x + bucket.rect.w, vRect.x + vRect.w);
      const maxY = Math.max(bucket.rect.y + bucket.rect.h, vRect.y + vRect.h);
      bucket.rect = { x: minX, y: minY, w: maxX - minX, h: maxY - minY };
    }
  }
  for (const [key, bucket] of rgBuckets.entries()) {
    if (!bucket.rect) continue;
    const [, rgName] = key.split("::");
    nodes.push({
      id: `rg::${key}`,
      type: "rg",
      // Position absolute (not parented to Region) — we don't want to
      // re-parent every VNet under the RG node, which would break the
      // existing Region → VNet auto-layout math. Render-only overlay.
      position: { x: bucket.rect.x - RG_PAD, y: bucket.rect.y - RG_PAD - RG_HEADER_H },
      data: { name: rgName, region: bucket.region, vnetCount: bucket.vnets.length },
      style: {
        width: bucket.rect.w + RG_PAD * 2,
        height: bucket.rect.h + RG_PAD * 2 + RG_HEADER_H,
        zIndex: -1, // render behind VNets
      },
      draggable: false,
      selectable: true,
      // Critical — without this, ReactFlow renders the RG ON TOP of
      // the VNets and blocks their pointer events.
      zIndex: -1,
    });
  }

  // PUBLIC MODE — services are free-floating, no VNet/subnet/region
  // wrappers. We iterate through the schema-required vnet→subnet→
  // service tree but emit ONLY the service nodes at the top level.
  // The region still renders so the user knows which region the
  // services target.
  if (arch.public_mode) {
    // Region groups still render so the user can see where the
    // services will land. They're informational only, no children.
    for (const [regionName, rect] of Object.entries(plan.regionGroups)) {
      nodes.push({
        id: `region::${regionName}`,
        type: "region",
        position: { x: rect.x, y: rect.y },
        data: { label: `${regionName} · PUBLIC MODE` },
        style: { width: rect.w, height: rect.h, opacity: 0.5 },
        draggable: false,
        selectable: false,
      });
    }
    // Lay services out in a clean horizontal row underneath the
    // region label. Public-mode services have no parent so we pick
    // absolute coordinates here instead of trusting the layout
    // engine's vnet/subnet relative placement.
    const PUBLIC_ROW_Y = 120;        // below the region label
    const PUBLIC_NODE_W = 220;
    const PUBLIC_NODE_H = 96;
    const PUBLIC_GAP = 24;
    let colIndex = 0;
    for (const vnet of arch.vnets) {
      for (const subnet of vnet.subnets) {
        for (let k = 0; k < subnet.services.length; k++) {
          const svc = subnet.services[k];
          nodes.push({
            id: `svc::${vnet.name}::${subnet.name}::${k}`,
            type: "service",
            // No parentId — service floats free in public mode.
            position: {
              x: 40 + colIndex * (PUBLIC_NODE_W + PUBLIC_GAP),
              y: PUBLIC_ROW_Y,
            },
            data: {
              name: svc.name,
              kind: svc.kind,
              privateEndpoint: svc.private_endpoint,
              vnetName: vnet.name,
              subnetName: subnet.name,
              serviceIndex: k,
              meta: nodeMeta[`svc::${vnet.name}::${subnet.name}::${k}`],
              appearance: svc.appearance,
              publicMode: true,
            },
            style: { width: PUBLIC_NODE_W, height: PUBLIC_NODE_H },
          });
          colIndex++;
        }
      }
    }
    // Skip VNet / subnet emission entirely in public mode. Fall
    // through to the externals + edges block at the bottom so
    // internet/on-prem nodes still render if present.
    // (Code continues at "External nodes" below the for-loops.)
    return finalisePublicMode(nodes, arch, plan, findings, sevByConnection);
  }

  // Region groups (top-level)
  for (const [regionName, rect] of Object.entries(plan.regionGroups)) {
    nodes.push({
      id: `region::${regionName}`,
      type: "region",
      position: { x: rect.x, y: rect.y },
      data: { label: regionName },
      style: { width: rect.w, height: rect.h },
      draggable: false,
      selectable: false,
    });
  }

  // VNets — children of their region; positions relative to region origin
  for (const vnet of arch.vnets) {
    const vRect = plan.vnets[vnet.name];
    if (!vRect) continue;
    const region = plan.regionGroups[vnet.region];
    const palette = ROLE_PALETTE[vnet.role] ?? ROLE_PALETTE.single;
    nodes.push({
      id: `vnet::${vnet.name}`,
      type: "vnet",
      parentId: `region::${vnet.region}`,
      extent: "parent",
      position: { x: vRect.x - (region?.x ?? 0), y: vRect.y - (region?.y ?? 0) },
      data: {
        label: `${vnet.name} · ${vnet.cidr}`,
        name: vnet.name,
        role: vnet.role,
        cloud: vnet.cloud ?? "azure",
        bg: palette.bg,
        border: palette.border,
        // Designer D3 — Azure Resource Group binding surfaces in the
        // VNet header as a small chip. Pass undefined for non-Azure
        // VNets so the chip stays hidden.
        resourceGroup: (vnet.cloud ?? "azure") === "azure" ? vnet.resource_group : undefined,
      },
      style: { width: vRect.w, height: vRect.h },
    });

    for (const subnet of vnet.subnets) {
      const sRect = plan.subnets[subnetKey(vnet.name, subnet.name)];
      if (!sRect) continue;
      nodes.push({
        id: `subnet::${vnet.name}::${subnet.name}`,
        type: "subnet",
        parentId: `vnet::${vnet.name}`,
        extent: "parent",
        position: { x: sRect.x - vRect.x, y: sRect.y - vRect.y },
        data: {
          label: `${subnet.name} · ${subnet.cidr}`,
          name: subnet.name,
          purpose: subnet.purpose,
          // Coordinates the validation-context hooks use to attach
          // findings to this subnet (matches the backend's
          // ``ValidationTarget.subnet`` shape).
          vnetName: vnet.name,
          subnetName: subnet.name,
        },
        style: { width: sRect.w, height: sRect.h },
        draggable: false,
        selectable: true,
      });

      for (let k = 0; k < subnet.services.length; k++) {
        const svc = subnet.services[k];
        const svcRect = plan.services[serviceKey(vnet.name, subnet.name, k)];
        if (!svcRect) continue;
        nodes.push({
          id: `svc::${vnet.name}::${subnet.name}::${k}`,
          type: "service",
          parentId: `subnet::${vnet.name}::${subnet.name}`,
          extent: "parent",
          position: { x: svcRect.x - sRect.x, y: svcRect.y - sRect.y },
          data: {
            name: svc.name,
            kind: svc.kind,
            privateEndpoint: svc.private_endpoint,
            vnetName: vnet.name,
            subnetName: subnet.name,
            serviceIndex: k,
            meta: nodeMeta[`svc::${vnet.name}::${subnet.name}::${k}`],
            // Per-node appearance overrides — visual-only; the ServiceNode
            // renderer picks tint + badge up via this field.
            appearance: svc.appearance,
          },
          style: { width: svcRect.w, height: svcRect.h },
          draggable: false,
        });
      }
    }
  }

  // External nodes (internet, on-prem)
  for (const [extName, rect] of Object.entries(plan.externals)) {
    nodes.push({
      id: `ext::${extName}`,
      type: "external",
      position: { x: rect.x, y: rect.y },
      data: { name: extName },
      style: { width: rect.w, height: rect.h },
    });
  }

  // Edges — semantic, directional, animated connections between VNets / externals
  const edges: Edge[] = arch.connections.map((c, i) => {
    const baseColor = edgeColor(c.kind);
    const baseStyle = edgeStyleFor(c.kind);

    // AS C1 close-out: when a validation finding targets this exact
    // connection, override the colour + thicken the stroke so the
    // operator's eye lands on the broken edge. Animated when error
    // so it visually pulses.
    const sev = sevByConnection.get(i);
    const violationColor =
      sev === "error"   ? "#dc2626" :
      sev === "warning" ? "#f59e0b" :
                          null;

    // Edge label — keep it SHORT. Many-edge topologies (hub + 3
    // spokes + 3 DR spokes = 7+ edges) used to print "peering · hub
    // ↔ dev for private only connectivity" on each, which overlapped
    // at the smoothstep midpoint and rendered illegible. Now we
    // show only the connection kind (a few chars) and stash the
    // long description on the SVG `title` so hover surfaces it.
    const shortLabel = c.kind;
    return {
      id: `conn::${i}`,
      source: edgeEndpointId(c.from_vnet, plan),
      target: edgeEndpointId(c.to_vnet, plan),
      label: shortLabel,
      // The description is no longer on the label, but accessible via
      // the data field for a future hover panel.
      type: "smoothstep",
      pathOptions: { borderRadius: 14 },
      animated: c.kind === "vpn" || c.kind === "expressroute" || c.kind === "private-link" || sev === "error",
      markerEnd: { type: MarkerType.ArrowClosed, width: 16, height: 16, color: violationColor ?? baseColor },
      // G2 #12 — bidirectional edges render arrows on both ends.
      ...(c.bidirectional
        ? { markerStart: { type: MarkerType.ArrowClosed, width: 16, height: 16, color: violationColor ?? baseColor } }
        : {}),
      data: { kind: c.kind, description: c.description, index: i, severity: sev },
      labelStyle: {
        fontSize: 10,
        fontWeight: 600,
        // Slate-900 on light background — readable even when the
        // overall UI shell is dark-mode (the canvas pane stays light).
        fill: violationColor ?? "#0f172a",
      },
      labelBgStyle: {
        // Solid white background pill with a subtle slate border so
        // the label is unambiguously readable against the canvas
        // grid + against other overlapping nodes.
        fill: "#ffffff",
        fillOpacity: 1,
        stroke: violationColor ?? "#94a3b8",
        strokeWidth: violationColor ? 1.5 : 1,
      },
      labelBgPadding: [5, 3] as [number, number],
      labelBgBorderRadius: 4,
      style: violationColor
        ? { ...baseStyle, stroke: violationColor, strokeWidth: Math.max(2, Number(baseStyle.strokeWidth ?? 1.5) + 1) }
        : baseStyle,
    };
  });

  return { nodes, edges };
}

function edgeColor(kind: ConnectionKind): string {
  switch (kind) {
    case "expressroute":
    case "vpn": return "#7c3aed";
    case "internet": return "#0ea5e9";
    case "private-link": return "#16a34a";
    case "peering":
    default: return "#64748b";
  }
}

function edgeEndpointId(name: string, plan: ReturnType<typeof computeLayout>): string {
  if (plan.externals[name]) return `ext::${name}`;
  return `vnet::${name}`;
}

/** Public-mode finaliser — renders the externals + edges blocks (in
 *  case a public-mode arch still has internet/on-prem nodes hooked
 *  up) without re-emitting any VNet/subnet/RG nodes. Mirrors the
 *  block at the bottom of the main archToFlow but takes the
 *  already-populated `nodes` array. */
function finalisePublicMode(
  nodes: Node[],
  arch: NetworkArchitecture,
  plan: ReturnType<typeof computeLayout>,
  findings: ValidationFinding[],
  sevByConnection: Map<number, "error" | "warning" | "info">,
): { nodes: Node[]; edges: Edge[] } {
  void findings;
  for (const [extName, rect] of Object.entries(plan.externals)) {
    nodes.push({
      id: `ext::${extName}`,
      type: "external",
      position: { x: rect.x, y: rect.y },
      data: { name: extName },
      style: { width: rect.w, height: rect.h },
    });
  }
  const edges: Edge[] = arch.connections.map((c, i) => {
    const baseColor = edgeColor(c.kind);
    const baseStyle = edgeStyleFor(c.kind);
    const sev = sevByConnection.get(i);
    const violationColor =
      sev === "error" ? "#dc2626" :
      sev === "warning" ? "#f59e0b" :
      null;
    return {
      id: `conn::${i}`,
      source: edgeEndpointId(c.from_vnet, plan),
      target: edgeEndpointId(c.to_vnet, plan),
      label: c.description ? `${c.kind} · ${c.description}` : c.kind,
      type: "smoothstep",
      animated: c.kind === "vpn" || c.kind === "internet",
      markerEnd: { type: MarkerType.ArrowClosed, width: 16, height: 16, color: violationColor ?? baseColor },
      data: { kind: c.kind, description: c.description, index: i, severity: sev },
      labelStyle: { fontSize: 10, fontWeight: 600, fill: violationColor ?? "#0f172a" },
      labelBgStyle: { fill: "#ffffff", fillOpacity: 0.96, stroke: "#cbd5e1", strokeWidth: 1 },
      labelBgPadding: [6, 4] as [number, number],
      labelBgBorderRadius: 6,
      style: violationColor
        ? { ...baseStyle, stroke: violationColor, strokeWidth: Math.max(2, Number(baseStyle.strokeWidth ?? 1.5) + 1) }
        : baseStyle,
    };
  });
  return { nodes, edges };
}


function edgeStyleFor(kind: ConnectionKind): React.CSSProperties {
  // ExpressRoute / VPN dashed; peering solid; internet thicker.
  switch (kind) {
    case "expressroute":
    case "vpn":
      return { strokeDasharray: "6 4", stroke: "#7c3aed", strokeWidth: 1.5 };
    case "internet":
      return { stroke: "#0ea5e9", strokeWidth: 2 };
    case "private-link":
      return { stroke: "#16a34a", strokeWidth: 1.5 };
    case "peering":
    default:
      return { stroke: "#64748b", strokeWidth: 1.5 };
  }
}
