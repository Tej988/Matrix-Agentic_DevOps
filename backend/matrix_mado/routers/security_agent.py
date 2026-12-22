"""AI Security Agent HTTP surface.

Read-only in slice 1 — the UI needs to see what policy is active and
what decisions have flowed through recently. The classifier itself
runs inline inside `modules/approvals/storage.create_approval`; no
HTTP route triggers a classification today (that's an internal
process). Slice 2 adds POST routes for tenants to upload custom
policy YAML.

Endpoints:
  GET  /api/security-agent/policy     active policy (rules + default)
  GET  /api/security-agent/decisions  recent in-memory classifications
  POST /api/security-agent/check      ad-hoc classify-and-return (debug)
"""
from __future__ import annotations

from typing import Literal

from fastapi import APIRouter, Query
from pydantic import BaseModel, Field

from ..modules.security_agent import (
    DEFAULT_POLICY,
    ClassificationResult,
    Policy,
    classify_action,
    recent_decisions,
)
from ..modules.security_agent.classifier import env_hint_from_target, get_active_policy

router = APIRouter(prefix="/api/security-agent", tags=["security-agent"])


@router.get("/policy", response_model=Policy)
def get_policy() -> Policy:
    """Return the policy the classifier is using right now.

    UI policy viewer renders the rules in order with their match
    criteria + rationale + verdict. Until slice 2's YAML loader lands
    this is always `DEFAULT_POLICY`.
    """
    return get_active_policy() or DEFAULT_POLICY


@router.get("/decisions", response_model=list[ClassificationResult])
def get_decisions(
    limit: int = Query(default=50, ge=1, le=500),
) -> list[ClassificationResult]:
    """Return the last `limit` Security Agent decisions, newest first.

    In-memory ring buffer for slice 1 (size 500). Persists in the audit
    table in slice 2.
    """
    return recent_decisions(limit=limit)


class CheckRequest(BaseModel):
    """Ad-hoc classification request for debugging policy changes."""

    agent: str = Field(..., description="Agent id (e.g. 'infra', 'l1ops').")
    action_type: str
    target: str
    severity: Literal["low", "medium", "high", "critical"]
    env: Literal["dev", "staging", "prod"] | None = None


@router.post("/check", response_model=ClassificationResult)
def post_check(req: CheckRequest) -> ClassificationResult:
    """Classify a hypothetical action without inserting any approval.

    Useful for policy-rule debugging: tweak a rule, hit this endpoint,
    see which rule fires and why. Note: still records to the ring
    buffer — debug calls show up in `/decisions` the same as real
    agent classifications.
    """
    env = req.env or env_hint_from_target(req.target)
    return classify_action(
        agent=req.agent,
        action_type=req.action_type,
        target=req.target,
        severity=req.severity,
        env=env,
    )
