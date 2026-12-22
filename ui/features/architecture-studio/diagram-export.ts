// Architecture diagram export pipelines. Three text-based formats so
// users can paste a diagram into a deck, a doc, or diagrams.net
// without leaving MATRIX:
//
//   • JSON         — raw NetworkArchitecture shape; useful for version
//                    diffs and round-trips with other Matrix instances.
//   • Markdown     — a human-readable report listing topology, vnets,
//                    subnets, services, and any cross-cutting controls.
//                    Drops cleanly into a Confluence / Notion / README.
//   • draw.io XML  — mxGraph-compatible XML ready to paste into
//                    diagrams.net. Each VNet becomes a swimlane,
//                    services are boxed children, connections become
//                    edges between VNets.
//
// Pure functions — easy to unit-test. The Studio top-bar glues the
// download trigger.
import type {
  NetworkArchitecture, NetworkService,
} from "../../components/arch-editor/types";

// ── 1. JSON ─────────────────────────────────────────────────────
/** Pretty-print the architecture JSON for clipboard / file export. */
export function exportArchAsJson(arch: NetworkArchitecture): string {
  return JSON.stringify(arch, null, 2);
}

// ── 2. Markdown report ──────────────────────────────────────────
export function exportArchAsMarkdown(
  arch: NetworkArchitecture,
  meta: { projectName: string; cloud: string; archName: string },
): string {
  const lines: string[] = [];
  lines.push(`# ${meta.projectName} — ${meta.archName}`);
  lines.push("");
  lines.push(`> ${meta.cloud.toUpperCase()} · topology: \`${arch.topology_pattern}\``);
  lines.push("");
  if (arch.connectivity_strategy) lines.push(`**Connectivity** — ${arch.connectivity_strategy}`);
  if (arch.dns_strategy)          lines.push(`**DNS strategy** — ${arch.dns_strategy}`);
  if (arch.dns_strategy || arch.connectivity_strategy) lines.push("");

  // VNets section
  lines.push("## Networks");
  lines.push("");
  for (const v of arch.vnets) {
    lines.push(`### ${v.name} _(${v.role}, ${v.region}, ${v.cidr})_`);
    lines.push("");
    if (v.subnets.length === 0) {
      lines.push("- No subnets defined yet.");
    } else {
      for (const s of v.subnets) {
        lines.push(`- **${s.name}** \`${s.cidr}\` — ${s.purpose}`);
        if (s.services.length > 0) {
          for (const svc of s.services) {
            const flags = [
              svc.private_endpoint ? "private endpoint" : null,
              svc.tfType ? `\`${svc.tfType}\`` : null,
            ].filter(Boolean).join(" · ");
            lines.push(`  - ${svc.name} _(${svc.kind})_${flags ? " · " + flags : ""}`);
          }
        }
      }
    }
    lines.push("");
  }

  // Connections
  if (arch.connections.length > 0) {
    lines.push("## Connections");
    lines.push("");
    for (const c of arch.connections) {
      lines.push(`- ${c.from_vnet} → ${c.to_vnet} _(${c.kind})_${c.description ? " — " + c.description : ""}`);
    }
    lines.push("");
  }

  // Security controls
  if (arch.security_controls.length > 0) {
    lines.push("## Security controls");
    lines.push("");
    for (const s of arch.security_controls) lines.push(`- ${s}`);
    lines.push("");
  }

  // Assumptions
  if (arch.assumptions.length > 0) {
    lines.push("## Assumptions");
    lines.push("");
    for (const a of arch.assumptions) lines.push(`- ${a}`);
    lines.push("");
  }

  lines.push("---");
  lines.push(`_Exported from MATRIX on ${new Date().toISOString().slice(0, 19).replace("T", " ")}._`);
  return lines.join("\n");
}

