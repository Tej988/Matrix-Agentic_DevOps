// Pipeline Studio v2 — visual drag-drop canvas (ReactFlow).
//
// Layout (3-column):
//   ┌──────────┬─────────────────────────────────┬────────────────┐
//   │          │                                 │                │
//   │ Palette  │           Canvas                │  Config drawer │
//   │ (groups) │                                 │  (selected     │
//   │          │                                 │   node)        │
//   └──────────┴─────────────────────────────────┴────────────────┘
//
// Palette items drag onto the canvas at the drop position. Nodes
// are sequential by default; right-click on an edge cycles the
// edge kind (on-success / on-failure / parallel / default).
// State persists via pipeline-canvas-store keyed by project id.
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  ReactFlow, ReactFlowProvider, Controls, Background,
  addEdge, applyEdgeChanges, applyNodeChanges,
  MarkerType,
  type Connection, type Edge, type EdgeChange, type Node, type NodeChange,
} from "@xyflow/react";
import "@xyflow/react/dist/style.css";
import {
  Save, RotateCcw, Sparkles, Network as NetworkIcon, ShieldCheck, FileCode, Trash2,
  CheckCircle2,
} from "lucide-react";

import { useActiveProject, useActiveArchitecture } from "../../lib/projects";
import { Button } from "../../components/ui/button";
import { useToast } from "../../components/ui/toast";
import {
  PIPELINE_CATEGORIES, PIPELINE_NODES, type PipelineCategory, type PipelineNodeDef, categoryAccent, nodeByKey,
} from "./node-catalog";
import {
  type CanvasNode, type CanvasEdge, type EdgeKind,
  saveCanvas, useCanvas, nextNodeId, makeNodeFromDef, defFor,
  seedCanonicalCiCd, seedInfraPipeline, seedSecOpsPipeline,
} from "./pipeline-canvas-store";


// ─── ReactFlow node renderer (catalog-driven) ───────────────────────

interface FlowNodeData {
  /** Catalog key — drives icon / label / blocking flag. */
  catalogKey: string;
  /** Form values for the right drawer. */
  config: Record<string, string | boolean>;
  /** Drives the left accent stripe colour. */
  accent: string;
  /** Hover for full blurb. */
  blurb: string;
  // ReactFlow types `Node.data` as `Record<string, unknown>`. Without
  // this index signature, `as FlowNodeData` is structurally rejected.
  [key: string]: unknown;
}


function PipelineNodeView({ data }: { data: FlowNodeData }) {
  const def = nodeByKey(data.catalogKey);
  if (!def) return null;
  const Icon = def.icon;
  return (
    <div
      className="relative overflow-hidden rounded-lg border bg-card px-3 py-2 shadow-sm min-w-[180px]"
      style={{
        borderColor: `color-mix(in oklab, ${data.accent} 30%, var(--color-border))`,
      }}
      title={def.blurb}
    >
      <span
        aria-hidden
        className="absolute left-0 top-2 bottom-2 w-[3px] rounded-r"
        style={{ background: data.accent, opacity: 0.85 }}
      />
      <div className="flex items-center gap-2 pl-1">
        <span
          className="inline-flex h-6 w-6 items-center justify-center rounded ring-1 shrink-0"
          style={{
            background: `color-mix(in oklab, ${data.accent} 14%, transparent)`,
            borderColor: `color-mix(in oklab, ${data.accent} 30%, transparent)`,
            color: data.accent,
          }}
        >
          <Icon className="h-3.5 w-3.5" />
        </span>
        <div className="min-w-0">
          <div className="text-[12px] font-semibold leading-tight truncate">{def.label}</div>
          <div className="text-[10.5px] text-muted-foreground capitalize">{def.category}</div>
        </div>
        {def.blocking && (
          <span
            className="ml-auto text-[8.5px] font-bold uppercase tracking-[0.18em] px-1 py-px rounded"
            style={{
              background: `color-mix(in oklab, var(--color-status-warning) 14%, transparent)`,
              color: "var(--color-status-warning)",
            }}
            title="Pipeline blocks on failure of this stage."
          >
            BLOCK
          </span>
        )}
      </div>
    </div>
  );
}


const NODE_TYPES = { pipeline: PipelineNodeView };


