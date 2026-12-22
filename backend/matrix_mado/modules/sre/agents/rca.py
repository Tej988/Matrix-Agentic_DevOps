"""SRE root-cause-analysis agent — ranks probable causes with evidence
and the next probe to confirm or rule each out."""
from __future__ import annotations

from ....core import load_prompt, run_structured_agent
from ....llm import LLMUsage
from ....settings import settings
from ...agents.schemas import NetworkArchitecture
from ..schemas import RcaHypotheses, SREIncident, TriageResult

_SYSTEM_PROMPT = load_prompt(__file__, "rca")


def _format_user_message(incident: SREIncident, arch: NetworkArchitecture, triage: TriageResult) -> str:
    parts: list[str] = []
    parts.append(f"## Incident\n{incident.description}\n")
    if incident.recent_events:
        parts.append("\n## Recent events / logs\n")
        for ev in incident.recent_events:
            parts.append(f"- {ev}\n")
    parts.append("\n## Triage\n")
    parts.append(f"Assessed severity: {triage.severity_assessed}\n")
    parts.append(f"Blast radius: {triage.blast_radius_summary}\n")
    parts.append("Impacted components:\n")
    for c in triage.impacted:
        parts.append(f"  - {c.name} ({c.where}) · confidence {c.confidence:.2f} · {c.why}\n")
    parts.append(f"\n## Architecture topology\nPattern: {arch.topology_pattern}; {len(arch.vnets)} network(s).\n")
    parts.append("\n## Task\nReturn RcaHypotheses with 3–6 ranked causes, each with evidence + a next probe.\n")
    return "".join(parts)


def rca(incident: SREIncident, arch: NetworkArchitecture, triage: TriageResult) -> tuple[RcaHypotheses, LLMUsage]:
    """Generate ranked root-cause hypotheses."""
    return run_structured_agent(
        model=settings.agent_sre_rca_model,
        system_prompt=_SYSTEM_PROMPT,
        user_message=_format_user_message(incident, arch, triage),
        response_model=RcaHypotheses,
        schema_name="RcaHypotheses",
        max_tokens=2500,
        temperature=0.2,
    )
