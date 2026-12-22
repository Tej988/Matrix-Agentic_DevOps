// Interactive network architecture editor.
// Uses @xyflow/react for the canvas (pan, zoom, drag, connect) and a
// custom EditPanel for property editing. Edits flow through pure mutators
// and trigger a debounced auto-save to the backend validator.

import {
  Background, Controls, MiniMap, ReactFlow, ReactFlowProvider,
  useNodesState, useEdgesState, useReactFlow,
  type Connection as RFConnection,
  type Edge,
  type EdgeMouseHandler,
  type Node,
  type NodeMouseHandler,
  type XYPosition,
} from "@xyflow/react";
import "@xyflow/react/dist/style.css";

import { AlertTriangle, Boxes, CheckCircle2, Copy, Crosshair, ListTree, Loader2, Maximize2, PanelLeftClose, PanelLeftOpen, Plus, RotateCcw, LayoutGrid, Type, Image as ImageIcon, Square, Undo2, Redo2, Trash2 } from "lucide-react";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";

import { archToFlow } from "./arch-to-flow";
import { elkLayout } from "./elk-layout";
import { EditPanel } from "./EditPanel";
import { ResourceForm } from "./ResourceForm";
import { serviceInLayer } from "../../features/architecture-studio/layers";
import { CanvasOverlayBar } from "../../features/architecture-studio/CanvasOverlayBar";
import { blastRadius, buildGraph } from "../../features/architecture-studio/graph";
import { addConnection, addResourceGroup, addService, addSubnet, addVNet, duplicateNode, removeVNet, removeSubnet, removeService, removeConnection } from "./mutators";
import { ExternalNode } from "./nodes/ExternalNode";
import { RegionNode } from "./nodes/RegionNode";
import { ResourceGroupNode } from "./nodes/ResourceGroupNode";
import { ServiceNode } from "./nodes/ServiceNode";
import { SubnetNode } from "./nodes/SubnetNode";
import { VNetNode } from "./nodes/VNetNode";
import { ResourceDrawer, STENCIL_DRAG_MIME, CONTAINER_DRAG_MIME, type ContainerKind } from "./ResourceDrawer";
import { CanvasSearchPalette } from "./CanvasSearchPalette";
import { OutlineTreePanel } from "./OutlineTreePanel";
import { AnnotationNode } from "./nodes/AnnotationNode";
import { lookupStencil, type StencilEntry } from "./stencil-catalog";
import type { Cloud, NetworkArchitecture, NetworkService, Selection, ServiceKind } from "./types";
import type { CanvasAnnotation } from "../../lib/projects";
import { useAutoSave } from "./useAutoSave";
import { useValidationStream } from "./useValidationStream";
import { ValidationFindingsProvider } from "./validation-context";
import { RenameProvider, type RenameContextValue } from "./rename-context";
import { updateVNet, updateSubnet, updateService } from "./mutators";
import { useToast } from "../ui/toast";

const NODE_TYPES = {
  region: RegionNode,
  rg: ResourceGroupNode,
  vnet: VNetNode,
  subnet: SubnetNode,
  service: ServiceNode,
  external: ExternalNode,
  annotation: AnnotationNode,
};

let _annoSeq = 0;
const newAnnotation = (type: CanvasAnnotation["type"], src?: string): CanvasAnnotation => {
  _annoSeq += 1;
  const base = { id: `anno_${Date.now().toString(36)}_${_annoSeq}`, x: 80 + _annoSeq * 24, y: 80 + _annoSeq * 24 };
  if (type === "image") return { ...base, type, src, width: 140, height: 80 };
  if (type === "shape") return { ...base, type, text: "Group", color: "#8b5cf6", width: 240, height: 160 };
  return { ...base, type: "text", text: "", width: 180, height: 90 };
};

type Props = {
  initialArch: NetworkArchitecture;
  /** Notified after every accepted edit so callers can persist to sessionStorage. */
  onChange?: (arch: NetworkArchitecture) => void;
  /** Debounced POST to the backend validator. Default true (legacy pre-sales).
   *  Set false to run fully client-side (e.g. Architecture Studio in mock mode). */
  autoSave?: boolean;
  /** Lock the resource catalog to one cloud (a project is bound to one cloud). */
  cloud?: Cloud;
  /** Per-node metrics (`svc::v::s::k` → meta) for rich nodes. */
  nodeMeta?: Record<string, unknown>;
  /** Notified when the selection changes (for an external intelligence panel). */
  onSelect?: (selection: Selection) => void;
  /** Restore user-moved node positions (keyed by node id). */
  initialLayout?: Record<string, XYPosition>;
  /** Persist node positions after a drag / auto-layout. */
  onLayoutChange?: (layout: Record<string, XYPosition>) => void;
  /** Free-form canvas notes/logos/shapes (Studio editor). */
  initialAnnotations?: CanvasAnnotation[];
  /** Persist annotation add/edit/resize/delete. */
  onAnnotationsChange?: (annotations: CanvasAnnotation[]) => void;
  // ── Brainboard-shape extras (C4b) — forwarded straight to ResourceDrawer.
  /** Variables / Locals / Outputs counts derived from the live IaC bundle. */
  vloCounts?: { vars: number; locals: number; outputs: number };
  /** Templates tab "use" action — loads a library blueprint onto the canvas. */
  onUseLibraryItem?: (item: import("../../features/architecture-studio/library").LibraryItem) => void;
  /** Modules > Import/Catalog button opens the Architecture Library modal. */
  onOpenLibrary?: () => void;
  /** A2 — active topology layer; services outside it are dimmed. The bar
   *  itself is rendered overlaid on the canvas; the parent provides the
   *  current layer + setter so layer state survives Studio remounts. */
  layer?: import("../../features/architecture-studio/layers").Layer;
  setLayer?: (l: import("../../features/architecture-studio/layers").Layer) => void;
};

export function ArchEditor(props: Props) {
  return (
    <ReactFlowProvider>
      <ArchEditorInner {...props} />
    </ReactFlowProvider>
  );
}

