// Read-only embed of the architecture canvas — reuses the EXACT same
// React Flow + node renderers as the Architecture Studio + the
// /share view. The diagram in the Executive Brief / docs is now
// visually identical to what the user sees on the canvas: same hub /
// spoke layout, same service cards (with cost + status badges), same
// connection edges, same region pills.
//
// All interaction is locked: no drag, no select, no connect, no
// double-click rename. The diagram auto-fits to the available
// container on mount, and re-fits when the arch changes.
//
// Sizing: the parent supplies a fixed height (default 520px). The
// canvas auto-zooms to fit. For print, the parent can grow the
// container; React Flow will continue to fit.

import { useMemo } from "react";
import { Background, ReactFlow, ReactFlowProvider } from "@xyflow/react";
import "@xyflow/react/dist/style.css";

import { archToFlow } from "../../components/arch-editor/arch-to-flow";
import { ServiceNode } from "../../components/arch-editor/nodes/ServiceNode";
import { VNetNode } from "../../components/arch-editor/nodes/VNetNode";
import { SubnetNode } from "../../components/arch-editor/nodes/SubnetNode";
import { RegionNode } from "../../components/arch-editor/nodes/RegionNode";
import { ExternalNode } from "../../components/arch-editor/nodes/ExternalNode";
import { ResourceGroupNode } from "../../components/arch-editor/nodes/ResourceGroupNode";
import { AnnotationNode } from "../../components/arch-editor/nodes/AnnotationNode";
import type { NetworkArchitecture } from "../../components/arch-editor/types";

const NODE_TYPES = {
  region:     RegionNode,
  rg:         ResourceGroupNode,
  vnet:       VNetNode,
  subnet:     SubnetNode,
  service:    ServiceNode,
  external:   ExternalNode,
  annotation: AnnotationNode,
};

interface Props {
  arch: NetworkArchitecture;
  /** Pixel height of the canvas container. Default 520. Print CSS
   *  can override this via a class so the diagram grows for PDF. */
  height?: number;
  /** Background dot grid visibility. Off for embedded contexts where
   *  the surrounding Card already provides a frame. */
  showGrid?: boolean;
  /** Allow pan + scroll-to-zoom inside the embed. Off by default so
   *  page scroll doesn't get hijacked. */
  interactive?: boolean;
}

export default function CanvasPreview({ arch, height = 520, showGrid = true, interactive = false }: Props) {
  return (
    <ReactFlowProvider>
      <PreviewInner arch={arch} height={height} showGrid={showGrid} interactive={interactive} />
    </ReactFlowProvider>
  );
}

function PreviewInner({ arch, height, showGrid, interactive }: Required<Props>) {
  // archToFlow is the same converter the Studio uses, so the layout
  // + parent/child grouping + edges all match the live canvas.
  const flow = useMemo(() => archToFlow(arch), [arch]);
  // A stable key keyed on the diagram's overall shape forces React Flow
  // to refit when the architecture changes (adding a VNet shouldn't
  // leave the camera parked on the old bounds).
  const fitKey = useMemo(
    () => `${arch.vnets.length}-${arch.vnets.reduce((n, v) => n + v.subnets.length, 0)}-${arch.connections.length}`,
    [arch],
  );

  return (
    <div
      className="canvas-preview rounded-md border border-border bg-card/30 overflow-hidden"
      style={{ height: `${height}px` }}
    >
      <ReactFlow
        key={fitKey}
        nodes={flow.nodes}
        edges={flow.edges}
        nodeTypes={NODE_TYPES}
        nodesDraggable={false}
        nodesConnectable={false}
        elementsSelectable={false}
        panOnDrag={interactive}
        panOnScroll={false}
        zoomOnScroll={interactive}
        zoomOnPinch={interactive}
        zoomOnDoubleClick={false}
        preventScrolling={interactive}
        minZoom={0.1}
        maxZoom={2}
        fitView
        fitViewOptions={{ padding: 0.18, maxZoom: 1.1 }}
        proOptions={{ hideAttribution: true }}
      >
        {showGrid && <Background gap={16} size={1} />}
      </ReactFlow>
    </div>
  );
}
