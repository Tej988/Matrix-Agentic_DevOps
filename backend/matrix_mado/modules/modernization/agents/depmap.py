"""Dependency map agent — reads the intake artefacts + description and
emits a structured graph of the existing components."""
from __future__ import annotations

from ....core import load_prompt, run_structured_agent
from ....llm import LLMUsage
from ....settings import settings
from ..schemas import DependencyMap, ModernizationIntake

_SYSTEM_PROMPT = load_prompt(__file__, "depmap")


def _format_user_message(intake: ModernizationIntake) -> str:
    parts: list[str] = []
    parts.append(f"## Source\n{intake.source}\n\n## Target\n{intake.target_cloud} · {intake.target_iac}\n")
    if intake.hint:
        parts.append(f"\n## System name\n{intake.hint}\n")
    if intake.description:
        parts.append(f"\n## Description\n{intake.description}\n")
    if intake.files:
        parts.append("\n## Artefacts\n")
        for f in intake.files:
            parts.append(f"\n### {f.name}\n```\n{f.content}\n```\n")
    parts.append("\n## Task\nExtract the dependency graph as `DependencyMap`.\n")
    return "".join(parts)


def build_depmap(intake: ModernizationIntake) -> tuple[DependencyMap, LLMUsage]:
    """Extract a DependencyMap from the intake."""
    return run_structured_agent(
        model=settings.agent_modernization_depmap_model,
        system_prompt=_SYSTEM_PROMPT,
        user_message=_format_user_message(intake),
        response_model=DependencyMap,
        schema_name="DependencyMap",
        max_tokens=3000,
        temperature=0.1,
    )
