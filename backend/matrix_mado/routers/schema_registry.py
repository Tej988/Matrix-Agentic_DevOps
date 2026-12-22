"""Schema registry router — public surface for the UI to fetch
curated, provider-validated UI schemas.

Endpoints:

    GET  /api/schema-registry/lookup        - cache check / curate
    GET  /api/schema-registry/list          - admin: list everything cached
    POST /api/schema-registry/invalidate    - admin: force a re-curate
    GET  /api/schema-registry/health        - vendored provider schemas + counts
"""
from __future__ import annotations

import structlog
from fastapi import APIRouter, HTTPException, Query

from ..modules.schema_registry import (
    delete_cached,
    get_or_curate_schema,
    list_cached,
    lookup_cached_schema,
)
from ..modules.schema_registry.provider_schema import is_vendored, schema_file_for
from ..modules.schema_registry.schemas import CuratedSchema, LookupResponse

log = structlog.get_logger(__name__)

router = APIRouter(prefix="/api/schema-registry", tags=["schema-registry"])


@router.get("/lookup", response_model=LookupResponse)
def lookup(
    provider: str = Query(..., description="azurerm | aws | google"),
    provider_version: str = Query(..., description="Semver, e.g. '4.78.0'"),
    resource_type: str = Query(..., description="Provider resource type"),
    curate_on_miss: bool = Query(default=True),
) -> LookupResponse:
    """The hot path. UI calls this when a service is added to the canvas.

    Cache hit → returns curated schema immediately (~10ms).
    Cache miss → Slice B kicks off the curator. Today (Slice A) we
    return {found: false} on miss so the UI falls back to the
    hand-coded TS schema until Slice B lands."""
    schema = get_or_curate_schema(
        provider, provider_version, resource_type,
        curate_on_miss=curate_on_miss,
    )
    if schema is None:
        return LookupResponse(found=False, cached=False)
    return LookupResponse(found=True, cached=True, curated=schema)


@router.get("/list", response_model=list[CuratedSchema])
def list_all(
    provider: str | None = Query(default=None),
) -> list[CuratedSchema]:
    """Admin / diagnostic: dump every cached schema."""
    return list_cached(provider)


@router.post("/invalidate")
def invalidate(
    provider: str,
    provider_version: str,
    resource_type: str,
) -> dict[str, bool]:
    """Force-drop a cached schema row so the next lookup re-curates.

    Used by ops to force a refresh after a provider version bump, OR
    after we've identified a schema produced a buggy `terraform plan`
    that wasn't caught by the validator."""
    ok = delete_cached(provider, provider_version, resource_type)
    if not ok:
        raise HTTPException(status_code=404, detail="No such cached schema")
    return {"invalidated": True}


@router.get("/health")
def health() -> dict[str, object]:
    """Diagnose what's vendored + what's cached so the operator can
    see at a glance whether the registry is set up."""
    # List of (provider, version, vendored?) for common combos. Extend
    # as more providers come online.
    candidates = [
        ("azurerm", "4.78.0"),
        ("azurerm", "5.0.0"),
        ("aws", "5.0.0"),
        ("google", "5.0.0"),
    ]
    vendored = [
        {
            "provider": p, "version": v,
            "path": str(schema_file_for(p, v)),
            "present": is_vendored(p, v),
        }
        for p, v in candidates
    ]
    cached = list_cached()
    return {
        "vendored_provider_schemas": vendored,
        "cached_count": len(cached),
        "cached_by_provider": {
            p: sum(1 for c in cached if c.provider == p)
            for p in {c.provider for c in cached}
        },
        "validated_count": sum(1 for c in cached if c.validated),
    }


def _peek_cached(provider: str, version: str, rt: str) -> CuratedSchema | None:
    """Internal helper exported for tests."""
    return lookup_cached_schema(provider, version, rt)
