"""Session persistence layer.

Why SQLAlchemy + Alembic instead of a managed ORM stack:
- Same code path runs against SQLite (zero-setup local dev) and Postgres
  (prod). Both honour SQLAlchemy's URL DSN.
- Alembic gives us proper schema migrations so adding columns later
  doesn't require dropping the DB.
- We keep the ORM thin — models are dumb dataclasses-with-columns.
  All business logic stays in agents / routers; the DB layer just stores.

Usage from a router:

    from ..db import get_db, Session

    @router.post("/sessions")
    def create_session(db: SessionType = Depends(get_db)) -> ...:
        s = Session(brief=req.brief, status="draft")
        db.add(s)
        db.commit()
        db.refresh(s)
        return s
"""
from __future__ import annotations

from .engine import SessionLocal, engine, get_db
from .models import (
    AuditEvent, AuthFailure, AuthSession, Base, MatrixApproval,
    MatrixConversation, MatrixMessage, PasswordResetToken, Session,
    Tenant, User,
)

__all__ = [
    "AuditEvent",
    "AuthFailure",
    "AuthSession",
    "Base",
    "MatrixApproval",
    "MatrixConversation",
    "MatrixMessage",
    "PasswordResetToken",
    "Session",
    "SessionLocal",
    "Tenant",
    "User",
    "engine",
    "get_db",
]