// ─── Edge styling per kind ─────────────────────────────────────────

function edgeStyle(kind: EdgeKind): { stroke: string; strokeDasharray?: string; strokeWidth: number } {
  switch (kind) {
    case "on-success": return { stroke: "var(--color-status-pass)",    strokeWidth: 1.75 };
    case "on-failure": return { stroke: "var(--color-status-fail)",    strokeWidth: 1.75, strokeDasharray: "5 4" };
    case "parallel":   return { stroke: "var(--color-status-info)",    strokeWidth: 1.5,  strokeDasharray: "2 3" };
    case "default":
    default:           return { stroke: "var(--color-muted-foreground)", strokeWidth: 1.25 };
  }
}


function applyEdgeStyle(e: CanvasEdge): Edge {
  const { stroke, strokeWidth, strokeDasharray } = edgeStyle(e.kind);
  return {
    id: e.id,
    source: e.source,
    target: e.target,
    type: "smoothstep",
    style: { stroke, strokeWidth, strokeDasharray },
    markerEnd: { type: MarkerType.ArrowClosed, color: stroke, width: 14, height: 14 },
    data: { kind: e.kind },
    label: e.kind === "default" ? undefined : e.kind,
    labelStyle: { fontSize: 9, fontWeight: 700, fill: stroke },
    labelBgStyle: { fill: "var(--color-card)", fillOpacity: 0.92, stroke, strokeWidth: 0.6 },
    labelBgPadding: [3, 2],
    labelBgBorderRadius: 4,
  };
}


// ─── Main component ─────────────────────────────────────────────────

export function PipelineCanvas() {
  return (
    <ReactFlowProvider>
      <CanvasInner />
    </ReactFlowProvider>
  );
}


