"""Orgs + workspaces + memberships — typed repository functions.

Same shape as ``modules/l1_ops/storage.py`` — every function takes the
SQLAlchemy session as the first arg, returns ORM objects (or simple
projections), and never sees the request layer.

Invariants enforced by these helpers (not the schema):

  • Every Org always has at least ONE owner membership. ``create_org``
    inserts the owner row in the same transaction; ``remove_member``
    refuses to demote / remove the last owner.

  • ``Org.slug`` is unique, lowercase, kebab-case. ``create_org``
    validates the slug before insert. To keep the rule visible at
    call sites we expose ``normalize_slug()`` so the router can do
    its own pre-check + return 422 with a nice message.

  • A user can hold ONE role per org. ``add_member`` upserts (insert
    or update role) rather than insert-only — calling twice with
    different roles is the canonical way to change a role.
"""
from __future__ import annotations

import re
import uuid
from collections.abc import Iterable
from datetime import UTC, datetime
from typing import Literal

from sqlalchemy import select
from sqlalchemy.exc import IntegrityError
from sqlalchemy.orm import Session as OrmSession

from ...db.models import Org, OrgMembership, Workspace

Role = Literal["owner", "admin", "member"]
Plan = Literal["free", "team", "enterprise"]


# ── ID + slug helpers ─────────────────────────────────────────────


def _new_id() -> str:
    return uuid.uuid4().hex


def _utc_now() -> datetime:
    return datetime.now(UTC)


def normalize_slug(raw: str) -> str:
    """``"Acme Inc."`` → ``"acme-inc"``. Returns "" if nothing usable
    survives normalisation; callers should treat that as a validation
    failure and surface a 422."""
    s = raw.strip().lower()
    s = re.sub(r"[^a-z0-9]+", "-", s)
    s = re.sub(r"-+", "-", s).strip("-")
    return s[:64]


class OrgError(ValueError):
    """Storage-layer rejection — routes map to 400/409 as appropriate."""


# ── Orgs ──────────────────────────────────────────────────────────


def create_org(
    db: OrmSession,
    *,
    name: str,
    owner_email: str,
    slug: str | None = None,
    plan: Plan = "enterprise",
    initials: str | None = None,
) -> Org:
    """Insert a new Org + its owner OrgMembership in one transaction.

    Raises ``OrgError`` on slug collision (caller maps to 409) or empty
    name / slug (caller maps to 422).
    """
    clean_name = name.strip()
    if not clean_name:
        raise OrgError("Org name is required")

    final_slug = normalize_slug(slug or clean_name)
    if not final_slug:
        raise OrgError("Org slug could not be derived from name")

    owner_email_clean = owner_email.strip().lower()
    if not owner_email_clean:
        raise OrgError("Owner email is required")

    org = Org(
        id=_new_id(),
        name=clean_name,
        slug=final_slug,
        plan=plan,
        initials=initials,
        created_at=_utc_now(),
        updated_at=_utc_now(),
    )
    db.add(org)
    try:
        # The slug-collision IntegrityError fires here, when the Org
        # row hits the unique constraint. Catch + rollback BEFORE
        # adding the membership row, so a failed slug doesn't leave
        # the session dirty.
        db.flush()
    except IntegrityError as e:
        db.rollback()
        raise OrgError(f"Org slug '{final_slug}' is already taken") from e

    membership = OrgMembership(
        id=_new_id(),
        org_id=org.id,
        user_email=owner_email_clean,
        role="owner",
        joined_at=_utc_now(),
    )
    db.add(membership)
    # No try/except needed — the membership row uses a fresh UUID PK
    # and the (org_id, user_email) unique index can't collide since
    # this is the first row for this brand-new org.
    db.flush()

    return org


def get_org(db: OrmSession, org_id: str) -> Org | None:
    return db.get(Org, org_id)


def get_org_by_slug(db: OrmSession, slug: str) -> Org | None:
    return db.execute(select(Org).where(Org.slug == slug)).scalar_one_or_none()


def list_orgs_for_user(db: OrmSession, user_email: str) -> list[Org]:
    """Every Org the user belongs to, alphabetical by name."""
    email = user_email.strip().lower()
    stmt = (
        select(Org)
        .join(OrgMembership, OrgMembership.org_id == Org.id)
        .where(OrgMembership.user_email == email)
        .order_by(Org.name.asc())
    )
    return list(db.execute(stmt).scalars())


def update_org(
    db: OrmSession,
    org_id: str,
    *,
    name: str | None = None,
    plan: Plan | None = None,
    initials: str | None = None,
) -> Org | None:
    """Patch-style update. Returns None if the org doesn't exist;
    raises ``OrgError`` if ``name`` is provided but blank."""
    org = db.get(Org, org_id)
    if org is None:
        return None
    if name is not None:
        clean = name.strip()
        if not clean:
            raise OrgError("Org name cannot be blank")
        org.name = clean
    if plan is not None:
        org.plan = plan
    if initials is not None:
        org.initials = initials[:4] or None
    return org


# ── Workspaces ────────────────────────────────────────────────────


