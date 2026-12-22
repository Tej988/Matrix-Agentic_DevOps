"""Pydantic shapes for schema overrides."""
from __future__ import annotations

from datetime import datetime
from typing import Literal

from pydantic import BaseModel, ConfigDict, Field


# What kind of patch this override applies. Today only `augment_block`
# is wired in the UI; the other kinds are reserved for v2 (more
# precise replacements when text-substitution proves too coarse).
OverrideKind = Literal["augment_block", "ensure_required_arg", "post_resource_emit"]


class SchemaOverride(BaseModel):
    """One server-side patch that the UI applies to every future
    resource of `resource_type`.

    Patch contract today:
      • `kind = "augment_block"`: `patch_text` is HCL injected INSIDE
        the resource block, right before the closing `}`. Idempotent
        — UI checks if the text already appears before inserting.

    `hint_count` tracks how many times the IaC fixer saw the same
    pattern that produced this override. A future tightening could
    require N >= 2 before auto-applying (today auto-applies on first
    structural hint — bias toward demo speed).
    """

    model_config = ConfigDict(extra="forbid")

    resource_type: str = Field(
        description="Terraform resource type the override targets — e.g. 'azurerm_application_gateway'."
    )
    kind: OverrideKind = Field(
        default="augment_block",
        description="Patch strategy. `augment_block` is the only one wired in the UI today.",
    )
    patch_text: str = Field(
        description=(
            "HCL fragment to inject. For `augment_block`, the fragment is "
            "inserted INSIDE the resource block immediately before the "
            "closing brace. Multiple lines are fine; the UI handles "
            "indentation."
        ),
    )
    rationale: str = Field(
        description="Why this patch exists. Surfaces in admin UI + ops review.",
    )
    source: Literal["iac_fixer", "manual"] = Field(
        default="iac_fixer",
        description="Who created the override. `iac_fixer` = auto-derived from a structural hint; `manual` = admin-authored.",
    )
    hint_count: int = Field(
        default=1,
        ge=1,
        description="How many structural-hint observations produced this override. Increments each time the fixer sees the same pattern.",
    )
    created_at: datetime = Field(default_factory=lambda: datetime.utcnow())
    updated_at: datetime = Field(default_factory=lambda: datetime.utcnow())


class StructuralHintInput(BaseModel):
    """Shape the fixer hands to `record_structural_hint`. Mirrors
    the `StructuralHint` from `iac_fixer.schemas` but stays decoupled
    so the override store doesn't import from the fixer (the dep
    arrow points the other way)."""

    model_config = ConfigDict(extra="forbid")
    resource_type: str
    bug_pattern: str
    proposed_fix_summary: str
    patch_text: str | None = None
