"""Intent extraction agent.

Takes a free-text customer brief, returns a validated `StructuredSpec`.

Usage:
    from matrix_mado.modules.agents.agents.intent import extract_intent

    spec, usage = extract_intent("ACME Logistics needs an Azure data platform...")
    print(spec.client_name, spec.industry, spec.workload_kinds)
    print(f"Cost: ${usage.cost_usd:.4f}  ·  tokens in={usage.input_tokens} out={usage.output_tokens}")
"""
from __future__ import annotations

from ....core import load_prompt, run_structured_agent
from ....llm import LLMUsage
from ....settings import settings
from ..schemas import StructuredSpec

_SYSTEM_PROMPT = load_prompt(__file__, "intent")


def extract_intent(brief: str) -> tuple[StructuredSpec, LLMUsage]:
    """Run the intent agent on a free-text brief.

    Returns the validated StructuredSpec + the LLMUsage record (tokens + cost).
    Raises pydantic.ValidationError if the LLM returns malformed JSON.
    """
    return run_structured_agent(
        model=settings.agent_intent_model,
        system_prompt=_SYSTEM_PROMPT,
        user_message=brief,
        response_model=StructuredSpec,
        schema_name="StructuredSpec",
        max_tokens=2000,
        temperature=0.1,  # low — we want deterministic extraction
    )
