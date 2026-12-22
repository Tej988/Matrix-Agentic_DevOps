"""L1 Operations persistence — typed repository functions.

Thin wrapper around the SQLAlchemy ORM session so routers + agents
never see leaky DB types. Every function takes the SQLAlchemy
``Session`` as the first arg (FastAPI dependency-injected via
``get_db``) and returns plain dicts / dataclasses / Pydantic models.

Why this shape:
  • Keeps the test surface trivial — pass any session in.
  • Avoids the global-singleton DB pattern (which fights threadsafety
    and migrations).
  • Lets us swap SQLite ↔ Postgres invisibly to callers.

The ``upsert_*`` helpers exist because the seeded runbook library
needs to write idempotently on every boot (``boot_seed_runbooks``).
"""
from __future__ import annotations

import uuid
from collections.abc import Iterable, Sequence
from datetime import UTC, datetime
from typing import Any

from sqlalchemy import select
from sqlalchemy.orm import Session as OrmSession

from ...db.models import (
    Approval,
    IntegrationCredential,
    Runbook,
    Shift,
    Ticket,
    WorkflowRun,
)


def _utc_now() -> datetime:
    return datetime.now(UTC)


def _new_id() -> str:
    return uuid.uuid4().hex


# ── Tickets ────────────────────────────────────────────────────────


def list_tickets(
    db: OrmSession,
    project_id: str,
    *,
    assignee: str | None = None,
    status: str | None = None,
    limit: int = 100,
) -> list[Ticket]:
    """List tickets scoped to a project. Optional filters narrow by assignee
    or status. Newest first (by updated_at) so the L1 queue surfaces recent
    activity at the top."""
    stmt = select(Ticket).where(Ticket.project_id == project_id)
    if assignee is not None:
        stmt = stmt.where(Ticket.assignee == assignee)
    if status is not None:
        stmt = stmt.where(Ticket.status == status)
    stmt = stmt.order_by(Ticket.updated_at.desc()).limit(limit)
    return list(db.execute(stmt).scalars())


def get_ticket(db: OrmSession, ticket_id: str) -> Ticket | None:
    return db.get(Ticket, ticket_id)


def get_ticket_by_external_id(db: OrmSession, external_id: str) -> Ticket | None:
    """Resolve a ticket by its ServiceNow / Jira sys_id — used by the
    inbound webhook to detect duplicates."""
    return db.execute(select(Ticket).where(Ticket.external_id == external_id)).scalar_one_or_none()


def create_ticket(
    db: OrmSession,
    *,
    project_id: str,
    title: str,
    description: str,
    severity: str = "SEV3",
    assignee: str = "unassigned",
    arch_node: str | None = None,
    external_id: str | None = None,
    triage_json: dict[str, Any] | None = None,
    rca_json: dict[str, Any] | None = None,
    mitigation_json: dict[str, Any] | None = None,
) -> Ticket:
    """Create a ticket + stamp an initial history event. Caller commits."""
    now = _utc_now()
    history = [{
        "ts": now.isoformat(),
        "actor": "system",
        "type": "created",
        "detail": f"Created at {severity} · assigned @{assignee}",
    }]
    t = Ticket(
        id=_new_id(),
        project_id=project_id,
        title=title.strip() or "Untitled incident",
        description=description,
        severity=severity,
        status="open",
        assignee=assignee,
        triage_json=triage_json,
        rca_json=rca_json,
        mitigation_json=mitigation_json,
        arch_node=arch_node,
        history_json=history,
        external_id=external_id,
        created_at=now,
        updated_at=now,
    )
    db.add(t)
    db.flush()  # so the caller can read t.id without an explicit commit
    return t


def update_ticket_status(
    db: OrmSession, ticket_id: str, status: str, *, actor: str = "system", note: str | None = None
) -> Ticket | None:
    t = db.get(Ticket, ticket_id)
    if t is None:
        return None
    prev = t.status
    if prev == status:
        return t
    history = list(t.history_json or [])
    history.append({
        "ts": _utc_now().isoformat(),
        "actor": actor,
        "type": "status",
        "detail": note or f"{prev} → {status}",
    })
    t.status = status
    t.history_json = history
    return t


