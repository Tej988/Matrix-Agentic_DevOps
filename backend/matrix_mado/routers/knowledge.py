"""Knowledge HTTP surface — Phase 1 stub.

  POST /api/knowledge/search        → KnowledgeResponse (chunks + meta)
  GET  /api/knowledge/connectors    → ConnectorList    (Sources tab)

Phase-2 expansions (per the Q1 plan):
  POST /api/knowledge/index                          (admin trigger)
  POST /api/knowledge/connectors/{kind}/connect      (OAuth flow)
  POST /api/knowledge/connectors/{kind}/webhook      (incremental crawl)
  GET  /api/knowledge/graph/{architecture_id}        (GraphRAG slice)

This module stays minimal — every endpoint is a thin wrapper around
the bounded-context functions in `modules.knowledge.*`. No agent
orchestration here; that lives in the SRE/IaC/Architect agents which
will *call* the retriever in Phase 2.
"""
from __future__ import annotations

from fastapi import APIRouter

from ..modules.knowledge.retriever import search
from ..modules.knowledge.schemas import (
    ConnectorInfo,
    ConnectorList,
    KnowledgeQuery,
    KnowledgeResponse,
)

router = APIRouter(prefix="/api/knowledge", tags=["knowledge"])


@router.post("/search", response_model=KnowledgeResponse)
def post_search(query: KnowledgeQuery) -> KnowledgeResponse:
    """Run the retriever. Mock-backed in Phase 1; pgvector in Phase 2.

    The KnowledgeResponse's `mode` field tells the UI which of the two
    backends served the result so users can see whether they're looking
    at real evidence or the stub seed corpus."""
    return search(query)


@router.get("/connectors", response_model=ConnectorList)
def get_connectors() -> ConnectorList:
    """List connectors and their last-indexed state for the Sources tab.

    Phase 1: returns the three v1 connectors with `status="disconnected"`
    and stub doc counts. Phase 2 swaps in real per-tenant state from
    the identity bounded context."""
    return ConnectorList(connectors=[
        ConnectorInfo(
            kind="github",
            label="GitHub",
            status="disconnected",
            doc_count=0,
            last_indexed_at=None,
            detail="Connect a GitHub App to start indexing repos. Webhook-driven incremental.",
        ),
        ConnectorInfo(
            kind="confluence",
            label="Confluence",
            status="disconnected",
            doc_count=0,
            last_indexed_at=None,
            detail="Connect via API token; scope by space. Poll-based incremental (5-minute cadence).",
        ),
        ConnectorInfo(
            kind="jira",
            label="Jira",
            status="disconnected",
            doc_count=0,
            last_indexed_at=None,
            detail="Connect via API token; scope by project + JQL. Poll-based incremental.",
        ),
    ])
