"""Executive-summary agent — AssessmentReport → one-paragraph headline.

Optional: `core.run_structured_agent` is wrapped in `_helpers.call_agent`
in the router so when the LLM endpoint is unreachable the deterministic
`engine.run_rules` summary already on the report ships through unchanged.
"""
from __future__ import annotations

from pydantic import BaseModel, Field

from ....core import load_prompt, run_structured_agent
from ....llm import LLMUsage
from ....settings import settings
from ..schemas import AssessmentReport

_SYSTEM_PROMPT = load_prompt(__file__, "summarize")


class ExecutiveSummary(BaseModel):
    """Strict-mode output for the summary agent."""

    headline: str = Field(..., min_length=40, description="One-paragraph executive headline (4–6 sentences).")
    top_risk_resource_id: str | None = Field(default=None, description="The DiscoveredResource.id of the single most-urgent risk.")
    top_cost_resource_id: str | None = Field(default=None, description="The DiscoveredResource.id of the most-impactful cost finding.")
    next_step_recommendation: str = Field(..., min_length=20, description="One concrete 90-day-or-less action.")


def _format_user_message(report: AssessmentReport) -> str:
    parts: list[str] = []
    parts.append("## AssessmentReport summary\n")
    parts.append(f"Scan id: {report.scan_id}\n")
    parts.append(f"Total findings: {len(report.findings)}\n")
    parts.append(f"High/critical findings: {report.high_severity_count}\n")
    parts.append(f"Estimated cost-saving: ${report.cost_saving_usd_per_month}/mo\n")
    parts.append(f"Compliance gaps: {report.compliance_gaps_count}\n")
    parts.append(f"Deterministic summary: {report.executive_summary}\n")
    parts.append("\n## Findings (full list)\n")
    for f in report.findings:
        impact_bits = " ".join(f"{kv.key}={kv.value}" for kv in f.impact)
        parts.append(
            f"- [{f.severity:8s}] [{f.domain:11s}] {f.title} · resource={f.resource_id}"
            + (f" · impact[{impact_bits}]" if impact_bits else "")
            + f" · detail={f.detail}\n"
        )
    parts.append("\n## Task\nReturn an ExecutiveSummary per the system instructions.\n")
    return "".join(parts)


def summarize(report: AssessmentReport) -> tuple[ExecutiveSummary, LLMUsage]:
    """Produce the headline. Schema-bound JSON output."""
    return run_structured_agent(
        model=settings.agent_assess_summary_model,
        system_prompt=_SYSTEM_PROMPT,
        user_message=_format_user_message(report),
        response_model=ExecutiveSummary,
        schema_name="ExecutiveSummary",
        max_tokens=1000,
        temperature=0.2,
    )