def attach_ai_artefacts(
    db: OrmSession,
    ticket_id: str,
    *,
    triage_json: dict[str, Any] | None = None,
    rca_json: dict[str, Any] | None = None,
    mitigation_json: dict[str, Any] | None = None,
) -> Ticket | None:
    """Stamp an AI artefact onto an existing ticket. Used by the L1
    Triage workflow's final step + by manual re-runs of RCA."""
    t = db.get(Ticket, ticket_id)
    if t is None:
        return None
    if triage_json is not None:
        t.triage_json = triage_json
    if rca_json is not None:
        t.rca_json = rca_json
    if mitigation_json is not None:
        t.mitigation_json = mitigation_json
    history = list(t.history_json or [])
    history.append({
        "ts": _utc_now().isoformat(),
        "actor": "agent",
        "type": "ai_artefact",
        "detail": "Agent attached triage/rca/mitigation",
    })
    t.history_json = history
    return t


# ── Runbooks ───────────────────────────────────────────────────────


def list_runbooks(
    db: OrmSession,
    *,
    category: str | None = None,
    cloud: str | None = None,
    limit: int = 100,
) -> list[Runbook]:
    stmt = select(Runbook)
    if category is not None:
        stmt = stmt.where(Runbook.category == category)
    if cloud is not None:
        stmt = stmt.where(Runbook.cloud == cloud)
    stmt = stmt.order_by(Runbook.title.asc()).limit(limit)
    return list(db.execute(stmt).scalars())


def get_runbook(db: OrmSession, runbook_id: str) -> Runbook | None:
    return db.get(Runbook, runbook_id)


def upsert_runbook(
    db: OrmSession,
    *,
    id: str,
    title: str,
    category: str,
    cloud: str,
    severity_hint: str = "SEV3",
    prerequisites: Sequence[str] = (),
    steps: Sequence[dict[str, Any]] = (),
    expected_outcome: str = "",
) -> Runbook:
    """Idempotent insert-or-update. The seeded runbook library calls this
    on first boot so the catalogue lives in Postgres without a manual
    fixture import."""
    rb = db.get(Runbook, id)
    if rb is None:
        rb = Runbook(
            id=id,
            title=title,
            category=category,
            cloud=cloud,
            severity_hint=severity_hint,
            prerequisites_json=list(prerequisites),
            steps_json=list(steps),
            expected_outcome=expected_outcome,
            updated_at=_utc_now(),
        )
        db.add(rb)
    else:
        rb.title = title
        rb.category = category
        rb.cloud = cloud
        rb.severity_hint = severity_hint
        rb.prerequisites_json = list(prerequisites)
        rb.steps_json = list(steps)
        rb.expected_outcome = expected_outcome
    return rb


# ── Workflow runs ──────────────────────────────────────────────────


def create_workflow_run(
    db: OrmSession,
    *,
    workflow_id: str,
    project_id: str | None,
    triggered_by: str | None,
    initial_steps: Sequence[dict[str, Any]],
    initial_context: dict[str, Any],
) -> WorkflowRun:
    """Open a workflow run row. The SSE streamer mutates ``steps_json`` +
    ``total_cost_usd`` as each step transitions; ``context_json`` is the
    shared dict agents read + write through."""
    run = WorkflowRun(
        id=_new_id(),
        workflow_id=workflow_id,
        project_id=project_id,
        triggered_by=triggered_by,
        started_at=_utc_now(),
        status="running",
        steps_json=list(initial_steps),
        total_cost_usd=0.0,
        context_json=dict(initial_context),
    )
    db.add(run)
    db.flush()
    return run


def get_workflow_run(db: OrmSession, run_id: str) -> WorkflowRun | None:
    return db.get(WorkflowRun, run_id)


def finalize_workflow_run(
    db: OrmSession, run_id: str, *, status: str, total_cost_usd: float
) -> WorkflowRun | None:
    run = db.get(WorkflowRun, run_id)
    if run is None:
        return None
    run.status = status
    run.total_cost_usd = total_cost_usd
    run.finished_at = _utc_now()
    return run


# ── Approvals ──────────────────────────────────────────────────────


