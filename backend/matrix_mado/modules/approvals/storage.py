"""Persistence + read helpers for the unified Approval Inbox.

Sits on top of the existing `approvals` SQLAlchemy table (db.models.Approval).
Extended UI fields (target / severity / sandbox / diff / rca / proposed_fix)
are packed into the `args_json` payload bag under the key `"ui"` so we
don't need a migration to ship slice 1.

Schema sketch of args_json once we write it:

    {
      "ui": {
        "target": "rg-prod-payments-eus / aks-cluster",
        "severity": "high",
        "rca": "...",
        "proposed_fix": "...",
        "diff": "...",
        "sandbox": {"status": "passed", "tier": 2, "output": "...", "duration_ms": 252000}
      },
      ...whatever the agent emitted as actual tool args
    }

Reads are tolerant — if the ui sub-dict is missing we degrade to
sensible defaults so the L1 Ops orchestrator's existing approvals
(written before this module shipped) still render in the inbox.
"""
from __future__ import annotations

from collections.abc import Sequence
from datetime import UTC, datetime, timedelta
from typing import Any
import uuid

from sqlalchemy import select
from sqlalchemy.orm import Session as OrmSession

from ...db.models import Approval as ApprovalRow
from ..security_agent import classify_action
from ..security_agent.classifier import env_hint_from_target
from .schemas import (
    AgentId,
    ApprovalOut,
    ApprovalStatus,
    DeploymentOut,
    ErrorInfo,
    ExecutionLog,
    SandboxInfo,
    SecurityVerdict,
    Severity,
)

# How long an approval has to be decided before it times out. Per
# ADR-004; can be overridden per-tenant later (not yet wired).
APPROVAL_TTL = timedelta(hours=24)

# DB column `risk` is the legacy two-value field (medium/high). We
# upcast to the four-level Severity ladder when reading and downcast
# when writing.
_RISK_FROM_SEVERITY: dict[Severity, str] = {
    "low": "low",
    "medium": "medium",
    "high": "high",
    "critical": "high",
}


def _new_id() -> str:
    return uuid.uuid4().hex


def _utc_now() -> datetime:
    return datetime.now(UTC)


# ── Write ─────────────────────────────────────────────────────────────


