// ELK-powered auto-layout for the nested react-flow graph
// (region → vnet → subnet → service). Returns parent-relative positions +
// container sizes, which is exactly what react-flow expects for child nodes.
// elkjs (~1.4MB) is dynamically imported so it only loads when the user clicks
// "Auto-layout" — keeping the initial bundle/page load light.
import type { Edge, Node } from "@xyflow/react";

type Pos = { x: number; y: number };
type Size = { width: number; height: number };

export async function elkLayout(
  nodes: Node[],
  edges: Edge[],
): Promise<{ positions: Record<string, Pos>; sizes: Record<string, Size> }> {
  // @ts-ignore - elkjs ships no types for the bundled entry
  const ELK = (await import("elkjs/lib/elk.bundled.js")).default;
  const elk = new ELK();
  const childrenOf = (pid: string | undefined) =>
    nodes.filter((n) => (n.parentId ?? undefined) === pid);

  const sizeOf = (n: Node): Size => ({
    width: Number(n.style?.width) || 150,
    height: Number(n.style?.height) || 46,
  });

  const toElk = (n: Node): Record<string, unknown> => {
    const kids = childrenOf(n.id);
    const s = sizeOf(n);
    return {
      id: n.id,
      width: s.width,
      height: s.height,
      ...(kids.length
        ? { children: kids.map(toElk), layoutOptions: containerOpts(n.type) }
        : {}),
    };
  };

  const graph = {
    id: "root",
    layoutOptions: {
      "elk.algorithm": "layered",
      "elk.direction": "RIGHT",
      "elk.hierarchyHandling": "INCLUDE_CHILDREN",
      "elk.layered.spacing.nodeNodeBetweenLayers": "80",
      "elk.spacing.nodeNode": "56",
      "elk.padding": "[top=28,left=28,bottom=28,right=28]",
    },
    children: childrenOf(undefined).map(toElk),
    edges: edges.map((e) => ({ id: e.id, sources: [e.source], targets: [e.target] })),
  };

  const res = (await elk.layout(graph as never)) as Record<string, unknown>;
  const positions: Record<string, Pos> = {};
  const sizes: Record<string, Size> = {};

  const walk = (node: Record<string, unknown>) => {
    const kids = (node.children as Record<string, unknown>[] | undefined) ?? [];
    for (const c of kids) {
      positions[c.id as string] = { x: (c.x as number) ?? 0, y: (c.y as number) ?? 0 };
      if (typeof c.width === "number" && typeof c.height === "number") {
        sizes[c.id as string] = { width: c.width, height: c.height };
      }
      walk(c);
    }
  };
  walk(res);

  return { positions, sizes };
}

function containerOpts(type?: string): Record<string, string> {
  return {
    "elk.algorithm": "layered",
    "elk.direction": type === "subnet" ? "RIGHT" : "DOWN",
    "elk.padding": "[top=30,left=16,bottom=16,right=16]",
    "elk.spacing.nodeNode": "18",
  };
}
