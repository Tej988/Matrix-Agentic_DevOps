// Dependency graph + topological sort for the Studio (A3).
//
// A NetworkArchitecture is a tree (vnet → subnet → service) plus VNet-to-VNet
// connections. There's no explicit per-service call graph in the model, so
// we infer edges from architectural conventions:
//   • compute services depend on data + storage + security in the SAME VNet
//     (best-effort proxy for "what would a 3-tier service call here?").
//   • every service emits telemetry to any monitoring service in the VNet.
//   • VNet connections imply spoke ↔ hub dependencies (data flows hub-out).
//
// Output drives:
//   • EditPanel "Dependencies" section (deps + dependents per selected service).
//   • the Studio canvas blast-radius highlight (when a service is selected).
//   • the BottomPanel Deployment Plan tab — a topo-sorted deploy order.
import type { NetworkArchitecture, NetworkService } from "../../components/arch-editor/types";

export interface GraphNode {
  id: string;                 // svc::vnet::subnet::idx
  serviceName: string;
  kind: NetworkService["kind"];
  vnetName: string;
  subnetName: string;
  region: string;
}
export interface GraphEdge {
  from: string;
  to: string;
  kind: "depends-on" | "telemetry";
  label?: string;
}
export interface Graph {
  nodes: GraphNode[];
  edges: GraphEdge[];
}

const DEPS_KIND_FROM = new Set<NetworkService["kind"]>(["compute", "integration", "ai"]);
const DEPS_KIND_TO = new Set<NetworkService["kind"]>(["data", "storage", "security"]);

/** Flatten the arch into a graph, inferring edges from kind + locality. */
export function buildGraph(arch: NetworkArchitecture): Graph {
  const nodes: GraphNode[] = [];
  for (const v of arch.vnets) {
    for (const s of v.subnets) {
      s.services.forEach((svc, i) => {
        nodes.push({
          id: `svc::${v.name}::${s.name}::${i}`,
          serviceName: svc.name,
          kind: svc.kind,
          vnetName: v.name,
          subnetName: s.name,
          region: v.region,
        });
      });
    }
  }

  const byVnet = new Map<string, GraphNode[]>();
  for (const n of nodes) {
    const arr = byVnet.get(n.vnetName) ?? [];
    arr.push(n);
    byVnet.set(n.vnetName, arr);
  }

  const edges: GraphEdge[] = [];
  for (const v of arch.vnets) {
    const inV = byVnet.get(v.name) ?? [];
    const monitors = inV.filter((n) => n.kind === "monitoring");
    for (const n of inV) {
      // depends-on: compute/integration/ai → data/storage/security in same VNet
      if (DEPS_KIND_FROM.has(n.kind)) {
        for (const t of inV) if (t !== n && DEPS_KIND_TO.has(t.kind)) {
          edges.push({ from: n.id, to: t.id, kind: "depends-on" });
        }
      }
      // telemetry: every service → every monitoring service in its VNet
      for (const m of monitors) if (m !== n) {
        edges.push({ from: n.id, to: m.id, kind: "telemetry" });
      }
    }
  }
  return { nodes, edges };
}

/** Direct dependencies (outgoing) of a node. */
export function dependencies(graph: Graph, id: string): GraphNode[] {
  const ids = new Set(graph.edges.filter((e) => e.from === id).map((e) => e.to));
  return graph.nodes.filter((n) => ids.has(n.id));
}
/** Direct dependents (incoming) of a node. */
export function dependents(graph: Graph, id: string): GraphNode[] {
  const ids = new Set(graph.edges.filter((e) => e.to === id).map((e) => e.from));
  return graph.nodes.filter((n) => ids.has(n.id));
}

/** Transitive blast-radius — every node reachable from `id` in either
 *  direction. Returned as a Set of ids (including the origin). */
export function blastRadius(graph: Graph, id: string): Set<string> {
  const visited = new Set<string>([id]);
  const queue = [id];
  while (queue.length) {
    const cur = queue.shift()!;
    for (const e of graph.edges) {
      const other = e.from === cur ? e.to : e.to === cur ? e.from : null;
      if (other && !visited.has(other)) { visited.add(other); queue.push(other); }
    }
  }
  return visited;
}

/** Deterministic deploy order: VNets first (hub before spokes); within a
 *  VNet: subnets by purpose (network/security/management/shared, then app,
 *  then data); within a subnet: services by kind (network/security →
 *  monitoring → data/storage → compute/ai/integration). */
const VNET_ROLE_RANK: Record<string, number> = {
  hub: 0, "spoke-shared": 1, "spoke-ai": 2, "spoke-data": 3, "spoke-app": 4, single: 5,
};
const SUBNET_PURPOSE_RANK: Record<string, number> = {
  firewall: 0, gateway: 1, management: 2, shared: 3, "private-endpoint": 4, app: 5, data: 6, "ai-foundry": 7,
};
const KIND_RANK: Record<NetworkService["kind"], number> = {
  network: 0, security: 1, monitoring: 2, integration: 3, data: 4, storage: 5, ai: 6, compute: 7,
};

export interface DeployStep {
  order: number;
  label: string;
  detail: string;
  category: "vnet" | "subnet" | "service" | "connection";
}

export function deployPlan(arch: NetworkArchitecture): DeployStep[] {
  const steps: DeployStep[] = [];
  const vnets = [...arch.vnets].sort((a, b) => (VNET_ROLE_RANK[a.role] ?? 99) - (VNET_ROLE_RANK[b.role] ?? 99) || a.name.localeCompare(b.name));
  for (const v of vnets) {
    steps.push({ order: steps.length + 1, label: `Create VNet ${v.name}`, detail: `${v.cidr} · ${v.region} · ${v.role}`, category: "vnet" });
    const subnets = [...v.subnets].sort((a, b) => (SUBNET_PURPOSE_RANK[a.purpose] ?? 99) - (SUBNET_PURPOSE_RANK[b.purpose] ?? 99) || a.name.localeCompare(b.name));
    for (const s of subnets) {
      steps.push({ order: steps.length + 1, label: `Subnet ${s.name}`, detail: `${s.cidr} · ${s.purpose}`, category: "subnet" });
      const services = [...s.services].map((svc, i) => ({ svc, i })).sort((a, b) => (KIND_RANK[a.svc.kind] ?? 99) - (KIND_RANK[b.svc.kind] ?? 99));
      for (const { svc } of services) {
        steps.push({
          order: steps.length + 1,
          label: svc.name,
          detail: `${svc.kind}${svc.private_endpoint ? " · private endpoint" : ""}`,
          category: "service",
        });
      }
    }
  }
  for (const c of arch.connections) {
    steps.push({ order: steps.length + 1, label: `Peer ${c.from_vnet} → ${c.to_vnet}`, detail: `${c.kind}${c.description ? " · " + c.description : ""}`, category: "connection" });
  }
  return steps;
}