def create_approval(
    db: OrmSession,
    *,
    agent: AgentId,
    agent_run_id: str,
    action_type: str,
    target: str,
    severity: Severity,
    proposed_fix: str,
    diff: str | None = None,
    rca: str | None = None,
    sandbox: SandboxInfo | None = None,
    raw_args: dict[str, Any] | None = None,
    created_by: str | None = None,
    architecture_id: str | None = None,
    project_id: str | None = None,
) -> ApprovalRow:
    """Insert an approval and run it through the Security Agent gate.

    The Security Agent classifies the action against the active policy
    (ADR-002). Verdicts:

      * `allow`    — the action is low-risk; we still write a row for
                     audit purposes but stamp it `approved` immediately
                     so the agent's apply path doesn't block on a human.
      * `escalate` — the default for cloud-mutating actions; row lands
                     as `pending` and surfaces in the Approval Inbox.
      * `deny`     — the policy explicitly forbids the action; we raise
                     a `PermissionError` and never write a row that the
                     executor might pick up.

    `raw_args` is whatever payload the agent would have passed to the
    underlying tool — kept untouched alongside the UI bag so the
    executor can still drive the action when the approver clicks
    Approve.
    """
    # Security gate runs first. The verdict's matched rule + rationale
    # ride along in the approval row so the UI can show *why* the
    # policy made this decision (transparency is the whole point of
    # the inline gate per ADR-002).
    verdict_result = classify_action(
        agent=agent,
        action_type=action_type,
        target=target,
        severity=severity,
        env=env_hint_from_target(target),
    )
    if verdict_result.verdict == "deny":
        raise PermissionError(
            f"Security Agent denied {agent} action `{action_type}` on "
            f"`{target}`: {verdict_result.rationale}"
        )
    initial_status = "approved" if verdict_result.verdict == "allow" else "pending"

    ui_bag: dict[str, Any] = {
        "target": target,
        "severity": severity,
        "proposed_fix": proposed_fix,
        "security": {
            "decision_id": verdict_result.id,
            "verdict": verdict_result.verdict,
            "matched_rule": verdict_result.matched_rule,
            "rationale": verdict_result.rationale,
        },
        # `created_by` is the actor who *triggered* this approval —
        # for agent-emitted rows (the common case) it's the agent
        # itself; when a real user fires a deploy via the UI we stamp
        # their email. Stays separate from `decided_by` which is the
        # approver who clicked Approve/Deny.
        "created_by": created_by or f"agent:{agent}",
    }
    # Deployment cross-refs — let the Deployments view link an approval
    # back to the architecture it came from + the project it lives in.
    # Both optional so non-Infra Agents still create approvals cleanly.
    if architecture_id is not None or project_id is not None:
        ui_bag["deployment"] = {
            "architecture_id": architecture_id,
            "project_id": project_id,
        }
    if rca is not None:
        ui_bag["rca"] = rca
    if diff is not None:
        ui_bag["diff"] = diff
    if sandbox is not None:
        ui_bag["sandbox"] = sandbox.model_dump(mode="json", by_alias=False)

    # Echo the security verdict into the prechecks block when the
    # caller staged one (so the UI's three-precheck strip is
    # consistent regardless of where security_scan got filled in).
    final_raw_args = dict(raw_args or {})
    prechecks = dict(final_raw_args.get("prechecks", {}))
    if "security_scan" in prechecks or "terraform_validate" in prechecks:
        prechecks["security_scan"] = {
            "status": (
                "passed" if verdict_result.verdict == "allow"
                else "escalated" if verdict_result.verdict == "escalate"
                else "failed"
            ),
            "detail": (
                f"{verdict_result.verdict.upper()} via rule "
                f"`{verdict_result.matched_rule or 'default'}`. "
                f"{verdict_result.rationale or ''}"
            ).strip(),
        }
        final_raw_args["prechecks"] = prechecks

    now = _utc_now()
    row = ApprovalRow(
        id=_new_id(),
        workflow_run_id=agent_run_id,  # reuse the legacy column as the agent-run pointer
        step_id=action_type,            # narrative label; tool-name-ish
        agent_id=agent,
        action=action_type,
        args_json={"ui": ui_bag, "raw_args": final_raw_args},
        risk=_RISK_FROM_SEVERITY[severity],
        status=initial_status,
        requested_at=now,
        # Auto-allowed rows record their own decision metadata so the
        # audit trail still has a who/when even when no human clicked.
        decided_at=now if initial_status == "approved" else None,
        decided_by="security-agent:auto-allow" if initial_status == "approved" else None,
        decision_note=(
            f"Auto-allowed by Security Agent rule `{verdict_result.matched_rule}`: "
            f"{verdict_result.rationale}"
        ) if initial_status == "approved" else None,
    )
    db.add(row)
    db.flush()
    return row


def decide_approval(
    db: OrmSession,
    approval_id: str,
    *,
    decision: ApprovalStatus,
    decided_by: str,
    note: str | None = None,
) -> ApprovalRow | None:
    """Approve or deny. Idempotent on a row that's already decided."""
    if decision not in ("approved", "denied"):
        raise ValueError(f"decision must be 'approved' or 'denied', got {decision!r}")
    row = db.get(ApprovalRow, approval_id)
    if row is None:
        return None
    if row.status != "pending":
        return row  # idempotent — already decided
    # Map our unified `denied` → the legacy `rejected` column value so
    # the L1 Ops orchestrator's "is this rejected?" check still works.
    row.status = "rejected" if decision == "denied" else decision
    row.decided_at = _utc_now()
    row.decided_by = decided_by
    row.decision_note = note
    return row


# ── Read ──────────────────────────────────────────────────────────────


def get_approval(db: OrmSession, approval_id: str) -> ApprovalRow | None:
    return db.get(ApprovalRow, approval_id)


def list_approvals(
    db: OrmSession,
    *,
    status: ApprovalStatus | None = None,
    agent: AgentId | None = None,
    severity: Severity | None = None,
    limit: int = 200,
) -> Sequence[ApprovalRow]:
    """List approvals visible to the current session.

    Filters compose with AND. `status="pending"` is the most common
    Inbox query and is the cheapest (covered by the
    `ix_approvals_status_requested` composite index).
    """
    stmt = select(ApprovalRow).order_by(ApprovalRow.requested_at.desc())
    if status is not None:
        # Reverse-map our unified `denied` → legacy `rejected` for the query.
        legacy = "rejected" if status == "denied" else status
        stmt = stmt.where(ApprovalRow.status == legacy)
    if agent is not None:
        stmt = stmt.where(ApprovalRow.agent_id == agent)
    rows = list(db.execute(stmt.limit(limit)).scalars())

    if severity is not None:
        # Severity lives inside args_json["ui"]["severity"], so we can't
        # filter at SQL level without a JSON-extract function (Postgres
        # has one, SQLite has json_extract). For v1 we filter in Python
        # — the typical Inbox load is small.
        rows = [r for r in rows if _read_severity(r) == severity]

    return rows