function CanvasInner() {
  const project = useActiveProject();
  const arch = useActiveArchitecture();
  const toast = useToast();
  const canvasId = project?.id ?? null;
  const stored = useCanvas(canvasId);

  // Local working copy — flushed to store on Save / Delete / Generate.
  const [nodes, setNodes] = useState<Node[]>([]);
  const [edges, setEdges] = useState<Edge[]>([]);
  const [selectedNode, setSelectedNode] = useState<Node | null>(null);
  const [dirty, setDirty] = useState(false);

  // Hydrate from persisted canvas. Re-runs when the project changes.
  useEffect(() => {
    if (!stored) {
      setNodes([]);
      setEdges([]);
      setSelectedNode(null);
      setDirty(false);
      return;
    }
    setNodes(stored.nodes.map((n) => toFlowNode(n)));
    setEdges(stored.edges.map((e) => applyEdgeStyle(e)));
    setSelectedNode(null);
    setDirty(false);
  }, [stored?.id, stored?.updatedAt]);

  const onNodesChange = useCallback((changes: NodeChange[]) => {
    setNodes((nds) => applyNodeChanges(changes, nds));
    if (changes.some((c) => c.type === "position" || c.type === "remove")) setDirty(true);
  }, []);

  const onEdgesChange = useCallback((changes: EdgeChange[]) => {
    setEdges((eds) => applyEdgeChanges(changes, eds));
    if (changes.some((c) => c.type === "remove")) setDirty(true);
  }, []);

  const onConnect = useCallback((conn: Connection) => {
    if (!conn.source || !conn.target) return;
    const edge: CanvasEdge = {
      id: `e_${conn.source}_${conn.target}_${Date.now()}`,
      source: conn.source,
      target: conn.target,
      kind: "on-success",
    };
    setEdges((eds) => addEdge(applyEdgeStyle(edge), eds));
    setDirty(true);
  }, []);

  // Right-click / Alt-click an edge to cycle its kind.
  const cycleEdgeKind = useCallback((edgeId: string) => {
    setEdges((eds) =>
      eds.map((e) => {
        if (e.id !== edgeId) return e;
        const order: EdgeKind[] = ["on-success", "on-failure", "parallel", "default"];
        const cur = ((e.data as { kind?: EdgeKind } | undefined)?.kind) ?? "on-success";
        const next: EdgeKind = order[(order.indexOf(cur) + 1) % order.length];
        return applyEdgeStyle({ id: e.id, source: e.source, target: e.target, kind: next });
      }),
    );
    setDirty(true);
  }, []);

  // Drag-from-palette → drop on canvas. Native HTML5 dnd.
  const wrapperRef = useRef<HTMLDivElement>(null);
  const onDragOver = useCallback((e: React.DragEvent) => {
    e.preventDefault();
    e.dataTransfer.dropEffect = "move";
  }, []);
  const onDrop = useCallback((e: React.DragEvent) => {
    e.preventDefault();
    const key = e.dataTransfer.getData("application/x-matrix-node");
    if (!key) return;
    const def = nodeByKey(key);
    if (!def) return;
    // Translate viewport coords to canvas coords. ReactFlow needs
    // (clientX - bounds.x, clientY - bounds.y) since the wrapper
    // is the viewport reference.
    const bounds = wrapperRef.current?.getBoundingClientRect();
    if (!bounds) return;
    const position = {
      x: e.clientX - bounds.left - 90,
      y: e.clientY - bounds.top - 28,
    };
    const node = makeNodeFromDef(def, position);
    setNodes((nds) => [...nds, toFlowNode(node)]);
    setDirty(true);
  }, []);

  const save = useCallback(() => {
    if (!canvasId) return;
    const canvasNodes: CanvasNode[] = nodes.map((n) => fromFlowNode(n));
    const canvasEdges: CanvasEdge[] = edges.map((e) => {
      const data = e.data as { kind?: EdgeKind } | undefined;
      return {
        id: e.id, source: e.source, target: e.target,
        kind: data?.kind ?? "on-success",
      };
    });
    saveCanvas({
      id: canvasId,
      name: project?.name ? `${project.name} · pipeline` : "Pipeline",
      nodes: canvasNodes,
      edges: canvasEdges,
      updatedAt: new Date().toISOString(),
    });
    setDirty(false);
    toast.push({ kind: "success", title: "Pipeline saved", body: `${canvasNodes.length} step${canvasNodes.length === 1 ? "" : "s"} · ${canvasEdges.length} edge${canvasEdges.length === 1 ? "" : "s"}` });
  }, [canvasId, nodes, edges, project?.name, toast]);

  const clear = useCallback(() => {
    if (nodes.length === 0) return;
    if (!confirm("Clear the canvas? Unsaved changes will be lost.")) return;
    setNodes([]);
    setEdges([]);
    setSelectedNode(null);
    setDirty(true);
  }, [nodes.length]);

  // ── 'Generate from architecture' templates ────────────────────
  const applySeed = useCallback((seed: { nodes: CanvasNode[]; edges: CanvasEdge[] }, label: string) => {
    setNodes(seed.nodes.map(toFlowNode));
    setEdges(seed.edges.map(applyEdgeStyle));
    setDirty(true);
    toast.push({ kind: "info", title: `${label} loaded`, body: "Tweak the steps then Save." });
  }, [toast]);

  // ── Selected node config (right drawer) ───────────────────────
  const onUpdateConfig = useCallback((id: string, field: string, value: string | boolean) => {
    setNodes((nds) =>
      nds.map((n) => {
        if (n.id !== id) return n;
        const data = n.data as unknown as FlowNodeData;
        const nextData = { ...data, config: { ...data.config, [field]: value } };
        return { ...n, data: nextData };
      }),
    );
    setDirty(true);
    setSelectedNode((prev) => {
      if (!prev || prev.id !== id) return prev;
      const d = prev.data as FlowNodeData;
      return { ...prev, data: { ...d, config: { ...d.config, [field]: value } } };
    });
  }, []);

  const removeSelected = useCallback(() => {
    if (!selectedNode) return;
    setNodes((nds) => nds.filter((n) => n.id !== selectedNode.id));
    setEdges((eds) => eds.filter((e) => e.source !== selectedNode.id && e.target !== selectedNode.id));
    setSelectedNode(null);
    setDirty(true);
  }, [selectedNode]);

  // Group palette nodes by category.
  const palette = useMemo(() => {
    const out: Record<PipelineCategory, PipelineNodeDef[]> = {} as Record<PipelineCategory, PipelineNodeDef[]>;
    for (const n of PIPELINE_NODES) {
      if (!out[n.category]) out[n.category] = [];
      out[n.category].push(n);
    }
    return out;
  }, []);

  return (
    <div className="flex h-[calc(100vh-12rem)] min-h-[480px] rounded-lg border border-border overflow-hidden">
      {/* ── Palette ─────────────────────────────────────────── */}
      <aside className="w-56 shrink-0 border-r border-border bg-card overflow-y-auto">
        <header className="px-3 py-2.5 border-b border-border">
          <div className="text-[10px] font-bold uppercase tracking-[0.18em] text-muted-foreground">PALETTE</div>
          <div className="text-[10.5px] text-muted-foreground mt-0.5">Drag onto canvas →</div>
        </header>
        {PIPELINE_CATEGORIES.map((cat) => (
          <div key={cat.id} className="px-2 py-2 border-b border-border/60">
            <div className="text-[10px] font-bold uppercase tracking-[0.18em] mb-1.5" style={{ color: cat.accent }}>
              {cat.label}
            </div>
            <div className="flex flex-col gap-1">
              {(palette[cat.id] ?? []).map((n) => (
                <PaletteItem key={n.key} def={n} accent={cat.accent} />
              ))}
            </div>
          </div>
        ))}
      </aside>

      {/* ── Canvas ──────────────────────────────────────────── */}
      <div ref={wrapperRef} className="flex-1 relative" onDragOver={onDragOver} onDrop={onDrop}>
        <ReactFlow
          nodes={nodes}
          edges={edges}
          onNodesChange={onNodesChange}
          onEdgesChange={onEdgesChange}
          onConnect={onConnect}
          onNodeClick={(_, n) => setSelectedNode(n)}
          onPaneClick={() => setSelectedNode(null)}
          onEdgeContextMenu={(e, edge) => { e.preventDefault(); cycleEdgeKind(edge.id); }}
          onEdgeClick={(e, edge) => { if (e.altKey) cycleEdgeKind(edge.id); }}
          nodeTypes={NODE_TYPES}
          fitView
          fitViewOptions={{ padding: 0.2 }}
          defaultEdgeOptions={{ type: "smoothstep" }}
          proOptions={{ hideAttribution: true }}
        >
          <Background gap={20} size={1} color="var(--color-border)" />
          <Controls position="bottom-right" showInteractive={false} />
        </ReactFlow>

        {/* Top toolbar */}
        <div className="absolute top-3 left-3 right-3 z-10 flex items-center gap-2 pointer-events-none flex-wrap">
          <div className="inline-flex items-center gap-1 rounded-md border border-border bg-card/95 backdrop-blur px-2 py-1 pointer-events-auto shadow-sm">
            <span className="text-[10px] font-bold uppercase tracking-[0.18em] text-muted-foreground">GENERATE</span>
            <button
              onClick={() => applySeed(seedCanonicalCiCd(), "CI/CD pipeline")}
              className="text-[11px] font-medium px-2 py-1 rounded hover:bg-accent inline-flex items-center gap-1"
              title="Canonical CI/CD shape: checkout → build → test → SAST → deps → container → approval → deploy."
            >
              <Sparkles className="h-3 w-3" /> CI/CD
            </button>
            <button
              onClick={() => applySeed(seedInfraPipeline(), "Infra pipeline")}
              className="text-[11px] font-medium px-2 py-1 rounded hover:bg-accent inline-flex items-center gap-1"
              title="Infra shape: checkout → IaC scan → plan → approval → apply → drift."
            >
              <FileCode className="h-3 w-3" /> Infra
            </button>
            <button
              onClick={() => applySeed(seedSecOpsPipeline(), "SecOps pipeline")}
              className="text-[11px] font-medium px-2 py-1 rounded hover:bg-accent inline-flex items-center gap-1"
              title="SecOps shape: checkout → secrets → SAST → deps → container → IaC scan → Matrix Security Agent."
            >
              <ShieldCheck className="h-3 w-3" /> SecOps
            </button>
          </div>
          <div className="ml-auto inline-flex items-center gap-1.5 pointer-events-auto">
            {dirty && (
              <span className="inline-flex items-center gap-1 text-[10.5px] font-bold uppercase tracking-[0.16em] px-1.5 py-0.5 rounded bg-status-warning/12 text-status-warning">
                UNSAVED
              </span>
            )}
            {stored && !dirty && (
              <span className="inline-flex items-center gap-1 text-[10.5px] font-medium px-1.5 py-0.5 text-muted-foreground">
                <CheckCircle2 className="h-3 w-3 text-status-pass" /> Saved
              </span>
            )}
            <button
              onClick={clear}
              disabled={nodes.length === 0}
              className="inline-flex items-center gap-1 rounded-md border border-border bg-card/95 backdrop-blur px-2 py-1 text-[11px] font-medium shadow-sm hover:bg-accent disabled:opacity-50 disabled:cursor-not-allowed"
              title="Clear the canvas (asks for confirmation)."
            >
              <RotateCcw className="h-3 w-3" /> Clear
            </button>
            <Button size="sm" onClick={save} disabled={!canvasId || !dirty}>
              <Save className="h-3.5 w-3.5" /> Save
            </Button>
          </div>
        </div>

        {/* Empty-state hint */}
        {nodes.length === 0 && (
          <div className="absolute inset-0 flex items-center justify-center pointer-events-none">
            <div className="text-center max-w-md">
              <div className="inline-flex h-12 w-12 items-center justify-center rounded-lg border border-dashed border-border bg-card/60">
                <NetworkIcon className="h-5 w-5 text-muted-foreground" />
              </div>
              <div className="text-[14px] font-semibold mt-3">Empty pipeline</div>
              <div className="text-[12px] text-muted-foreground mt-1">
                Drag a step from the palette on the left, or pick a starter from <span className="font-medium">Generate</span> in the top toolbar
                ({arch ? `for ${arch.project.name}` : "for the active project"}).
              </div>
            </div>
          </div>
        )}
      </div>

      {/* ── Config drawer ───────────────────────────────────── */}
      <aside className="w-72 shrink-0 border-l border-border bg-card overflow-y-auto">
        {selectedNode ? (
          <NodeConfigDrawer
            node={selectedNode}
            onUpdate={(field, value) => onUpdateConfig(selectedNode.id, field, value)}
            onRemove={removeSelected}
          />
        ) : (
          <div className="p-4 text-[12px] text-muted-foreground">
            <div className="text-[10px] font-bold uppercase tracking-[0.18em] text-muted-foreground mb-2">SELECTION</div>
            <p className="leading-relaxed">Click a node to edit its config. Right-click an edge (or Alt-click) to cycle its kind: <span className="text-status-pass">success</span> → <span className="text-status-fail">failure</span> → <span className="text-status-info">parallel</span> → <span>default</span>.</p>
          </div>
        )}
      </aside>
    </div>
  );
}