function ArchEditorInner({ initialArch, onChange, autoSave = true, cloud, nodeMeta, onSelect, initialLayout, onLayoutChange, initialAnnotations, onAnnotationsChange, vloCounts, onUseLibraryItem, onOpenLibrary, layer = "all", setLayer }: Props) {
  const [arch, setArch] = useState<NetworkArchitecture>(initialArch);
  const [selection, setSelection] = useState<Selection>(null);
  // Multi-select layer — set of React Flow node ids the user has
  // picked via shift-click or box-select. Lives alongside the
  // single-`selection` state because the right-side editor still
  // wants ONE focused element at a time; multi-select drives bulk
  // delete + copy/paste only.
  const [multiSelectIds, setMultiSelectIds] = useState<Set<string>>(new Set());
  // Clipboard for copy/paste — captures the service configs the user
  // had selected so they can paste them back into the canvas. Subnets
  // / VNets are intentionally not clipboardable in v1 because their
  // names need to be unique within their parent (we'd need a rename
  // prompt); services dedupe to "<name> (copy)" automatically.
  const clipboardRef = useRef<NetworkService[]>([]);
  const [annos, setAnnos] = useState<CanvasAnnotation[]>(initialAnnotations ?? []);
  const toast = useToast();

  // Annotation mutations — stable identities so the reconcile effect doesn't churn.
  const editAnno = useCallback((id: string, patch: Partial<CanvasAnnotation>) => {
    setAnnos((cur) => { const next = cur.map((a) => (a.id === id ? { ...a, ...patch } : a)); onAnnotationsChange?.(next); return next; });
  }, [onAnnotationsChange]);
  const deleteAnno = useCallback((id: string) => {
    setAnnos((cur) => { const next = cur.filter((a) => a.id !== id); onAnnotationsChange?.(next); return next; });
  }, [onAnnotationsChange]);
  const addAnno = useCallback((type: CanvasAnnotation["type"], src?: string) => {
    setAnnos((cur) => { const next = [...cur, newAnnotation(type, src)]; onAnnotationsChange?.(next); return next; });
  }, [onAnnotationsChange]);
  // D4 — flexible add for the Design palette pickers (icons / shapes / logos /
  // custom uploads). Picks sensible defaults per type + shape kind.
  const addAnnotationWithPatch = useCallback((patch: Partial<CanvasAnnotation> & { type: CanvasAnnotation["type"] }) => {
    setAnnos((cur) => {
      _annoSeq += 1;
      const offset = 90 + (_annoSeq * 18) % 180;
      const isLine = patch.shape === "line" || patch.shape === "arrow";
      const isIcon = patch.type === "icon";
      const width = patch.width ?? (isIcon ? 80 : isLine ? 200 : patch.type === "image" ? 140 : 200);
      const height = patch.height ?? (isIcon ? 80 : isLine ? 40 : patch.type === "image" ? 80 : 120);
      const next: CanvasAnnotation = {
        id: `anno_${Date.now().toString(36)}_${_annoSeq}`,
        x: offset, y: offset,
        width, height,
        color: "#8b5cf6",
        ...patch,
      };
      const updated = [...cur, next];
      onAnnotationsChange?.(updated);
      return updated;
    });
  }, [onAnnotationsChange]);
  const [dragActive, setDragActive] = useState(false);
  // Designer redesign D4 — opt-in immersive mode. Collapses the left
  // resource drawer + hides the right edit panel when nothing is
  // selected, leaving canvas + a small floating toolbar + a
  // sliding-in edit panel that appears only while editing a node.
  // Toggle persists per browser. Off by default — once the team's
  // used it for a week, future commits make it the default for
  // new projects.
  const [designerMode, setDesignerMode] = useState<boolean>(() => {
    try { return localStorage.getItem("mado.archEditor.designerMode") === "1"; }
    catch { return false; }
  });
  const toggleDesignerMode = useCallback(() => {
    setDesignerMode((v) => {
      const next = !v;
      try { localStorage.setItem("mado.archEditor.designerMode", next ? "1" : "0"); } catch { /* ignore */ }
      // Entering designer mode auto-closes the drawer to maximise the
      // canvas; the toolbar's Resources button can still re-open it
      // mid-session. Exiting doesn't force the drawer open — respect
      // whatever the user had before.
      if (next) {
        setDrawerOpen(false);
        try { localStorage.setItem("mado.archEditor.drawerOpen", "0"); } catch { /* ignore */ }
      }
      return next;
    });
  }, []);
  const [drawerOpen, setDrawerOpen] = useState<boolean>(() => {
    try { return localStorage.getItem("mado.archEditor.drawerOpen") !== "0"; }
    catch { return true; }
  });
  const toggleDrawer = useCallback(() => {
    setDrawerOpen((v) => {
      const next = !v;
      try { localStorage.setItem("mado.archEditor.drawerOpen", next ? "1" : "0"); } catch { /* ignore */ }
      return next;
    });
  }, []);

  // Stateful nodes/edges so the canvas is freely movable/editable. Positions the
  // user moves are kept in posRef and persisted; structural changes (add/remove)
  // reconcile against arch while preserving moved positions.
  const [nodes, setNodes, onNodesChange] = useNodesState<Node>([]);
  const [edges, setEdges, onEdgesChange] = useEdgesState<Edge>([]);
  const posRef = useRef<Record<string, XYPosition>>(initialLayout ?? {});
  const { fitView, zoomTo, getNodes } = useReactFlow();
  const [autoLayouting, setAutoLayouting] = useState(false);

  useEffect(() => {
    // AS C1 close-out: pass the live validation findings into the
    // flow builder so connection-targeted findings tint the edge in
    // red/amber as soon as the stream yields them.
    const flow = archToFlow(arch, nodeMeta, validationStream.findings);
    // A3 — when a service is selected, compute its blast radius (anything
    // reachable in the inferred dep graph) so we can dim the rest. The blast
    // radius takes priority over the A2 layer dim: with a selection active,
    // showing the call-graph wins over the topology filter.
    const blastSet: Set<string> | null =
      selection?.kind === "service"
        ? blastRadius(buildGraph(arch), `svc::${selection.vnetName}::${selection.subnetName}::${selection.serviceIndex}`)
        : null;
    const archNodes = flow.nodes.map((n) => {
      let data = n.data;
      if (n.type === "service") {
        const parts = n.id.split("::"); // svc::<vnet>::<subnet>::<idx>
        const v = arch.vnets.find((x) => x.name === parts[1]);
        const s = v?.subnets.find((x) => x.name === parts[2]);
        const svc = s?.services[Number(parts[3])];
        if (svc) {
          let dimmed = false;
          if (blastSet) dimmed = !blastSet.has(n.id);
          else if (layer !== "all") dimmed = !serviceInLayer(svc, layer);
          if (dimmed) data = { ...data, dimmed: true };
        }
      }
      return {
        ...n,
        data,
        draggable: n.type !== "region",
        position: posRef.current[n.id] ?? n.position,
      };
    });
    // Free-form annotation layer (notes/logos/shapes), layered above the topology.
    const annoNodes: Node[] = annos.map((a) => ({
      id: a.id,
      type: "annotation",
      position: posRef.current[a.id] ?? { x: a.x, y: a.y },
      style: { width: a.width, height: a.height },
      draggable: true,
      zIndex: 6,
      data: { anno: a, onEdit: editAnno, onDelete: deleteAnno },
    }));
    setNodes([...archNodes, ...annoNodes]);
    setEdges(flow.edges);
  }, [arch, nodeMeta, annos, editAnno, deleteAnno, setNodes, setEdges, layer, selection]);

  const onNodeDragStop = useCallback((_: unknown, node: Node) => {
    posRef.current = { ...posRef.current, [node.id]: node.position };
    onLayoutChange?.(posRef.current);
  }, [onLayoutChange]);

  const onAutoLayout = useCallback(async () => {
    setAutoLayouting(true);
    try {
      const { positions, sizes } = await elkLayout(nodes, edges);
      setNodes((nds) => nds.map((n) => ({
        ...n,
        position: positions[n.id] ?? n.position,
        style: sizes[n.id] ? { ...n.style, width: sizes[n.id].width, height: sizes[n.id].height } : n.style,
      })));
      posRef.current = { ...posRef.current, ...positions };
      onLayoutChange?.(posRef.current);
      setTimeout(() => fitView({ padding: 0.15, duration: 400 }), 60);
    } catch {
      /* layout is best-effort */
    } finally {
      setAutoLayouting(false);
    }
  }, [nodes, edges, setNodes, onLayoutChange, fitView]);

  // Auto-save: debounced POST to /api/agents/network/save.
  // Pass null when autoSave is off so the hook never calls the backend.
  const { status, report } = useAutoSave(autoSave ? arch : null);

  // Live validation (AS C1): SSE stream of findings tagged to specific
  // elements (vnet / subnet / service / connection). The Findings
  // provider below makes the array available to every node renderer
  // via ``useServiceFindings`` / ``useVnetFindings`` / etc. The hook
  // shares the ``autoSave`` toggle — both are about "does the editor
  // talk to the backend while editing?"
  const validationStream = useValidationStream(arch, { enabled: autoSave });

  useEffect(() => {
    onChange?.(arch);
  }, [arch, onChange]);

  const apply = useCallback(
    (next: NetworkArchitecture) => setArch(next),
    [],
  );

  // ─── Undo / redo history ────────────────────────────────────
  // All edits funnel through setArch and produce a NEW arch object (immutable
  // mutators), so we record history by object identity: a change in `arch` that
  // isn't the current history entry is a fresh edit; undo/redo set `arch` back to
  // an existing entry (same reference) so the recorder skips it — no loop.
  const historyRef = useRef<{ stack: NetworkArchitecture[]; index: number }>({ stack: [initialArch], index: 0 });
  const [, setHistTick] = useState(0);
  const selectionRef = useRef<Selection>(selection);
  selectionRef.current = selection;

  useEffect(() => {
    const h = historyRef.current;
    if (h.stack[h.index] === arch) return; // unchanged, or arrived via undo/redo
    h.stack = h.stack.slice(0, h.index + 1);
    h.stack.push(arch);
    if (h.stack.length > 100) h.stack.shift();
    h.index = h.stack.length - 1;
    setHistTick((t) => t + 1);
  }, [arch]);

  const undo = useCallback(() => {
    const h = historyRef.current;
    if (h.index <= 0) return;
    h.index -= 1;
    setArch(h.stack[h.index]);
    setSelection(null);
    setHistTick((t) => t + 1);
  }, []);
  const redo = useCallback(() => {
    const h = historyRef.current;
    if (h.index >= h.stack.length - 1) return;
    h.index += 1;
    setArch(h.stack[h.index]);
    setSelection(null);
    setHistTick((t) => t + 1);
  }, []);
  const canUndo = historyRef.current.index > 0;
  const canRedo = historyRef.current.index < historyRef.current.stack.length - 1;

  const deleteSelection = useCallback(() => {
    const sel = selectionRef.current;
    if (!sel) return;
    if (sel.kind === "vnet") setArch((c) => removeVNet(c, sel.vnetName));
    else if (sel.kind === "subnet") setArch((c) => removeSubnet(c, sel.vnetName, sel.subnetName));
    else if (sel.kind === "service") setArch((c) => removeService(c, sel.vnetName, sel.subnetName, sel.serviceIndex));
    else if (sel.kind === "connection") setArch((c) => removeConnection(c, sel.index));
    setSelection(null);
    onSelect?.(null);
  }, [onSelect]);

  // Bulk delete — drains the multi-select set. Service nodes only;
  // VNets/subnets in the set are no-ops because removing them would
  // cascade-delete every child the user picked, producing surprising
  // results (and a stale index for subsequent removeService calls).
  // Sort indices descending so each removeService doesn't shift the
  // ones still pending.
  const deleteMultiSelect = useCallback(() => {
    const ids = Array.from(multiSelectIds);
    if (ids.length === 0) return;
    const svcIds = ids
      .filter((id) => id.startsWith("svc::"))
      .map((id) => {
        const [, v, s, k] = id.split("::");
        return { vnetName: v, subnetName: s, serviceIndex: Number(k) };
      })
      .sort((a, b) =>
        a.vnetName === b.vnetName && a.subnetName === b.subnetName
          ? b.serviceIndex - a.serviceIndex
          : 0,
      );
    if (svcIds.length === 0) return;
    setArch((c) => {
      let next = c;
      for (const s of svcIds) {
        next = removeService(next, s.vnetName, s.subnetName, s.serviceIndex);
      }
      return next;
    });
    setMultiSelectIds(new Set());
    setSelection(null);
    onSelect?.(null);
    toast.push({ kind: "info", title: `Deleted ${svcIds.length} service${svcIds.length === 1 ? "" : "s"}` });
  }, [multiSelectIds, onSelect, toast]);

  // Copy / paste — services only in v1. Copy snapshots the selected
  // services (multi-select set if non-empty, else the single
  // selection). Paste clones them back into the same subnet they
  // came from, dedup-suffixing the name. Cross-subnet paste is
  // future work; the common workflow ("clone this tier") is covered.
  const copySelection = useCallback(() => {
    const out: NetworkService[] = [];
    const ids = multiSelectIds.size > 0
      ? Array.from(multiSelectIds).filter((id) => id.startsWith("svc::"))
      : selectionRef.current?.kind === "service"
        ? [`svc::${selectionRef.current.vnetName}::${selectionRef.current.subnetName}::${selectionRef.current.serviceIndex}`]
        : [];
    for (const id of ids) {
      const [, v, s, k] = id.split("::");
      const svc = arch.vnets.find((x) => x.name === v)?.subnets.find((x) => x.name === s)?.services[Number(k)];
      if (svc) out.push({ ...svc, config: svc.config ? { ...svc.config } : undefined });
    }
    if (out.length === 0) {
      toast.push({ kind: "info", title: "Nothing to copy", body: "Select one or more services first." });
      return;
    }
    clipboardRef.current = out;
    toast.push({ kind: "success", title: `Copied ${out.length} service${out.length === 1 ? "" : "s"}`, body: "Press ⌘V to paste back into the source subnet." });
  }, [arch, multiSelectIds, toast]);

  const pasteSelection = useCallback(() => {
    const buf = clipboardRef.current;
    if (buf.length === 0) {
      toast.push({ kind: "info", title: "Clipboard is empty", body: "Select services and press ⌘C first." });
      return;
    }
    // Find the source subnet — derive from selection if we still have
    // one, else fall back to the first subnet of the first vnet.
    let targetVnet: string | null = null;
    let targetSubnet: string | null = null;
    const cur = selectionRef.current;
    if (cur?.kind === "service") { targetVnet = cur.vnetName; targetSubnet = cur.subnetName; }
    else if (cur?.kind === "subnet") { targetVnet = cur.vnetName; targetSubnet = cur.subnetName; }
    else if (arch.vnets[0]?.subnets[0]) { targetVnet = arch.vnets[0].name; targetSubnet = arch.vnets[0].subnets[0].name; }
    if (!targetVnet || !targetSubnet) {
      toast.push({ kind: "info", title: "No target subnet", body: "Add a subnet first." });
      return;
    }
    setArch((c) => {
      const used = new Set(
        c.vnets.find((v) => v.name === targetVnet)?.subnets.find((s) => s.name === targetSubnet)?.services.map((x) => x.name) ?? [],
      );
      const dedupe = (base: string) => {
        let candidate = `${base} (copy)`;
        let n = 2;
        while (used.has(candidate)) candidate = `${base} (copy ${n++})`;
        used.add(candidate);
        return candidate;
      };
      const cloned = buf.map((svc) => ({ ...svc, name: dedupe(svc.name) }));
      return {
        ...c,
        vnets: c.vnets.map((v) => v.name !== targetVnet ? v : {
          ...v,
          subnets: v.subnets.map((s) => s.name !== targetSubnet ? s : { ...s, services: [...s.services, ...cloned] }),
        }),
      };
    });
    toast.push({ kind: "success", title: `Pasted ${buf.length} service${buf.length === 1 ? "" : "s"}`, body: `into ${targetVnet}/${targetSubnet}` });
  }, [arch, toast]);

  // Keyboard shortcuts: ⌘/Ctrl+Z undo · ⇧ +Z or Ctrl+Y redo · Delete
  // removes the selection (multi-select drains if populated, else
  // single-select). ⌘C / ⌘V copy/paste services. Ignored while typing
  // in a field so it never eats text edits. Backspace is INTENTIONALLY
  // not bound — it's the browser "back" key and the muscle-memory for
  // editing inputs; binding it as delete-node is a trap.
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const t = e.target as HTMLElement | null;
      if (t && (t.tagName === "INPUT" || t.tagName === "TEXTAREA" || t.tagName === "SELECT" || t.isContentEditable)) return;
      const meta = e.metaKey || e.ctrlKey;
      if (meta && (e.key === "z" || e.key === "Z")) { e.preventDefault(); e.shiftKey ? redo() : undo(); }
      else if (meta && (e.key === "y" || e.key === "Y")) { e.preventDefault(); redo(); }
      else if (meta && (e.key === "c" || e.key === "C")) { e.preventDefault(); copySelection(); }
      else if (meta && (e.key === "v" || e.key === "V")) { e.preventDefault(); pasteSelection(); }
      else if (e.key === "Delete") {
        if (multiSelectIds.size > 0) { e.preventDefault(); deleteMultiSelect(); }
        else if (selectionRef.current) { e.preventDefault(); deleteSelection(); }
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [undo, redo, deleteSelection, deleteMultiSelect, copySelection, pasteSelection, multiSelectIds]);

  // ─── Selection handlers ─────────────────────────────────────
  const onNodeClick: NodeMouseHandler = useCallback((_, node) => {
    const sel = parseNodeSelection(node);
    setSelection(sel);
    onSelect?.(sel);
  }, [onSelect]);

  const onEdgeClick: EdgeMouseHandler = useCallback((_, edge) => {
    const idx = (edge.data as { index?: number } | undefined)?.index;
    if (typeof idx === "number") {
      const sel = { kind: "connection", index: idx } as const;
      setSelection(sel);
      onSelect?.(sel);
    }
  }, [onSelect]);

  const onPaneClick = useCallback(() => { setSelection(null); onSelect?.(null); }, [onSelect]);

  // G6 #31 — Zoom presets. Three concrete viewport commands wired to
  // toolbar buttons:
  //   • Fit all   → ``fitView`` with the default padding
  //   • 100%      → ``zoomTo(1)`` (no animation; instant identity)
  //   • Fit sel.  → ``fitView`` filtered to the selected node id(s)
  const onFitAll = useCallback(() => {
    fitView({ padding: 0.15, duration: 350 });
  }, [fitView]);
  const onZoom100 = useCallback(() => {
    zoomTo(1, { duration: 300 });
  }, [zoomTo]);
  const onFitSelection = useCallback(() => {
    if (!selection) { fitView({ padding: 0.15, duration: 350 }); return; }
    // Translate selection → ReactFlow node id(s). For multi-select
    // (when implemented) this expands; today's single-selection just
    // wraps the corresponding id.
    const id =
      selection.kind === "vnet"    ? `vnet::${selection.vnetName}` :
      selection.kind === "subnet"  ? `subnet::${selection.vnetName}::${selection.subnetName}` :
      selection.kind === "service" ? `svc::${selection.vnetName}::${selection.subnetName}::${selection.serviceIndex}` :
                                     null;
    if (!id) { fitView({ padding: 0.15, duration: 350 }); return; }
    const node = getNodes().find((n) => n.id === id);
    if (node) {
      fitView({ nodes: [node], padding: 0.25, duration: 350 });
    } else {
      fitView({ padding: 0.15, duration: 350 });
    }
  }, [selection, fitView, getNodes]);

  // Outline tree panel (G6 #29). Hierarchy view of the architecture
  // with click-to-fly-to. Toggle persists per-browser. Off by
  // default — power-users opt in.
  const [outlineOpen, setOutlineOpen] = useState<boolean>(() => {
    try { return localStorage.getItem("mado.archEditor.outlineOpen") === "1"; }
    catch { return false; }
  });
  const toggleOutline = useCallback(() => {
    setOutlineOpen((v) => {
      const next = !v;
      try { localStorage.setItem("mado.archEditor.outlineOpen", next ? "1" : "0"); } catch { /* ignore */ }
      return next;
    });
  }, []);

  // G3 #13 — rename context. Nodes get a double-click handler that
  // dispatches through ``updateVNet`` / ``updateSubnet`` /
  // ``updateService`` mutators. The provider wraps ReactFlow below
  // so every node renderer can ``useRename()`` to pick up the
  // callbacks. ``enabled`` is currently always true here; the public
  // ``/share`` view uses the default no-op provider so its nodes
  // render as static labels.
  const renameValue: RenameContextValue = useMemo(() => ({
    enabled: true,
    renameVNet: (oldName, newName) => setArch((cur) => updateVNet(cur, oldName, { name: newName })),
    renameSubnet: (vnetName, oldName, newName) => setArch((cur) => updateSubnet(cur, vnetName, oldName, { name: newName })),
    renameService: (vnetName, subnetName, idx, newName) => setArch((cur) => updateService(cur, vnetName, subnetName, idx, { name: newName })),
  }), [setArch]);

  // Cmd-K / Ctrl-K search palette (Designer A9). Opens a modal that
  // fuzzy-searches across every VNet / Subnet / Service on the canvas,
  // selects + flies-to the picked node. ⌘K to open, Esc inside to
  // close.
  const [searchOpen, setSearchOpen] = useState(false);
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      // Ignore typing into form fields — the palette is global but
      // shouldn't fight the resource form / project edit panels.
      const t = e.target as HTMLElement | null;
      if (t && (t.tagName === "INPUT" || t.tagName === "TEXTAREA" || t.isContentEditable)) return;
      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === "k") {
        e.preventDefault();
        setSearchOpen((o) => !o);
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, []);

  // Right-click context menu (Designer A3). Caught at the canvas
  // level via React Flow's onNodeContextMenu; sets a small floating
  // menu at the cursor with the actions that make sense for the
  // node kind. Esc + outside-click close.
  const [contextMenu, setContextMenu] = useState<{
    x: number; y: number; selection: Selection;
  } | null>(null);
  const onNodeContextMenu = useCallback((e: React.MouseEvent, node: Node) => {
    e.preventDefault();
    const sel = parseNodeSelection(node);
    if (!sel) return;
    setSelection(sel);
    onSelect?.(sel);
    setContextMenu({ x: e.clientX, y: e.clientY, selection: sel });
  }, [onSelect]);
  useEffect(() => {
    if (!contextMenu) return;
    const close = () => setContextMenu(null);
    const onKey = (e: KeyboardEvent) => { if (e.key === "Escape") close(); };
    window.addEventListener("click", close);
    window.addEventListener("keydown", onKey);
    return () => {
      window.removeEventListener("click", close);
      window.removeEventListener("keydown", onKey);
    };
  }, [contextMenu]);

  // ─── Connection drawing ─────────────────────────────────────
  const onConnect = useCallback((conn: RFConnection) => {
    if (!conn.source || !conn.target) return;
    const from = endpointName(conn.source);
    const to = endpointName(conn.target);
    if (!from || !to || from === to) return;
    setArch((cur) => addConnection(cur, from, to, "peering"));
  }, []);

  // ─── Drag persistence (positions update arch indirectly) ─────
  // For v1 we accept the canvas's transient positions for visual smoothness,
  // but the arch JSON has no x/y fields, so re-renders snap back to the
  // computed layout. This keeps edits semantic, not pixel-bound.

  // ─── Toolbar actions ────────────────────────────────────────
  const onAddVNet = useCallback(() => setArch((cur) => addVNet(cur)), []);
  const onAddSubnet = useCallback(() => {
    if (selection?.kind !== "vnet") return;
    setArch((cur) => addSubnet(cur, selection.vnetName));
  }, [selection]);
  const onAddService = useCallback(() => {
    if (selection?.kind !== "subnet") return;
    setArch((cur) => addService(cur, selection.vnetName, selection.subnetName));
  }, [selection]);

  // Add a service to a specific subnet from a stencil catalog entry.
  // Used by both the drawer's click-to-add and the drag-and-drop handler.
  const addStencilTo = useCallback(
    (entry: StencilEntry, vnetName: string, subnetName: string) => {
      setArch((cur) => {
        const newSvc: NetworkService = {
          name: entry.display,
          kind: entry.kind as ServiceKind,
          private_endpoint: false,
        };
        return {
          ...cur,
          vnets: cur.vnets.map((v) => v.name !== vnetName ? v : {
            ...v,
            subnets: v.subnets.map((s) => s.name !== subnetName ? s : {
              ...s, services: [...s.services, newSvc],
            }),
          }),
        };
      });
    },
    [],
  );

  // Click-add path: add to the selected subnet, or a sensible default if
  // nothing is selected (Brainboard-style one-click add).
  const onDrawerAdd = useCallback((entry: StencilEntry) => {
    const target = resolveTarget(arch, selection);
    if (!target) {
      toast.push({ kind: "info", title: "Add a subnet first", body: "There's no subnet to place a service in yet." });
      return;
    }
    addStencilTo(entry, target.vnet, target.subnet);
    toast.push({ kind: "success", title: `Added ${entry.display}`, body: `${target.vnet} / ${target.subnet}` });
  }, [arch, selection, addStencilTo, toast]);

  // Drag-drop path. Two MIMEs are accepted:
  //   • STENCIL_DRAG_MIME   — a service from the catalog; resolves to
  //     the target subnet (under the cursor → selected → auto-scaffold).
  //   • CONTAINER_DRAG_MIME — a container kind ("vnet" | "subnet" |
  //     "region" | "resource-group"). The drop resolves to the
  //     appropriate parent + calls the matching mutator, scaffolding
  //     missing parents on empty-canvas drops (D2).
  const onDragOver = useCallback((e: React.DragEvent) => {
    const types = e.dataTransfer.types;
    if (types.includes(STENCIL_DRAG_MIME) || types.includes(CONTAINER_DRAG_MIME)) {
      e.preventDefault();
      e.dataTransfer.dropEffect = "copy";
      setDragActive(true);
    }
  }, []);

  const onDragLeave = useCallback((e: React.DragEvent) => {
    const rt = e.relatedTarget as unknown as HTMLElement | null;
    if (!rt || !e.currentTarget.contains(rt)) setDragActive(false);
  }, []);

  /** Walk up from the drop target to find a vnet / subnet container. */
  const findDropHost = (target: EventTarget | null): { vnet?: string; subnet?: string } => {
    let host: HTMLElement | null = target as HTMLElement;
    while (host) {
      const id = host.getAttribute("data-id");
      if (id?.startsWith("subnet::")) {
        const [, v, s] = id.split("::");
        return { vnet: v, subnet: s };
      }
      if (id?.startsWith("vnet::")) {
        return { vnet: id.slice(6) };
      }
      host = host.parentElement;
    }
    return {};
  };

  const onDrop = useCallback((e: React.DragEvent) => {
    setDragActive(false);

    // ── Container drag (D1/D2) ─────────────────────────────────
    const containerKind = e.dataTransfer.getData(CONTAINER_DRAG_MIME) as ContainerKind | "";
    if (containerKind) {
      e.preventDefault();
      const host = findDropHost(e.target);

      if (containerKind === "vnet" || containerKind === "region") {
        // VNet (and Region — treated as a new VNet in a fresh region
        // until D3 wires Resource Groups as the cross-region scope)
        // just appends. addVNet picks a non-overlapping /16 + a hub/
        // spoke role based on the current count.
        setArch((cur) => addVNet(cur));
        toast.push({ kind: "success", title: `Added ${containerKind === "region" ? "VNet (new region)" : "VNet"}` });
        return;
      }

      if (containerKind === "subnet") {
        // Resolve the parent VNet:
        //   1. Drop target → that VNet (or the subnet's parent VNet)
        //   2. Selected element's VNet
        //   3. First existing VNet
        //   4. Auto-scaffold: create one then add
        let parentVnet = host.vnet
          ?? (selection?.kind === "vnet" ? selection.vnetName :
              selection?.kind === "subnet" ? selection.vnetName :
              selection?.kind === "service" ? selection.vnetName : undefined)
          ?? arch.vnets[0]?.name;
        if (!parentVnet) {
          // No VNet on the canvas → scaffold one, then add the subnet to it.
          const scaffolded = addVNet(arch);
          parentVnet = scaffolded.vnets[scaffolded.vnets.length - 1].name;
          setArch(addSubnet(scaffolded, parentVnet));
          toast.push({ kind: "success", title: "Added Subnet", body: `auto-scaffolded ${parentVnet}` });
          return;
        }
        setArch((cur) => addSubnet(cur, parentVnet!));
        toast.push({ kind: "success", title: "Added Subnet", body: parentVnet });
        return;
      }

      if (containerKind === "resource-group") {
        // Azure-only — palette filters by lockCloud so the row only
        // appears for Azure projects. Materialises as a new VNet
        // pre-assigned to a new RG name; the VNet's header chip
        // surfaces the binding. A future commit boxes multi-VNet RGs.
        setArch((cur) => addResourceGroup(cur));
        toast.push({
          kind: "success",
          title: "Added Resource Group",
          body: "New VNet created inside it",
        });
        return;
      }
    }

    // ── Service drag (existing flow, with auto-scaffold added) ──
    const key = e.dataTransfer.getData(STENCIL_DRAG_MIME);
    if (!key) return;
    e.preventDefault();
    const entry = lookupStencil(key);
    if (!entry) return;

    const host = findDropHost(e.target);
    let vnetName: string | undefined;
    let subnetName: string | undefined;
    if (host.subnet) { vnetName = host.vnet; subnetName = host.subnet; }
    else if (host.vnet) { vnetName = host.vnet; subnetName = arch.vnets.find((v) => v.name === host.vnet)?.subnets[0]?.name; }
    if (!vnetName || !subnetName) {
      const r = resolveTarget(arch, selection);
      if (r) { vnetName = r.vnet; subnetName = r.subnet; }
    }

    // Auto-scaffold (D2): rather than refusing the drop, build the
    // parent hierarchy the user clearly wanted. Drops on a truly
    // empty canvas now produce VNet + Subnet + the service in one
    // mutation — matches Brainboard/Multy expectations.
    if (!vnetName || !subnetName) {
      let next = arch;
      if (!vnetName) {
        next = addVNet(next);
        vnetName = next.vnets[next.vnets.length - 1].name;
      }
      const targetVnet = next.vnets.find((v) => v.name === vnetName);
      if (!targetVnet || targetVnet.subnets.length === 0) {
        next = addSubnet(next, vnetName);
        subnetName = next.vnets.find((v) => v.name === vnetName)!.subnets.slice(-1)[0].name;
      } else {
        subnetName = targetVnet.subnets[0].name;
      }
      // Apply the in-progress arch first, THEN add the stencil — keeps
      // the operation a single user-visible commit on the canvas.
      setArch(next);
      // Defer to the next tick so addStencilTo sees the freshest arch.
      setTimeout(() => addStencilTo(entry, vnetName!, subnetName!), 0);
      toast.push({ kind: "success", title: `Added ${entry.display}`, body: `auto-scaffolded ${vnetName} / ${subnetName}` });
      return;
    }

    addStencilTo(entry, vnetName, subnetName);
    toast.push({ kind: "success", title: `Added ${entry.display}`, body: `${vnetName} / ${subnetName}` });
  }, [arch, selection, addStencilTo, toast, setArch]);

  const onReset = useCallback(() => {
    if (confirm("Discard edits and revert to the originally generated architecture?")) {
      setArch(initialArch);
      setSelection(null);
    }
  }, [initialArch]);

  // ─── Render ─────────────────────────────────────────────────
  return (
    <div className="flex h-full w-full">
      {outlineOpen && (
        <OutlineTreePanel
          arch={arch}
          selection={selection}
          onSelect={(s) => { setSelection(s); onSelect?.(s); }}
          onClose={toggleOutline}
        />
      )}
      {drawerOpen && (
        <div className="w-60 shrink-0">
          <ResourceDrawer
            onClose={toggleDrawer}
            onAddService={onDrawerAdd}
            canQuickAdd
            lockCloud={cloud}
            vloCounts={vloCounts}
            onUseLibraryItem={onUseLibraryItem}
            onOpenLibrary={onOpenLibrary}
            onAddNote={() => addAnno("text")}
            onAddAnnotation={addAnnotationWithPatch}
            onAddVNet={onAddVNet}
            onAddSubnet={selection?.kind === "vnet" ? onAddSubnet : undefined}
          />
        </div>
      )}
      <div
        className={`flex-1 relative bg-background ${dragActive ? "ring-2 ring-status-purple/60 ring-inset" : ""}`}
        onDragOver={onDragOver}
        onDragLeave={onDragLeave}
        onDrop={onDrop}
      >
        {dragActive && (
          <div className="pointer-events-none absolute inset-0 z-20 flex items-center justify-center">
            <div className="px-3 py-1.5 rounded-md bg-status-purple text-white text-xs font-medium shadow-lg">
              Drop to add — lands in the nearest subnet
            </div>
          </div>
        )}
        {/* Multi-select hint chip — visible when 2+ nodes are picked.
            Tells the user the bulk shortcuts that are now active. */}
        {multiSelectIds.size > 1 && (
          <div className="absolute top-2 left-1/2 -translate-x-1/2 z-20 pointer-events-none">
            <div className="px-3 py-1 rounded-full bg-status-purple/95 text-white text-[11px] font-medium shadow-lg inline-flex items-center gap-2">
              <span>{multiSelectIds.size} selected</span>
              <span className="opacity-70">·</span>
              <kbd className="font-mono px-1 py-0.5 rounded bg-white/15 text-[10px]">⌘C</kbd>
              <span className="opacity-70">copy</span>
              <kbd className="font-mono px-1 py-0.5 rounded bg-white/15 text-[10px]">Delete</kbd>
              <span className="opacity-70">remove</span>
            </div>
          </div>
        )}
        {setLayer && <CanvasOverlayBar layer={layer} setLayer={setLayer} />}
        <Toolbar
          status={status}
          errorCount={report?.issues.filter((i) => i.severity === "error").length ?? 0}
          canAddSubnet={selection?.kind === "vnet"}
          canAddService={selection?.kind === "subnet"}
          canDelete={selection !== null}
          onDelete={deleteSelection}
          canUndo={canUndo}
          canRedo={canRedo}
          onUndo={undo}
          onRedo={redo}
          drawerOpen={drawerOpen}
          onToggleDrawer={toggleDrawer}
          designerMode={designerMode}
          onToggleDesignerMode={toggleDesignerMode}
          outlineOpen={outlineOpen}
          onToggleOutline={toggleOutline}
          onFitView={onFitSelection}
          onAddVNet={onAddVNet}
          onAddSubnet={onAddSubnet}
          onAddService={onAddService}
          onReset={onReset}
          onAutoLayout={onAutoLayout}
          autoLayouting={autoLayouting}
          onAddNote={() => addAnno("text")}
          onAddShape={() => addAnno("shape")}
          onAddLogo={() => { const url = window.prompt("Logo / image URL (https://… or data:…):"); if (url) addAnno("image", url.trim()); }}
        />
        <SelectionBreadcrumbs
          arch={arch}
          selection={selection}
          onPick={(s) => { setSelection(s); onSelect?.(s); }}
        />
        <ValidationFindingsProvider findings={validationStream.findings}>
        <RenameProvider value={renameValue}>
        <ReactFlow
          nodes={nodes}
          edges={edges}
          nodeTypes={NODE_TYPES}
          onNodesChange={onNodesChange}
          onEdgesChange={onEdgesChange}
          onNodeDragStop={onNodeDragStop}
          onNodeClick={onNodeClick}
          onNodeContextMenu={onNodeContextMenu}
          onEdgeClick={onEdgeClick}
          onPaneClick={onPaneClick}
          onConnect={onConnect}
          // Multi-select: shift-click or ⌘/Ctrl-click adds to the
          // selection; the box-select drag also picks up everything
          // it intersects. onSelectionChange syncs our local set.
          multiSelectionKeyCode={["Shift", "Meta", "Control"]}
          selectionKeyCode="Shift"
          onSelectionChange={({ nodes: selNodes }) => {
            const ids = new Set(selNodes.map((n) => n.id));
            setMultiSelectIds((prev) => {
              // Avoid emitting a fresh Set if nothing changed —
              // prevents an infinite render loop because the new Set
              // reference would re-trigger the effect.
              if (prev.size === ids.size && [...prev].every((x) => ids.has(x))) return prev;
              return ids;
            });
          }}
          snapToGrid
          snapGrid={[16, 16]}
          fitView
          fitViewOptions={{ padding: 0.15 }}
          minZoom={0.15}
          maxZoom={2.5}
          deleteKeyCode={null}
          proOptions={{ hideAttribution: true }}
        >
          <Background gap={16} size={1} />
          <Controls position="bottom-right" />
          <MiniMap
            position="bottom-left"
            pannable
            zoomable
            ariaLabel="Architecture minimap"
            className="bg-card! border! border-border! rounded-md"
            nodeStrokeWidth={2}
            nodeColor={(n) => (n.type === "vnet" ? "#8b5cf6" : n.type === "subnet" ? "#64748b" : n.type === "annotation" ? "#f59e0b" : "#94a3b8")}
          />
          {arch.vnets.length === 0 && <CanvasEmptyState />}
        </ReactFlow>
        </RenameProvider>
        </ValidationFindingsProvider>
        {contextMenu && (
          <NodeContextMenu
            x={contextMenu.x}
            y={contextMenu.y}
            selection={contextMenu.selection}
            onDelete={() => { deleteSelection(); setContextMenu(null); }}
            onDuplicate={() => {
              const sel = contextMenu.selection;
              if (sel && (sel.kind === "vnet" || sel.kind === "subnet" || sel.kind === "service")) {
                const next = duplicateNode(arch, sel);
                setArch(next.arch);
                if (next.selection) {
                  setSelection(next.selection);
                  onSelect?.(next.selection);
                }
                toast.push({ kind: "success", title: `Duplicated ${sel.kind}` });
              }
              setContextMenu(null);
            }}
            onClose={() => setContextMenu(null)}
          />
        )}
        <CanvasSearchPalette
          open={searchOpen}
          onClose={() => setSearchOpen(false)}
          arch={arch}
          onPick={(sel) => { setSelection(sel); onSelect?.(sel); }}
        />
      </div>
      {selection !== null && (
        <aside className="w-72 shrink-0 border-l border-border bg-card overflow-y-auto">
          {selection.kind === "service" ? (
            <ResourceForm
              arch={arch}
              selection={selection}
              cloud={cloud ?? "azure"}
              onChange={apply}
              onClearSelection={() => { setSelection(null); onSelect?.(null); }}
            />
          ) : (
            <EditPanel
              arch={arch}
              selection={selection}
              onChange={apply}
              onClearSelection={() => setSelection(null)}
              onSelectionUpdate={(next) => { setSelection(next); onSelect?.(next); }}
            />
          )}
        </aside>
      )}
    </div>
  );
}

