"""Pydantic shapes for the Modernization Discovery agents.

`from` is reserved in Python — DepMapEdge uses `source` / `target` here; the
frontend client maps them to `{from, to}` on read.

NetworkArchitecture is imported from modules.agents.schemas (the canonical
shape already used by the network agent + the Architecture Studio).
"""
from __future__ import annotations

from typing import Literal

from pydantic import BaseModel, Field

from ..agents.schemas import NetworkArchitecture

SourceEnvironment = Literal["azure", "aws", "gcp", "on-prem"]
TargetCloud = Literal["azure", "aws", "gcp"]
TargetIaC = Literal["terraform", "arm", "cloudformation", "deployment-manager"]
Effort = Literal["low", "medium", "high"]
Risk = Literal["low", "medium", "high"]


class IntakeFile(BaseModel):
    """One uploaded file in the intake."""

    name: str
    content: str


class IntakeConstraints(BaseModel):
    compliance: str | None = None
    regions: str | None = None
    scale: str | None = None


class ModernizationIntake(BaseModel):
    """Mirrors the frontend ModernizationIntake shape (ui/features/modernization/types.ts).
    The discover endpoint accepts this and feeds it to all three agents."""

    source: SourceEnvironment
    target_cloud: TargetCloud
    target_iac: TargetIaC
    description: str = Field(default="")
    files: list[IntakeFile] = Field(default_factory=list)
    constraints: IntakeConstraints = Field(default_factory=IntakeConstraints)
    hint: str | None = None


# ── Output 1 — Dependency map ────────────────────────────────────────────
class DepMapNode(BaseModel):
    id: str
    type: str = Field(..., description="One of: user|ingress|compute|data|storage|network|security|integration|ai|monitoring|other")
    label: str
    layer: str = Field(..., description="One of: presentation|application|integration|data|security|ai|observability|platform")
    technology: str | None = None


class DepMapEdge(BaseModel):
    """`from` is reserved in Python, so we use `source`/`target`. The frontend
    client maps them to `{from, to}` on read."""

    source: str = Field(..., description="Source node id")
    target: str = Field(..., description="Target node id")
    kind: str = Field(..., description="One of: http|sql|queue|cache|iam|blob|telemetry|uses")
    label: str | None = None


class DependencyMap(BaseModel):
    nodes: list[DepMapNode] = Field(default_factory=list)
    edges: list[DepMapEdge] = Field(default_factory=list)
    assumptions: list[str] = Field(default_factory=list)


# ── Output 2 — Modernization roadmap ─────────────────────────────────────
class RoadmapPhase(BaseModel):
    name: str
    goal: str
    why: str
    components_targeted: list[str] = Field(default_factory=list)
    effort: Effort
    risk: Risk
    dependencies: list[str] = Field(default_factory=list)
    gains: list[str] = Field(default_factory=list)
    kpi: str | None = None


class ModernizationRoadmap(BaseModel):
    phases: list[RoadmapPhase] = Field(default_factory=list)
    assumptions: list[str] = Field(default_factory=list)
    success_criteria: list[str] = Field(default_factory=list)


# ── Discover bundle (server response) ────────────────────────────────────
class DiscoverResponse(BaseModel):
    """The router returns this; the frontend client maps it to DiscoverResult.

    Field names stay snake_case here (Python convention) and the client
    transforms to camelCase + reshapes DepMapEdge {source,target} → {from,to}."""

    intake: ModernizationIntake
    dependency_map: DependencyMap
    roadmap: ModernizationRoadmap
    landing_zone: NetworkArchitecture
