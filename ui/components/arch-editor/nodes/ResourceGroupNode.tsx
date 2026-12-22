// Azure Resource Group as a visual container — G4 #19.
//
// Wraps every VNet that shares the same ``resource_group`` field
// (set in D3). Rendered behind VNets via a lower zIndex so the
// existing Region → VNet → Subnet → Service hierarchy stays
// intact; this is a purely-visual overlay computed in arch-to-flow.
//
// Visual vocabulary: an Azure-blue tinted container with a
// ``Building2`` icon + the RG name in the header. Subtle enough
// that it reads as "scope" not "noise."
import type { NodeProps } from "@xyflow/react";
import { Building2 } from "lucide-react";

interface ResourceGroupData {
  name: string;
  region: string;
  vnetCount: number;
}


export function ResourceGroupNode({ data, selected }: NodeProps) {
  const d = data as unknown as ResourceGroupData;
  return (
    <div
      className="w-full h-full rounded-lg pointer-events-auto"
      style={{
        background: "linear-gradient(180deg, rgba(2,108,194,0.06) 0%, rgba(2,108,194,0.02) 100%)",
        border: `1.5px ${selected ? "solid" : "dashed"} ${selected ? "#6366f1" : "rgba(2,108,194,0.45)"}`,
        boxShadow: selected
          ? "0 0 0 2px rgba(99,102,241,0.30)"
          : "0 1px 2px rgba(15,23,42,0.04)",
      }}
    >
      <div className="flex items-center gap-1.5 px-3 py-1.5">
        <Building2 className="h-3 w-3" style={{ color: "#026CC2" }} />
        <span
          className="text-[11px] font-semibold uppercase tracking-wide"
          style={{ color: "#026CC2" }}
        >
          {d.name}
        </span>
        <span className="text-[10px] uppercase tracking-wide text-muted-foreground">
          · {d.vnetCount} {d.vnetCount === 1 ? "VNet" : "VNets"}
        </span>
      </div>
    </div>
  );
}
