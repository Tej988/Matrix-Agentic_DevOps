"""Pydantic shapes for the IaC fixer.

The fixer agent returns a `FixerPatch` — either a runtime patch (a
list of file edits to apply NOW for this deploy) or a structural hint
(no edits, but a description of a recurring bug pattern that should
become a schema override in Phase 2).

OpenAI strict-mode quirk: every field in `properties` must also appear
in `required`. Pydantic's default `model_json_schema()` only marks
fields without defaults as required, so we ship `json_schema_for_llm()`
on each top-level response model — the helper walks the tree, forces
`additionalProperties=false`, and adds every key to `required`. The
nullable fields stay nullable via `Optional[...]` typing, so the model
can still return `null` for "no structural hint" / "no give-up reason".
"""
from __future__ import annotations

from typing import Any, Literal

from pydantic import BaseModel, ConfigDict, Field


def _add_no_additional_properties(schema: dict[str, Any]) -> None:
    """Recursively prepare a Pydantic-generated JSON schema for OpenAI
    strict mode. Two rules OpenAI enforces that Pydantic doesn't:

      1. Every object must declare `additionalProperties: false`.
      2. Every key in `properties` must appear in `required` — even
         when Pydantic would call it optional. Nullable fields stay
         expressible via `type: [..., "null"]` from the typing.

    Walks the tree once after build; mirrors the same helper in
    `modules/platform_engineer/schemas.py` and `modules/l1_ops/schemas.py`.
    Local copy so this module stays independent — no shared module
    yet for these helpers (a future refactor moves them to
    `core/schemas.py`)."""
    if isinstance(schema, dict):
        if schema.get("type") == "object":
            schema["additionalProperties"] = False
            props = schema.get("properties", {})
            schema["required"] = list(props.keys())
        for v in schema.values():
            if isinstance(v, dict):
                _add_no_additional_properties(v)
            elif isinstance(v, list):
                for item in v:
                    if isinstance(item, dict):
                        _add_no_additional_properties(item)


class FixEdit(BaseModel):
    """One file edit. `find` MUST be a verbatim substring of `file`'s
    current content; `replace` is the new content for that span.

    For inserts (adding a missing block), `find` is the line BEFORE
    the insert point and `replace` is that same line PLUS the new
    block. This forces edits to be locally anchored so we never
    blindly overwrite the whole file."""
    model_config = ConfigDict(extra="forbid")
    file: str = Field(description="Relative path inside the workdir, e.g. 'services.tf'.")
    find: str = Field(description="Verbatim substring to locate. Empty string is NOT allowed.", min_length=1)
    replace: str = Field(description="Text that replaces `find`. May be the same as `find` plus extra content (effectively an insert after the anchor).")
    rationale: str = Field(description="One-sentence explanation of WHY this edit fixes the validator error. Quotes the specific error message it addresses.")


class StructuralHint(BaseModel):
    """The LLM detected a repeatable bug pattern that points at a
    schema bug, not a one-off config issue. Returned as a hint for the
    Phase 2 schema-override flow; not auto-applied today."""
    model_config = ConfigDict(extra="forbid")
    resource_type: str = Field(description="Terraform resource type with the bug, e.g. 'azurerm_application_gateway'.")
    bug_pattern: str = Field(description="One-line description of the pattern. E.g. 'always needs sku/backend_address_pool/gateway_ip_configuration blocks but the generator emits only sku_name as a flat attr'.")
    proposed_fix_summary: str = Field(description="What the schema in resource-schemas.ts should do differently. ~2-3 sentences, actionable.")


class FixerPatch(BaseModel):
    """Top-level fixer response. Either edits + optional structural
    hint, or `give_up=True` if the LLM can't fix this round.

    Every field is required at the JSON-schema layer (OpenAI strict
    mode demands it); nullable fields use `| None` so the model can
    still return `null` when nothing applies. `edits` defaults to an
    empty list, never `null`, because OpenAI's strict mode doesn't
    accept `[ array, null ]` unions cleanly.
    """
    model_config = ConfigDict(extra="forbid")
    kind: Literal["runtime", "give_up"] = Field(
        description=(
            "'runtime' = apply `edits` to the workdir for THIS deploy. "
            "'give_up' = couldn't construct a confident fix; escalate to "
            "the human with `give_up_reason`."
        ),
    )
    edits: list[FixEdit] = Field(
        description="File edits to apply when kind='runtime'. ALWAYS return an array — use `[]` when kind='give_up' or when re-validate alone is enough.",
    )
    structural_hint: StructuralHint | None = Field(
        description="Set when the LLM detects a repeatable pattern that points at a schema bug. Return `null` when this is a one-off config issue. Not auto-applied; logged for Phase 2 schema-override review.",
    )
    give_up_reason: str | None = Field(
        description="When kind='give_up', a one-paragraph human-readable explanation of what couldn't be fixed and what the operator should do. Return `null` when kind='runtime'.",
    )
    confidence: float = Field(
        ge=0.0, le=1.0,
        description="Self-reported confidence in the proposed fix (0.0–1.0). Loop applies edits when confidence >= 0.4. Be honest — guessing wastes a loop iteration AND can break the customer's deploy.",
    )

    @classmethod
    def json_schema_for_llm(cls) -> dict:
        """Strict-mode JSON schema for OpenAI's structured-output gate.

        OpenAI rejects schemas where `properties` includes a key not
        listed in `required`, even if Pydantic would treat it as
        optional with a default. We force every key required + set
        `additionalProperties=false` recursively."""
        schema = cls.model_json_schema()
        _add_no_additional_properties(schema)
        return schema


class FixerResult(BaseModel):
    """Outcome of a complete fixer loop (one or more LLM attempts).
    Returned to the caller so it can decide whether to proceed with
    apply, ask for human review, or hard-fail."""
    model_config = ConfigDict(extra="forbid")
    status: Literal["fixed", "still_failing", "no_attempts_made"]
    attempts: int = Field(description="How many LLM-fix loops actually ran.")
    final_validate_status: str = Field(description="Last terraform-validate status: 'passed' | 'failed' | 'skipped'.")
    final_validate_output: str = Field(description="Last terraform-validate stdout/stderr.")
    edits_applied: list[FixEdit] = Field(default_factory=list, description="Every edit applied across all loop iterations.")
    structural_hints: list[StructuralHint] = Field(default_factory=list, description="Structural hints accumulated from all loops — for Phase 2 schema-override review.")
    give_up_reason: str | None = Field(default=None)
