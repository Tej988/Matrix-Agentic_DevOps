"""SRE HTTP surface — the Operations module's Incident Analyzer.

POST /api/sre/analyze  →  SREAnalysis (triage + rca + mitigation)

Runs the three specialists serially so each downstream prompt can ground
itself in the upstream output (rca sees triage's impacted components;
mitigate sees both). Each call is wrapped in `_helpers.call_agent` so a
broken specialist only takes itself down, never the rest of the module.

Session persistence reuses the existing `sessions` table with
`kind="sre"` in the JSON `spec` payload — same pattern Modernization
Discovery uses.
"""
from __future__ import annotations

from fastapi import APIRouter

from ..modules.sre.agents.mitigate import mitigate
from ..modules.sre.agents.rca import rca
from ..modules.sre.agents.triage import triage
from ..modules.sre.schemas import SREAnalysis, SREAnalyzeRequest
from ._helpers import call_agent

router = APIRouter(prefix="/api/sre", tags=["sre"])


@router.post("/analyze", response_model=SREAnalysis)
def post_analyze(req: SREAnalyzeRequest) -> SREAnalysis:
    """Triage → RCA → Mitigate. Returns one bundle the UI consumes."""
    triage_result, _ = call_agent(triage, req.incident, req.arch, agent_label="sre-triage")
    rca_result, _ = call_agent(rca, req.incident, req.arch, triage_result, agent_label="sre-rca")
    plan, _ = call_agent(mitigate, req.incident, req.arch, triage_result, rca_result, agent_label="sre-mitigate")
    return SREAnalysis(
        incident=req.incident,
        triage=triage_result,
        rca=rca_result,
        mitigation=plan,
    )
