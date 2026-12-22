"""Observability analyzer agent (ADR-008 Phase 2 hybrid path).

Runs alongside the static registry-driven signal generators in
`routers/observability.py`. Fires only when the static path can't
help — unmapped ARM types, Degraded/Unavailable resources, or an
explicit "explain this resource" click in the drilldown drawer.

Same DRY shape as every other agent in this folder: 15 lines,
`run_structured_agent` under the hood, strict-mode Pydantic output.

Usage::

    from matrix_mado.modules.agents.agents.observability_analyzer import (
        analyze_resource, AnalyzerResponse,
    )
    response, usage = analyze_resource(context_json)
    for finding in response.findings:
        print(finding.issue)
"""
from __future__ import annotations

from typing import Literal

from pydantic import BaseModel, Field

from ....core import load_prompt, run_structured_agent
from ....llm import LLMUsage
from ....settings import settings

_SYSTEM_PROMPT = load_prompt(__file__, "observability_analyzer")

# Kept as literal unions so the LLM can only emit values the
# frontend already knows how to render. Same enum as the static
# generators use in observability.py — the analyzer plugs its
# findings straight into the ObservabilityInsight card renderer.
Severity = Literal["low", "medium", "high"]
Kind = Literal[
    "missing_alert_coverage",
    "degraded_resource",
    "alert_fatigue",
    "stale_alert_rule",
]


class AnalyzerFinding(BaseModel):
    """One finding from the analyzer. Maps ~1:1 onto the frontend's
    `ObservabilityInsight` card — the observability router adapts
    this into that shape at emit time."""
    issue: str
    reason: str
    impact: str
    recommendation: str
    severity: Severity
    kind: Kind


class AnalyzerResponse(BaseModel):
    """Container so the LLM has a clear array anchor.

    Empty `findings` is a valid response — the prompt explicitly
    tells the model to prefer silence over noise. Router treats
    an empty list as "no insight to emit for this resource"."""
    resource_id: str
    resource_type: str
    findings: list[AnalyzerFinding] = Field(default_factory=list)


def analyze_resource(context: str) -> tuple[AnalyzerResponse, LLMUsage]:
    """Analyse one resource's context blob. Caller builds `context`
    as a JSON string with everything the LLM needs — the resource
    row + any related alerts / rules / activity snippets.

    Low temperature because we want deterministic classification.
    Small max_tokens because the response cap is 3 findings — no
    need to burn tokens on prose the frontend won't render."""
    return run_structured_agent(
        model=settings.agent_observability_analyzer_model,
        system_prompt=_SYSTEM_PROMPT,
        user_message=context,
        response_model=AnalyzerResponse,
        schema_name="AnalyzerResponse",
        max_tokens=1200,
        temperature=0.1,
    )
