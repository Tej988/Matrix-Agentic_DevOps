"""Branching strategy agent.

Takes a confirmed StructuredSpec, returns a structured `BranchingStrategy`
document the platform team can hand to ops on day one. Light agent
(runs on `mado-llm-light` by default — gpt-4o-mini class).

Usage:
    from matrix_mado.modules.agents.agents.branching import generate_branching_strategy

    strategy, usage = generate_branching_strategy(spec)
    print(strategy.model, strategy.rationale)
"""
from __future__ import annotations

from ....core import load_prompt, run_structured_agent
from ....llm import LLMUsage
from ....settings import settings
from ..schemas import BranchingStrategy, StructuredSpec

_SYSTEM_PROMPT = load_prompt(__file__, "branching")


def generate_branching_strategy(
    spec: StructuredSpec,
) -> tuple[BranchingStrategy, LLMUsage]:
    """Run the branching agent on a confirmed spec."""
    user_message = f"Confirmed spec:\n```json\n{spec.model_dump_json(indent=2)}\n```"
    return run_structured_agent(
        model=settings.agent_branching_model,
        system_prompt=_SYSTEM_PROMPT,
        user_message=user_message,
        response_model=BranchingStrategy,
        schema_name="BranchingStrategy",
        max_tokens=2048,
        temperature=0.2,
    )
