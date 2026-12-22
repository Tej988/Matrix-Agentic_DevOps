"""Mock LLM provider — emits schema-valid JSON without an API call.

The point: build, run, and test the orchestrator + persistence + bundler
without needing Foundry up, without burning tokens, and without an
internet connection.

The implementation walks the requested `response_format.json_schema.schema`
and produces a minimal value for every property — defaulted by type,
with enum/literal fields taking the first allowed value. Because every
agent schema in this codebase is strict (`additionalProperties: false`,
`required` = full property set), the emitted JSON validates against the
corresponding Pydantic model on the very first try.

What it is NOT:
- A quality test of the LLM. Mock responses are meaningless content.
- A regression harness. Use Promptfoo for that (separate slice).
- A latency profile. We always return instantly.
"""
from __future__ import annotations

from typing import Any

from .cost import LLMUsage


def make_mock_response(
    schema_name: str,
    response_format: dict[str, Any] | None,
) -> tuple[str, LLMUsage]:
    """Build a schema-valid JSON string + a zero-cost usage record.

    Returns ``("{}", LLMUsage(...))`` if no schema is provided — the agent
    runner will error on validation, which is the right signal: the mock
    provider only makes sense for structured-output calls.
    """
    if not response_format or response_format.get("type") != "json_schema":
        return "{}", _zero_usage(schema_name)

    schema = response_format.get("json_schema", {}).get("schema", {})
    import json as _json

    payload = _default_for(schema)
    return _json.dumps(payload), _zero_usage(schema_name)


def _zero_usage(model: str) -> LLMUsage:
    return LLMUsage(model=model, input_tokens=0, output_tokens=0, cost_usd=0.0)


def _default_for(node: Any) -> Any:
    """Recursively produce a default value for any JSON Schema node.

    - object: dict with every required property defaulted
    - array: empty list (schemas don't typically need a populated array
      to validate; agents that DO require ≥N items would fail here, which
      is fine — that's a signal that the test should use real LLM output)
    - string with enum/const: pick the first allowed value
    - number/integer: 0
    - boolean: False
    - null: None
    """
    if not isinstance(node, dict):
        return None

    # $ref / anyOf / oneOf — recurse into the first concrete branch we find.
    if "$ref" in node:
        # Refs are resolved by Pydantic at schema-build time and only
        # appear in nested schemas. We don't follow them — Pydantic v2
        # inlines its strict-mode schemas, so this branch is rarely hit.
        return None

    for combinator in ("anyOf", "oneOf"):
        if node.get(combinator):
            non_null = [
                s for s in node[combinator]
                if not (isinstance(s, dict) and s.get("type") == "null")
            ]
            return _default_for((non_null or node[combinator])[0])

    enum = node.get("enum")
    if enum:
        return enum[0]
    if "const" in node:
        return node["const"]

    typ = node.get("type")

    if typ == "object" or (typ is None and "properties" in node):
        out: dict[str, Any] = {}
        for prop_name, prop_schema in (node.get("properties") or {}).items():
            out[prop_name] = _default_for(prop_schema)
        return out

    if typ == "array":
        return []
    if typ == "string":
        return _string_default(node)
    if typ == "integer":
        return 0
    if typ == "number":
        return 0.0
    if typ == "boolean":
        return False
    if typ == "null":
        return None

    return None


# A handful of field-name heuristics so the mock output is at least
# plausible-shaped (not "" for every string field). Optional polish —
# the JSON still validates without these, but the agents whose schemas
# have `min_length` constraints (none today) would get a free pass.
_FIELD_HINTS = {
    "client_name": "Mock Client",
    "industry": "Software",
    "title": "Mock proposal",
    "executive_summary": "Mock executive summary.",
    "pricing_approach": "Mock pricing approach paragraph.",
    "compliance_security": "Mock compliance posture paragraph.",
    "governance": "Mock governance paragraph.",
    "summary": "Mock summary.",
    "rationale": "Mock rationale.",
    "naming_convention": "Mock naming convention.",
    "state_backend": "Mock state backend.",
    "branching_alignment": "Mock branching alignment.",
    "approval_policy": "Mock approval policy.",
    "secrets_management": "Mock secrets management.",
    "dns_strategy": "Mock DNS strategy paragraph.",
    "connectivity_strategy": "Mock connectivity strategy paragraph.",
    "release_cadence": "Continuous",
    "tagging_convention": "vMAJOR.MINOR.PATCH",
    "hotfix_flow": "Mock hotfix flow paragraph.",
    "pr_policy": "Mock PR policy paragraph.",
    "enforcement_strategy": "Mock enforcement strategy paragraph.",
}


def _string_default(node: dict[str, Any]) -> str:
    # Use the property name if the caller carried it through. Pydantic v2
    # doesn't expose property names on nested schemas in a stable way, so
    # this is a best-effort lookup against the field-hints table above.
    title = (node.get("title") or "").lower()
    for key, val in _FIELD_HINTS.items():
        if key in title:
            return val
    # Minimum length / format hints
    if node.get("format") == "date":
        return "2026-01-01"
    if node.get("format") == "uri":
        return "https://example.com"
    return "mock"
