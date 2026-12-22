"""CI/CD pipeline composition agent.

Takes a confirmed StructuredSpec, returns a structured `CICDBundle` —
one pipeline definition per workload kind, with stages, triggers,
required secrets, and approval policy.

Pipelines are produced as *templates* (stage list, trigger globs) not
full YAML — the YAML emitter is a separate, deterministic step we'll
add when wiring the bundler.

Usage:
    from matrix_mado.modules.agents.agents.cicd import generate_cicd_bundle

    bundle, usage = generate_cicd_bundle(spec)
    for p in bundle.pipelines:
        print(p.name, p.workload, [s.name for s in p.stages])
"""
from __future__ import annotations

from ....core import load_prompt, run_structured_agent
from ....llm import LLMUsage
from ....settings import settings
from ..schemas import CICDBundle, StructuredSpec

_SYSTEM_PROMPT = load_prompt(__file__, "cicd")


def generate_cicd_bundle(spec: StructuredSpec) -> tuple[CICDBundle, LLMUsage]:
    """Run the CI/CD agent on a confirmed spec."""
    user_message = f"Confirmed spec:\n```json\n{spec.model_dump_json(indent=2)}\n```"
    return run_structured_agent(
        model=settings.agent_cicd_model,
        system_prompt=_SYSTEM_PROMPT,
        user_message=user_message,
        response_model=CICDBundle,
        schema_name="CICDBundle",
        max_tokens=4096,
        temperature=0.2,
    )
