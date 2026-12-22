import { Handle, NodeResizer, Position, type NodeProps } from "@xyflow/react";
import { AlertTriangle, Building2, Network } from "lucide-react";

import { CLOUD_COLOR, CLOUD_LABEL } from "../stencil-catalog";
import type { Cloud } from "../types";
import { useVnetFindings } from "../validation-context";
import { worstSeverity } from "../useValidationStream";
import { InlineLabelEdit } from "../InlineLabelEdit";
import { useRename } from "../rename-context";

type VNetData = {
  label: string;          // "name · cidr" — pre-formatted by arch-to-flow
  name: string;
  role: string;
  cloud: Cloud;
  bg: string;
  border: string;
  /** Designer D3 — Azure Resource Group name. Renders as a small chip
   *  in the header. Set by ``arch-to-flow.ts`` and undefined for
   *  non-Azure VNets. */
  resourceGroup?: string;
};

export function VNetNode({ data, selected }: NodeProps) {
  const d = data as VNetData;
  const [vnetName, cidr = ""] = d.label.split(" · ");
  const cloudColor = CLOUD_COLOR[d.cloud];
  const rename = useRename();

  // Live-validation findings on this VNet (CIDR overlap, orphan, …).
  // The worst-severity drives the container border tint + a corner
  // badge so the operator's eye lands on the broken element instantly.
  const findings = useVnetFindings(d.name);
  const sev = worstSeverity(findings);
  const sevColor =
    sev === "error"   ? "#dc2626" :
    sev === "warning" ? "#f59e0b" :
                        null;
  const borderColor = selected ? "#6366f1" : sevColor ?? d.border;
  const boxShadow = selected
    ? "0 0 0 2px rgba(99,102,241,0.35), 0 1px 2px rgba(0,0,0,0.04)"
    : sev === "error"   ? "0 0 0 2px rgba(220,38,38,0.25), 0 1px 2px rgba(15,23,42,0.04)"
    : sev === "warning" ? "0 0 0 2px rgba(245,158,11,0.22), 0 1px 2px rgba(15,23,42,0.04)"
    :                     "0 1px 2px rgba(15,23,42,0.04)";

  return (
    <div
      className="w-full h-full rounded-lg relative"
      style={{
        background: d.bg,
        border: `1.5px ${selected || sevColor ? "solid" : "dashed"} ${borderColor}`,
        boxShadow,
      }}
    >
      {/* G1 #1 — Resize handles. ReactFlow's NodeResizer renders
          handles on every corner + edge midpoint while the node is
          selected. ``isVisible`` ties the handles to the React Flow
          selection state so the canvas stays clean when nothing's
          active. Min sizes prevent collapse-to-zero. */}
      <NodeResizer
        isVisible={selected}
        minWidth={280}
        minHeight={180}
        lineStyle={{ borderColor: "#6366f1", borderWidth: 1.5 }}
        handleStyle={{
          width: 8, height: 8,
          background: "#fff",
          borderColor: "#6366f1",
          borderWidth: 1.5,
        }}
      />
      {/* Live-validation badge on the VNet container. Top-right, so
          it sits alongside the existing cloud chip + role pill in the
          header without colliding with service nodes inside. */}
      {findings.length > 0 && (
        <span
          className="absolute -top-2 -right-2 z-10 inline-flex items-center gap-0.5 rounded-full px-1.5 py-0.5 text-[10px] font-semibold text-white shadow-md"
          style={{ background: sevColor ?? "#2563eb" }}
          title={
            findings.map((f) => `[${f.severity}] ${f.code}: ${f.message}`).join("\n")
          }
          aria-label={`${findings.length} validation ${sev ?? "finding"}${findings.length === 1 ? "" : "s"} on VNet ${d.name}`}
        >
          <AlertTriangle className="h-2.5 w-2.5" />
          {findings.length}
        </span>
      )}
      <div className="flex items-center gap-2 px-2.5 py-1.5">
        {/* Cloud chip — Azure blue / AWS orange / GCP blue */}
        <span
          className="shrink-0 px-1.5 py-0.5 rounded text-[9px] font-extrabold uppercase tracking-wider"
          style={{ background: cloudColor, color: "white" }}
          title={`${CLOUD_LABEL[d.cloud]} network`}
        >
          {CLOUD_LABEL[d.cloud]}
        </span>
        <div
          className="shrink-0 w-5 h-5 rounded flex items-center justify-center"
          style={{ background: "white", border: `1.5px solid ${d.border}` }}
        >
          <Network className="h-3 w-3" style={{ color: d.border }} />
        </div>
        <span
          className="text-[13px] truncate"
          // Dark colour + medium weight (not bold). White chip
          // background so the name reads cleanly on the VNet's
          // pastel tint without needing extreme font weight.
          style={{
            color: "#0f172a",
            fontWeight: 600,
            background: "rgba(255,255,255,0.92)",
            padding: "1px 8px",
            borderRadius: "6px",
            border: "1px solid rgba(15,23,42,0.10)",
          }}
        >
          {rename.enabled ? (
            <InlineLabelEdit
              value={vnetName}
              onCommit={(next) => rename.renameVNet(d.name, next)}
              className="text-[13px]"
            />
          ) : vnetName}
        </span>
        {cidr && (
          <span
            className="ml-auto px-1.5 py-0.5 rounded text-[9px] font-mono font-medium"
            style={{
              background: "rgba(255,255,255,0.85)",
              border: `1px solid ${d.border}40`,
              color: d.border,
            }}
          >
            {cidr}
          </span>
        )}
        <span className="px-1.5 py-0.5 rounded-full text-[9px] font-semibold uppercase tracking-wide" style={{ background: d.border, color: "white" }}>
          {d.role}
        </span>
      </div>
      {/* Designer D3 — Azure Resource Group chip. Sits in a second
          line under the cloud/role/cidr row so the header doesn't
          get crowded. Cloud-aware: only renders for Azure VNets
          that have an RG binding. */}
      {d.cloud === "azure" && d.resourceGroup && (
        <div className="px-2.5 pb-1 -mt-0.5 flex items-center gap-1">
          <span
            className="inline-flex items-center gap-1 px-1.5 py-0.5 rounded text-[9.5px] font-medium"
            style={{ background: "rgba(2,108,194,0.10)", color: "#026CC2" }}
            title={`Azure Resource Group: ${d.resourceGroup}`}
          >
            <Building2 className="h-2.5 w-2.5" />
            {d.resourceGroup}
          </span>
        </div>
      )}

      <Handle type="source" position={Position.Top} id="t" style={handleStyle} />
      <Handle type="target" position={Position.Top} id="t-in" style={handleStyle} />
      <Handle type="source" position={Position.Right} id="r" style={handleStyle} />
      <Handle type="target" position={Position.Right} id="r-in" style={handleStyle} />
      <Handle type="source" position={Position.Bottom} id="b" style={handleStyle} />
      <Handle type="target" position={Position.Bottom} id="b-in" style={handleStyle} />
      <Handle type="source" position={Position.Left} id="l" style={handleStyle} />
      <Handle type="target" position={Position.Left} id="l-in" style={handleStyle} />
    </div>
  );
}

const handleStyle: React.CSSProperties = {
  width: 8,
  height: 8,
  background: "#fff",
  border: "1.5px solid #64748b",
};
