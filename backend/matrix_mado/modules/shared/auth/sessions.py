"""Auth session lifecycle.

A session row stores ``sha256(token)`` — never the raw token. The
client holds the token in ``Authorization: Bearer <token>`` and the
server hashes it on every request to look up the matching row.

Sessions expire after 30 days by default and can be revoked
(``revoked_at`` non-null) without deleting the audit row.
"""
from __future__ import annotations

import hashlib
import secrets
from datetime import UTC, datetime, timedelta

from sqlalchemy import select
from sqlalchemy.orm import Session as OrmSession

from ....db import AuthSession, User

# Sessions live 30 days unless explicitly revoked. The browser
# stores the token in localStorage; re-issue happens on next login.
SESSION_TTL = timedelta(days=30)


def _hash_token(token: str) -> str:
    return hashlib.sha256(token.encode("utf-8")).hexdigest()


def create_session(
    db: OrmSession,
    *,
    user: User,
    user_agent: str | None = None,
    ip_addr: str | None = None,
) -> tuple[AuthSession, str]:
    """Create a new session row + return (row, raw_token).

    The raw token is the only place the plaintext exists — the
    caller MUST return it to the client immediately and the server
    cannot reproduce it later. Token format: 32 URL-safe bytes
    (~43 chars), prefixed with ``mat_`` so it's grep-able in logs."""
    token = "mat_" + secrets.token_urlsafe(32)
    now = datetime.now(UTC)
    row = AuthSession(
        user_id=user.id,
        token_hash=_hash_token(token),
        expires_at=now + SESSION_TTL,
        user_agent=(user_agent or "")[:255] or None,
        ip_addr=(ip_addr or "")[:64] or None,
        last_used_at=now,
    )
    db.add(row)
    db.commit()
    db.refresh(row)
    return row, token


def get_active_session(db: OrmSession, token: str) -> tuple[AuthSession, User] | None:
    """Validate a bearer token. Returns ``(session, user)`` on
    success, ``None`` if missing / expired / revoked. Updates
    ``last_used_at`` on every successful validate."""
    token_hash = _hash_token(token)
    stmt = select(AuthSession).where(AuthSession.token_hash == token_hash)
    row = db.execute(stmt).scalar_one_or_none()
    if row is None or row.revoked_at is not None:
        return None
    now = datetime.now(UTC)
    # SQLite returns naive datetimes for DateTime(timezone=True)
    # columns when the driver doesn't enforce tz — coerce to UTC
    # so the < comparison stays correct against ``now``.
    expires = row.expires_at if row.expires_at.tzinfo else row.expires_at.replace(tzinfo=UTC)
    if expires < now:
        return None
    user = db.get(User, row.user_id)
    if user is None:
        return None
    row.last_used_at = now
    db.commit()
    return row, user


def revoke_session(db: OrmSession, token: str) -> bool:
    """Flip ``revoked_at`` to now. Returns True if a row was
    flipped, False if the token doesn't match any session."""
    token_hash = _hash_token(token)
    stmt = select(AuthSession).where(AuthSession.token_hash == token_hash)
    row = db.execute(stmt).scalar_one_or_none()
    if row is None:
        return False
    if row.revoked_at is None:
        row.revoked_at = datetime.now(UTC)
        db.commit()
    return True


def session_token_from_bearer(authorization: str | None) -> str | None:
    """Extract the token from ``Authorization: Bearer <token>``.
    Returns ``None`` for any malformed value so callers can treat
    a missing-or-bad header uniformly."""
    if not authorization:
        return None
    parts = authorization.split(" ", 1)
    if len(parts) != 2 or parts[0].lower() != "bearer":
        return None
    return parts[1].strip() or None
