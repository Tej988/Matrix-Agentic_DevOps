// Network topology document. Produces a markdown summary keyed on
// VNets/VPCs, the subnets they contain, and the inter-network
// connections (peering / VPN / ExpressRoute / private link).
//
// Reads only the structural fields off NetworkArchitecture; does NOT
// run analyzeArchitecture — that's the security-design generator's job.

import type { Cloud, NetworkArchitecture } from "../../../components/arch-editor/types";
import { CLOUD_TERMS, listRegions } from "./cloud-terms";

export function generateNetworkTopology(
  arch: NetworkArchitecture,
  cloud: Cloud,
  projectName: string,
  archName: string,
): string {
  const terms = CLOUD_TERMS[cloud];
  const regions = listRegions(arch.vnets);
  const out: string[] = [];

  out.push(`# Network Topology — ${projectName} / ${archName}`);
  out.push("");
  out.push(`**Cloud:** ${terms.displayName} · **Topology pattern:** ${arch.topology_pattern} · **DNS strategy:** ${arch.dns_strategy || "(unspecified)"} · **Connectivity strategy:** ${arch.connectivity_strategy || "(unspecified)"}`);
  out.push("");
  out.push(`This document is the network blueprint for ${projectName} on ${terms.displayName}. It is generated from the locked architecture and reflects the live state of the canvas at export time.`);
  out.push("");

  // Top-level summary table — one row per network.
  out.push("## Networks");
  out.push("");
  if (arch.vnets.length === 0) {
    out.push(`_No ${terms.network.toLowerCase()}s defined yet._`);
    out.push("");
  } else {
    out.push(`| ${terms.network} | Role | Region | CIDR | Subnets | Services |`);
    out.push("|---|---|---|---|---|---|");
    for (const v of arch.vnets) {
      const svcCount = v.subnets.reduce((n, s) => n + s.services.length, 0);
      out.push(`| ${v.name} | ${v.role} | ${v.region || "(unset)"} | \`${v.cidr}\` | ${v.subnets.length} | ${svcCount} |`);
    }
    out.push("");
  }

  // Per-VNet detail with the subnet table the brief asks for.
  for (const vnet of arch.vnets) {
    const vnetTerms = CLOUD_TERMS[vnet.cloud ?? cloud];
    out.push(`## ${vnetTerms.network}: ${vnet.name}`);
    out.push("");
    out.push(`- **Region:** ${vnet.region || "(unset)"}`);
    out.push(`- **CIDR:** \`${vnet.cidr}\``);
    out.push(`- **Role:** ${vnet.role}`);
    if (vnet.resource_group) out.push(`- **${vnetTerms.resourceGroup}:** ${vnet.resource_group}`);

    // Peering / connectivity summary scoped to this network.
    const inbound = arch.connections.filter((c) => c.to_vnet === vnet.name);
    const outbound = arch.connections.filter((c) => c.from_vnet === vnet.name);
    const allEdges = [...inbound, ...outbound];
    if (allEdges.length > 0) {
      out.push(`- **Peering / connectivity:**`);
      for (const c of allEdges) {
        const direction = c.from_vnet === vnet.name ? `→ ${c.to_vnet}` : `← ${c.from_vnet}`;
        out.push(`  - \`${c.kind}\` ${direction}${c.bidirectional ? " (bidirectional)" : ""}${c.description ? ` — ${c.description}` : ""}`);
      }
    } else {
      out.push(`- **Peering / connectivity:** (isolated — no peerings)`);
    }
    out.push("");

    // Subnet table.
    out.push("### Subnets");
    out.push("");
    if (vnet.subnets.length === 0) {
      out.push("_No subnets defined._");
    } else {
      out.push("| Name | CIDR | Purpose | Services | Service list |");
      out.push("|---|---|---|---|---|");
      for (const s of vnet.subnets) {
        const svcList = s.services.length === 0 ? "—" : s.services.map((x) => `\`${x.name}\``).join(", ");
        out.push(`| ${s.name} | \`${s.cidr}\` | ${s.purpose} | ${s.services.length} | ${svcList} |`);
      }
    }
    out.push("");

    // Flow summary — count purposeful subnets that drive routing
    // decisions. NAT-gateway / firewall counts surface here because
    // operators want a quick "how many egress paths?" answer.
    const natCount = vnet.subnets.filter((s) => s.purpose === "gateway").length;
    const fwCount = vnet.subnets.filter((s) => s.purpose === "firewall").length;
    const peCount = vnet.subnets.filter((s) => s.purpose === "private-endpoint").length;
    out.push("### Flow summary");
    out.push("");
    out.push(`- **Gateway / NAT subnets:** ${natCount}`);
    out.push(`- **Firewall subnets:** ${fwCount}`);
    out.push(`- **Private-endpoint subnets:** ${peCount}`);
    out.push(`- **${vnetTerms.subnetFirewall} controls:** assumed default-deny + tier-specific allow-lists. See Security Design for the rule plan.`);
    out.push("");
  }

  // Cross-network connection list (one row per edge, separate from
  // the per-VNet view above for ops review).
  out.push("## All connections");
  out.push("");
  if (arch.connections.length === 0) {
    out.push("_No inter-network connections._");
  } else {
    out.push("| From | To | Kind | Bidirectional | Description |");
    out.push("|---|---|---|---|---|");
    for (const c of arch.connections) {
      out.push(`| ${c.from_vnet} | ${c.to_vnet} | \`${c.kind}\` | ${c.bidirectional ? "yes" : "no"} | ${c.description || "—"} |`);
    }
  }
  out.push("");

  // Footer — security controls + assumptions copied verbatim from the
  // arch payload. Those fields are user-editable in the Studio so they
  // are the most explicit signal we have about intent.
  if (arch.security_controls.length > 0) {
    out.push("## Declared security controls");
    out.push("");
    for (const c of arch.security_controls) out.push(`- ${c}`);
    out.push("");
  }
  if (arch.assumptions.length > 0) {
    out.push("## Architecture assumptions");
    out.push("");
    for (const a of arch.assumptions) out.push(`- ${a}`);
    out.push("");
  }
  return out.join("\n");
}