// Resolve where a click/drop-without-target should land: the selected subnet,
// else the selected VNet's first subnet, else the first app/single VNet's first
// subnet — so adding a resource always succeeds (Brainboard-style).
function resolveTarget(
  arch: NetworkArchitecture,
  selection: Selection,
): { vnet: string; subnet: string } | null {
  if (selection?.kind === "subnet") return { vnet: selection.vnetName, subnet: selection.subnetName };
  if (selection?.kind === "vnet") {
    const v = arch.vnets.find((x) => x.name === selection.vnetName);
    if (v?.subnets[0]) return { vnet: v.name, subnet: v.subnets[0].name };
  }
  const pref = arch.vnets.find((v) => (v.role === "spoke-app" || v.role === "single") && v.subnets.length > 0)
    ?? arch.vnets.find((v) => v.subnets.length > 0);
  if (pref?.subnets[0]) return { vnet: pref.name, subnet: pref.subnets[0].name };
  return null;
}

function parseNodeSelection(node: Node): Selection {
  const id = node.id;
  if (id.startsWith("vnet::")) return { kind: "vnet", vnetName: id.slice(6) };
  if (id.startsWith("subnet::")) {
    const [, vnet, subnet] = id.split("::");
    return { kind: "subnet", vnetName: vnet, subnetName: subnet };
  }
  if (id.startsWith("svc::")) {
    const [, vnet, subnet, idx] = id.split("::");
    return { kind: "service", vnetName: vnet, subnetName: subnet, serviceIndex: Number(idx) };
  }
  return null;
}

