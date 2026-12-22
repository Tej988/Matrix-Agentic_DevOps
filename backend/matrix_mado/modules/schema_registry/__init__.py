"""Schema registry — cached, AI-curated, provider-validated UI schemas
for cloud resources.

See ``schemas.py`` (types), ``storage.py`` (cache CRUD),
``provider_schema.py`` (vendored TF provider JSON loader), and
``service.py`` (the cache-or-fetch-or-curate orchestrator).

Public entry-point for the rest of the codebase:

    from matrix_mado.modules.schema_registry import get_or_curate_schema
    schema = get_or_curate_schema("azurerm", "4.78.0", "azurerm_linux_virtual_machine")

The service handles the entire path: cache check → provider schema
load → AI curator → terraform validate → cache write → return.
"""
from __future__ import annotations

from .schemas import CuratedSchema, CuratedField, ExtraTemplate
from .service import get_or_curate_schema, lookup_cached_schema
from .storage import delete_cached, list_cached, write_cached

__all__ = [
    "CuratedSchema",
    "CuratedField",
    "ExtraTemplate",
    "get_or_curate_schema",
    "lookup_cached_schema",
    "delete_cached",
    "list_cached",
    "write_cached",
]
