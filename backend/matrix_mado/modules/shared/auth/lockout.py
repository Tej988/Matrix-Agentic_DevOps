"""Account lockout — sliding-window failed-login throttle.

Threshold: 5 failures in 15 minutes for the same (email, ip) pair.
Once exceeded, the next login attempt returns 423 Locked with an
``unlock_at`` timestamp. The 15-minute window slides — the user can
retry once the oldest failure ages out.

Why (email, ip) keying instead of email-only:
  • Email-only locks let an attacker DoS a victim from any IP.
  • IP-only locks let an attacker bypass by rotating IPs.
  • The pair raises the cost of either attack to "must be in the
    user's network" or "must brute-force a single (email, ip)".

Entra / SAML / OIDC users bypass entirely — their IdPs handle their
own throttling. Only ``provider="local"`` is in scope here."""
from __future__ import annotations

from datetime import UTC, datetime, timedelta

from sqlalchemy import func, select
from sqlalchemy.orm import Session as OrmSession

from ....db import AuthFailure


# Threshold + window. Tunable; keep symmetric (window == lockout
# duration) so the "you're locked" countdown matches the "your
# failures will age out" countdown — easier to explain to users.
FAIL_THRESHOLD = 5
WINDOW = timedelta(minutes=15)


# ─── Public API ─────────────────────────────────────────────────────


def record_failure(
    db: OrmSession,
    *,
    email: str,
    ip_addr: str | None,
    reason: str = "bad_password",
) -> None:
    """Append one failure row. ``ip_addr`` defaults to ``"unknown"``
    when the request didn't carry a client host (eg. test client)."""
    row = AuthFailure(
        email=email.lower().strip(),
        ip_addr=(ip_addr or "unknown")[:64],
        reason=reason[:64],
    )
    db.add(row)
    db.commit()


def is_locked(
    db: OrmSession,
    *,
    email: str,
    ip_addr: str | None,
    now: datetime | None = None,
) -> datetime | None:
    """Return the ``unlock_at`` timestamp if (email, ip) is currently
    over the threshold; ``None`` otherwise.

    ``unlock_at`` = oldest failure-in-window + WINDOW. That's when the
    sliding window slides past it and the count drops below the
    threshold."""
    now = now or datetime.now(UTC)
    cutoff = now - WINDOW
    normalised_email = email.lower().strip()
    normalised_ip = (ip_addr or "unknown")[:64]

    count = db.execute(
        select(func.count(AuthFailure.id)).where(
            AuthFailure.email == normalised_email,
            AuthFailure.ip_addr == normalised_ip,
            AuthFailure.occurred_at >= cutoff,
        )
    ).scalar_one()
    if count < FAIL_THRESHOLD:
        return None

    oldest_in_window = db.execute(
        select(func.min(AuthFailure.occurred_at)).where(
            AuthFailure.email == normalised_email,
            AuthFailure.ip_addr == normalised_ip,
            AuthFailure.occurred_at >= cutoff,
        )
    ).scalar_one()
    if oldest_in_window is None:
        return None
    # SQLite returns naive datetimes from columns declared as
    # ``DateTime(timezone=True)``. Re-attach UTC so callers can
    # compare against ``now`` (which is tz-aware).
    if oldest_in_window.tzinfo is None:
        oldest_in_window = oldest_in_window.replace(tzinfo=UTC)
    return oldest_in_window + WINDOW


def clear_failures(
    db: OrmSession,
    *,
    email: str,
    ip_addr: str | None = None,
) -> int:
    """Drop in-window failures for an email after a successful login
    (and optionally limit to one IP). Returns the count cleared.

    We delete only the in-window rows so the audit trail of older
    failures stays intact."""
    now = datetime.now(UTC)
    cutoff = now - WINDOW
    normalised_email = email.lower().strip()
    stmt = select(AuthFailure).where(
        AuthFailure.email == normalised_email,
        AuthFailure.occurred_at >= cutoff,
    )
    if ip_addr:
        stmt = stmt.where(AuthFailure.ip_addr == ip_addr[:64])
    rows = list(db.execute(stmt).scalars().all())
    for row in rows:
        db.delete(row)
    if rows:
        db.commit()
    return len(rows)