function endpointName(rfNodeId: string): string | null {
  if (rfNodeId.startsWith("vnet::")) return rfNodeId.slice(6);
  if (rfNodeId.startsWith("ext::")) return rfNodeId.slice(5);
  return null;
}

// ─── Toolbar ──────────────────────────────────────────────────────────

type ToolbarProps = {
  status: ReturnType<typeof useAutoSave>["status"];
  errorCount: number;
  canAddSubnet: boolean;
  canAddService: boolean;
  canDelete: boolean;
  onDelete: () => void;
  canUndo: boolean;
  canRedo: boolean;
  onUndo: () => void;
  onRedo: () => void;
  drawerOpen: boolean;
  onToggleDrawer: () => void;
  /** Designer redesign D4 — opt-in immersive mode. The toggle lives
   *  here; the heavy lifting (drawer auto-close, future panel
   *  collapse) happens in ArchEditor's state. */
  designerMode: boolean;
  onToggleDesignerMode: () => void;
  outlineOpen: boolean;
  onToggleOutline: () => void;
  /** G6 #31 — fit-view. Smart: fits the selection if there is one,
   *  else fits the whole canvas. */
  onFitView: () => void;
  onAddVNet: () => void;
  onAddSubnet: () => void;
  onAddService: () => void;
  onReset: () => void;
  onAutoLayout: () => void;
  autoLayouting: boolean;
  onAddNote: () => void;
  onAddLogo: () => void;
  onAddShape: () => void;
};

