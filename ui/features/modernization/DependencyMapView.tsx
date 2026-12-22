// Modernization Discovery — Dependency map. Groups nodes into vertical lanes
// by layer (presentation → application → integration → data → security →
// ai → observability → platform) and lists the inferred edges below.
import { ArrowRight, Network, AlertTriangle } from "lucide-react";
import type { DependencyMap, DepMapNode } from "./types";

const LAYER_ORDER = ["presentation", "application", "integration", "data", "security", "ai", "observability", "platform"];

const KIND_COLOR: Record<string, string> = {
  user: "#475569",
  ingress: "#0ea5e9",
  compute: "#8b5cf6",
  data: "#0078d4",
  storage: "#22c55e",
  network: "#475569",
  security: "#ef4444",
  integration: "#f59e0b",
  ai: "#a855f7",
  monitoring: "#10b981",
  other: "#94a3b8",
};

export function DependencyMapView({ depMap }: { depMap: DependencyMap }) {
  const byLayer = new Map<string, DepMapNode[]>();
  for (const n of depMap.nodes) {
    const arr = byLayer.get(n.layer) ?? [];
    arr.push(n);
    byLayer.set(n.layer, arr);
  }
  const orderedLayers = LAYER_ORDER.filter((l) => byLayer.has(l)).concat(
    [...byLayer.keys()].filter((l) => !LAYER_ORDER.includes(l)),
  );

  return (
    <div className="max-w-6xl">
      <div className="mb-5">
        <h2 className="text-base font-semibold flex items-center gap-2"><Network className="h-4 w-4 text-status-purple" /> Dependency map</h2>
        <p className="text-xs text-muted-foreground mt-1">{depMap.nodes.length} components · {depMap.edges.length} edges across {orderedLayers.length} layers.</p>
      </div>

      <div className="grid gap-3 mb-6" style={{ gridTemplateColumns: `repeat(${orderedLayers.length}, minmax(140px, 1fr))` }}>
        {orderedLayers.map((layer) => {
          const nodes = byLayer.get(layer) ?? [];
          return (
            <div key={layer} className="rounded-md border border-border bg-background p-2 min-h-[180px]">
              <div className="text-[10px] uppercase tracking-wider text-muted-foreground mb-2 text-center">{layer}</div>
              <div className="space-y-1.5">
                {nodes.map((n) => (
                  <div key={n.id} className="rounded border border-border bg-card p-2 text-xs">
                    <div className="flex items-center gap-1.5">
                      <span className="h-1.5 w-1.5 rounded-full shrink-0" style={{ background: KIND_COLOR[n.type] ?? KIND_COLOR.other }} />
                      <span className="font-medium truncate">{n.label}</span>
                    </div>
                    {n.technology && <div className="text-[10px] text-muted-foreground truncate mt-0.5">{n.technology}</div>}
                  </div>
                ))}
              </div>
            </div>
          );
        })}
      </div>

      <div className="grid lg:grid-cols-2 gap-5">
        <div>
          <h3 className="text-xs font-semibold uppercase tracking-wider text-muted-foreground mb-2">Inferred edges</h3>
          {depMap.edges.length === 0 ? (
            <div className="text-xs text-muted-foreground">No edges inferred.</div>
          ) : (
            <ul className="space-y-1 max-h-80 overflow-y-auto">
              {depMap.edges.map((e, i) => {
                const fromLabel = depMap.nodes.find((n) => n.id === e.from)?.label ?? e.from;
                const toLabel = depMap.nodes.find((n) => n.id === e.to)?.label ?? e.to;
                return (
                  <li key={i} className="flex items-center gap-2 text-xs px-2.5 py-1.5 rounded border border-border bg-background">
                    <span className="truncate flex-1 text-right">{fromLabel}</span>
                    <ArrowRight className="h-3 w-3 text-muted-foreground shrink-0" />
                    <span className="truncate flex-1">{toLabel}</span>
                    <span className="text-[10px] uppercase tracking-wider text-muted-foreground shrink-0">{e.label ?? e.kind}</span>
                  </li>
                );
              })}
            </ul>
          )}
        </div>
        <div>
          <h3 className="text-xs font-semibold uppercase tracking-wider text-muted-foreground mb-2 flex items-center gap-1.5"><AlertTriangle className="h-3.5 w-3.5 text-status-warning" /> Assumptions</h3>
          <ul className="space-y-1.5">
            {depMap.assumptions.map((a, i) => <li key={i} className="text-xs text-muted-foreground leading-relaxed">• {a}</li>)}
          </ul>
        </div>
      </div>
    </div>
  );
}
