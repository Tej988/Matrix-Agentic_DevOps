"""Audit log read API — mounted under ``/api/audit``.

Single endpoint:

  GET /api/audit/events?action=...&actor_email=...&limit=...&before=...

Returns a paginated list of ``audit_events`` ordered by ``ts DESC``.
The admin Audit pane in the UI calls this; nothing else should.

Authentication: requires an authenticated session. RBAC-gating to
"admin" role lands at go-live (tracked in ``GO_LIVE_TRACKER.md``);
until then any signed-in user can read the log — the route is
UI-gated.
"""
from __future__ import annotations

from datetime import datetime
from typing import Any, Literal

from fastapi import APIRouter, Depends, Header, HTTPException, Query
from pydantic import BaseModel
from sqlalchemy import select
from sqlalchemy.orm import Session as OrmSession

from ..db import AuditEvent, get_db
from ..modules.shared.auth import get_active_session, session_token_from_bearer


router = APIRouter(prefix="/api/audit", tags=["audit"])


# ─── Response shape ────────────────────────────────────────────────


class AuditEventOut(BaseModel):
    id: str
    ts: str  # ISO-8601 UTC
    action: str
    actor_user_id: str | None
    actor_email: str | None
    tenant_id: str | None
    target_type: str | None
    target_id: str | None
    ip_addr: str | None
    user_agent: str | None
    outcome: Literal["success", "failure"]
    metadata: dict[str, Any]


class AuditEventsResponse(BaseModel):
    events: list[AuditEventOut]
    has_more: bool


# ─── Endpoint ──────────────────────────────────────────────────────


_ALLOWED_ACTIONS = {
    "auth.login.success",
    "auth.login.failure",
    "auth.logout",
    "auth.lockout",
    "auth.register",
    "auth.password.reset_requested",
    "auth.password.reset_completed",
}


@router.get("/events", response_model=AuditEventsResponse)
def get_audit_events(
    action: str | None = Query(default=None),
    actor_email: str | None = Query(default=None),
    outcome: Literal["success", "failure"] | None = Query(default=None),
    before: datetime | None = Query(default=None),
    limit: int = Query(default=50, ge=1, le=200),
    authorization: str | None = Header(default=None),
    db: OrmSession = Depends(get_db),
) -> AuditEventsResponse:
    """List audit events newest-first. Filters compose with AND.

    Pagination: pass the last event's ``ts`` value as ``before`` on
    the next call. The response includes ``has_more`` so the UI can
    decide whether to render a "Load more" button.
    """
    token = session_token_from_bearer(authorization)
    if token is None:
        raise HTTPException(status_code=401, detail="Sign in to view the audit log.")
    if get_active_session(db, token) is None:
        raise HTTPException(status_code=401, detail="Session expired. Sign in again.")

    if action is not None and action not in _ALLOWED_ACTIONS:
        raise HTTPException(
            status_code=400,
            detail=f"Unknown action filter. Allowed: {sorted(_ALLOWED_ACTIONS)}",
        )

    stmt = select(AuditEvent).order_by(AuditEvent.ts.desc())
    if action:
        stmt = stmt.where(AuditEvent.action == action)
    if actor_email:
        stmt = stmt.where(AuditEvent.actor_email == actor_email.lower().strip())
    if outcome:
        stmt = stmt.where(AuditEvent.outcome == outcome)
    if before is not None:
        stmt = stmt.where(AuditEvent.ts < before)

    # Fetch one extra row to know whether there's a next page.
    rows = list(db.execute(stmt.limit(limit + 1)).scalars().all())
    has_more = len(rows) > limit
    rows = rows[:limit]
    return AuditEventsResponse(
        events=[_to_out(r) for r in rows],
        has_more=has_more,
    )


# ─── Helpers ────────────────────────────────────────────────────────


def _to_out(row: AuditEvent) -> AuditEventOut:
    return AuditEventOut(
        id=row.id,
        ts=row.ts.isoformat(),
        action=row.action,
        actor_user_id=row.actor_user_id,
        actor_email=row.actor_email,
        tenant_id=row.tenant_id,
        target_type=row.target_type,
        target_id=row.target_id,
        ip_addr=row.ip_addr,
        user_agent=row.user_agent,
        outcome=row.outcome,  # type: ignore[arg-type]
        metadata=row.metadata_json or {},
    )
