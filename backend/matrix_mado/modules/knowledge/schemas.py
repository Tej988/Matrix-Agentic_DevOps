"""Pydantic shapes for the Knowledge Engine.

Strict-mode JSON schemas — every output keyed to a list, never a dict[K, V],
so OpenAI's structured-output strict mode accepts them without rewriting.

Source kinds (`SourceKind`) are deliberately enumerated. New connectors
(GitLab, Notion, ServiceNow, …) add a Literal entry here; nothing else
in the contract changes.
"""
from __future__ import annotations

from typing import Literal

from pydantic import BaseModel, Field

# ── Source taxonomy ────────────────────────────────────────────────────────
SourceKind = Literal[
    "github",       # repos, PRs, commits, READMEs, IaC
    "confluence",   # cloud REST; page bodies + tags
    "jira",         # issues + comments + linked PRs
    # Phase 3+ adds: "gitlab", "azure_repos", "bitbucket", "notion",
    # "sharepoint", "servicenow", "grafana", "datadog", "prometheus",
    # "splunk", "elastic", "argocd", "helm", "cloud_api"
]

ConnectorStatus = Literal["connected", "disconnected", "error", "indexing"]


# ── Chunk + Citation ───────────────────────────────────────────────────────
class Citation(BaseModel):
    """How an agent points back at the original source. Renders as a
    click-through in the UI so users can verify the evidence."""

    source_kind: SourceKind
    source_url: str = Field(..., description="Direct link to the chunk's origin (commit, page, ticket).")
    title: str = Field(..., description="Human-readable title for the row, e.g. 'PR #482 — pin connection pool size'.")
    snippet: str = Field(..., description="First ~280 chars of the chunk text — preview in the UI.")
    last_indexed_at: str = Field(..., description="ISO timestamp the source was last crawled.")


class Chunk(BaseModel):
    """A single retrieval result. The `score` is cosine similarity in
    [0, 1] (or BM25 score normalised to that range when embeddings are
    disabled)."""

    id: str = Field(..., description="Stable id: '{source_kind}:{external_id}:{chunk_index}'.")
    citation: Citation
    text: str = Field(..., description="Full chunk body — what the agent reasons over.")
    score: float = Field(..., ge=0, le=1, description="Relevance score; higher = more relevant.")
    # Free-form key/value tags — repo, branch, author, ticket-status, …
    # Strict mode allows this only because every value is a string.
    tags: list[KeyValue] = Field(default_factory=list)


class KeyValue(BaseModel):
    """One tag entry — strict mode forbids free-form `dict[K, V]` so we
    encode key/value as a list of these."""

    key: str
    value: str


# Pydantic forward-ref resolution.
Chunk.model_rebuild()


# ── Query request / response ───────────────────────────────────────────────
class KnowledgeQuery(BaseModel):
    """Inbound payload for POST /api/knowledge/search."""

    query: str = Field(..., min_length=2, description="Natural-language or keyword query.")
    sources: list[SourceKind] = Field(
        default_factory=list,
        description="Limit to these source kinds; empty list = all available.",
    )
    project_id: str | None = Field(
        default=None,
        description="Scope to entities tagged with `mado/project-id == <id>` (see Catalog).",
    )
    component_ref: str | None = Field(
        default=None,
        description="Scope to one component (e.g. 'component:checkout-api') — used by the Catalog Sources tab.",
    )
    top_k: int = Field(default=8, ge=1, le=20)


class KnowledgeResponse(BaseModel):
    """Returned by the retriever — chunks + a tiny meta header so the UI
    can show 'searched N sources in M ms' without an extra round-trip."""

    chunks: list[Chunk] = Field(default_factory=list)
    sources_queried: list[SourceKind] = Field(default_factory=list)
    elapsed_ms: int = Field(default=0, ge=0)
    # `mode` distinguishes a real Foundry-backed query from the mock /
    # offline fallback so the UI can label it for users (parallels the
    # `source: "ai" | "offline"` flag on SREAnalysis).
    mode: Literal["live", "mock"] = "mock"


# ── Connector status (Sources tab) ─────────────────────────────────────────
class ConnectorInfo(BaseModel):
    """One row in the Knowledge Hub's Sources tab."""

    kind: SourceKind
    label: str = Field(..., description="Display name, e.g. 'GitHub · acme-org'.")
    status: ConnectorStatus
    doc_count: int = Field(default=0, ge=0, description="How many documents we've indexed.")
    last_indexed_at: str | None = Field(default=None, description="ISO timestamp; None when never indexed.")
    detail: str = Field(default="", description="One-line context — error message, current crawl progress.")


class ConnectorList(BaseModel):
    connectors: list[ConnectorInfo] = Field(default_factory=list)


# ── GraphRAG ───────────────────────────────────────────────────────────────
GraphNodeKind = Literal["System", "Component", "API", "Resource", "Group"]
GraphEdgeKind = Literal["partOf", "dependsOn", "providesApi", "consumesApi", "ownedBy", "hasPart"]


class GraphNode(BaseModel):
    id: str = Field(..., description="Canonical ref: '{kind.lower()}:{name}'.")
    kind: GraphNodeKind
    name: str
    annotations: list[KeyValue] = Field(default_factory=list)


class GraphEdge(BaseModel):
    src: str = Field(..., description="Source node id.")
    dst: str = Field(..., description="Destination node id.")
    kind: GraphEdgeKind


class KnowledgeGraph(BaseModel):
    """One architecture's graph slice. `query_walk` (in graphrag.py) returns
    a subset of these for blast-radius / depends-on queries; the full graph
    flows through GET /api/knowledge/graph/{arch_id}."""

    architecture_id: str
    nodes: list[GraphNode] = Field(default_factory=list)
    edges: list[GraphEdge] = Field(default_factory=list)