# ── Row → API shape ───────────────────────────────────────────────────


def to_out(row: ApprovalRow) -> ApprovalOut:
    """Convert a raw DB row to the API output shape."""
    ui = (row.args_json or {}).get("ui", {}) if isinstance(row.args_json, dict) else {}
    sandbox_blob = ui.get("sandbox") or {"status": "skipped"}
    execution_blob = ui.get("execution")
    execution: ExecutionLog | None = None
    if execution_blob:
        try:
            execution = ExecutionLog.model_validate(execution_blob)
        except Exception:  # pragma: no cover — bad legacy payload, ignore
            execution = None

    security_blob = ui.get("security")
    security: SecurityVerdict | None = None
    if isinstance(security_blob, dict) and security_blob.get("verdict"):
        try:
            security = SecurityVerdict(
                verdict=security_blob.get("verdict"),
                matched_rule=security_blob.get("matched_rule"),
                rationale=security_blob.get("rationale"),
            )
        except Exception:  # pragma: no cover
            security = None

    error_blob = ui.get("error")
    error: ErrorInfo | None = None
    if isinstance(error_blob, dict) and error_blob.get("kind"):
        try:
            error = ErrorInfo.model_validate(error_blob)
        except Exception:  # pragma: no cover
            error = None

    # Prechecks live under raw_args (stamped by the agent at create
    # time so the storage layer doesn't need to know about specific
    # check kinds).
    raw_args_blob = (row.args_json or {}).get("raw_args", {}) if isinstance(row.args_json, dict) else {}
    prechecks_blob = raw_args_blob.get("prechecks") if isinstance(raw_args_blob, dict) else None
    prechecks: dict[str, "PrecheckResult"] | None = None
    if isinstance(prechecks_blob, dict) and prechecks_blob:
        from .schemas import PrecheckResult
        out_checks: dict[str, PrecheckResult] = {}
        for key, blob in prechecks_blob.items():
            if not isinstance(blob, dict):
                continue
            try:
                out_checks[key] = PrecheckResult.model_validate(blob)
            except Exception:  # pragma: no cover
                pass
        prechecks = out_checks or None

    git_blob = ui.get("git") if isinstance(ui, dict) else None
    git_refs = None
    if isinstance(git_blob, dict) and (git_blob.get("pr_url") or git_blob.get("commit_url") or git_blob.get("branch")):
        from .schemas import GitRefs
        try:
            git_refs = GitRefs.model_validate(git_blob)
        except Exception:  # pragma: no cover
            git_refs = None

    return ApprovalOut(
        id=row.id,
        agent=_read_agent(row),
        agentRunId=row.workflow_run_id,
        actionType=row.action,
        target=ui.get("target") or "(unknown target)",
        severity=_read_severity(row),
        rca=ui.get("rca"),
        proposedFix=ui.get("proposed_fix") or row.action,
        diff=ui.get("diff"),
        sandbox=SandboxInfo(
            status=sandbox_blob.get("status", "skipped"),
            tier=sandbox_blob.get("tier"),
            output=sandbox_blob.get("output"),
            durationMs=sandbox_blob.get("duration_ms"),
        ),
        execution=execution,
        security=security,
        prechecks=prechecks,
        git=git_refs,
        error=error,
        requestedAt=row.requested_at,
        expiresAt=row.requested_at + APPROVAL_TTL,
        status=_read_status(row),
        decidedAt=row.decided_at,
        decidedBy=row.decided_by,
        createdBy=ui.get("created_by") or f"agent:{row.agent_id}",
        comment=row.decision_note,
    )


# ── Deployment view (over the same approvals table) ────────────────────


