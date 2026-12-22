"""IaC composition agent.

Takes a confirmed StructuredSpec, returns a structured `IaCBundle` —
repo layout + module decomposition + representative HCL snippets +
state backend plan + naming convention.

The full Terraform code is NOT produced here (that's a separate sprint
when we add `terraform fmt/validate` self-correction). This agent
produces the *plan* the platform team implements.

Usage:
    from matrix_mado.modules.agents.agents.iac import generate_iac_bundle

    bundle, usage = generate_iac_bundle(spec)
    for m in bundle.modules:
        print(m.name, m.purpose, len(m.variables))
"""
from __future__ import annotations

from ....core import load_prompt, run_structured_agent
from ....llm import LLMUsage
from ....settings import settings
from ..schemas import IaCBundle, StructuredSpec

_SYSTEM_PROMPT = load_prompt(__file__, "iac")


def generate_iac_bundle(spec: StructuredSpec) -> tuple[IaCBundle, LLMUsage]:
    """Run the IaC agent on a confirmed spec."""
    user_message = f"Confirmed spec:\n```json\n{spec.model_dump_json(indent=2)}\n```"
    return run_structured_agent(
        model=settings.agent_iac_model,
        system_prompt=_SYSTEM_PROMPT,
        user_message=user_message,
        response_model=IaCBundle,
        schema_name="IaCBundle",
        max_tokens=6000,
        temperature=0.2,
    )
