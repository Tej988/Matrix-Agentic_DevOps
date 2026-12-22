"""Orgs + workspaces persistence module.

Mirrors the frontend ``ui/features/orgs/org-store.ts`` two-level
tenancy model (Org → Workspace) but server-side, durable across
sessions, multi-user, and the source of truth once the FE migration
swaps localStorage for API calls.

Public surface:

    from matrix_mado.modules.orgs import storage

    org = storage.create_org(db, name="Northwind", slug="northwind",
                             owner_email="owner@northwindtech.com")
    workspaces = storage.list_workspaces(db, org_id=org.id)

Routers + tests import ``storage`` directly. The Pydantic wire
schemas live next to the router (BE follow-up commit) — they're
projections of the ORM rows, not separate truth.
"""
from __future__ import annotations

from . import storage

__all__ = ["storage"]