function Toolbar(p: ToolbarProps) {
  return (
    <div className="absolute top-2 left-2 z-10 flex items-center gap-1.5 bg-card/95 backdrop-blur border border-border rounded-md px-1.5 py-1 shadow-sm">
      <ToolBtn
        onClick={p.onToggleDrawer}
        icon={p.drawerOpen ? <PanelLeftClose className="h-3 w-3" /> : <PanelLeftOpen className="h-3 w-3" />}
        title={p.drawerOpen ? "Hide resources" : "Show resources"}
      >
        {p.drawerOpen ? "Hide" : "Resources"}
      </ToolBtn>
      <ToolBtn
        onClick={p.onToggleDesignerMode}
        icon={<Maximize2 className="h-3 w-3" />}
        title={p.designerMode ? "Exit designer mode" : "Enter designer mode (immersive)"}
      >
        {p.designerMode ? "Exit designer" : "Designer"}
      </ToolBtn>
      <ToolBtn
        onClick={p.onToggleOutline}
        icon={<ListTree className="h-3 w-3" />}
        title={p.outlineOpen ? "Hide outline" : "Show outline (hierarchy view)"}
      >
        {p.outlineOpen ? "Hide outline" : "Outline"}
      </ToolBtn>
      <span className="w-px h-4 bg-border mx-0.5" />
      {/* + VNet / + Subnet moved into the palette as draggable rows
          (Designer redesign D1). + Service stays because it has
          useful "add to currently-selected subnet" semantics keyboard
          users rely on. */}
      <ToolBtn onClick={p.onAddService} disabled={!p.canAddService} icon={<Plus className="h-3 w-3" />}>
        Service
      </ToolBtn>
      <ToolBtn onClick={p.onDelete} disabled={!p.canDelete} icon={<Trash2 className="h-3 w-3" />} title="Delete selection (Del)">
        Delete
      </ToolBtn>
      <span className="w-px h-4 bg-border mx-0.5" />
      <ToolBtn onClick={p.onUndo} disabled={!p.canUndo} icon={<Undo2 className="h-3 w-3" />} title="Undo (⌘/Ctrl+Z)">Undo</ToolBtn>
      <ToolBtn onClick={p.onRedo} disabled={!p.canRedo} icon={<Redo2 className="h-3 w-3" />} title="Redo (⌘/Ctrl+⇧+Z)">Redo</ToolBtn>
      <span className="w-px h-4 bg-border mx-0.5" />
      <ToolBtn onClick={p.onAutoLayout} disabled={p.autoLayouting} icon={p.autoLayouting ? <Loader2 className="h-3 w-3 animate-spin" /> : <LayoutGrid className="h-3 w-3" />}>
        Auto-layout
      </ToolBtn>
      <ToolBtn onClick={p.onFitView} icon={<Crosshair className="h-3 w-3" />} title="Fit selection (or whole canvas)">
        Fit
      </ToolBtn>
      <span className="w-px h-4 bg-border mx-0.5" />
      <ToolBtn onClick={p.onAddNote} icon={<Type className="h-3 w-3" />} title="Add a text note">Note</ToolBtn>
      <ToolBtn onClick={p.onAddLogo} icon={<ImageIcon className="h-3 w-3" />} title="Add a logo / image by URL">Logo</ToolBtn>
      <ToolBtn onClick={p.onAddShape} icon={<Square className="h-3 w-3" />} title="Add a group box / shape">Shape</ToolBtn>
      <span className="w-px h-4 bg-border mx-0.5" />
      <ToolBtn onClick={p.onReset} icon={<RotateCcw className="h-3 w-3" />}>Reset</ToolBtn>
      <span className="w-px h-4 bg-border mx-0.5" />
      <SaveBadge status={p.status} errorCount={p.errorCount} />
    </div>
  );
}

