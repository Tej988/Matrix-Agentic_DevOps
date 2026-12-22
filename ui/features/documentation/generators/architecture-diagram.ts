// Architecture diagram generator — emits a Mermaid `graph TD` block
// inside a fenced markdown document. The Mermaid block renders natively
// on GitHub / GitLab / VS Code, so even when the in-app renderer falls
// back to plain `<pre>`, the same markdown is fully visual once shared.
//
// Layout strategy:
//   • One subgraph per VNet/VPC (CIDR shown in the label).
//   • Nested subgraph per subnet inside its VNet.
//   • One node per service inside its subnet.
//   • Edges from `arch.connections` carry the connection kind as the
//     link label.
//   • Service nodes get a classDef per kind so kinds are colour-coded
//     consistently with the canvas in Architecture Studio.
//
// Node + subgraph ids are stable, sanitised forms of the source names.
// Mermaid is strict about id charset (alphanumeric + underscore), so
// we hash collisions by appending an index when two services share a
// sanitised id.

import type { Cloud, NetworkArchitecture } from "../../../components/arch-editor/types";
import { CLOUD_TERMS, listRegions } from "./cloud-terms";

/** Sanitise a free-form name into a Mermaid-safe identifier. */
function safeId(raw: string): string {
  const cleaned = (raw || "node").replace(/[^A-Za-z0-9_]/g, "_");
  return /^[A-Za-z]/.test(cleaned) ? cleaned : `n_${cleaned}`;
}

/** Escape the text shown inside a Mermaid node label. */
function escLabel(s: string): string {
  return (s || "").replace(/"/g, "'").replace(/\n/g, " ");
}

export function generateArchitectureDiagram(
  arch: NetworkArchitecture,
  cloud: Cloud,
  projectName: string,
  archName: string,
): string {
  const terms = CLOUD_TERMS[cloud];
  const regions = listRegions(arch.vnets);
  const out: string[] = [];

  out.push(`# Architecture Diagram — ${projectName} / ${archName}`);
  out.push("");
  out.push(`**Cloud:** ${terms.displayName}  `);
  out.push(`**Topology:** ${arch.topology_pattern}  `);
  out.push(`**Regions:** ${regions.length ? regions.join(", ") : "(none)"}  `);
  out.push(`**${terms.network}s:** ${arch.vnets.length}  `);
  out.push("");
  out.push("```mermaid");
  out.push("graph TD");

  // Track service-node ids to keep them unique even if two services
  // share the same sanitised slug across subnets.
  const usedIds = new Set<string>();
  const allocId = (base: string): string => {
    let id = base;
    let i = 1;
    while (usedIds.has(id)) id = `${base}_${i++}`;
    usedIds.add(id);
    return id;
  };

  // Map original VNet name → stable id (used to resolve connection
  // endpoints below).
  const vnetIdByName = new Map<string, string>();

  for (const vnet of arch.vnets) {
    const vnetId = allocId(safeId(`vnet_${vnet.name}`));
    vnetIdByName.set(vnet.name, vnetId);
    const vnetCloud = vnet.cloud ?? cloud;
    const vnetTerms = CLOUD_TERMS[vnetCloud];
    out.push(`  subgraph ${vnetId}["${escLabel(vnetTerms.network)}: ${escLabel(vnet.name)} (${escLabel(vnet.cidr)}) · ${escLabel(vnet.region)}"]`);

    for (const subnet of vnet.subnets) {
      const subnetId = allocId(safeId(`sn_${vnet.name}_${subnet.name}`));
      out.push(`    subgraph ${subnetId}["Subnet: ${escLabel(subnet.name)} (${escLabel(subnet.cidr)}) · ${escLabel(subnet.purpose)}"]`);

      if (subnet.services.length === 0) {
        // Mermaid requires at least one node in a subgraph for some
        // renderers — emit a hidden placeholder so empty subnets
        // render as visible-but-empty boxes.
        const phId = allocId(safeId(`empty_${vnet.name}_${subnet.name}`));
        out.push(`      ${phId}["(empty)"]`);
        out.push(`      class ${phId} kindEmpty`);
      } else {
        for (const svc of subnet.services) {
          const svcId = allocId(safeId(`svc_${vnet.name}_${subnet.name}_${svc.name}`));
          const pe = svc.private_endpoint ? " · PE" : "";
          out.push(`      ${svcId}["${escLabel(svc.name)}<br/><i>${escLabel(svc.kind)}${pe}</i>"]`);
          out.push(`      class ${svcId} kind_${svc.kind}`);
        }
      }
      out.push(`    end`);
    }
    out.push(`  end`);
  }

  // Connections live at the VNet level. Edges are emitted between
  // the subgraph ids; bidirectional connections use `<-->` so the
  // arrow heads appear on both ends.
  for (const conn of arch.connections) {
    const fromId = vnetIdByName.get(conn.from_vnet);
    const toId = vnetIdByName.get(conn.to_vnet);
    if (!fromId || !toId) continue;
    const arrow = conn.bidirectional ? "<-->" : "-->";
    const label = conn.kind + (conn.description ? `: ${conn.description}` : "");
    out.push(`  ${fromId} ${arrow}|${escLabel(label)}| ${toId}`);
  }

  // classDef block — colour-code by kind. Hex stays in sync with the
  // canvas legend; if the Studio repalette changes these, swap here.
  out.push(`  classDef kind_compute     fill:#e0e7ff,stroke:#4f46e5,color:#1e1b4b;`);
  out.push(`  classDef kind_data        fill:#fef3c7,stroke:#b45309,color:#451a03;`);
  out.push(`  classDef kind_storage     fill:#dbeafe,stroke:#1d4ed8,color:#172554;`);
  out.push(`  classDef kind_security    fill:#fee2e2,stroke:#b91c1c,color:#450a0a;`);
  out.push(`  classDef kind_network     fill:#ccfbf1,stroke:#0f766e,color:#042f2e;`);
  out.push(`  classDef kind_ai          fill:#f5d0fe,stroke:#a21caf,color:#3b0764;`);
  out.push(`  classDef kind_integration fill:#fde68a,stroke:#a16207,color:#3f2c00;`);
  out.push(`  classDef kind_monitoring  fill:#e2e8f0,stroke:#475569,color:#0f172a;`);
  out.push(`  classDef kindEmpty        fill:#f8fafc,stroke:#cbd5e1,color:#94a3b8,stroke-dasharray:4 4;`);

  out.push("```");
  out.push("");
  out.push("**Legend.** Node colour encodes the service kind (compute, data, storage, security, network, ai, integration, monitoring). \"PE\" on a service indicates a private endpoint.");
  out.push("");
  return out.join("\n");
}
