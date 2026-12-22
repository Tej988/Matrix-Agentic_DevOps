"""Pydantic schemas for the unified Approval Inbox.

Mirrors the frontend's `Approval` type in `ui/lib/api/approvals.ts`.
When either side changes, update both — they're a contract.
"""
from __future__ import annotations

from datetime import datetime
from typing import Literal

from pydantic import BaseModel, Field

AgentId = Literal[
    "security", "infra", "l1ops", "cicd",
    "monitoring", "quality", "rca",
    # Cost-driven agent: files approvals from `/api/cost/insights`
    # when the user clicks Apply. Each approval carries a GitOps PR
    # diff as the `diff` field.
    "finops",
    # Observability agent: files approvals from `/api/observability/insights`
    # (missing alert coverage, alert fatigue, stale rules, degraded
    # resources). Diff is the ARM/Terraform for the alert rule change.
    "observability",
]

Severity = Literal["low", "medium", "high", "critical"]

ApprovalStatus = Literal[
    "pending",
    "approved",
    "applying",
    "applied",
    "denied",
    "timeout",
    "failed",
]

SandboxStatus = Literal["pending", "passed", "failed", "skipped"]


class SandboxInfo(BaseModel):
    """Sandbox validation result attached to an approval."""

    status: SandboxStatus
    tier: int | None = Field(default=None, ge=1, le=2)
    output: str | None = None
    duration_ms: int | None = Field(default=None, alias="durationMs")

    model_config = {"populate_by_name": True}


class ExecutionLog(BaseModel):
    """The audit-grade record of what the approval's executor did.

    Populated by the simulate_apply background task today; replaced by
    real cloud-write executors in slice 2. The frontend renders this
    block beneath the sandbox section so the operator sees exactly
    what changed against their environment.
    """

    started_at: datetime = Field(alias="startedAt")
    completed_at: datetime | None = Field(default=None, alias="completedAt")
    lines: list[str] = Field(default_factory=list)
    duration_ms: int | None = Field(default=None, alias="durationMs")

    model_config = {"populate_by_name": True}


class SecurityVerdict(BaseModel):
    """Snapshot of the Security Agent's decision at approval-creation.

    Surfaces in the inbox so the operator can see WHY the row landed
    (or was auto-allowed) — the rule the policy matched + the
    rationale string. Stable contract for the UI security chip."""

    verdict: Literal["allow", "escalate", "deny"]
    matched_rule: str | None = None
    rationale: str | None = None

    model_config = {"populate_by_name": True}


class PrecheckResult(BaseModel):
    """One row of the precheck strip rendered on the approval drawer.

    Three are stamped per Infra-Agent approval today:
      • ``terraform_validate`` — derived from the sandbox tier-1/2 run
      • ``security_scan``     — derived from the policy gate verdict
      • ``drift_detection``   — runs only when a cloud_connection_id
        is provided; probes the target subscription for existing
        resources that could collide with the deploy
    """

    status: Literal["passed", "failed", "skipped", "pending", "escalated", "clean", "drift_detected"]
    detail: str | None = None

    model_config = {"populate_by_name": True}


class GitRefs(BaseModel):
    """PR / commit URLs the GitOpsExecutor records on a successful push.

    Populated only when the approval's action_type is "push to git" and
    the executor finished successfully. The Approval Drawer surfaces
    these so operators can deep-link from the inbox into the open PR.
    """

    branch: str | None = None
    commit_url: str | None = None
    pr_url: str | None = None

    model_config = {"populate_by_name": True}


class ErrorInfo(BaseModel):
    """Failure detail attached to an approval that ran and failed.

    Lifted out of the execution log so the UI can render a structured
    fix-action chip (reason + suggested next step + retryable flag)
    instead of asking the operator to scroll a 500-line tf-plan dump.

    The executor classifies the failure mode (terraform / security /
    git / runtime) and stamps the row before flipping status=failed.
    """

    kind: Literal[
        "terraform",   # tf init / plan / apply / destroy hit a non-zero exit
        "security",    # policy gate flipped to deny mid-apply
        "git",         # gitops push / PR open failed
        "preflight",   # missing CLI, bad creds, etc.
        "runtime",     # uncaught exception in the executor
    ]
    reason: str                 # short, human-readable
    fix_action: str             # one-line suggested next step
    retryable: bool = True      # surfaces the Retry button in the UI

    model_config = {"populate_by_name": True}


