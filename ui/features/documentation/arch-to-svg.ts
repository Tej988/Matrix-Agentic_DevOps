// Renders a NetworkArchitecture directly to an inline SVG string.
//
// Why not snapshot the live canvas via html-to-image toSvg? Because
// react-flow's viewport clips at `overflow: hidden`, so any nodes
// outside the visible pan/zoom window get truncated — that's the
// "arch coming half" bug the user reported. Rendering from the data
// model instead means:
//
//   • Deterministic, complete — every VNet/subnet/service is drawn
//     regardless of what the user last scrolled to.
//   • Vector, small (~10-30 KB), scales perfectly in the browser's
//     print engine.
//   • No DOM walking, no fonts to inline, no `foreignObject` gotchas.
//   • Uses the same computeLayout() the ArchEditor uses, so the
//     positions match what the user drew on the canvas.
//
// Only the essential visual info is drawn: region container, VNet
// with role-color border, subnets, service tiles with type + name,
// and inter-VNet connection lines. Skip the fancy React node
// styling — this is a print artifact, not a live editor.

import { computeLayout, subnetKey, serviceKey } from "../../components/arch-editor/layout";
import type { NetworkArchitecture, Cloud } from "../../components/arch-editor/types";

/** react-flow node-id → position map, as saved on
 *  Architecture.layout when the user drags nodes in the canvas.
 *  Positions are RELATIVE to the node's parent (react-flow's
 *  standard behavior when parentId is set). */
export type SavedLayout = Record<string, { x: number; y: number }>;

// Palette mirrors ROLE_PALETTE from arch-to-flow.ts so the printed
// diagram uses the same VNet role colors the live canvas does.
const ROLE_PALETTE: Record<string, { fill: string; stroke: string }> = {
  hub:            { fill: "rgba(147,51,234,0.10)", stroke: "#9333ea" },
  "spoke-data":   { fill: "rgba(37,99,235,0.10)",  stroke: "#2563eb" },
  "spoke-app":    { fill: "rgba(22,163,74,0.10)",  stroke: "#16a34a" },
  "spoke-ai":     { fill: "rgba(219,39,119,0.10)", stroke: "#db2777" },
  "spoke-shared": { fill: "rgba(202,138,4,0.10)",  stroke: "#ca8a04" },
  single:         { fill: "rgba(147,51,234,0.10)", stroke: "#9333ea" },
};

