"""SRE triage agent — given an incident + architecture, identify the
impacted components, assess severity, and characterise the blast radius."""
from __future__ import annotations

from ....core import load_prompt, run_structured_agent
from ....llm import LLMUsage
from ....settings import settings
from ...agents.schemas import NetworkArchitecture
from ..schemas import SREIncident, TriageResult

_SYSTEM_PROMPT = load_prompt(__file__, "triage")


def _format_user_message(incident: SREIncident, arch: NetworkArchitecture) -> str:
    parts: list[str] = []
    parts.append("## Incident\n")
    parts.append(f"Description: {incident.description}\n")
    if incident.severity: parts.append(f"User-asserted severity: {incident.severity}\n")
    if incident.started_at: parts.append(f"Started at: {incident.started_at}\n")
    if incident.affected_components_hint:
        parts.append(f"User-suggested impacted components: {', '.join(incident.affected_components_hint)}\n")
    if incident.recent_events:
        parts.append("\n## Recent events / logs\n")
        for ev in incident.recent_events:
            parts.append(f"- {ev}\n")
    parts.append("\n## Architecture\n")
    parts.append(f"Topology: {arch.topology_pattern}\n")
    for v in arch.vnets:
        parts.append(f"\n### {v.name} ({v.region} · {v.role})\n")
        for s in v.subnets:
            services = ", ".join(svc.name for svc in s.services) or "—"
            parts.append(f"  - subnet {s.name} [{s.purpose}]: {services}\n")
    parts.append("\n## Task\nReturn a TriageResult identifying impacted components + severity + blast-radius summary.\n")
    return "".join(parts)


def triage(incident: SREIncident, arch: NetworkArchitecture) -> tuple[TriageResult, LLMUsage]:
    """Triage the incident against the architecture."""
    return run_structured_agent(
        model=settings.agent_sre_triage_model,
        system_prompt=_SYSTEM_PROMPT,
        user_message=_format_user_message(incident, arch),
        response_model=TriageResult,
        schema_name="TriageResult",
        max_tokens=2000,
        temperature=0.1,
    )