// ── 3. draw.io XML ──────────────────────────────────────────────
//
// diagrams.net consumes mxGraph XML. Each VNet renders as a vertical
// swimlane with subnet bands + service rounded-rectangles inside. The
// XML below uses the inline style strings diagrams.net documents at
// https://www.drawio.com/doc/faq/import-export-shapes — keeping the
// generation in a single function makes future schema bumps easy.
export function exportArchAsDrawio(
  arch: NetworkArchitecture,
  meta: { projectName: string; archName: string },
): string {
  const cells: string[] = [];
  let cellId = 2;
  const next = () => String(cellId++);

  const escape = (s: string) => s
    .replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;").replace(/'/g, "&#39;");

  // Track vnet container ids so we can wire connections.
  const vnetIds = new Map<string, string>();

  // Layout: lay VNets side-by-side with consistent spacing.
  const VNET_WIDTH = 280;
  const VNET_GAP = 40;
  const SUBNET_GAP = 12;
  const SVC_HEIGHT = 36;
  const SUBNET_HEADER_H = 24;

  let xCursor = 40;

  for (const v of arch.vnets) {
    const id = next();
    vnetIds.set(v.name, id);
    const subnetHeights = v.subnets.map((s) => SUBNET_HEADER_H + Math.max(1, s.services.length) * SVC_HEIGHT + SUBNET_GAP);
    const vnetHeight = 60 + subnetHeights.reduce((a, h) => a + h, 0);
    cells.push(
      `<mxCell id="${id}" value="${escape(v.name + " · " + v.cidr + " · " + v.region)}" style="rounded=1;whiteSpace=wrap;html=1;fillColor=#F0F4FF;strokeColor=#5B6CFF;verticalAlign=top;fontSize=12;fontStyle=1;" vertex="1" parent="1">`,
      `  <mxGeometry x="${xCursor}" y="60" width="${VNET_WIDTH}" height="${vnetHeight}" as="geometry"/>`,
      `</mxCell>`,
    );

    // Place subnets vertically inside the vnet.
    let subnetY = 36;
    for (const s of v.subnets) {
      const subnetId = next();
      const subnetHeight = SUBNET_HEADER_H + Math.max(1, s.services.length) * SVC_HEIGHT;
      cells.push(
        `<mxCell id="${subnetId}" value="${escape(s.name + " · " + s.cidr + " · " + s.purpose)}" style="rounded=1;whiteSpace=wrap;html=1;fillColor=#FFFFFF;strokeColor=#A5B4FC;verticalAlign=top;fontSize=10;" vertex="1" parent="${id}">`,
        `  <mxGeometry x="12" y="${subnetY}" width="${VNET_WIDTH - 24}" height="${subnetHeight}" as="geometry"/>`,
        `</mxCell>`,
      );

      // Services inside the subnet.
      let svcY = SUBNET_HEADER_H;
      for (const svc of s.services) {
        const svcId = next();
        const svcStyle = svcStyleFor(svc);
        cells.push(
          `<mxCell id="${svcId}" value="${escape(svc.name + " · " + svc.kind)}" style="${svcStyle}" vertex="1" parent="${subnetId}">`,
          `  <mxGeometry x="8" y="${svcY}" width="${VNET_WIDTH - 40}" height="${SVC_HEIGHT - 6}" as="geometry"/>`,
          `</mxCell>`,
        );
        svcY += SVC_HEIGHT;
      }
      subnetY += subnetHeight + SUBNET_GAP;
    }

    xCursor += VNET_WIDTH + VNET_GAP;
  }

  // Connections
  for (const c of arch.connections) {
    const from = vnetIds.get(c.from_vnet);
    const to = vnetIds.get(c.to_vnet);
    if (!from || !to) continue;
    const id = next();
    cells.push(
      `<mxCell id="${id}" value="${escape(c.kind + (c.description ? " · " + c.description : ""))}" style="endArrow=block;html=1;rounded=0;strokeColor=#5B6CFF;fontSize=10;" edge="1" parent="1" source="${from}" target="${to}">`,
      `  <mxGeometry relative="1" as="geometry"/>`,
      `</mxCell>`,
    );
  }

  return [
    `<mxfile host="MATRIX" agent="matrix-agentic-devops" type="device">`,
    `  <diagram id="matrix-${Date.now()}" name="${escape(meta.projectName + " - " + meta.archName)}">`,
    `    <mxGraphModel dx="1200" dy="800" grid="1" gridSize="10" guides="1" tooltips="1" connect="1" arrows="1" fold="1" page="1" pageScale="1" pageWidth="1654" pageHeight="1169" math="0" shadow="0">`,
    `      <root>`,
    `        <mxCell id="0"/>`,
    `        <mxCell id="1" parent="0"/>`,
    cells.join("\n"),
    `      </root>`,
    `    </mxGraphModel>`,
    `  </diagram>`,
    `</mxfile>`,
  ].join("\n");
}