function ToolBtn({
  onClick, disabled, icon, title, children,
}: {
  onClick: () => void;
  disabled?: boolean;
  icon: React.ReactNode;
  title?: string;
  children: React.ReactNode;
}) {
  return (
    <button
      type="button"
      onClick={onClick}
      disabled={disabled}
      title={title}
      className="flex items-center gap-1 px-1.5 py-0.5 text-[11px] font-medium rounded hover:bg-secondary disabled:opacity-40 disabled:cursor-not-allowed"
    >
      {icon}{children}
    </button>
  );
}

function SaveBadge({
  status, errorCount,
}: { status: ToolbarProps["status"]; errorCount: number }) {
  if (status.state === "idle") {
    return <span className="text-[10px] text-muted-foreground px-1">ready</span>;
  }
  if (status.state === "saving") {
    return (
      <span className="flex items-center gap-1 text-[10px] text-muted-foreground px-1">
        <Loader2 className="h-3 w-3 animate-spin" /> saving
      </span>
    );
  }
  if (status.state === "saved") {
    if (errorCount > 0) {
      return (
        <span className="flex items-center gap-1 text-[10px] text-status-warning px-1" title="Validator errors">
          <AlertTriangle className="h-3 w-3" /> {errorCount} {errorCount === 1 ? "error" : "errors"}
        </span>
      );
    }
    return (
      <span className="flex items-center gap-1 text-[10px] text-status-pass px-1">
        <CheckCircle2 className="h-3 w-3" /> saved
      </span>
    );
  }
  return (
    <span className="flex items-center gap-1 text-[10px] text-destructive px-1" title={status.message}>
      <AlertTriangle className="h-3 w-3" /> save failed
    </span>
  );
}


