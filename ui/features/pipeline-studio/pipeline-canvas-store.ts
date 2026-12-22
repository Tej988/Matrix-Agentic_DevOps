// Per-project canvas state for the Pipeline Studio. Mirrors the
// projects.ts subscriber pattern so the canvas survives reloads
// + multiple tabs of the same project stay in sync.
//
// Backend rollout: this becomes a row in `pipeline_canvases` keyed
// by (project_id, name). Today: localStorage only.
import { useEffect, useState } from "react";

import { nodeByKey, type PipelineNodeDef } from "./node-catalog";

/** A node on the canvas. `key` points at PipelineNodeDef.key for
 *  catalog lookup; `config` carries the form values the user filled
 *  in via the right drawer. */
export interface CanvasNode {
  id: string;
  /** PipelineNodeDef.key — drives label / icon / fields. */
  key: string;
  position: { x: number; y: number };
  config: Record<string, string | boolean>;
}

/** A directed edge. `kind` controls colour + dashing:
 *  default = sequential (gray solid)
 *  on-success = green solid
 *  on-failure = red dashed
 *  parallel = blue dotted (fan-out from one node to several). */
export type EdgeKind = "default" | "on-success" | "on-failure" | "parallel";

export interface CanvasEdge {
  id: string;
  source: string;
  target: string;
  kind: EdgeKind;
}

export interface PipelineCanvas {
  /** Stable identifier. Today = the project id; later (when
   *  multiple canvases per project land) = `${projectId}::${name}`. */
  id: string;
  name: string;
  nodes: CanvasNode[];
  edges: CanvasEdge[];
  updatedAt: string;
}


const KEY = "matrix.pipeline-canvases.v1";

type Listener = () => void;
const listeners = new Set<Listener>();
const emit = () => listeners.forEach((l) => l());


function read(): Record<string, PipelineCanvas> {
  try {
    const raw = localStorage.getItem(KEY);
    return raw ? (JSON.parse(raw) as Record<string, PipelineCanvas>) : {};
  } catch {
    return {};
  }
}


function write(all: Record<string, PipelineCanvas>): void {
  try {
    localStorage.setItem(KEY, JSON.stringify(all));
  } catch (err) {
    console.error("Failed to persist pipeline canvas:", err);
    return;
  }
  emit();
}


export function getCanvas(id: string): PipelineCanvas | null {
  return read()[id] ?? null;
}


export function saveCanvas(canvas: PipelineCanvas): void {
  const all = read();
  all[canvas.id] = { ...canvas, updatedAt: new Date().toISOString() };
  write(all);
}


export function deleteCanvas(id: string): void {
  const all = read();
  if (!(id in all)) return;
  delete all[id];
  write(all);
}


export function useCanvas(id: string | null | undefined): PipelineCanvas | null {
  const [v, setV] = useState<PipelineCanvas | null>(() => (id ? getCanvas(id) : null));
  useEffect(() => {
    if (!id) { setV(null); return; }
    const refresh = () => setV(getCanvas(id));
    refresh();
    listeners.add(refresh);
    return () => { listeners.delete(refresh); };
  }, [id]);
  return v;
}


// ─── Helpers ──────────────────────────────────────────────────────

let _idSeed = 0;
export function nextNodeId(): string {
  _idSeed += 1;
  return `n_${Date.now().toString(36)}_${_idSeed}`;
}


export function makeNodeFromDef(def: PipelineNodeDef, position: { x: number; y: number }): CanvasNode {
  const config: Record<string, string | boolean> = {};
  for (const f of def.fields ?? []) {
    if (f.default !== undefined) config[f.id] = f.default;
  }
  return {
    id: nextNodeId(),
    key: def.key,
    position,
    config,
  };
}


/** Lookup the catalog entry for a node (for label + icon + fields).
 *  Returns null when the key was orphaned (catalog entry deleted
 *  after the canvas was saved). The renderer should treat that as
 *  a placeholder. */
export function defFor(node: CanvasNode): PipelineNodeDef | null {
  return nodeByKey(node.key) ?? null;
}


// ─── Pre-built canvases ───────────────────────────────────────────
// 'Generate from architecture' starts from one of these templates +
// patches the source step with the project's repo + the deploy
// step with the project's resource group.

export interface CanvasSeed {
  nodes: CanvasNode[];
  edges: CanvasEdge[];
}


/** Canonical CI/CD pipeline — works for any project. */
export function seedCanonicalCiCd(): CanvasSeed {
  const x0 = 80, y0 = 120, step = 240;
  const n = (i: number, key: string): CanvasNode => {
    const d = nodeByKey(key)!;
    return makeNodeFromDef(d, { x: x0 + i * step, y: y0 });
  };
  const nodes: CanvasNode[] = [
    n(0, "src.git_checkout"),
    n(1, "build.docker"),
    n(2, "test.unit"),
    n(3, "sec.sast"),
    n(4, "sec.dependency"),
    n(5, "sec.container"),
    n(6, "approval.human"),
    n(7, "deploy.push_env"),
  ];
  const edges: CanvasEdge[] = nodes.slice(0, -1).map((src, i) => ({
    id: `e_${src.id}_${nodes[i + 1].id}`,
    source: src.id,
    target: nodes[i + 1].id,
    kind: "on-success",
  }));
  return { nodes, edges };
}


/** Infrastructure pipeline — plan / apply / drift / rollback shape. */
export function seedInfraPipeline(): CanvasSeed {
  const x0 = 80, y0 = 120, step = 240;
  const n = (i: number, key: string): CanvasNode => {
    const d = nodeByKey(key)!;
    return makeNodeFromDef(d, { x: x0 + i * step, y: y0 });
  };
  const nodes: CanvasNode[] = [
    n(0, "src.git_checkout"),
    n(1, "sec.iac"),
    n(2, "infra.tf_plan"),
    n(3, "approval.human"),
    n(4, "infra.tf_apply"),
    n(5, "infra.drift"),
  ];
  const edges: CanvasEdge[] = nodes.slice(0, -1).map((src, i) => ({
    id: `e_${src.id}_${nodes[i + 1].id}`,
    source: src.id,
    target: nodes[i + 1].id,
    kind: "on-success",
  }));
  return { nodes, edges };
}


/** SecOps pipeline — every security stage from the brief. */
export function seedSecOpsPipeline(): CanvasSeed {
  const x0 = 80, y0 = 120, step = 240;
  const n = (i: number, key: string): CanvasNode => {
    const d = nodeByKey(key)!;
    return makeNodeFromDef(d, { x: x0 + i * step, y: y0 });
  };
  const nodes: CanvasNode[] = [
    n(0, "src.git_checkout"),
    n(1, "sec.secrets"),
    n(2, "sec.sast"),
    n(3, "sec.dependency"),
    n(4, "sec.container"),
    n(5, "sec.iac"),
    n(6, "sec.matrix_agent"),
  ];
  const edges: CanvasEdge[] = nodes.slice(0, -1).map((src, i) => ({
    id: `e_${src.id}_${nodes[i + 1].id}`,
    source: src.id,
    target: nodes[i + 1].id,
    kind: "on-success",
  }));
  return { nodes, edges };
}