/** Pick a fill / stroke style for a service based on its kind so the
 *  generated diagram preserves the cloud-color-coded "feel" of the
 *  in-app canvas. */
function svcStyleFor(svc: NetworkService): string {
  const base = "rounded=1;whiteSpace=wrap;html=1;fontSize=10;align=center;";
  switch (svc.kind) {
    case "compute":     return base + "fillColor=#DBEAFE;strokeColor=#3B82F6;";
    case "data":        return base + "fillColor=#FCE7F3;strokeColor=#DB2777;";
    case "storage":     return base + "fillColor=#FEF3C7;strokeColor=#D97706;";
    case "security":    return base + "fillColor=#FEE2E2;strokeColor=#DC2626;";
    case "network":     return base + "fillColor=#E0E7FF;strokeColor=#4F46E5;";
    case "ai":          return base + "fillColor=#EDE9FE;strokeColor=#7C3AED;";
    case "integration": return base + "fillColor=#D1FAE5;strokeColor=#059669;";
    case "monitoring":  return base + "fillColor=#F1F5F9;strokeColor=#475569;";
  }
}

// ── 4. File-download glue ───────────────────────────────────────
//
// Triggers a browser download with the given filename. Uses
// `URL.createObjectURL` + a hidden anchor — same pattern the existing
// IaC generator uses. Note: callers are expected to provide
// already-encoded text (no BOM / encoding magic happens here).
export function downloadFile(filename: string, content: string, mime: string): void {
  const blob = new Blob([content], { type: mime });
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  document.body.removeChild(a);
  // Defer revoke so Safari has time to flush the request.
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

/** Slugify a project / arch name for use in a download filename. */
export function exportFilename(meta: { projectName: string; archName: string }, ext: string): string {
  const slug = (s: string) => s.toLowerCase().trim().replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "");
  return `${slug(meta.projectName)}-${slug(meta.archName)}.${ext}`;
}

// ── 4. Mermaid flowchart (Designer G3) ──────────────────────────
//
// Renders the architecture as a Mermaid ``flowchart TD`` diagram with
// nested subgraphs (Region → VNet → Subnet → Services) + edges for
// connections. Mermaid is the de-facto markdown-embed diagram syntax
// — GitHub / GitLab / Confluence / Notion all render it inline, so
// the same text doubles as documentation, deck content, and a
// live-updatable READMEs diagram.
//
// Pure string emission, no external dependency. Sanitises every
// user-controlled name to a Mermaid-safe identifier; collision-safe
// because the identifier comes from a tree-path (vnet → subnet → idx).

