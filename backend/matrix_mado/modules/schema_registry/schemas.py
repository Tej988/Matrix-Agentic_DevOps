"""Pydantic schemas for the schema registry — both the wire shape
the LLM curator must produce and the JSON the UI consumes via
``GET /api/schema-registry/lookup``.

Mirrors the TS `ResourceSchema` shape in
``ui/features/architecture-studio/resource-schemas.ts`` but is the
source-of-truth representation: when we move the UI to fetch
schemas from the API instead of importing the static TS file, this
is the contract.
"""
from __future__ import annotations

from typing import Literal

from pydantic import BaseModel, ConfigDict, Field

# ── Curated UI schema ───────────────────────────────────────────────


FieldType = Literal["text", "number", "boolean", "select", "password"]
FieldGroup = Literal["Main", "Network", "Security", "Storage", "Identity", "Advanced"]


class CuratedField(BaseModel):
    """One form field rendered in the canvas resource editor.

    Mirrors the TS ``SchemaField`` interface. ``default`` is always
    string-typed so the LLM curator can produce strict-mode-compatible
    JSON (no union types in OpenAI strict). The TS-side renderer parses
    numbers / booleans from the string when the field type calls for it."""

    id: str = Field(..., description="Terraform attribute name (also the config key).")
    label: str
    type: FieldType
    required: bool = False
    default: str = Field(default="", description="Stringified default — empty means none.")
    options: list[str] = Field(default_factory=list, description="For select fields.")
    help: str = ""
    group: FieldGroup = "Main"
    best_practice: bool = False
    skip_emit: bool = Field(
        default=False,
        description=(
            "When true, the field's value is captured into the form's config "
            "but is NOT emitted as a top-level `id = value` HCL attribute. "
            "Used for branch-selector fields like `os_type` that drive `block` "
            "templating but don't map 1:1 to a TF attribute."
        ),
    )
    show_if: str = Field(
        default="",
        description=(
            "Optional predicate expression evaluated against `cfg`. Only the "
            "matching fields render in the form. Example: "
            "`cfg.authentication_type === 'Password'`."
        ),
    )

    model_config = ConfigDict(populate_by_name=True)


class ExtraTemplate(BaseModel):
    """One companion sibling resource emitted alongside the main block.

    Example for a Linux VM: ``azurerm_network_interface`` + (when
    SSH auth) ``tls_private_key`` + an `output` exposing the key."""

    when: str = Field(
        default="always",
        description=(
            "Predicate expression evaluated against `cfg` + `ctx`. "
            "``always`` short-circuits to true."
        ),
    )
    hcl: str = Field(
        ...,
        description="Mustache-lite HCL template — see service.render_template().",
    )


class SanitizeRules(BaseModel):
    """Per-resource name sanitization. Some Azure resources have tight
    charset / length rules the canvas display name needs normalised
    against. Captured as data so the cache row is self-contained."""

    invalid_chars_to: str = Field(default="-", description="Char to replace invalids with.")
    allowed_pattern: str = Field(
        default=r"[^A-Za-z0-9._-]+",
        description="Regex matching characters to replace.",
    )
    max_length: int | None = None
    trim_punctuation: bool = True


class CuratedSchema(BaseModel):
    """The full curated representation returned from cache or curator.

    JSON-serializable, no callables — every behavior expressed as data
    so we can persist it. The renderer in ``service.render_template()``
    turns ``block_template`` and ``extra_templates`` into HCL at TF
    generation time.
    """

    provider: str
    provider_version: str
    resource_type: str = Field(..., description="e.g. 'azurerm_linux_virtual_machine'.")
    tf_type: str = Field(
        ..., description="Same as resource_type for most; differs for dynamic resolvers.",
    )
    doc: str = Field(..., description="One-line description shown in the editor header.")
    fields: list[CuratedField] = Field(default_factory=list)
    block_template: str | None = Field(
        default=None,
        description="HCL block(s) emitted INSIDE the resource — os_disk, identity, etc.",
    )
    extra_templates: list[ExtraTemplate] = Field(
        default_factory=list,
        description="Companion sibling resources emitted AFTER the main block.",
    )
    sanitize_rules: SanitizeRules | None = None
    no_name: bool = Field(
        default=False,
        description="True if the resource has no `name` attribute (rare).",
    )

    # Validation / cost metadata — populated by the service after a
    # curator run + validate pass.
    validated: bool = False
    validation_attempts: int = 0
    validation_log: str | None = None
    llm_tokens_in: int | None = None
    llm_tokens_out: int | None = None

    model_config = ConfigDict(populate_by_name=True)

    @classmethod
    def json_schema_for_llm(cls) -> dict:
        """OpenAI strict-mode-compatible JSON schema for the LLM curator.

        Drops nullable union types and sets additionalProperties=false on
        every object (the lift the rest of the codebase calls
        `_add_no_additional_properties`)."""
        schema = cls.model_json_schema()
        _strip_for_strict_mode(schema)
        return schema


def _strip_for_strict_mode(schema: dict) -> None:
    """Recursively make a JSON schema compatible with OpenAI strict mode.

    Two things strict mode rejects that Pydantic emits by default:
      1. ``additionalProperties`` defaults to true on objects.
      2. ``anyOf: [{type: X}, {type: 'null'}]`` for ``X | None`` fields.

    For (2) we collapse to ``{type: X, nullable: true}`` — strict mode
    accepts that. For (1) we set additionalProperties=false everywhere.
    """
    if isinstance(schema, dict):
        if schema.get("type") == "object":
            schema["additionalProperties"] = False
            # Strict mode wants every property in `required`.
            if "properties" in schema and "required" not in schema:
                schema["required"] = list(schema["properties"].keys())
        # Collapse anyOf [X, null] → X with nullable=true.
        any_of = schema.get("anyOf")
        if isinstance(any_of, list) and len(any_of) == 2:
            non_null = [s for s in any_of if s.get("type") != "null"]
            has_null = any(s.get("type") == "null" for s in any_of)
            if len(non_null) == 1 and has_null:
                schema.pop("anyOf")
                schema.update(non_null[0])
        for value in schema.values():
            if isinstance(value, (dict, list)):
                _strip_for_strict_mode(value)
    elif isinstance(schema, list):
        for item in schema:
            _strip_for_strict_mode(item)


# ── Wire request/response shapes ────────────────────────────────────


class LookupRequest(BaseModel):
    """Inbound on GET /api/schema-registry/lookup."""

    provider: str
    provider_version: str
    resource_type: str
    # When true, the service curates-and-validates on cache miss (~$0.05
    # LLM call). When false, returns 404 — the caller (UI) decides
    # whether to trigger the slow path.
    curate_on_miss: bool = True


class LookupResponse(BaseModel):
    found: bool
    cached: bool
    curated: CuratedSchema | None = None
    error: str | None = None