// ─── Palette item (HTML5 dnd source) ─────────────────────────────

function PaletteItem({ def, accent }: { def: PipelineNodeDef; accent: string }) {
  const Icon = def.icon;
  return (
    <div
      draggable
      onDragStart={(e) => {
        e.dataTransfer.setData("application/x-matrix-node", def.key);
        e.dataTransfer.effectAllowed = "move";
      }}
      className="group flex items-center gap-2 rounded-md border border-border bg-background px-2 py-1.5 cursor-grab active:cursor-grabbing hover:border-foreground/30 transition-colors"
      title={def.blurb}
    >
      <span
        className="inline-flex h-5 w-5 items-center justify-center rounded ring-1 shrink-0"
        style={{
          background: `color-mix(in oklab, ${accent} 14%, transparent)`,
          borderColor: `color-mix(in oklab, ${accent} 30%, transparent)`,
          color: accent,
        }}
      >
        <Icon className="h-3 w-3" />
      </span>
      <span className="text-[11.5px] font-medium truncate flex-1 min-w-0">{def.label}</span>
      {def.blocking && (
        <span className="text-[8px] font-bold uppercase tracking-[0.16em] text-status-warning shrink-0">BLK</span>
      )}
    </div>
  );
}


// ─── Right config drawer ─────────────────────────────────────────

