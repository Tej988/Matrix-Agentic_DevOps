"""Modernization roadmap agent — sequences the work into phases with
effort, risk, gains, and KPIs. Receives the intake AND the upstream
DependencyMap so it can reference real components."""
from __future__ import annotations

from ....core import load_prompt, run_structured_agent
from ....llm import LLMUsage
from ....settings import settings
from ..schemas import DependencyMap, ModernizationIntake, ModernizationRoadmap

_SYSTEM_PROMPT = load_prompt(__file__, "roadmap")


def _format_user_message(intake: ModernizationIntake, depmap: DependencyMap) -> str:
    parts: list[str] = []
    parts.append(f"## Source\n{intake.source}\n\n## Target\n{intake.target_cloud} · {intake.target_iac}\n")
    if intake.constraints.compliance:
        parts.append(f"\n## Compliance\n{intake.constraints.compliance}\n")
    if intake.constraints.regions:
        parts.append(f"\n## Regions\n{intake.constraints.regions}\n")
    if intake.constraints.scale:
        parts.append(f"\n## Scale\n{intake.constraints.scale}\n")
    if intake.description:
        parts.append(f"\n## Description\n{intake.description}\n")
    parts.append("\n## Existing dependency map\n")
    parts.append(f"Nodes ({len(depmap.nodes)}): " + ", ".join(f"{n.label} ({n.layer})" for n in depmap.nodes) + "\n")
    parts.append(f"Edges ({len(depmap.edges)}): " + ", ".join(f"{e.source}→{e.target}" for e in depmap.edges[:30]) + "\n")
    parts.append("\n## Task\nProduce a `ModernizationRoadmap` that sequences the move to the target.\n")
    return "".join(parts)


def build_roadmap(intake: ModernizationIntake, depmap: DependencyMap) -> tuple[ModernizationRoadmap, LLMUsage]:
    """Sequence the modernisation as a phased plan."""
    return run_structured_agent(
        model=settings.agent_modernization_roadmap_model,
        system_prompt=_SYSTEM_PROMPT,
        user_message=_format_user_message(intake, depmap),
        response_model=ModernizationRoadmap,
        schema_name="ModernizationRoadmap",
        max_tokens=4000,
        temperature=0.2,
    )
