// TypeScript mirror of backend/matrix_mado/modules/knowledge/schemas.py.
// Kept in lock-step manually for now — when the API changes, both files
// move. Same arrangement as features/operations/sre-types.ts.

export type SourceKind = "github" | "confluence" | "jira";
export type ConnectorStatus = "connected" | "disconnected" | "error" | "indexing";

export interface KeyValue { key: string; value: string }

export interface Citation {
  source_kind: SourceKind;
  source_url: string;
  title: string;
  snippet: string;
  last_indexed_at: string;
}

export interface Chunk {
  id: string;
  citation: Citation;
  text: string;
  score: number;
  tags: KeyValue[];
}

export interface KnowledgeQuery {
  query: string;
  sources?: SourceKind[];
  project_id?: string;
  component_ref?: string;
  top_k?: number;
}

export interface KnowledgeResponse {
  chunks: Chunk[];
  sources_queried: SourceKind[];
  elapsed_ms: number;
  /** "live" once pgvector is wired (Phase 2); "mock" while the canned
   *  retriever serves results (Phase 1). The UI surfaces this so users
   *  can tell at a glance whether they're looking at real evidence. */
  mode: "live" | "mock";
}

export interface ConnectorInfo {
  kind: SourceKind;
  label: string;
  status: ConnectorStatus;
  doc_count: number;
  last_indexed_at: string | null;
  detail: string;
}

export interface ConnectorList {
  connectors: ConnectorInfo[];
}

// ── GraphRAG types (Phase 3 — surfaced here so the GraphView can compile) ──
export type GraphNodeKind = "System" | "Component" | "API" | "Resource" | "Group";
export type GraphEdgeKind = "partOf" | "dependsOn" | "providesApi" | "consumesApi" | "ownedBy" | "hasPart";

export interface GraphNode {
  id: string;
  kind: GraphNodeKind;
  name: string;
  annotations: KeyValue[];
}

export interface GraphEdge {
  src: string;
  dst: string;
  kind: GraphEdgeKind;
}

export interface KnowledgeGraph {
  architecture_id: string;
  nodes: GraphNode[];
  edges: GraphEdge[];
}
