import type { NodeProps } from "@xyflow/react";
import {
  Cpu, Database, HardDrive, Lock, Network, Brain, Plug, Activity, Box,
  ShieldCheck, ShieldAlert, AlertTriangle, MessageSquare,
} from "lucide-react";

import { iconUrlFor } from "../stencil-catalog";
import type { ServiceKind } from "../types";
import { useServiceFindings } from "../validation-context";
import { worstSeverity } from "../useValidationStream";
import { InlineLabelEdit } from "../InlineLabelEdit";
import { useRename } from "../rename-context";

// Optional per-node metrics injected by Architecture Studio (structural type to
// avoid a components→features dependency). When absent (legacy pre-sales), the
// node renders without badges.
type NodeMeta = {
  costUsd: number;
  severity: "high" | "medium" | "low" | null;
  secure: boolean;
  health: "ok" | "warn" | "down";
  /** Posture ring colour for A2 heatmap. */
  posture?: "ok" | "warn" | "risk";
  observed?: boolean;
  /** Per-node comment count — populated by ArchitectureStudio from the
   *  shared comments store. When > 0 the node renders a clickable 💬
   *  badge that opens the per-node comments thread modal. */
  commentCount?: number;
};

type ServiceData = {
  name: string;
  kind: ServiceKind;
  privateEndpoint: boolean;
  meta?: NodeMeta;
  /** A2 layer filter: when true, this service is outside the active layer
   *  and rendered at reduced opacity so the user can isolate one concern. */
  dimmed?: boolean;
  /** Per-node visual overrides set via the Resource editor's Appearance
   *  section. Visual-only; never affects IaC generation. */
  appearance?: { tint?: string; badge?: string };
  /** Coordinate within the architecture — passed through by
   *  ``arch-to-flow.ts`` and used by ``useServiceFindings`` to look
   *  up live-validation findings targeting this exact service. The
   *  three fields together match the backend's
   *  ``ValidationTarget.service_index`` shape. */
  vnetName?: string;
  subnetName?: string;
  serviceIndex?: number;
};

/** Named accent palette for the per-node tint picker. Strings here map
 *  to (background, foreground) pairs that contrast cleanly against the
 *  node card. Arbitrary hex tints fall through to a derived pair. */
const NAMED_TINTS: Record<string, { bg: string; fg: string }> = {
  purple:  { bg: "rgba(237,233,254,0.85)", fg: "#6d28d9" },
  blue:    { bg: "rgba(219,234,254,0.85)", fg: "#1d4ed8" },
  green:   { bg: "rgba(220,252,231,0.85)", fg: "#15803d" },
  amber:   { bg: "rgba(254,243,199,0.85)", fg: "#a16207" },
  red:     { bg: "rgba(254,226,226,0.85)", fg: "#b91c1c" },
  pink:    { bg: "rgba(252,231,243,0.85)", fg: "#be185d" },
  slate:   { bg: "rgba(241,245,249,0.85)", fg: "#475569" },
  none:    { bg: "rgba(255,255,255,0.6)",  fg: "#475569" },
};

/** Resolve a tint hint (named or hex) to a (bg, fg) pair. Hex inputs
 *  derive a 12%-alpha bg + the original hex as fg so accessibility
 *  stays decent across most picks. */
function resolveTint(tint: string | undefined, fallback: { bg: string; fg: string }): { bg: string; fg: string } {
  if (!tint) return fallback;
  const named = NAMED_TINTS[tint.toLowerCase()];
  if (named) return named;
  if (/^#[0-9a-f]{6}$/i.test(tint)) {
    // Wrap the hex in a low-alpha rgba via a separate inline override.
    return { bg: `${tint}1F`, fg: tint };
  }
  return fallback;
}

const POSTURE_COLOR: Record<NonNullable<NodeMeta["posture"]>, string> = {
  ok:   "#22c55e",
  warn: "#f59e0b",
  risk: "#dc2626",
};

