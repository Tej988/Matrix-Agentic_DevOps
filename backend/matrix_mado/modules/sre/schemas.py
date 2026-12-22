"""Pydantic shapes for the SRE agent. Strict-mode JSON schema per the
codebase convention — every output schema enforces additionalProperties=false
through `core.run_structured_agent`. NetworkArchitecture is imported from
modules.agents.schemas so the SRE agent sees the same arch the Studio +
Composer + Modernization already speak."""
from __future__ import annotations

from typing import Literal

from pydantic import BaseModel, Field

from ..agents.schemas import NetworkArchitecture

Severity = Literal["SEV1", "SEV2", "SEV3", "SEV4"]
Likelihood = Literal["high", "medium", "low"]


# ── Input ───────────────────────────────────────────────────────────────────
class SREIncident(BaseModel):
    """What the on-call types in. Description is required; everything else is
    optional — the agent infers reasonable defaults."""

    description: str = Field(..., min_length=5)
    severity: Severity | None = None
    started_at: str | None = None
    affected_components_hint: list[str] = Field(default_factory=list)
    recent_events: list[str] = Field(default_factory=list)


# ── Stage 1: triage ─────────────────────────────────────────────────────────
class ImpactedComponent(BaseModel):
    name: str = Field(..., description="Canonical service name from the architecture (e.g. 'Azure SQL Database').")
    where: str = Field(..., description="Locator like 'vnet/subnet' so the on-call can find it on the canvas.")
    confidence: float = Field(..., ge=0, le=1)
    why: str = Field(..., description="One sentence — why we think this is in the blast radius.")


class TriageResult(BaseModel):
    severity_assessed: Severity
    impacted: list[ImpactedComponent] = Field(default_factory=list)
    blast_radius_summary: str
    assumptions: list[str] = Field(default_factory=list)


# ── Stage 2: root-cause analysis ────────────────────────────────────────────
class RcaHypothesis(BaseModel):
    title: str = Field(..., description="Short headline — 'Storage account exhausted IOPS'.")
    likelihood: Likelihood
    evidence: list[str] = Field(default_factory=list)
    probe_next: str = Field(..., description="One next diagnostic to run to confirm or rule out.")


class RcaHypotheses(BaseModel):
    ranked: list[RcaHypothesis] = Field(default_factory=list, description="3-6 hypotheses, most likely first.")
    assumptions: list[str] = Field(default_factory=list)


# ── Stage 3: mitigation ─────────────────────────────────────────────────────
class MitigationStep(BaseModel):
    order: int = Field(..., ge=1)
    action: str = Field(..., description="Imperative one-liner — 'Scale aks-prod system nodepool to 9'.")
    why: str = Field(..., description="Why this is the right move now.")
    rollback: str = Field(..., description="If it goes wrong, this is how to back out.")


class SLOImpact(BaseModel):
    slo: str = Field(..., description="Which SLO is impacted, e.g. 'payments-api availability'.")
    impact: str = Field(..., description="Current burn rate / projected breach window.")
    recommended_action: str


class MitigationPlan(BaseModel):
    immediate: list[MitigationStep] = Field(default_factory=list)
    runbook_markdown: str = Field(..., description="Durable procedure to save to docs. Markdown.")
    escalation: str = Field(..., description="When + to whom — be specific.")
    slo_impact: list[SLOImpact] = Field(default_factory=list)
    confidence: Likelihood


# ── Bundle ──────────────────────────────────────────────────────────────────
class SREAnalysis(BaseModel):
    incident: SREIncident
    triage: TriageResult
    rca: RcaHypotheses
    mitigation: MitigationPlan


class SREAnalyzeRequest(BaseModel):
    """Inbound payload for POST /api/sre/analyze."""

    incident: SREIncident
    arch: NetworkArchitecture
