"""Schema overrides HTTP surface.

Routes:
  GET    /api/schema-overrides            list every stored override
  GET    /api/schema-overrides/{type}     single override (404 if absent)
  PUT    /api/schema-overrides/{type}     admin: insert / replace
  DELETE /api/schema-overrides/{type}     admin: remove

The UI's `terraform-gen.ts` calls the list endpoint at generation
time and applies each matching patch to the rendered Terraform —
that's how durable fixes propagate without a code redeploy.
"""
from __future__ import annotations

import structlog
from fastapi import APIRouter, HTTPException

from ..modules.schema_overrides import (
    SchemaOverride,
    delete_override,
    get_override,
    list_overrides,
    set_override,
)

log = structlog.get_logger(__name__)
router = APIRouter(prefix="/api/schema-overrides", tags=["schema-overrides"])


@router.get("", response_model=list[SchemaOverride])
def list_all() -> list[SchemaOverride]:
    return list_overrides()


@router.get("/{resource_type}", response_model=SchemaOverride)
def get_one(resource_type: str) -> SchemaOverride:
    override = get_override(resource_type)
    if override is None:
        raise HTTPException(status_code=404, detail=f"No override for resource type {resource_type!r}.")
    return override


@router.put("/{resource_type}", response_model=SchemaOverride)
def upsert(resource_type: str, override: SchemaOverride) -> SchemaOverride:
    # Force the URL path to win — protects against payload/path mismatch
    # which would silently store the wrong key.
    if override.resource_type != resource_type:
        override = override.model_copy(update={"resource_type": resource_type})
    return set_override(override)


@router.delete("/{resource_type}", response_model=dict)
def delete(resource_type: str) -> dict:
    if not delete_override(resource_type):
        raise HTTPException(status_code=404, detail=f"No override for resource type {resource_type!r}.")
    return {"ok": True, "deleted": resource_type}