function NodeConfigDrawer({
  node, onUpdate, onRemove,
}: {
  node: Node;
  onUpdate: (field: string, value: string | boolean) => void;
  onRemove: () => void;
}) {
  const data = node.data as FlowNodeData;
  const def = nodeByKey(data.catalogKey);
  if (!def) {
    return (
      <div className="p-4">
        <div className="text-[12px] text-muted-foreground">Unknown node type — catalog entry missing.</div>
      </div>
    );
  }
  const Icon = def.icon;
  return (
    <div className="flex flex-col h-full">
      <header className="px-4 py-3 border-b border-border">
        <div className="flex items-center gap-2">
          <span
            className="inline-flex h-7 w-7 items-center justify-center rounded ring-1 shrink-0"
            style={{
              background: `color-mix(in oklab, ${data.accent} 14%, transparent)`,
              borderColor: `color-mix(in oklab, ${data.accent} 30%, transparent)`,
              color: data.accent,
            }}
          >
            <Icon className="h-3.5 w-3.5" />
          </span>
          <div className="min-w-0 flex-1">
            <div className="text-[13px] font-semibold leading-tight truncate">{def.label}</div>
            <div className="text-[10px] text-muted-foreground capitalize">{def.category}</div>
          </div>
        </div>
        <div className="text-[11.5px] text-muted-foreground mt-2 leading-relaxed">{def.blurb}</div>
      </header>
      <div className="p-4 flex flex-col gap-3 flex-1 overflow-y-auto">
        {(def.fields ?? []).map((f) => {
          const value = data.config[f.id];
          return (
            <div key={f.id}>
              <label className="text-[10.5px] font-bold uppercase tracking-[0.18em] text-muted-foreground">{f.label}</label>
              {f.type === "select" ? (
                <select
                  value={String(value ?? f.default ?? "")}
                  onChange={(e) => onUpdate(f.id, e.target.value)}
                  className="mt-1 w-full h-8 rounded-md border border-border bg-background px-2 text-[12.5px] focus:outline-none focus:ring-2 focus:ring-status-purple/40"
                >
                  {f.options?.map((o) => (
                    <option key={o} value={o}>{o}</option>
                  ))}
                </select>
              ) : f.type === "boolean" ? (
                <div className="mt-1 inline-flex items-center gap-2">
                  <input
                    type="checkbox"
                    checked={!!value}
                    onChange={(e) => onUpdate(f.id, e.target.checked)}
                    className="h-3.5 w-3.5"
                  />
                  <span className="text-[12px] text-muted-foreground">{value ? "Enabled" : "Disabled"}</span>
                </div>
              ) : (
                <input
                  type="text"
                  value={String(value ?? f.default ?? "")}
                  onChange={(e) => onUpdate(f.id, e.target.value)}
                  className="mt-1 w-full h-8 rounded-md border border-border bg-background px-2 text-[12.5px] font-mono focus:outline-none focus:ring-2 focus:ring-status-purple/40"
                />
              )}
            </div>
          );
        })}
        {(!def.fields || def.fields.length === 0) && (
          <div className="text-[12px] text-muted-foreground">No configuration for this step.</div>
        )}
      </div>
      <footer className="px-4 py-3 border-t border-border">
        <button
          onClick={onRemove}
          className="w-full inline-flex items-center justify-center gap-1.5 rounded-md border border-status-fail/40 text-status-fail px-2 py-1.5 text-[11.5px] font-medium hover:bg-status-fail/10 transition-colors"
        >
          <Trash2 className="h-3 w-3" /> Remove from pipeline
        </button>
      </footer>
    </div>
  );
}


// ─── Adapters between store + ReactFlow ──────────────────────────

function toFlowNode(n: CanvasNode): Node {
  const def = nodeByKey(n.key);
  const accent = def ? categoryAccent(def.category) : "var(--color-muted-foreground)";
  return {
    id: n.id,
    type: "pipeline",
    position: n.position,
    data: {
      catalogKey: n.key,
      config: n.config,
      accent,
      blurb: def?.blurb ?? "",
    },
  };
}

function fromFlowNode(n: Node): CanvasNode {
  const data = n.data as unknown as FlowNodeData;
  const def = defFor({ id: n.id, key: data.catalogKey, position: n.position, config: data.config });
  void def;
  return {
    id: n.id,
    key: data.catalogKey,
    position: n.position,
    config: data.config,
  };
}
