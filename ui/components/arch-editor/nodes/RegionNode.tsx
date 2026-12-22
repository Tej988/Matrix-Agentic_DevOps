import type { NodeProps } from "@xyflow/react";
import { MapPin } from "lucide-react";

export function RegionNode({ data }: NodeProps) {
  const label = (data as { label: string }).label;
  return (
    <div
      className="w-full h-full rounded-lg pointer-events-auto"
      style={{
        background:
          "linear-gradient(180deg, rgba(241,245,249,0.65) 0%, rgba(241,245,249,0.30) 100%)",
        border: "1px solid #cbd5e1",
        boxShadow: "0 1px 0 rgba(15,23,42,0.04) inset",
      }}
    >
      <div className="flex items-center gap-1.5 px-3 py-1.5">
        <MapPin className="h-3 w-3 text-slate-500" />
        <span className="text-[11px] font-semibold uppercase tracking-wide text-slate-600 dark:text-slate-300">
          {label}
        </span>
      </div>
    </div>
  );
}
