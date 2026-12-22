"""Projects persistence module.

Mirrors the frontend ``ui/lib/projects.ts`` localStorage store but
server-side, durable across sessions, multi-user, and the source of
truth once the FE migration swaps localStorage reads/writes for API
calls.

Public surface:

    from matrix_mado.modules.projects import storage

    p = storage.create_project(
        db, workspace_id=ws_id, name="payments-api", cloud="aws",
        owner_email="owner@northwindtech.com",
    )
    projects = storage.list_projects(db, workspace_id=ws_id)

The Pydantic wire shapes live next to the router (BE follow-up
commit) — they're projections of the ORM rows, not separate truth.
"""
from __future__ import annotations

from . import storage

__all__ = ["storage"]
