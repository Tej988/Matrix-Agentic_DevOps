import { Handle, Position, type NodeProps } from "@xyflow/react";
import { Globe, Server } from "lucide-react";

type ExtData = { name: string };

export function ExternalNode({ data, selected }: NodeProps) {
  const d = data as ExtData;
  const isInternet = d.name === "internet";
  const Icon = isInternet ? Globe : Server;
  const fg = isInternet ? "#0ea5e9" : "#64748b";
  return (
    <div
      className="w-full h-full rounded-full flex flex-col items-center justify-center relative"
      style={{
        background: "rgba(241,245,249,0.95)",
        border: `2px ${selected ? "solid" : "solid"} ${fg}`,
        boxShadow: selected ? "0 0 0 2px rgba(99,102,241,0.35)" : undefined,
      }}
    >
      <Icon className="h-5 w-5" style={{ color: fg }} />
      <div className="text-[10px] font-semibold mt-0.5" style={{ color: fg }}>
        {d.name}
      </div>
      <Handle type="source" position={Position.Bottom} id="b" style={handleStyle} />
      <Handle type="target" position={Position.Bottom} id="b-in" style={handleStyle} />
      <Handle type="source" position={Position.Top} id="t" style={handleStyle} />
      <Handle type="target" position={Position.Top} id="t-in" style={handleStyle} />
    </div>
  );
}

const handleStyle: React.CSSProperties = {
  width: 8,
  height: 8,
  background: "#fff",
  border: "1.5px solid #64748b",
};