export function exportArchAsMermaid(
  arch: NetworkArchitecture,
  meta: { projectName: string; cloud: string; archName: string },
): string {
  const lines: string[] = [];

  // Mermaid prefers ``flowchart TD`` over the older ``graph TD`` — the
  // newer parser has the subgraph + classDef features we use.
  lines.push("```mermaid");
  lines.push(`flowchart TD`);
  lines.push(`  %% ${meta.projectName} — ${meta.archName}`);
  lines.push(`  %% ${meta.cloud.toUpperCase()} · ${arch.topology_pattern}`);

  // Cloud-themed colours so the rendered diagram matches the in-app
  // VNet palette without forcing the reader to learn a new mapping.
  lines.push(`  classDef vnet  fill:#fce7f3,stroke:#9333ea,stroke-width:2px,color:#3b0764;`);
  lines.push(`  classDef subnet fill:#ffffff,stroke:#94a3b8,stroke-width:1px,stroke-dasharray:4 3,color:#0f172a;`);
  lines.push(`  classDef service fill:#dbeafe,stroke:#1d4ed8,stroke-width:1px,color:#1e3a8a;`);

  // Build subgraphs — Mermaid renders nested subgraph blocks as the
  // grouping we want.
  for (const vnet of arch.vnets) {
    const vId = mermaidId("vnet", vnet.name);
    const vLabel = mermaidLabel(`${vnet.name}<br/><sub>${vnet.cidr} · ${vnet.role}</sub>`);
    lines.push(`  subgraph ${vId}[${vLabel}]`);
    lines.push(`    direction TB`);
    for (const subnet of vnet.subnets) {
      const sId = mermaidId("sub", `${vnet.name}-${subnet.name}`);
      const sLabel = mermaidLabel(`${subnet.name}<br/><sub>${subnet.cidr} · ${subnet.purpose}</sub>`);
      lines.push(`    subgraph ${sId}[${sLabel}]`);
      lines.push(`      direction LR`);
      subnet.services.forEach((svc, k) => {
        const svcId = mermaidId("svc", `${vnet.name}-${subnet.name}-${k}`);
        const svcLabel = mermaidLabel(`${svc.name}<br/><sub>${svc.kind}${svc.private_endpoint ? " · PE" : ""}</sub>`);
        lines.push(`      ${svcId}[${svcLabel}]:::service`);
      });
      lines.push(`    end`);
      lines.push(`    class ${sId} subnet;`);
    }
    lines.push(`  end`);
    lines.push(`  class ${vId} vnet;`);
  }

  // Connections — Mermaid edges between the VNet subgraph nodes.
  for (const c of arch.connections) {
    const from = mermaidId("vnet", c.from_vnet);
    const to = mermaidId("vnet", c.to_vnet);
    const label = mermaidLabel(c.description ? `${c.kind}: ${c.description}` : c.kind);
    // The kind drives the edge style — dashed for VPN/ExpressRoute,
    // solid for the rest. Mermaid doesn't have a dashed shorthand on
    // labelled edges, so we use ``-.->|label|`` for the dashed kinds.
    const dashed = c.kind === "vpn" || c.kind === "expressroute";
    lines.push(`  ${from} ${dashed ? "-.->" : "-->"} |${label}| ${to}`);
  }

  lines.push("```");
  return lines.join("\n");
}


/** Convert a user-controlled name to a Mermaid-safe identifier.
 *  Strips everything that isn't [a-zA-Z0-9_] and prefixes a tag so
 *  identifiers don't collide across kinds (vnet ``payments-api`` and
 *  service ``payments-api`` map to different ids). */
function mermaidId(tag: "vnet" | "sub" | "svc", raw: string): string {
  const safe = raw.replace(/[^a-zA-Z0-9]+/g, "_").replace(/^_|_$/g, "") || "x";
  return `${tag}_${safe}`;
}


/** Mermaid labels are bracketed text. We escape ``[`` and ``]`` to
 *  ``(`` / ``)`` so a square-bracketed name in user input doesn't
 *  unbalance the parser. Newlines are kept as ``<br/>`` because the
 *  Mermaid renderer accepts them for multi-line node labels. */
function mermaidLabel(raw: string): string {
  return `"${raw.replace(/\[/g, "(").replace(/\]/g, ")").replace(/"/g, "'")}"`;
}


/** Tiny union for the dropdown to render uniform labels. */
export const EXPORT_FORMATS = [
  { id: "drawio",   label: "draw.io XML", ext: "drawio", mime: "application/xml" },
  { id: "markdown", label: "Markdown report", ext: "md", mime: "text/markdown" },
  { id: "mermaid",  label: "Mermaid (embed in markdown)", ext: "mmd.md", mime: "text/markdown" },
  { id: "json",     label: "Raw JSON", ext: "json", mime: "application/json" },
] as const;

export type DiagramExportFormat = typeof EXPORT_FORMATS[number]["id"];
