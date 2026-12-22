"""Landing-zone agent — emits the target NetworkArchitecture the user can
open straight in the Architecture Studio. Reuses the canonical
NetworkArchitecture shape from modules.agents.schemas so the Studio's
existing renderer / validator / IaC generator drops in unchanged."""
from __future__ import annotations

from ....core import load_prompt, run_structured_agent
from ....llm import LLMUsage
from ....settings import settings
from ...agents.schemas import NetworkArchitecture
from ..schemas import ModernizationIntake

_SYSTEM_PROMPT = load_prompt(__file__, "landingzone")


def _format_user_message(intake: ModernizationIntake) -> str:
    parts: list[str] = []
    parts.append(f"## Source\n{intake.source}\n\n## Target\n{intake.target_cloud} · {intake.target_iac}\n")
    if intake.constraints.compliance:
        parts.append(f"\n## Compliance\n{intake.constraints.compliance}\n")
    if intake.constraints.regions:
        parts.append(f"\n## Regions\n{intake.constraints.regions}\n")
    if intake.constraints.scale:
        parts.append(f"\n## Scale\n{intake.constraints.scale}\n")
    if intake.description:
        parts.append(f"\n## Existing system description\n{intake.description}\n")
    parts.append("\n## Task\nDesign the target landing-zone `NetworkArchitecture` (hub-spoke + private endpoints + observability subnet). Use names + CIDRs consistent with the cloud's conventions.\n")
    return "".join(parts)


def build_landing_zone(intake: ModernizationIntake) -> tuple[NetworkArchitecture, LLMUsage]:
    """Design the target landing-zone NetworkArchitecture."""
    return run_structured_agent(
        model=settings.agent_modernization_landingzone_model,
        system_prompt=_SYSTEM_PROMPT,
        user_message=_format_user_message(intake),
        response_model=NetworkArchitecture,
        schema_name="NetworkArchitecture",
        max_tokens=6144,
        temperature=0.1,
    )