// ─── Canvas empty state (D5) ─────────────────────────────────────────
//
// Renders inside the ReactFlow viewport when the architecture has zero
// VNets. ``pointer-events-none`` so it doesn't intercept drags — the
// user's drop still lands on the actual ReactFlow pane underneath,
// triggering the auto-scaffold path from D2.

// ─── Right-click context menu (Designer A3) ─────────────────────────


function NodeContextMenu({
  x, y, selection, onDelete, onDuplicate, onClose,
}: {
  x: number;
  y: number;
  selection: Selection;
  onDelete: () => void;
  onDuplicate: () => void;
  onClose: () => void;
}) {
  if (!selection) return null;
  const kindLabel =
    selection.kind === "vnet"       ? "VNet" :
    selection.kind === "subnet"     ? "Subnet" :
    selection.kind === "service"    ? "Service" :
    selection.kind === "connection" ? "Connection" :
                                      "Item";
  // G3 #14 — Duplicate is only meaningful for nodes, not edges.
  const canDuplicate = selection.kind === "vnet" || selection.kind === "subnet" || selection.kind === "service";
  // Clamp to viewport so the menu doesn't render off-screen.
  const left = Math.min(x, window.innerWidth - 200);
  const top = Math.min(y, window.innerHeight - 180);
  return (
    <div
      role="menu"
      onClick={(e) => e.stopPropagation()}
      className="fixed z-50 min-w-45 rounded-md border border-border bg-card shadow-xl py-1 text-[12.5px]"
      style={{ left, top }}
    >
      <div className="px-3 py-1.5 text-[10px] uppercase tracking-wider text-muted-foreground border-b border-border/60 mb-1">
        {kindLabel}
      </div>
      {canDuplicate && (
        <button
          type="button"
          role="menuitem"
          onClick={onDuplicate}
          className="w-full px-3 py-1.5 text-left hover:bg-secondary text-foreground inline-flex items-center gap-2"
        >
          <Copy className="h-3.5 w-3.5" />
          Duplicate
          <span className="ml-auto text-[10px] text-muted-foreground">⌘D</span>
        </button>
      )}
      <button
        type="button"
        role="menuitem"
        onClick={onDelete}
        className="w-full px-3 py-1.5 text-left hover:bg-secondary text-status-fail inline-flex items-center gap-2"
      >
        <Trash2 className="h-3.5 w-3.5" />
        Delete
        <span className="ml-auto text-[10px] text-muted-foreground">Del</span>
      </button>
      <div className="my-1 border-t border-border/60" />
      <button
        type="button"
        role="menuitem"
        onClick={onClose}
        className="w-full px-3 py-1.5 text-left hover:bg-secondary text-muted-foreground inline-flex items-center gap-2"
      >
        <CheckCircle2 className="h-3.5 w-3.5" />
        Keep selection
        <span className="ml-auto text-[10px] text-muted-foreground">Esc</span>
      </button>
    </div>
  );
}


