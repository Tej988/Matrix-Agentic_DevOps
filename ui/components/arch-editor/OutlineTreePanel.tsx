// Architecture outline tree — G6 #29.
//
// A collapsible left panel showing the architecture as a hierarchical
// tree: Region → VNet → Subnet → Service. Click any node → select it
// + fly the viewport to it. Same vocabulary as Cmd-K search, but
// permanent + structural — useful when you're navigating a large
// architecture and want a stable mental map.
//
// Three reasons this exists as a separate component (not a drawer
// tab):
//   • The drawer doesn't currently know about the arch — keeping
//     it pure (palette of stencils only) avoids a prop-drilling
//     refactor.
//   • A separate panel can be opened ALONGSIDE the drawer.
//   • Future: this becomes the home for selection + group operations
//     (multi-select via tree, drag-to-reparent via tree).
import { useState } from "react";
import { useReactFlow } from "@xyflow/react";
import {
  ChevronDown, ChevronRight, MapPin, Network, Layers, Cpu, X,
} from "lucide-react";

import type { NetworkArchitecture, Selection } from "./types";


export interface OutlineTreePanelProps {
  arch: NetworkArchitecture;
  selection: Selection;
  onSelect: (s: Selection) => void;
  onClose: () => void;
}


export function OutlineTreePanel({
  arch, selection, onSelect, onClose,
}: OutlineTreePanelProps) {
  const { setCenter, getNode } = useReactFlow();
  // Per-VNet + per-subnet expansion state. Defaults to "expand
  // everything" so the user immediately sees their tree.
  const [expanded, setExpanded] = useState<Set<string>>(() => {
    const s = new Set<string>();
    for (const v of arch.vnets) {
      s.add(`vnet::${v.name}`);
      for (const sn of v.subnets) s.add(`subnet::${v.name}::${sn.name}`);
    }
    return s;
  });
  const toggle = (key: string): void => {
    setExpanded((cur) => {
      const next = new Set(cur);
      if (next.has(key)) next.delete(key);
      else next.add(key);
      return next;
    });
  };

  // Group VNets by region — matches the canvas layout.
  const byRegion = new Map<string, typeof arch.vnets>();
  for (const v of arch.vnets) {
    const list = byRegion.get(v.region) ?? [];
    list.push(v);
    byRegion.set(v.region, list);
  }

  const flyTo = (flowNodeId: string): void => {
    const node = getNode(flowNodeId);
    if (!node) return;
    const cx = node.position.x + (node.measured?.width ?? node.width ?? 0) / 2;
    const cy = node.position.y + (node.measured?.height ?? node.height ?? 0) / 2;
    setCenter(cx, cy, { zoom: 1.1, duration: 350 });
  };

  const pickVnet = (v: { name: string }): void => {
    const sel: Selection = { kind: "vnet", vnetName: v.name };
    onSelect(sel);
    flyTo(`vnet::${v.name}`);
  };
  const pickSubnet = (vName: string, sn: { name: string }): void => {
    const sel: Selection = { kind: "subnet", vnetName: vName, subnetName: sn.name };
    onSelect(sel);
    flyTo(`subnet::${vName}::${sn.name}`);
  };
  const pickService = (vName: string, sName: string, idx: number): void => {
    const sel: Selection = { kind: "service", vnetName: vName, subnetName: sName, serviceIndex: idx };
    onSelect(sel);
    flyTo(`svc::${vName}::${sName}::${idx}`);
  };

  return (
    <div className="flex flex-col h-full bg-card border-r border-border w-56 shrink-0">
      <header className="flex items-center gap-2 px-3 py-2 border-b border-border">
        <Layers className="h-3.5 w-3.5 text-status-purple" />
        <span className="text-[11px] font-semibold uppercase tracking-wide flex-1">Outline</span>
        <button
          onClick={onClose}
          className="text-muted-foreground hover:text-foreground"
          title="Hide outline"
        >
          <X className="h-3.5 w-3.5" />
        </button>
      </header>
      <div className="flex-1 overflow-y-auto py-1 text-xs">
        {arch.vnets.length === 0 && (
          <div className="px-3 py-6 text-center text-muted-foreground text-[11px]">
            No VNets yet. Drag a container from the palette to start.
          </div>
        )}
        {Array.from(byRegion.entries()).map(([region, vnets]) => (
          <div key={`region-${region}`} className="mb-1">
            <div className="flex items-center gap-1.5 px-2 py-1 text-[10px] uppercase tracking-wider text-muted-foreground">
              <MapPin className="h-2.5 w-2.5" />
              {region}
              <span className="ml-auto">{vnets.length}</span>
            </div>
            {vnets.map((v) => {
              const vKey = `vnet::${v.name}`;
              const isVnetExpanded = expanded.has(vKey);
              const isSelectedVnet = selection?.kind === "vnet" && selection.vnetName === v.name;
              return (
                <div key={v.name}>
                  <div
                    className={
                      "flex items-center gap-1 pl-3 pr-2 py-1 cursor-pointer hover:bg-secondary/60 " +
                      (isSelectedVnet ? "bg-status-purple/10 text-status-purple" : "")
                    }
                  >
                    <button onClick={() => toggle(vKey)} className="text-muted-foreground hover:text-foreground">
                      {isVnetExpanded ? <ChevronDown className="h-3 w-3" /> : <ChevronRight className="h-3 w-3" />}
                    </button>
                    <button
                      onClick={() => pickVnet(v)}
                      className="flex items-center gap-1.5 flex-1 min-w-0 text-left"
                    >
                      <Network className="h-3 w-3 shrink-0" />
                      <span className="truncate font-medium">{v.name}</span>
                    </button>
                  </div>
                  {isVnetExpanded && v.subnets.map((sn) => {
                    const sKey = `subnet::${v.name}::${sn.name}`;
                    const isSubnetExpanded = expanded.has(sKey);
                    const isSelectedSubnet =
                      selection?.kind === "subnet" &&
                      selection.vnetName === v.name &&
                      selection.subnetName === sn.name;
                    return (
                      <div key={sn.name}>
                        <div
                          className={
                            "flex items-center gap-1 pl-6 pr-2 py-1 cursor-pointer hover:bg-secondary/60 " +
                            (isSelectedSubnet ? "bg-status-purple/10 text-status-purple" : "")
                          }
                        >
                          <button onClick={() => toggle(sKey)} className="text-muted-foreground hover:text-foreground">
                            {isSubnetExpanded ? <ChevronDown className="h-3 w-3" /> : <ChevronRight className="h-3 w-3" />}
                          </button>
                          <button
                            onClick={() => pickSubnet(v.name, sn)}
                            className="flex items-center gap-1.5 flex-1 min-w-0 text-left"
                          >
                            <Layers className="h-3 w-3 shrink-0" />
                            <span className="truncate">{sn.name}</span>
                          </button>
                        </div>
                        {isSubnetExpanded && sn.services.map((svc, k) => {
                          const isSelected =
                            selection?.kind === "service" &&
                            selection.vnetName === v.name &&
                            selection.subnetName === sn.name &&
                            selection.serviceIndex === k;
                          return (
                            <button
                              key={k}
                              onClick={() => pickService(v.name, sn.name, k)}
                              className={
                                "w-full flex items-center gap-1.5 pl-10 pr-2 py-1 cursor-pointer hover:bg-secondary/60 text-left " +
                                (isSelected ? "bg-status-purple/10 text-status-purple" : "")
                              }
                            >
                              <Cpu className="h-3 w-3 shrink-0 text-muted-foreground" />
                              <span className="truncate">{svc.name}</span>
                              <span className="ml-auto text-[9px] uppercase tracking-wider text-muted-foreground">
                                {svc.kind}
                              </span>
                            </button>
                          );
                        })}
                      </div>
                    );
                  })}
                </div>
              );
            })}
          </div>
        ))}
      </div>
      <div className="px-3 py-2 border-t border-border text-[10px] text-muted-foreground">
        Click to select + fly. ⌘K opens fuzzy search.
      </div>
    </div>
  );
}