// Per-kind background tint + accent. Mirrors Brainboard's pastel-card vibe:
// the icon stays the canonical Microsoft SVG, the kind drives the surround.
const KIND_STYLE: Record<ServiceKind, { bg: string; fg: string; Icon: typeof Cpu }> = {
  compute:     { bg: "rgba(219,234,254,0.85)", fg: "#1d4ed8", Icon: Cpu },
  data:        { bg: "rgba(237,233,254,0.85)", fg: "#6d28d9", Icon: Database },
  storage:     { bg: "rgba(254,243,199,0.85)", fg: "#a16207", Icon: HardDrive },
  security:    { bg: "rgba(220,252,231,0.85)", fg: "#15803d", Icon: Lock },
  network:     { bg: "rgba(224,231,255,0.85)", fg: "#4338ca", Icon: Network },
  ai:          { bg: "rgba(252,231,243,0.85)", fg: "#be185d", Icon: Brain },
  integration: { bg: "rgba(255,237,213,0.85)", fg: "#c2410c", Icon: Plug },
  monitoring:  { bg: "rgba(241,245,249,0.85)", fg: "#475569", Icon: Activity },
};

export function ServiceNode({ data, selected }: NodeProps) {
  const d = data as ServiceData;
  const baseStyle = KIND_STYLE[d.kind] ?? { bg: "#f1f5f9", fg: "#475569", Icon: Box };
  // Per-node tint override wins over the per-kind default when set,
  // so teams that colour-code by environment / criticality can do it.
  const tintResolved = resolveTint(d.appearance?.tint, { bg: baseStyle.bg, fg: baseStyle.fg });
  const style = { ...baseStyle, bg: tintResolved.bg, fg: tintResolved.fg };
  const iconUrl = iconUrlFor(d.name);
  const Fallback = style.Icon;
  const m = d.meta;
  const customBadge = d.appearance?.badge?.trim();
  const rename = useRename();

  // Live validation findings targeting this exact service. The
  // (vnet, subnet, idx) coordinate is threaded through ``arch-to-flow``
  // already; ``useServiceFindings`` returns [] when no Provider sits
  // above (legacy editor) so the integration stays additive.
  const validationFindings = useServiceFindings(
    d.vnetName ?? "", d.subnetName ?? "", d.serviceIndex ?? -1,
  );
  const validationSev = worstSeverity(validationFindings);

  // Border + ring react to validation severity (ESLint-for-cloud feel).
  // The live-validation severity wins over the legacy ``meta.severity``
  // heuristic — a real error from the validator is more actionable
  // than the catalog-derived hint.
  const sev = m?.severity ?? null;
  const overlaySev =
    validationSev === "error"   ? "high"   :
    validationSev === "warning" ? "medium" :
    sev;
  const borderColor = selected ? "#6366f1" : overlaySev === "high" ? "#dc2626" : overlaySev === "medium" ? "#f59e0b" : style.fg + "33";
  const boxShadow = selected
    ? "0 0 0 2px rgba(99,102,241,0.35), 0 1px 2px rgba(0,0,0,0.04)"
    : overlaySev === "high" ? "0 0 0 1.5px rgba(220,38,38,0.30)"
    : overlaySev === "medium" ? "0 0 0 1.5px rgba(245,158,11,0.28)"
    : "0 1px 2px rgba(0,0,0,0.04)";

  // A2 — left posture ring (heatmap) + opacity when outside the active layer.
  const postureColor = m?.posture ? POSTURE_COLOR[m.posture] : undefined;
  const dimmed = !!d.dimmed;

  return (
    <div
      className="relative w-full h-full rounded-md flex items-center gap-2 px-2 cursor-pointer transition-all bg-white"
      style={{
        border: `1.5px solid ${borderColor}`,
        boxShadow,
        opacity: dimmed ? 0.32 : 1,
        // Stripe down the left edge — green/amber/red per posture (A2 heatmap).
        ...(postureColor ? { boxShadow: `${boxShadow}, inset 3px 0 0 ${postureColor}` } : {}),
      }}
    >
      {/* health dot */}
      {m && (
        <span
          className="absolute top-1 right-1 h-1.5 w-1.5 rounded-full"
          style={{ background: m.health === "ok" ? "#16a34a" : m.health === "warn" ? "#f59e0b" : "#dc2626" }}
          title={`health: ${m.health}`}
        />
      )}
      {/* Live-validation badge (AS C1). Top-left, so it doesn't fight
          the health dot or the comments badge on the right. One pill
          per node summarising worst-severity + count; the per-finding
          messages render in the bottom panel's Validation tab. */}
      {validationFindings.length > 0 && (
        <span
          className="absolute -top-2 -left-2 z-10 inline-flex items-center gap-0.5 rounded-full px-1.5 py-0.5 text-[10px] font-semibold text-white shadow-md"
          style={{
            background:
              validationSev === "error"   ? "#dc2626" :
              validationSev === "warning" ? "#f59e0b" :
                                            "#2563eb",
          }}
          title={
            validationFindings
              .map((f) => `[${f.severity}] ${f.code}: ${f.message}`)
              .join("\n")
          }
          aria-label={`${validationFindings.length} validation ${validationSev ?? "finding"}${validationFindings.length === 1 ? "" : "s"} on ${d.name}`}
        >
          <AlertTriangle className="h-2.5 w-2.5" />
          {validationFindings.length}
        </span>
      )}
      {/* Per-node comments badge — click opens a thread modal scoped
          to this node. Dispatches a custom event so we don't have to
          thread an `onClick` callback through arch-to-flow + the
          ReactFlow node-type registry; the Studio listens on window. */}
      {m?.commentCount != null && m.commentCount > 0 && (
        <button
          type="button"
          onClick={(e) => {
            e.stopPropagation();
            window.dispatchEvent(new CustomEvent("matrix:open-arch-comments", {
              detail: { serviceName: d.name },
            }));
          }}
          className="absolute -top-2 -right-2 z-10 h-5 min-w-[20px] px-1 rounded-full bg-status-purple text-white text-[10px] font-semibold inline-flex items-center gap-0.5 shadow-md hover:bg-status-purple/90"
          title={`${m.commentCount} comment${m.commentCount === 1 ? "" : "s"} — click to open thread`}
          aria-label={`Open comments thread for ${d.name}`}
        >
          <MessageSquare className="h-2.5 w-2.5" />
          {m.commentCount}
        </button>
      )}
      {/* Per-node custom badge — short user-defined chip. Placed at the
          bottom-right so it doesn't fight the health dot. */}
      {customBadge && (
        <span
          className="absolute bottom-1 right-1 px-1 py-px rounded text-[8px] font-semibold uppercase tracking-wider leading-none"
          style={{ background: style.fg, color: "#fff" }}
          title={`tag: ${customBadge}`}
        >
          {customBadge.slice(0, 10)}
        </span>
      )}
      <div className="shrink-0 w-8 h-8 rounded flex items-center justify-center" style={{ background: style.bg }}>
        {iconUrl ? (
          <img src={iconUrl} alt="" className="w-6 h-6" draggable={false}
            onError={(e) => { (e.currentTarget as HTMLImageElement).style.display = "none"; }} />
        ) : (
          <Fallback className="h-4 w-4" style={{ color: style.fg }} />
        )}
      </div>
      <div className="min-w-0 flex-1">
        {/* Inline color (dark) + medium weight — readable without
            shouting. fontWeight 500 = "medium" not "bold". */}
        <div
          className="text-[12px] leading-tight truncate"
          style={{ color: "#0f172a", fontWeight: 500 }}
        >
          {rename.enabled && d.vnetName && d.subnetName && d.serviceIndex != null ? (
            <InlineLabelEdit
              value={d.name}
              onCommit={(next) => rename.renameService(d.vnetName!, d.subnetName!, d.serviceIndex!, next)}
              className="text-[12px]"
            />
          ) : d.name}
        </div>
        <div className="text-[9.5px] uppercase tracking-wide flex items-center gap-1 mt-0.5">
          <span style={{ color: "#475569", fontWeight: 500 }}>{d.kind}</span>
          {m && <span style={{ color: "#64748b", fontWeight: 400 }} className="normal-case tracking-normal">· ${m.costUsd}/mo</span>}
          {d.privateEndpoint && (
            <span className="px-1 rounded normal-case tracking-normal" style={{ background: "#d1fae5", color: "#047857", fontWeight: 600 }}>PE</span>
          )}
          {m && sev && (
            <AlertTriangle className="h-2.5 w-2.5" style={{ color: sev === "high" ? "#dc2626" : "#f59e0b" }} />
          )}
          {m && !sev && m.secure && <ShieldCheck className="h-2.5 w-2.5" style={{ color: "#047857" }} />}
          {m && sev && !m.secure && <ShieldAlert className="h-2.5 w-2.5" style={{ color: "#dc2626" }} />}
        </div>
      </div>
    </div>
  );
}
