"""Audit log — append-only event recorder.

Every authentication-relevant action records a row in
``audit_events`` via :func:`record`. The admin pages read from this
table; nothing else writes to it directly so the schema of recorded
events stays consistent.

Conventions:
  * ``action`` strings are dotted (``auth.login.success``) so future
    domains (``project.create``, ``cloud.write``) compose cleanly.
  * ``actor_*`` are nullable — failed-login for an unknown email has
    no actor.
  * ``metadata_json`` carries action-specific extras; keep it small
    (single-level keys, no nested objects beyond what the admin page
    needs to render).
"""
from __future__ import annotations

from typing import Any

from fastapi import Request
from sqlalchemy.orm import Session as OrmSession

from ....db import AuditEvent

# ─── Action constants ──────────────────────────────────────────────
#
# Defined here so callers can import the constant instead of
# stringly-typing. Adding an action: add a constant + add it to the
# router's UI-facing filter list.

LOGIN_SUCCESS = "auth.login.success"
LOGIN_FAILURE = "auth.login.failure"
LOGOUT = "auth.logout"
LOCKOUT = "auth.lockout"
REGISTER = "auth.register"
PASSWORD_RESET_REQUESTED = "auth.password.reset_requested"
PASSWORD_RESET_COMPLETED = "auth.password.reset_completed"


# ─── Public API ─────────────────────────────────────────────────────


def record(
    db: OrmSession,
    *,
    action: str,
    request: Request | None = None,
    actor_user_id: str | None = None,
    actor_email: str | None = None,
    tenant_id: str | None = None,
    target_type: str | None = None,
    target_id: str | None = None,
    outcome: str = "success",
    metadata: dict[str, Any] | None = None,
) -> AuditEvent:
    """Append one audit event. ``request`` is optional so this can be
    called from non-HTTP contexts (boot, batch jobs); when present we
    pull ``ip_addr`` and ``user_agent`` from it.

    Never raises — auditing must not be the reason a request fails.
    Failures are swallowed and re-logged at WARNING."""
    ip_addr = None
    user_agent = None
    if request is not None:
        if request.client:
            ip_addr = request.client.host
        ua = request.headers.get("user-agent")
        if ua:
            user_agent = ua[:255]
    row = AuditEvent(
        action=action[:64],
        actor_user_id=actor_user_id,
        actor_email=actor_email.lower().strip() if actor_email else None,
        tenant_id=tenant_id,
        target_type=target_type[:32] if target_type else None,
        target_id=target_id[:64] if target_id else None,
        ip_addr=ip_addr,
        user_agent=user_agent,
        outcome=outcome[:16],
        metadata_json=metadata or {},
    )
    try:
        db.add(row)
        db.commit()
        db.refresh(row)
    except Exception:  # pragma: no cover — best-effort
        db.rollback()
        import logging
        logging.getLogger(__name__).warning(
            "audit.record.failed action=%s actor=%s", action, actor_email,
        )
    return row
