"""Schema overrides — server-side store of TF patches that propagate
across deploys.

The IaC fixer's runtime patches only repair ONE deploy. When the
fixer detects a STRUCTURAL bug (same error pattern recurring across
resources of the same type — e.g. "every azurerm_application_gateway
is missing required blocks"), it writes a `SchemaOverride` here.

On the next TF generation, the UI's `terraform-gen.ts` calls
`GET /api/schema-overrides` and applies any patches matching the
resources it's emitting. Result: the bug never reaches deploy again
because the rendered TF is already correct.

Storage today is a single JSON file at
`backend/data/schema_overrides.json` — small enough to read entirely
on each request, easy to inspect / git-diff for ops review. Move to
a DB table when the file grows past ~50 entries.
"""
from .schemas import OverrideKind, SchemaOverride
from .storage import (
    delete_override,
    get_override,
    list_overrides,
    record_structural_hint,
    set_override,
)

__all__ = [
    "OverrideKind",
    "SchemaOverride",
    "delete_override",
    "get_override",
    "list_overrides",
    "record_structural_hint",
    "set_override",
]
