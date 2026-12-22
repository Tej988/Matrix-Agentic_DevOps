"""AI Security Agent policy — Pydantic schema + the slice-1 default.

A `Policy` is an ordered list of `PolicyRule`s. The first rule whose
match block fits the action wins. If nothing matches, the policy's
`default_verdict` applies (we ship `escalate` as the safe default —
ambiguous actions get a human review, not silent approval).

Match dimensions: agent, action_type pattern, target pattern,
severity floor, env. All matchers are case-insensitive substring
matches except `severity_at_least` which uses the four-step ladder.

Slice 1 = constant defined in code. Slice 2 = YAML loader at
`backend/matrix_mado/modules/security_agent/policies/default.yaml`,
overridable per-tenant via `MADO_SECURITY_POLICY_PATH`.
"""
from __future__ import annotations

from typing import Literal

from pydantic import BaseModel, Field

Verdict = Literal["allow", "escalate", "deny"]
Severity = Literal["low", "medium", "high", "critical"]

_SEVERITY_RANK: dict[Severity, int] = {
    "low": 0, "medium": 1, "high": 2, "critical": 3,
}


class PolicyRule(BaseModel):
    """One rule: matcher + verdict + human-readable rationale.

    Matchers are AND-ed together. Any field set to `None` (or omitted)
    is treated as "any". An empty rule matches everything.
    """

    name: str = Field(..., description="Human handle for the rule.")
    verdict: Verdict
    rationale: str = Field(
        ...,
        description="One-line explanation surfaced in the UI when this rule fires.",
    )

    # ── Matchers ──────────────────────────────────────────────────
    agent: str | None = Field(
        default=None,
        description="Match a specific agent id (e.g. 'infra', 'l1ops'). None = any.",
    )
    action_contains: str | None = Field(
        default=None,
        description="Case-insensitive substring match against action_type.",
    )
    target_contains: str | None = Field(
        default=None,
        description="Case-insensitive substring match against the target string.",
    )
    severity_at_least: Severity | None = Field(
        default=None,
        description="Match when severity is at-least this level.",
    )
    env: Literal["dev", "staging", "prod"] | None = Field(
        default=None,
        description="Only match when target hints at this environment.",
    )

    def matches(
        self,
        *,
        agent: str,
        action_type: str,
        target: str,
        severity: Severity,
        env: Literal["dev", "staging", "prod"] | None,
    ) -> bool:
        if self.agent is not None and self.agent != agent:
            return False
        if self.action_contains and self.action_contains.lower() not in action_type.lower():
            return False
        if self.target_contains and self.target_contains.lower() not in target.lower():
            return False
        if (
            self.severity_at_least is not None
            and _SEVERITY_RANK[severity] < _SEVERITY_RANK[self.severity_at_least]
        ):
            return False
        if self.env is not None and self.env != env:
            return False
        return True


class Policy(BaseModel):
    """The full policy = ordered rules + a default verdict."""

    name: str = "default"
    default_verdict: Verdict = "escalate"
    rules: list[PolicyRule] = Field(default_factory=list)


# ── Slice-1 default policy ───────────────────────────────────────────
#
# Logic:
#   1. Anything against `prod` → escalate (HITL) regardless of severity.
#   2. Critical severity anywhere → escalate.
#   3. Credential / service-principal mutations → escalate.
#   4. Resource destroy / delete in any env → escalate.
#   5. Resource creation/update in dev → allow.
#   6. Anything else falls through to default_verdict = escalate
#      (safe-by-default per ADR-002).
#
# `deny` rules aren't in the slice-1 default — we don't want to silently
# block any agent action today. Once a customer ships a policy with
# explicit deny rules we exercise that branch.

DEFAULT_POLICY = Policy(
    name="default",
    default_verdict="escalate",
    rules=[
        PolicyRule(
            name="prod-writes-need-approval",
            verdict="escalate",
            rationale="Production-environment writes always require human review.",
            env="prod",
        ),
        PolicyRule(
            name="critical-needs-approval",
            verdict="escalate",
            rationale="Critical-severity actions need a human in the loop.",
            severity_at_least="critical",
        ),
        PolicyRule(
            name="credential-mutations-need-approval",
            verdict="escalate",
            rationale="Credential / service-principal changes require human review.",
            action_contains="credential",
        ),
        PolicyRule(
            name="sp-mutations-need-approval",
            verdict="escalate",
            rationale="Service-principal changes require human review.",
            action_contains="service-principal",
        ),
        PolicyRule(
            name="destroys-need-approval",
            verdict="escalate",
            rationale="Resource destroy / delete operations require human review.",
            action_contains="destroy",
        ),
        PolicyRule(
            name="deletes-need-approval",
            verdict="escalate",
            rationale="Resource destroy / delete operations require human review.",
            action_contains="delete",
        ),
        # Git pushes are writes to a customer-owned system (GitHub /
        # Azure DevOps repos) — they can open a real PR that triggers
        # downstream CI, branch protections, code-owner reviews. Never
        # auto-allow regardless of severity or env. Must precede the
        # dev-writes-auto-allow rule so the first-match wins.
        PolicyRule(
            name="push-to-git-needs-approval",
            verdict="escalate",
            rationale="Git push opens a PR on a customer-owned repo — always needs human review.",
            action_contains="push to git",
        ),
        PolicyRule(
            name="pr-deploy-needs-approval",
            verdict="escalate",
            rationale="PR_DEPLOY actions open a PR on a customer-owned repo — always need human review.",
            action_contains="pr deploy",
        ),
        # Same logic for terraform apply — even in dev, real cloud
        # writes should never auto-allow. Operators want to see the
        # plan before resources land in their subscription.
        PolicyRule(
            name="terraform-apply-needs-approval",
            verdict="escalate",
            rationale="Terraform apply mutates real cloud resources — always needs human review.",
            action_contains="terraform apply",
        ),
        PolicyRule(
            name="dev-writes-auto-allow",
            verdict="allow",
            rationale="Dev-environment writes are auto-allowed at low severity only (read-only / sandbox actions).",
            env="dev",
            severity_at_least="low",
        ),
    ],
)