class ApprovalOut(BaseModel):
    """Single approval as the Inbox surface consumes it.

    `agent_run_id` correlates with the agent's internal run record so
    operators can jump from the inbox into the agent's reasoning trace.
    """

    id: str
    agent: AgentId
    agent_run_id: str = Field(alias="agentRunId")
    action_type: str = Field(alias="actionType")
    target: str
    severity: Severity
    rca: str | None = None
    proposed_fix: str = Field(alias="proposedFix")
    diff: str | None = None
    sandbox: SandboxInfo
    execution: ExecutionLog | None = None
    # Stamped at create_approval time. Surfaces the policy verdict on
    # the inbox row so operators see why escalate fired (or why this
    # row auto-allowed). Optional only for legacy rows pre-this slice.
    security: SecurityVerdict | None = None
    # The three platform-engineering prechecks the spec calls for —
    # terraform validate, security scan, drift detection. Populated on
    # Infra-Agent rows; None on legacy or PR_DEPLOY rows.
    prechecks: dict[str, PrecheckResult] | None = None
    # Set by the GitOpsExecutor on a successful push-to-git row so the
    # drawer can deep-link to the open PR + commit.
    git: GitRefs | None = None
    # Stamped on failure by the executor. None on healthy rows.
    error: ErrorInfo | None = None
    requested_at: datetime = Field(alias="requestedAt")
    expires_at: datetime = Field(alias="expiresAt")
    status: ApprovalStatus
    decided_at: datetime | None = Field(default=None, alias="decidedAt")
    decided_by: str | None = Field(default=None, alias="decidedBy")
    # Surfaced as "created by" on the inbox row. For agent-emitted
    # approvals (the common case) this is the agent id ("infra-agent")
    # rather than a user email — the human operator only enters the
    # picture at decide time. Populated from args_json["ui"]["created_by"].
    created_by: str | None = Field(default=None, alias="createdBy")
    comment: str | None = None

    model_config = {"populate_by_name": True}


class DeploymentOut(BaseModel):
    """A Deployment is the user-facing noun: one cloud-deploy attempt
    tied to a specific architecture, with a lifecycle that runs
    PENDING_APPROVAL → APPROVED → RUNNING → SUCCESS/FAILED.

    Today this is a *view* over the existing approvals table — every
    Infra Agent approval is a Deployment. We project the approval's
    status into the deployment vocabulary so the frontend can render
    a stable Deployments list separate from the Approval Inbox. If
    we ever need to detach the two lifecycles (e.g. one approval
    triggers N deploys), this Out shape stays — only the backing
    storage changes.
    """

    id: str                        # = approval id (1:1 for now)
    approval_id: str = Field(alias="approvalId")
    architecture_id: str | None = Field(default=None, alias="architectureId")
    project_id: str | None = Field(default=None, alias="projectId")
    target: str
    severity: Severity
    status: Literal[
        "PENDING_APPROVAL",
        "APPROVED",
        "RUNNING",
        "SUCCESS",
        "FAILED",
        "DENIED",
        "TIMEOUT",
    ]
    created_at: datetime = Field(alias="createdAt")
    created_by: str | None = Field(default=None, alias="createdBy")
    approved_at: datetime | None = Field(default=None, alias="approvedAt")
    approved_by: str | None = Field(default=None, alias="approvedBy")
    completed_at: datetime | None = Field(default=None, alias="completedAt")
    duration_ms: int | None = Field(default=None, alias="durationMs")
    cloud_connection_id: str | None = Field(default=None, alias="cloudConnectionId")
    action_type: str = Field(alias="actionType")
    error: ErrorInfo | None = None

    model_config = {"populate_by_name": True}


class ApproveRequest(BaseModel):
    """Body for POST /api/approvals/{id}/approve."""

    comment: str | None = None


class DenyRequest(BaseModel):
    """Body for POST /api/approvals/{id}/deny — reason is required."""

    reason: str = Field(min_length=1)


class RetryRequest(BaseModel):
    """Body for POST /api/approvals/{id}/retry.

    Empty for now — retry reuses the row's existing raw_args. We
    accept a body so future tweaks (e.g. ``override_cloud_connection``)
    can slide in without a route signature break."""

    note: str | None = None
