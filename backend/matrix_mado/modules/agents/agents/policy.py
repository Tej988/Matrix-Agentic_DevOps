"""Policy + guardrails agent.

Takes a confirmed StructuredSpec, returns a structured `PolicyBundle`
(Azure Policy + OPA Rego snippets) targeting the customer's compliance
regimes and workload kinds.

Usage:
    from matrix_mado.modules.agents.agents.policy import generate_policy_bundle

    bundle, usage = generate_policy_bundle(spec)
    for p in bundle.items:
        print(p.name, p.effect, p.rationale)
"""
from __future__ import annotations

from ....core import load_prompt, run_structured_agent
from ....llm import LLMUsage
from ....settings import settings
from ..schemas import PolicyBundle, StructuredSpec

_SYSTEM_PROMPT = load_prompt(__file__, "policy")


def generate_policy_bundle(spec: StructuredSpec) -> tuple[PolicyBundle, LLMUsage]:
    """Run the policy agent on a confirmed spec."""
    user_message = f"Confirmed spec:\n```json\n{spec.model_dump_json(indent=2)}\n```"
    return run_structured_agent(
        model=settings.agent_policy_model,
        system_prompt=_SYSTEM_PROMPT,
        user_message=user_message,
        response_model=PolicyBundle,
        schema_name="PolicyBundle",
        max_tokens=4096,
        temperature=0.2,
    )