// ─── Selection breadcrumbs (G6 #32) ─────────────────────────────────


function SelectionBreadcrumbs({
  arch, selection, onPick,
}: {
  arch: NetworkArchitecture;
  selection: Selection;
  onPick: (s: Selection) => void;
}) {
  if (!selection) return null;
  if (selection.kind === "connection") return null;

  // Resolve the chain: Region → VNet → Subnet → Service.
  const vnetName =
    selection.kind === "vnet" ? selection.vnetName :
    selection.kind === "subnet" ? selection.vnetName :
    selection.kind === "service" ? selection.vnetName :
    null;
  if (!vnetName) return null;
  const vnet = arch.vnets.find((v) => v.name === vnetName);
  if (!vnet) return null;

  const subnetName =
    selection.kind === "subnet" ? selection.subnetName :
    selection.kind === "service" ? selection.subnetName :
    null;
  const subnet = subnetName ? vnet.subnets.find((s) => s.name === subnetName) : null;

  const service =
    selection.kind === "service" && subnet
      ? subnet.services[selection.serviceIndex]
      : null;

  return (
    <div className="absolute top-2 right-2 z-10 flex items-center gap-1 bg-card/95 backdrop-blur border border-border rounded-md px-2 py-1 shadow-sm text-[11px]">
      <span className="text-muted-foreground uppercase tracking-wide text-[10px]">{vnet.region}</span>
      <span className="text-muted-foreground/60">›</span>
      <button
        type="button"
        onClick={() => onPick({ kind: "vnet", vnetName: vnet.name })}
        className="px-1 rounded hover:bg-secondary text-foreground font-medium"
      >
        {vnet.name}
      </button>
      {subnet && (
        <>
          <span className="text-muted-foreground/60">›</span>
          <button
            type="button"
            onClick={() => onPick({ kind: "subnet", vnetName: vnet.name, subnetName: subnet.name })}
            className="px-1 rounded hover:bg-secondary text-foreground"
          >
            {subnet.name}
          </button>
        </>
      )}
      {service && subnet && (
        <>
          <span className="text-muted-foreground/60">›</span>
          <span className="px-1 text-status-purple font-medium">{service.name}</span>
        </>
      )}
    </div>
  );
}


function CanvasEmptyState() {
  return (
    <div
      className="absolute inset-0 flex items-center justify-center pointer-events-none z-0 select-none"
      aria-hidden
    >
      <div className="flex flex-col items-center gap-3 max-w-sm px-6 py-8 rounded-xl bg-card/70 backdrop-blur-sm border border-dashed border-border/80">
        <span className="inline-flex h-12 w-12 items-center justify-center rounded-full bg-gradient-to-br from-fuchsia-500/15 via-violet-500/15 to-indigo-500/15 ring-1 ring-status-purple/30 text-status-purple">
          <Boxes className="h-6 w-6" />
        </span>
        <div className="text-center">
          <div className="text-[15px] font-semibold tracking-tight text-foreground">
            Drag a container or service here
          </div>
          <p className="mt-1 text-[12.5px] text-muted-foreground leading-relaxed">
            Start from the palette on the left. Containers (Region · VNet ·
            Subnet) nest by drop target; services land in the nearest subnet
            — empty canvas? We scaffold the parents for you.
          </p>
        </div>
      </div>
    </div>
  );
}