function esc(s: unknown): string {
  return String(s ?? "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

/** Truncate a display string to N chars, adding an ellipsis. Used
 *  for service tiles which can hold ~14 characters at the current
 *  font size before overflowing. */
function truncate(s: string, max: number): string {
  return s.length > max ? s.slice(0, max - 1) + "…" : s;
}

export function archToSvg(
  arch: NetworkArchitecture,
  _cloud: Cloud,
  savedLayout?: SavedLayout,
): string {
  const plan = computeLayout(arch);

  // ── Apply user-dragged positions ─────────────────────────────
  //
  // Architecture.layout stores react-flow's per-node position when
  // the user drags. VNet positions there are RELATIVE to the region
  // they sit in (react-flow's parentId semantics). computeLayout's
  // plan.vnets holds ABSOLUTE canvas coordinates.
  //
  // For each VNet we look up the user's saved position, compute the
  // delta from where computeLayout would have put it, and translate
  // the VNet + every subnet + every service inside it by that delta.
  // This preserves the internal auto-layout of the VNet while
  // honoring the user's canvas arrangement.
  if (savedLayout) {
    for (const vnet of arch.vnets ?? []) {
      const rel = savedLayout[`vnet::${vnet.name}`];
      if (!rel) continue;
      const region = plan.regionGroups[vnet.region];
      if (!region) continue;
      const userAbs = { x: region.x + rel.x, y: region.y + rel.y };
      const cur = plan.vnets[vnet.name];
      if (!cur) continue;
      const dx = userAbs.x - cur.x;
      const dy = userAbs.y - cur.y;
      if (dx === 0 && dy === 0) continue;
      plan.vnets[vnet.name] = { ...cur, x: userAbs.x, y: userAbs.y };
      for (const subnet of vnet.subnets ?? []) {
        const skey = subnetKey(vnet.name, subnet.name);
        const s = plan.subnets[skey];
        if (s) plan.subnets[skey] = { ...s, x: s.x + dx, y: s.y + dy };
        (subnet.services ?? []).forEach((_svc, idx) => {
          const svcK = serviceKey(vnet.name, subnet.name, idx);
          const sv = plan.services[svcK];
          if (sv) plan.services[svcK] = { ...sv, x: sv.x + dx, y: sv.y + dy };
        });
      }
    }
  }

  // Bounding box of the whole layout — take the widest rect across
  // all regions and the deepest across services + externals. Adds a
  // small padding so the outer stroke isn't flush against the edge.
  const PAD = 24;
  let maxX = 0;
  let maxY = 0;
  const scan = (r: { x: number; y: number; w: number; h: number }) => {
    if (r.x + r.w > maxX) maxX = r.x + r.w;
    if (r.y + r.h > maxY) maxY = r.y + r.h;
  };
  for (const r of Object.values(plan.regionGroups)) scan(r);
  for (const r of Object.values(plan.vnets)) scan(r);
  for (const r of Object.values(plan.subnets)) scan(r);
  for (const r of Object.values(plan.services)) scan(r);
  for (const r of Object.values(plan.externals)) scan(r);
  const width = Math.max(600, maxX + PAD * 2);
  const height = Math.max(300, maxY + PAD * 2);

  const parts: string[] = [];

  // ── Regions ─────────────────────────────────────────────────
  for (const [name, r] of Object.entries(plan.regionGroups)) {
    parts.push(`
      <rect x="${r.x + PAD}" y="${r.y + PAD}" width="${r.w}" height="${r.h}"
        rx="10" ry="10" fill="#f8fafc" stroke="#cbd5e1" stroke-width="1" />
      <text x="${r.x + PAD + 14}" y="${r.y + PAD + 22}"
        font-family="Inter, sans-serif" font-size="12" font-weight="600" fill="#334155">
        ${esc(name)}
      </text>`);
  }

  // ── VNets (colored by role) ─────────────────────────────────
  const vnetByName = new Map((arch.vnets ?? []).map((v) => [v.name, v]));
  for (const [name, r] of Object.entries(plan.vnets)) {
    const v = vnetByName.get(name);
    const role = (v?.role as string) || "single";
    const palette = ROLE_PALETTE[role] ?? ROLE_PALETTE.single;
    parts.push(`
      <rect x="${r.x + PAD}" y="${r.y + PAD}" width="${r.w}" height="${r.h}"
        rx="6" ry="6" fill="${palette.fill}" stroke="${palette.stroke}" stroke-width="1.5" />
      <text x="${r.x + PAD + 12}" y="${r.y + PAD + 20}"
        font-family="Inter, sans-serif" font-size="12" font-weight="700" fill="${palette.stroke}">
        ${esc(name)}
      </text>
      <text x="${r.x + PAD + 12}" y="${r.y + PAD + 34}"
        font-family="ui-monospace, monospace" font-size="9" fill="#64748b">
        ${esc(v?.cidr ?? "")}
      </text>`);
  }

  // ── Subnets ─────────────────────────────────────────────────
  const vnetList = arch.vnets ?? [];
  for (const vnet of vnetList) {
    for (const subnet of vnet.subnets ?? []) {
      const key = subnetKey(vnet.name, subnet.name);
      const r = plan.subnets[key];
      if (!r) continue;
      parts.push(`
        <rect x="${r.x + PAD}" y="${r.y + PAD}" width="${r.w}" height="${r.h}"
          rx="4" ry="4" fill="#ffffff" stroke="#e2e8f0" stroke-width="1" />
        <text x="${r.x + PAD + 8}" y="${r.y + PAD + 15}"
          font-family="Inter, sans-serif" font-size="10" font-weight="600" fill="#475569">
          ${esc(subnet.name)}
        </text>
        <text x="${r.x + PAD + 8}" y="${r.y + PAD + 27}"
          font-family="ui-monospace, monospace" font-size="8" fill="#94a3b8">
          ${esc(subnet.cidr)} · ${esc(subnet.purpose)}
        </text>`);
    }
  }

  // ── Services ────────────────────────────────────────────────
  for (const vnet of vnetList) {
    for (const subnet of vnet.subnets ?? []) {
      (subnet.services ?? []).forEach((svc, idx) => {
        const key = serviceKey(vnet.name, subnet.name, idx);
        const r = plan.services[key];
        if (!r) return;
        // svc.kind is the ServiceKind identifier (e.g. "aks",
        // "storage_account"). We surface it as the tile's secondary
        // line so the printed diagram matches what the live canvas
        // shows in each ServiceNode label.
        parts.push(`
          <rect x="${r.x + PAD}" y="${r.y + PAD}" width="${r.w}" height="${r.h}"
            rx="4" ry="4" fill="#f8fafc" stroke="#94a3b8" stroke-width="0.8" />
          <text x="${r.x + PAD + 8}" y="${r.y + PAD + 20}"
            font-family="Inter, sans-serif" font-size="10" font-weight="600" fill="#0f172a">
            ${esc(truncate(svc.name, 18))}
          </text>
          <text x="${r.x + PAD + 8}" y="${r.y + PAD + 34}"
            font-family="Inter, sans-serif" font-size="8" fill="#64748b">
            ${esc(truncate(String(svc.kind ?? ""), 22))}
          </text>
          ${svc.private_endpoint ? `<text x="${r.x + PAD + 8}" y="${r.y + PAD + 46}"
            font-family="Inter, sans-serif" font-size="7" font-weight="600" fill="#7c3aed"
            letter-spacing="0.6">
            PRIVATE ENDPOINT
          </text>` : ""}`);
      });
    }
  }

  // ── Externals (internet / on-prem tiles) ─────────────────────
  for (const [name, r] of Object.entries(plan.externals)) {
    parts.push(`
      <rect x="${r.x + PAD}" y="${r.y + PAD}" width="${r.w}" height="${r.h}"
        rx="6" ry="6" fill="#eff6ff" stroke="#2563eb" stroke-width="1" stroke-dasharray="4 3" />
      <text x="${r.x + PAD + r.w / 2}" y="${r.y + PAD + r.h / 2 + 4}"
        text-anchor="middle" font-family="Inter, sans-serif" font-size="10" font-weight="600" fill="#1e40af">
        ${esc(name)}
      </text>`);
  }

  // ── Connections (VNet-to-VNet edges) ─────────────────────────
  //
  // Drawn as straight orthogonal lines between VNet rectangle
  // centers, with an arrowhead marker at the destination end when
  // directional. Rendered LAST so they sit on top of everything —
  // otherwise long spans get hidden by the subnet fill.
  for (const conn of arch.connections ?? []) {
    const a = plan.vnets[conn.from_vnet];
    const b = plan.vnets[conn.to_vnet];
    if (!a || !b) continue;
    const ax = a.x + PAD + a.w / 2;
    const ay = a.y + PAD + a.h / 2;
    const bx = b.x + PAD + b.w / 2;
    const by = b.y + PAD + b.h / 2;
    parts.push(`
      <line x1="${ax}" y1="${ay}" x2="${bx}" y2="${by}"
        stroke="#64748b" stroke-width="1.5" stroke-dasharray="6 4"
        marker-end="${conn.bidirectional ? "" : "url(#arrow)"}"
        marker-start="${conn.bidirectional ? "url(#arrow)" : ""}" />`);
  }

  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${width} ${height}"
    width="${width}" height="${height}" preserveAspectRatio="xMidYMid meet">
    <defs>
      <marker id="arrow" viewBox="0 0 10 10" refX="9" refY="5"
        markerWidth="6" markerHeight="6" orient="auto-start-reverse">
        <path d="M 0 0 L 10 5 L 0 10 z" fill="#64748b" />
      </marker>
    </defs>
    <rect x="0" y="0" width="${width}" height="${height}" fill="#ffffff" />
    ${parts.join("")}
  </svg>`;
}

/** Produce a data-URI ready for `<img src="...">` embedding. */
export function archToSvgDataUrl(
  arch: NetworkArchitecture,
  cloud: Cloud,
  savedLayout?: SavedLayout,
): string {
  const svg = archToSvg(arch, cloud, savedLayout);
  return `data:image/svg+xml;charset=utf-8,${encodeURIComponent(svg)}`;
}
