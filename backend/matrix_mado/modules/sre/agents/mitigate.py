"""SRE mitigation agent — converts triage + RCA into an immediate action
plan + a durable runbook + an SLO-impact assessment + an escalation."""
from __future__ import annotations

from ....core import load_prompt, run_structured_agent
from ....llm import LLMUsage
from ....settings import settings
from ...agents.schemas import NetworkArchitecture
from ..schemas import MitigationPlan, RcaHypotheses, SREIncident, TriageResult

_SYSTEM_PROMPT = load_prompt(__file__, "mitigate")


def _format_user_message(incident: SREIncident, arch: NetworkArchitecture, triage: TriageResult, rca: RcaHypotheses) -> str:
    parts: list[str] = []
    parts.append(f"## Incident\n{incident.description}\n")
    parts.append(f"\n## Triage\nSeverity: {triage.severity_assessed}\nBlast radius: {triage.blast_radius_summary}\n")
    if triage.impacted:
        parts.append("Impacted:\n")
        for c in triage.impacted[:8]:
            parts.append(f"  - {c.name} ({c.where})\n")
    parts.append("\n## Top RCA hypotheses\n")
    for h in rca.ranked[:6]:
        parts.append(f"  - [{h.likelihood}] {h.title} — {'; '.join(h.evidence[:3])}\n")
    parts.append(f"\n## Architecture topology\n{arch.topology_pattern}; {len(arch.vnets)} network(s).\n")
    parts.append("\n## Task\nProduce a MitigationPlan: immediate steps (numbered) + durable runbook (markdown) + SLO impact + escalation.\n")
    return "".join(parts)


def mitigate(incident: SREIncident, arch: NetworkArchitecture, triage: TriageResult, rca: RcaHypotheses) -> tuple[MitigationPlan, LLMUsage]:
    """Build the immediate-action plan + runbook + SLO impact."""
    return run_structured_agent(
        model=settings.agent_sre_mitigate_model,
        system_prompt=_SYSTEM_PROMPT,
        user_message=_format_user_message(incident, arch, triage, rca),
        response_model=MitigationPlan,
        schema_name="MitigationPlan",
        max_tokens=4000,
        temperature=0.2,
    )