def _approval_to_deployment_status(row: ApprovalRow) -> str:
    """Map approval status → deployment lifecycle vocabulary.

    The approval state machine is fine-grained (pending / approved /
    applying / applied / failed / denied / timeout); deployments use
    the platform-engineering language the spec calls for
    (PENDING_APPROVAL / APPROVED / RUNNING / SUCCESS / FAILED / DENIED
    / TIMEOUT). Both wrap the same row.
    """
    s = row.status
    if s == "pending":
        return "PENDING_APPROVAL"
    if s == "approved":
        return "APPROVED"
    if s == "applying":
        return "RUNNING"
    if s == "applied":
        return "SUCCESS"
    if s in {"failed"}:
        return "FAILED"
    if s in {"denied", "rejected"}:
        return "DENIED"
    if s in {"timeout", "expired"}:
        return "TIMEOUT"
    return "PENDING_APPROVAL"


def to_deployment(row: ApprovalRow) -> DeploymentOut:
    """View the approval row through the Deployment lens."""
    args = row.args_json or {}
    ui = args.get("ui", {}) if isinstance(args, dict) else {}
    raw_args = args.get("raw_args", {}) if isinstance(args, dict) else {}
    deployment_meta = ui.get("deployment", {}) if isinstance(ui, dict) else {}
    execution_blob = ui.get("execution") if isinstance(ui, dict) else None

    completed_at_iso = (execution_blob or {}).get("completed_at") if isinstance(execution_blob, dict) else None
    completed_at: datetime | None = None
    if completed_at_iso:
        try:
            completed_at = datetime.fromisoformat(completed_at_iso.replace("Z", "+00:00"))
            if completed_at.tzinfo is None:
                completed_at = completed_at.replace(tzinfo=UTC)
        except Exception:  # pragma: no cover
            completed_at = None
    duration_ms = (execution_blob or {}).get("duration_ms") if isinstance(execution_blob, dict) else None

    error_blob = ui.get("error") if isinstance(ui, dict) else None
    error: ErrorInfo | None = None
    if isinstance(error_blob, dict) and error_blob.get("kind"):
        try:
            error = ErrorInfo.model_validate(error_blob)
        except Exception:  # pragma: no cover
            error = None

    return DeploymentOut(
        id=row.id,
        approvalId=row.id,
        architectureId=deployment_meta.get("architecture_id"),
        projectId=deployment_meta.get("project_id"),
        target=ui.get("target") or "(unknown target)",
        severity=_read_severity(row),
        status=_approval_to_deployment_status(row),  # type: ignore[arg-type]
        createdAt=row.requested_at,
        createdBy=ui.get("created_by") or f"agent:{row.agent_id}",
        approvedAt=row.decided_at if row.status not in {"pending"} else None,
        approvedBy=row.decided_by if row.status not in {"pending"} else None,
        completedAt=completed_at,
        durationMs=duration_ms if isinstance(duration_ms, int) else None,
        cloudConnectionId=raw_args.get("cloud_connection_id") if isinstance(raw_args, dict) else None,
        actionType=row.action,
        error=error,
    )


def list_deployments(
    db: OrmSession,
    *,
    status: str | None = None,
    project_id: str | None = None,
    limit: int = 200,
) -> list[DeploymentOut]:
    """Return Infra-Agent approvals shaped as deployments.

    A Deployment is the user-facing noun for "I asked Matrix to put
    this architecture into Azure". Today it's a one-to-one view over
    Infra approvals; when we eventually fan one approval into multiple
    deploys (e.g. multi-region), the storage changes here but the
    contract holds.
    """
    stmt = select(ApprovalRow).order_by(ApprovalRow.requested_at.desc())
    stmt = stmt.where(ApprovalRow.agent_id.in_(("infra", "infra_agent", "cicd")))
    rows = list(db.execute(stmt.limit(limit)).scalars())
    out: list[DeploymentOut] = []
    for r in rows:
        d = to_deployment(r)
        if status is not None and d.status != status:
            continue
        if project_id is not None and d.project_id != project_id:
            continue
        out.append(d)
    return out


# ── Retry ─────────────────────────────────────────────────────────────


