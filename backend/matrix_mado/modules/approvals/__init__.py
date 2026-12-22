"""Unified Approval Inbox — slice-1 prereq per ADR-002 + ADR-004.

Every cloud-mutating agent (Infra, L1 Ops, CI/CD, Security, Quality,
Monitoring, RCA) emits HITL items here. The frontend Approval Inbox
at /approvals consumes the GET /api/approvals stream.

Why a separate module instead of reusing the L1 Ops `request_approval`
helper: the L1 Ops flow is conversation-bound (workflow_run_id is the
key). The unified inbox shows approvals from *every* agent, not just
the L1 orchestrator. We layer this module on top of the same DB table
so we don't fork persistence — only the read/write semantics differ.
"""
from .schemas import (
    ApprovalOut,
    AgentId,
    Severity,
    ApprovalStatus,
    SandboxStatus,
    SandboxInfo,
    ExecutionLog,
    SecurityVerdict,
    ErrorInfo,
    PrecheckResult,
    GitRefs,
    DeploymentOut,
    ApproveRequest,
    DenyRequest,
    RetryRequest,
)
from .storage import (
    create_approval,
    list_approvals,
    get_approval,
    decide_approval,
    delete_approval,
    simulate_apply,
    reset_for_retry,
    list_deployments,
    to_deployment,
)

__all__ = [
    "ApprovalOut",
    "AgentId",
    "Severity",
    "ApprovalStatus",
    "SandboxStatus",
    "SandboxInfo",
    "ExecutionLog",
    "SecurityVerdict",
    "ErrorInfo",
    "PrecheckResult",
    "GitRefs",
    "DeploymentOut",
    "ApproveRequest",
    "DenyRequest",
    "RetryRequest",
    "create_approval",
    "list_approvals",
    "get_approval",
    "decide_approval",
    "delete_approval",
    "simulate_apply",
    "reset_for_retry",
    "list_deployments",
    "to_deployment",
]
