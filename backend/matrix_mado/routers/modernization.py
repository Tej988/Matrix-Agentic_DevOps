"""Modernization Discovery HTTP surface.

    POST /api/modernization/discover  →  DiscoverResponse

Single endpoint that runs the three modernization agents in sequence
(depmap → roadmap → landingzone) — depmap's output feeds the roadmap so
the roadmap can name real components, and the intake feeds the landing
zone. Each agent stays a ~15-line wrapper around run_structured_agent;
the router stays stateless per the standing convention.

Parallel execution + session persistence (write-through to the
`sessions` table with kind="modernization") follow in a P1 iteration.
"""
from __future__ import annotations

from fastapi import APIRouter

from ..modules.modernization.agents.depmap import build_depmap
from ..modules.modernization.agents.landingzone import build_landing_zone
from ..modules.modernization.agents.roadmap import build_roadmap
from ..modules.modernization.schemas import DiscoverResponse, ModernizationIntake
from ._helpers import call_agent

router = APIRouter(prefix="/api/modernization", tags=["modernization"])


@router.post("/discover", response_model=DiscoverResponse)
def post_discover(intake: ModernizationIntake) -> DiscoverResponse:
    """Run depmap → roadmap → landing-zone serially and return all three
    outputs in a single response payload."""
    depmap, _ = call_agent(build_depmap, intake, agent_label="dependency-map")
    roadmap, _ = call_agent(build_roadmap, intake, depmap, agent_label="modernization-roadmap")
    landing, _ = call_agent(build_landing_zone, intake, agent_label="landing-zone")
    return DiscoverResponse(
        intake=intake,
        dependency_map=depmap,
        roadmap=roadmap,
        landing_zone=landing,
    )
