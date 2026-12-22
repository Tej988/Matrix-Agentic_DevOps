import { NodeResizer, type NodeProps } from "@xyflow/react";
import { AlertTriangle } from "lucide-react";

import type { SubnetPurpose } from "../types";
import { useSubnetFindings } from "../validation-context";
import { worstSeverity } from "../useValidationStream";
import { InlineLabelEdit } from "../InlineLabelEdit";
import { useRename } from "../rename-context";

type SubnetData = {
  label: string;
  name: string;
  purpose: SubnetPurpose;
  /** Arch-to-flow already threads (vnet, subnet) coordinates through
   *  ServiceData — we use the same convention here so subnet findings
   *  attach to the right element. */
  vnetName?: string;
  subnetName?: string;
};

const PURPOSE_TINT: Record<SubnetPurpose, string> = {
  app: "#1d4ed8",
  data: "#6d28d9",
  "private-endpoint": "#16a34a",
  firewall: "#dc2626",
  gateway: "#0ea5e9",
  "ai-foundry": "#be185d",
  shared: "#475569",
  management: "#a16207",
};

export function SubnetNode({ data, selected }: NodeProps) {
  const d = data as SubnetData;
  const [subnetName, cidr = ""] = d.label.split(" · ");
  const tint = PURPOSE_TINT[d.purpose] ?? "#475569";
  const rename = useRename();

  const findings = useSubnetFindings(d.vnetName ?? "", d.subnetName ?? "");
  const sev = worstSeverity(findings);
  const sevColor =
    sev === "error"   ? "#dc2626" :
    sev === "warning" ? "#f59e0b" :
                        null;

  return (
    <div
      className="w-full h-full rounded relative"
      style={{
        // Solid white (was rgba(...,0.72) — the alpha let the parent VNet's
        // tinted background bleed through the subnet's text, washing out
        // names + CIDRs to a near-unreadable grey. Solid keeps the text
        // crisp on every tint.
        background: "rgba(255,255,255,0.96)",
        border:
          selected ? "1px solid #6366f1" :
          sevColor ? `1px solid ${sevColor}` :
                     "1px dashed #cbd5e1",
        boxShadow:
          sev === "error"   ? "0 0 0 1.5px rgba(220,38,38,0.18)" :
          sev === "warning" ? "0 0 0 1.5px rgba(245,158,11,0.18)" :
                              undefined,
      }}
    >
      {/* G1 #1 — Resize handles. Smaller min size than VNet since
          subnets are typically narrower. */}
      <NodeResizer
        isVisible={selected}
        minWidth={200}
        minHeight={80}
        lineStyle={{ borderColor: "#6366f1", borderWidth: 1.5 }}
        handleStyle={{
          width: 6, height: 6,
          background: "#fff",
          borderColor: "#6366f1",
          borderWidth: 1.5,
        }}
      />
      <div className="flex items-center gap-1.5 px-2 py-1">
        <span
          className="font-mono text-[9.5px] uppercase tracking-wider px-1.5 py-0.5 rounded"
          style={{ background: `${tint}24`, color: tint, fontWeight: 600 }}
        >
          {d.purpose}
        </span>
        {/* Dark colour for readability, medium weight (not bold). */}
        <span
          className="text-[11px] truncate"
          style={{ color: "#0f172a", fontWeight: 500 }}
        >
          {rename.enabled && d.vnetName && d.subnetName ? (
            <InlineLabelEdit
              value={subnetName}
              onCommit={(next) => rename.renameSubnet(d.vnetName!, d.subnetName!, next)}
              className="text-[11px]"
            />
          ) : subnetName}
        </span>
        {cidr && (
          <span
            className="ml-auto text-[9.5px] font-mono"
            style={{ color: "#475569", fontWeight: 500 }}
          >
            {cidr}
          </span>
        )}
        {/* Live-validation finding pip — beside the cidr, on the right.
            Inline rather than absolute-positioned because the subnet
            header is small + needs to stay clickable. */}
        {findings.length > 0 && (
          <span
            className="inline-flex items-center gap-0.5 rounded px-1 py-px text-[9px] font-semibold text-white"
            style={{ background: sevColor ?? "#2563eb" }}
            title={
              findings.map((f) => `[${f.severity}] ${f.code}: ${f.message}`).join("\n")
            }
            aria-label={`${findings.length} validation ${sev ?? "finding"}${findings.length === 1 ? "" : "s"} on subnet ${d.name}`}
          >
            <AlertTriangle className="h-2 w-2" />
            {findings.length}
          </span>
        )}
      </div>
    </div>
  );
}
