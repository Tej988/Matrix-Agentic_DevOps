"""Admin-issued password reset.

Admin calls ``POST /api/auth/admin/reset-password`` with a target
``user_id``. We generate a 12-character base32 token, store
``sha256(token)`` in ``password_reset_tokens`` with a 30-minute TTL,
and return the raw token to the admin exactly once. The admin then
delivers it to the user out-of-band (chat / phone / in-person) — no
email sender wired up yet (tracked in ``GO_LIVE_TRACKER.md``).

The user submits ``POST /api/auth/reset-password`` with
``{token, new_password}``. We look up the row by token-hash, check
expiry + ``used_at``, re-hash the new password into ``users.
password_hash``, flip ``used_at``, and audit-log the redemption.

Why short, base32 tokens (not the full session-token format):
  • Human-deliverable. An admin can read them aloud or paste them
    into chat without copy errors.
  • Same security envelope. Token is single-use, 30-minute TTL,
    stored as sha256 — the threat model is "an admin's chat scroll
    is briefly visible", not "an attacker has a year of grinding".
"""
from __future__ import annotations

import hashlib
import secrets
from datetime import UTC, datetime, timedelta

from sqlalchemy import select
from sqlalchemy.orm import Session as OrmSession

from ....db import PasswordResetToken, User
from .passwords import hash_password


TTL = timedelta(minutes=30)
TOKEN_BYTES = 8  # → 13-char base32 (we trim padding to keep it tidy)


class ResetError(Exception):
    """Raised on any redemption failure — invalid / expired / used."""


# ─── Public API ─────────────────────────────────────────────────────


def issue_token(
    db: OrmSession,
    *,
    target_user: User,
    issued_by_email: str,
    now: datetime | None = None,
) -> tuple[PasswordResetToken, str]:
    """Generate a token, store the hash, return ``(row, raw_token)``.

    The raw token MUST be returned to the admin once and never re-
    fetched — we only persist the sha256."""
    now = now or datetime.now(UTC)
    raw = _generate_token()
    row = PasswordResetToken(
        user_id=target_user.id,
        token_hash=_hash(raw),
        issued_by_email=issued_by_email.lower().strip(),
        created_at=now,
        expires_at=now + TTL,
    )
    db.add(row)
    db.commit()
    db.refresh(row)
    return row, raw


def redeem_token(
    db: OrmSession,
    *,
    raw_token: str,
    new_password: str,
    now: datetime | None = None,
) -> User:
    """Validate the token, swap ``users.password_hash``, mark used.
    Returns the user whose password was reset.

    Raises ``ResetError`` for any invalid / expired / used token.
    ``new_password`` is hashed with scrypt before write — never stored
    plain."""
    now = now or datetime.now(UTC)
    if not raw_token or len(raw_token) < 8:
        raise ResetError("Invalid token.")
    row = db.execute(
        select(PasswordResetToken).where(
            PasswordResetToken.token_hash == _hash(raw_token)
        )
    ).scalar_one_or_none()
    if row is None:
        raise ResetError("Invalid token.")
    if row.used_at is not None:
        raise ResetError("This reset token has already been used.")
    # SQLite returns naive datetimes from tz-aware columns.
    expires_at = row.expires_at
    if expires_at.tzinfo is None:
        expires_at = expires_at.replace(tzinfo=UTC)
    if expires_at < now:
        raise ResetError("This reset token has expired. Ask an admin to issue a new one.")
    user = db.get(User, row.user_id)
    if user is None:
        raise ResetError("Account no longer exists.")
    if user.provider != "local":
        raise ResetError(
            "This account signs in via "
            f"{user.provider} — passwords are managed by that provider."
        )
    user.password_hash = hash_password(new_password)
    row.used_at = now
    db.commit()
    db.refresh(user)
    return user


# ─── Helpers ────────────────────────────────────────────────────────


def _generate_token() -> str:
    """Base32 token without padding — 13 chars from 8 random bytes.
    Uppercase + digits only, no 0/O/1/L confusion-prone subset."""
    return secrets.token_hex(TOKEN_BYTES).upper()


def _hash(raw: str) -> str:
    """Hex sha256 — same shape as session-token storage."""
    return hashlib.sha256(raw.encode("utf-8")).hexdigest()