def request_approval(
    db: OrmSession,
    *,
    workflow_run_id: str,
    step_id: str,
    agent_id: str,
    action: str,
    args: dict[str, Any],
    risk: str = "medium",
) -> Approval:
    """Record a pending approval. The orchestrator blocks on this row
    transitioning to 'approved' or 'rejected' before continuing."""
    a = Approval(
        id=_new_id(),
        workflow_run_id=workflow_run_id,
        step_id=step_id,
        agent_id=agent_id,
        action=action,
        args_json=dict(args),
        risk=risk,
        status="pending",
        requested_at=_utc_now(),
    )
    db.add(a)
    db.flush()
    return a


def decide_approval(
    db: OrmSession, approval_id: str, *, decision: str, decided_by: str, note: str | None = None
) -> Approval | None:
    """Approve or reject. ``decision`` is 'approved' or 'rejected'."""
    if decision not in ("approved", "rejected"):
        raise ValueError(f"decision must be 'approved' or 'rejected', got {decision!r}")
    a = db.get(Approval, approval_id)
    if a is None:
        return None
    if a.status != "pending":
        # Idempotent — repeated decisions are no-ops, not errors.
        return a
    a.status = decision
    a.decided_by = decided_by
    a.decided_at = _utc_now()
    a.decision_note = note
    return a


def get_approval(db: OrmSession, approval_id: str) -> Approval | None:
    return db.get(Approval, approval_id)


# ── Shifts ─────────────────────────────────────────────────────────


def start_shift(db: OrmSession, *, engineer_handle: str) -> Shift:
    s = Shift(
        id=_new_id(),
        engineer_handle=engineer_handle,
        started_at=_utc_now(),
        tickets_touched_json=[],
        published_to_json=[],
    )
    db.add(s)
    db.flush()
    return s


def get_open_shift(db: OrmSession, *, engineer_handle: str) -> Shift | None:
    stmt = (
        select(Shift)
        .where(Shift.engineer_handle == engineer_handle, Shift.ended_at.is_(None))
        .order_by(Shift.started_at.desc())
        .limit(1)
    )
    return db.execute(stmt).scalar_one_or_none()


def end_shift(
    db: OrmSession,
    shift_id: str,
    *,
    handoff_markdown: str | None = None,
    published_to: Iterable[str] = (),
) -> Shift | None:
    s = db.get(Shift, shift_id)
    if s is None:
        return None
    s.ended_at = _utc_now()
    if handoff_markdown is not None:
        s.handoff_markdown = handoff_markdown
    if published_to:
        s.published_to_json = list(published_to)
    return s


def touch_shift_ticket(db: OrmSession, shift_id: str, ticket_id: str) -> None:
    """Append a ticket id to the shift's touched-set (deduped)."""
    s = db.get(Shift, shift_id)
    if s is None:
        return
    touched = list(s.tickets_touched_json or [])
    if ticket_id not in touched:
        touched.append(ticket_id)
        s.tickets_touched_json = touched


# ── Integration credentials ────────────────────────────────────────


def list_integration_credentials(db: OrmSession) -> list[IntegrationCredential]:
    stmt = select(IntegrationCredential).order_by(IntegrationCredential.kind.asc())
    return list(db.execute(stmt).scalars())


def upsert_integration_credential(
    db: OrmSession,
    *,
    kind: str,
    label: str,
    endpoint: str,
    account: str | None = None,
    secret_ref: str | None = None,
) -> IntegrationCredential:
    """One row per kind — the second `connect` for the same kind replaces
    the first. Real OAuth + multi-tenant integrations widen this later."""
    stmt = select(IntegrationCredential).where(IntegrationCredential.kind == kind)
    existing = db.execute(stmt).scalar_one_or_none()
    if existing is None:
        ic = IntegrationCredential(
            id=_new_id(),
            kind=kind,
            label=label,
            endpoint=endpoint,
            account=account,
            secret_ref=secret_ref,
            connected_at=_utc_now(),
            updated_at=_utc_now(),
        )
        db.add(ic)
        return ic
    existing.label = label
    existing.endpoint = endpoint
    existing.account = account
    existing.secret_ref = secret_ref
    return existing


def remove_integration_credential(db: OrmSession, kind: str) -> bool:
    stmt = select(IntegrationCredential).where(IntegrationCredential.kind == kind)
    existing = db.execute(stmt).scalar_one_or_none()
    if existing is None:
        return False
    db.delete(existing)
    return True