def delete_approval(db: OrmSession, approval_id: str) -> bool:
    """Hard-delete an approval row.

    Refuses to delete rows that are mid-flight — deleting an
    ``applying`` row would orphan the executor's BackgroundTask and
    leave half-applied state in the customer's tenant. Operators
    must wait for the row to terminate (or fail it via the executor's
    timeout) before deleting.

    Returns True on actual delete, False on not-found, raises
    ValueError when the row is in an undeletable state."""
    row = db.get(ApprovalRow, approval_id)
    if row is None:
        return False
    if row.status in {"applying", "approved"}:
        raise ValueError(
            f"Approval {approval_id[:8]}… is currently {row.status} — "
            "wait for it to finish (or fail) before deleting."
        )
    db.delete(row)
    db.flush()
    return True


def reset_for_retry(
    db: OrmSession,
    approval_id: str,
    *,
    retried_by: str | None = None,
) -> ApprovalRow | None:
    """Reset a failed approval back to `approved` + clear execution log.

    Idempotent on healthy rows (returns the row unchanged when the
    status is not in a retryable terminal state). After a successful
    reset the caller is expected to re-fire the executor as a
    BackgroundTask just like a fresh approve.

    Retry preserves: raw_args (iac_bundle + sp_credentials + git
    config), security verdict, sandbox result, original requested_at,
    original decided_at/decided_by (so the audit trail keeps the
    original approver). Clears: execution log, error info, status.
    """
    row = db.get(ApprovalRow, approval_id)
    if row is None:
        return None
    if row.status not in {"failed", "timeout", "expired"}:
        return row  # idempotent — not in a retry-eligible state
    args = dict(row.args_json or {})
    ui = dict(args.get("ui", {}))
    # Snapshot the previous run for audit before we wipe it.
    history = list(ui.get("retry_history", []))
    history.append({
        "at": _utc_now().isoformat(),
        "by": retried_by or "system:retry",
        "previous_status": row.status,
        "previous_execution": ui.get("execution"),
        "previous_error": ui.get("error"),
    })
    ui["retry_history"] = history
    # Clear the execution log + error so the next run starts clean.
    ui.pop("execution", None)
    ui.pop("error", None)
    args["ui"] = ui
    row.args_json = args
    row.status = "approved"
    db.flush()
    return row


# ── Cancel ────────────────────────────────────────────────────────────


def request_cancel(approval_id: str, *, by: str | None = None) -> bool:
    """Flag an in-flight approval for cancellation.

    Sets `args_json["ui"]["cancel_requested"]=true`. The TerraformExecutor
    checks this flag between stages (init → plan → apply) and aborts
    cleanly if set. Doesn't kill a subprocess mid-call — Azure's
    eventual-consistency model makes that messy — so cancel takes effect
    at the next stage boundary (typically <30s).

    Returns True if the flag was set, False if the approval doesn't
    exist or is already in a terminal state (cancel is a no-op).
    """
    from ...db import SessionLocal
    with SessionLocal() as db:
        row = db.get(ApprovalRow, approval_id)
        if row is None:
            return False
        if row.status not in {"approved", "applying"}:
            return False
        args = dict(row.args_json or {})
        ui = dict(args.get("ui", {}))
        ui["cancel_requested"] = True
        ui["cancel_requested_by"] = by or "system:cancel"
        ui["cancel_requested_at"] = _utc_now().isoformat()
        args["ui"] = ui
        row.args_json = args
        db.commit()
    return True


def is_cancel_requested(approval_id: str) -> bool:
    """Hot-path check the executor calls between TF stages."""
    from ...db import SessionLocal
    with SessionLocal() as db:
        row = db.get(ApprovalRow, approval_id)
        if row is None:
            return False
        ui = (row.args_json or {}).get("ui", {}) if isinstance(row.args_json, dict) else {}
        return bool(ui.get("cancel_requested"))


# ── Apply executor delegation ─────────────────────────────────────────


