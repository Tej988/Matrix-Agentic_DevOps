"""Backend modules shared by both Build and Operate journeys.

Namespace shim — re-exports the canonical modules from their historical
locations so the ownership map is visible at the import level without
physically moving files yet. See ``modules/README.md`` for the
ownership map and the rationale.
"""
from __future__ import annotations

# Re-exports — bring the canonical modules under the ``shared`` namespace.
from .. import knowledge      # noqa: F401  — RAG retrieval
from .. import orchestration  # noqa: F401  — workflow orchestrator + SSE
from .. import orgs           # noqa: F401  — org / workspace store (incl. workspace.mode)
from .. import platform       # noqa: F401  — cross-module data accessors
from .. import projects       # noqa: F401  — top-level projects store

__all__ = [
    "knowledge",
    "orchestration",
    "orgs",
    "platform",
    "projects",
]