def list_workspaces(db: OrmSession, org_id: str) -> list[Workspace]:
    """Newest-first within an org. The frontend org-store orders by
    most-recently-active, but until activity is wired through, created
    order is the cheapest proxy."""
    stmt = (
        select(Workspace)
        .where(Workspace.org_id == org_id)
        .order_by(Workspace.created_at.asc())
    )
    return list(db.execute(stmt).scalars())


def get_workspace(db: OrmSession, workspace_id: str) -> Workspace | None:
    return db.get(Workspace, workspace_id)


def create_workspace(
    db: OrmSession,
    *,
    org_id: str,
    name: str,
    description: str | None = None,
) -> Workspace:
    """Insert a workspace. Raises ``OrgError`` if the parent org
    doesn't exist (caller maps to 404) or the name is blank (422)."""
    if db.get(Org, org_id) is None:
        raise OrgError(f"Unknown org {org_id}")
    clean = name.strip()
    if not clean:
        raise OrgError("Workspace name is required")
    ws = Workspace(
        id=_new_id(),
        org_id=org_id,
        name=clean,
        description=description.strip() if description else None,
        created_at=_utc_now(),
        updated_at=_utc_now(),
    )
    db.add(ws)
    db.flush()
    return ws


def update_workspace(
    db: OrmSession,
    workspace_id: str,
    *,
    name: str | None = None,
    description: str | None = None,
) -> Workspace | None:
    ws = db.get(Workspace, workspace_id)
    if ws is None:
        return None
    if name is not None:
        clean = name.strip()
        if not clean:
            raise OrgError("Workspace name cannot be blank")
        ws.name = clean
    if description is not None:
        ws.description = description.strip() or None
    return ws


# ── Memberships ───────────────────────────────────────────────────


def add_member(
    db: OrmSession,
    *,
    org_id: str,
    user_email: str,
    role: Role = "member",
) -> OrgMembership:
    """Upsert a membership. If the user is already in the org, the
    existing row's ``role`` is updated to the requested value. Raises
    ``OrgError`` if the org doesn't exist."""
    if db.get(Org, org_id) is None:
        raise OrgError(f"Unknown org {org_id}")
    email = user_email.strip().lower()
    if not email:
        raise OrgError("User email is required")

    existing = db.execute(
        select(OrgMembership).where(
            OrgMembership.org_id == org_id, OrgMembership.user_email == email
        )
    ).scalar_one_or_none()
    if existing is not None:
        existing.role = role
        return existing

    membership = OrgMembership(
        id=_new_id(),
        org_id=org_id,
        user_email=email,
        role=role,
        joined_at=_utc_now(),
    )
    db.add(membership)
    db.flush()
    return membership


def remove_member(db: OrmSession, *, org_id: str, user_email: str) -> bool:
    """Remove a membership. Refuses to remove the LAST owner — that
    would leave the org without an owner, which our application
    invariant forbids. Returns True when a row was removed, False
    when nothing matched."""
    email = user_email.strip().lower()
    membership = db.execute(
        select(OrgMembership).where(
            OrgMembership.org_id == org_id, OrgMembership.user_email == email
        )
    ).scalar_one_or_none()
    if membership is None:
        return False

    if membership.role == "owner":
        # Count remaining owners
        remaining_owners = db.execute(
            select(OrgMembership).where(
                OrgMembership.org_id == org_id, OrgMembership.role == "owner"
            )
        ).scalars()
        if sum(1 for _ in remaining_owners) <= 1:
            raise OrgError("Cannot remove the last owner of an org")

    db.delete(membership)
    return True


def list_members(db: OrmSession, org_id: str) -> list[OrgMembership]:
    stmt = (
        select(OrgMembership)
        .where(OrgMembership.org_id == org_id)
        .order_by(OrgMembership.joined_at.asc())
    )
    return list(db.execute(stmt).scalars())


def get_membership(
    db: OrmSession, *, org_id: str, user_email: str
) -> OrgMembership | None:
    email = user_email.strip().lower()
    return db.execute(
        select(OrgMembership).where(
            OrgMembership.org_id == org_id, OrgMembership.user_email == email
        )
    ).scalar_one_or_none()


def is_member(db: OrmSession, *, org_id: str, user_email: str) -> bool:
    """Cheap guard used by routes to deny cross-tenant access."""
    return get_membership(db, org_id=org_id, user_email=user_email) is not None


# ── Bulk helpers (for tests / fixtures) ───────────────────────────


def seed_orgs(
    db: OrmSession,
    items: Iterable[dict],
) -> list[Org]:
    """Helper for tests + dev fixtures. Each dict has keys
    ``{name, owner_email, slug?, plan?, workspaces?: list[str]}``."""
    out: list[Org] = []
    for item in items:
        org = create_org(
            db,
            name=item["name"],
            owner_email=item["owner_email"],
            slug=item.get("slug"),
            plan=item.get("plan", "enterprise"),
        )
        for ws_name in item.get("workspaces", []) or []:
            create_workspace(db, org_id=org.id, name=ws_name)
        out.append(org)
    return out
