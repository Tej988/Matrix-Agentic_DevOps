"""LLM curator — turns a raw Terraform provider schema slice into a
curated UI schema. Single-call (no retries here; the service layer
runs the validator + may invoke us again on failure)."""
from __future__ import annotations

import json
from pathlib import Path

from ...core import run_structured_agent
from ...llm import LLMUsage
from ...settings import settings
from .schemas import CuratedSchema

_PROMPT_PATH = Path(__file__).parent / "prompts" / "schema_curator.md"
_SYSTEM_PROMPT = _PROMPT_PATH.read_text(encoding="utf-8")


def curate(
    provider: str,
    provider_version: str,
    resource_type: str,
    raw_provider_schema: dict,
) -> tuple[CuratedSchema, LLMUsage]:
    """Produce a CuratedSchema from a raw provider schema slice.

    `raw_provider_schema` is the output of
    `provider_schema.extract_resource_schema(...)` — the per-resource
    section from `terraform providers schema -json`. We send it
    verbatim so the model can read attribute names + required flags
    + nested block definitions directly.
    """
    user_message = (
        f"provider: {provider}\n"
        f"provider_version: {provider_version}\n"
        f"resource_type: {resource_type}\n\n"
        f"Raw provider schema for this resource:\n"
        f"```json\n{json.dumps(raw_provider_schema, indent=2)}\n```\n\n"
        f"Produce the curated schema. The output's `provider`, "
        f"`provider_version`, `resource_type`, and `tf_type` fields "
        f"must match the inputs."
    )
    return run_structured_agent(
        model=settings.agent_schema_curator_model,
        system_prompt=_SYSTEM_PROMPT,
        user_message=user_message,
        response_model=CuratedSchema,
        schema_name="CuratedSchema",
        max_tokens=4000,
        temperature=0.1,
    )