def simulate_apply(approval_id: str) -> None:
    """Drive the approval through the right Executor for its action type.

    Name is retained for API compatibility with the previous slice-1
    implementation. The actual work is now in
    `modules.infra_agent.executor.*` — this function is a thin
    delegation so routers + BackgroundTasks don't need to know which
    executor is active (simulate / terraform-azure / gitops / future).

    Routing is by the approval row's `action` column:
      • "push to git" → GitOpsExecutor
      • everything else → env-default (terraform-azure or simulate)

    Errors raised by the executor itself are caught here and recorded
    on the row as `failed` so the BackgroundTask never propagates
    exceptions into the uvicorn worker.
    """
    from ..infra_agent.executor.factory import get_executor_for

    # Peek at the row's action_type so we can pick the right executor.
    from ...db import SessionLocal
    action_type = "terraform apply"
    raw_args: dict[str, Any] = {}
    try:
        with SessionLocal() as peek:
            row = peek.get(ApprovalRow, approval_id)
            if row is not None:
                action_type = row.action or "terraform apply"
                if isinstance(row.args_json, dict):
                    raw_args = row.args_json.get("raw_args", {}) or {}
    except Exception:  # pragma: no cover — defensive
        pass

    try:
        executor = get_executor_for(action_type, raw_args)
        executor.execute(approval_id)
    except Exception as e:  # pragma: no cover — defensive backstop
        # Last-ditch failure recorder. Uses fresh sessions because the
        # executor may have left a half-written row behind. Stamps a
        # structured ErrorInfo too so the UI can render a fix-action
        # chip + Retry button instead of just "Executor crashed".
        from datetime import UTC, datetime
        import traceback
        from ...db import SessionLocal
        tb_short = "".join(traceback.format_exception_only(type(e), e)).strip()
        try:
            with SessionLocal() as db:
                row = db.get(ApprovalRow, approval_id)
                if row is None:
                    return
                args = dict(row.args_json or {})
                ui = dict(args.get("ui", {}))
                execution = dict(ui.get("execution", {}))
                lines = list(execution.get("lines", []))
                lines.append(f"[matrix] Executor crashed: {tb_short}")
                lines.append("[matrix] Full traceback:")
                for tb_line in traceback.format_exc().splitlines():
                    lines.append(f"  {tb_line}")
                execution["lines"] = lines
                execution.setdefault("started_at", datetime.now(UTC).isoformat())
                execution["completed_at"] = datetime.now(UTC).isoformat()
                ui["execution"] = execution
                # Stamp structured ErrorInfo so the UI renders the
                # fix-action chip + Retry button. Without this the row
                # transitioned to failed with no actionable detail.
                ui["error"] = {
                    "kind": "runtime",
                    "reason": tb_short[:240],
                    "fix_action": (
                        "Open the apply log for the full Python traceback. "
                        "Most common causes: missing parent directory on a "
                        "nested IaC file path, malformed sp_credentials in "
                        "raw_args, or a transient `terraform` subprocess "
                        "spawn failure. Click Retry after fixing the root cause."
                    ),
                    "retryable": True,
                }
                args["ui"] = ui
                row.args_json = args
                row.status = "failed"
                db.commit()
        except Exception:  # noqa: BLE001 — truly nothing we can do
            pass


# ── Helpers — degrade gracefully when legacy rows lack the ui bag ─────


def _read_agent(row: ApprovalRow) -> AgentId:
    raw = (row.agent_id or "").lower()
    # Normalise the legacy "l1_ops" / "ops" handles to the unified id.
    if raw in {"l1_ops", "l1ops", "ops"}:
        return "l1ops"
    if raw in {"infra", "infra_agent", "cloud-arch", "architect"}:
        return "infra"
    if raw in {"cicd", "ci_cd", "pipeline"}:
        return "cicd"
    if raw in {"security", "sec", "policy"}:
        return "security"
    if raw in {"quality", "code_quality"}:
        return "quality"
    if raw in {"monitoring", "monitor", "observability"}:
        return "monitoring"
    if raw in {"rca", "root_cause"}:
        return "rca"
    # Default fallback — unknown agents still render, just under a
    # neutral identity. Should be vanishingly rare in practice.
    return "l1ops"


def _read_severity(row: ApprovalRow) -> Severity:
    ui = (row.args_json or {}).get("ui", {}) if isinstance(row.args_json, dict) else {}
    val = ui.get("severity")
    if val in {"low", "medium", "high", "critical"}:
        return val  # type: ignore[return-value]
    # No ui bag → derive from legacy `risk` column.
    if row.risk == "high":
        return "high"
    return "medium"


def _read_status(row: ApprovalRow) -> ApprovalStatus:
    # The unified UI uses `denied`; the legacy column uses `rejected`.
    if row.status == "rejected":
        return "denied"
    if row.status in {"pending", "approved", "applying", "applied", "denied", "timeout", "failed"}:
        return row.status  # type: ignore[return-value]
    if row.status == "expired":
        return "timeout"
    return "pending"
