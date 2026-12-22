"""User CRUD helpers — local + Entra.

The provider is decided at first sign-in and cannot change for a
given email. Attempting to ``create_local_user`` on an email that
already exists under provider=entra returns an explicit error so
the route layer can render a sensible "use Microsoft sign-in"
message rather than a silent overwrite.
"""
from __future__ import annotations

from datetime import UTC, datetime

from sqlalchemy import select
from sqlalchemy.orm import Session as OrmSession

from ....db import User
from .passwords import hash_password


class ProviderMismatchError(ValueError):
    """Raised when the requested provider doesn't match the existing
    user's provider — e.g. trying to register-local an email that
    signed up via Entra."""


def _norm_email(email: str) -> str:
    return email.strip().lower()


def get_user_by_email(db: OrmSession, email: str) -> User | None:
    stmt = select(User).where(User.email == _norm_email(email))
    return db.execute(stmt).scalar_one_or_none()


def get_user_by_id(db: OrmSession, user_id: str) -> User | None:
    return db.get(User, user_id)


def create_local_user(
    db: OrmSession,
    *,
    email: str,
    password: str,
    name: str | None = None,
) -> User:
    """Create a new local (email + password) user. Raises
    ``ProviderMismatchError`` if the email already exists under a
    different provider."""
    existing = get_user_by_email(db, email)
    if existing is not None:
        if existing.provider == "local":
            raise ValueError(
                "An account with this email already exists. Sign in instead."
            )
        raise ProviderMismatchError(
            f"This email is already registered via {existing.provider}. "
            f"Sign in with {existing.provider} to continue.",
        )
    user = User(
        email=_norm_email(email),
        name=(name or "").strip() or None,
        provider="local",
        password_hash=hash_password(password),
    )
    db.add(user)
    db.commit()
    db.refresh(user)
    return user


def upsert_entra_user(
    db: OrmSession,
    *,
    email: str,
    name: str | None,
    external_id: str,
    tenant_id: str,
) -> User:
    """Find-or-create an Entra-provider user. Raises
    ``ProviderMismatchError`` if the email already exists under
    provider=local (we don't silently upgrade — admins should
    consolidate intentionally)."""
    existing = get_user_by_email(db, email)
    if existing is not None:
        if existing.provider != "entra":
            raise ProviderMismatchError(
                f"This email is already registered via {existing.provider}. "
                "Sign in with the original provider, or contact an admin "
                "to migrate the account."
            )
        # Update name / external_id if they drifted (e.g. user
        # renamed in Entra), but keep the id stable.
        changed = False
        if name and name != existing.name:
            existing.name = name
            changed = True
        if external_id and external_id != existing.external_id:
            existing.external_id = external_id
            changed = True
        if tenant_id and tenant_id != existing.tenant_id:
            existing.tenant_id = tenant_id
            changed = True
        if changed:
            db.commit()
            db.refresh(existing)
        return existing
    user = User(
        email=_norm_email(email),
        name=(name or "").strip() or None,
        provider="entra",
        external_id=external_id,
        tenant_id=tenant_id,
    )
    db.add(user)
    db.commit()
    db.refresh(user)
    return user


def touch_last_login(db: OrmSession, user: User) -> None:
    """Stamp ``last_login_at`` on a successful sign-in. Best-effort
    — caller doesn't await an ack."""
    user.last_login_at = datetime.now(UTC)
    db.commit()
