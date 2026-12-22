// Floating layer-toggle bar (top-right of the canvas, below the StudioTopBar
// status pills). Lets users isolate a topology layer (Network / Security /
// Compute / Data / Observability / GitOps). Selection persists in localStorage.
import { useEffect, useState } from "react";
import { Layers as LayersIcon, Network, ShieldCheck, Cpu, Database, Activity, GitBranch, Eye } from "lucide-react";
import { LAYERS, type Layer } from "./layers";

const LKEY = "mado.studio.layer.v1";

const ICON: Record<Layer, React.ComponentType<{ className?: string }>> = {
  all: Eye,
  network: Network,
  security: ShieldCheck,
  compute: Cpu,
  data: Database,
  observability: Activity,
  gitops: GitBranch,
};

export function useLayer(): [Layer, (l: Layer) => void] {
  const [layer, setLayer] = useState<Layer>(() => {
    try { return (localStorage.getItem(LKEY) as Layer) || "all"; } catch { return "all"; }
  });
  useEffect(() => { try { localStorage.setItem(LKEY, layer); } catch { /* ignore */ } }, [layer]);
  return [layer, setLayer];
}

export function CanvasOverlayBar({ layer, setLayer }: { layer: Layer; setLayer: (l: Layer) => void }) {
  return (
    <div className="absolute top-12 left-2 z-10 inline-flex items-center rounded-md border border-border bg-card/95 backdrop-blur shadow-sm">
      <span className="px-2 py-1.5 text-[10px] font-semibold uppercase tracking-wider text-muted-foreground border-r border-border inline-flex items-center gap-1">
        <LayersIcon className="h-3 w-3" /> Layer
      </span>
      {LAYERS.map((l) => {
        const Icon = ICON[l.id];
        const active = layer === l.id;
        return (
          <button
            key={l.id}
            onClick={() => setLayer(l.id)}
            title={l.label}
            className={`inline-flex items-center gap-1 px-2 py-1.5 text-[11px] font-medium transition-colors border-r border-border last:border-r-0 ${active ? "bg-status-purple/10 text-status-purple" : "text-muted-foreground hover:bg-secondary hover:text-foreground"}`}
          >
            <Icon className="h-3 w-3" /> {l.label}
          </button>
        );
      })}
    </div>
  );
}
