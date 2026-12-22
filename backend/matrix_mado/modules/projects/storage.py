"""Projects — typed repository functions.

Same shape as ``modules/orgs/storage.py`` + ``modules/l1_ops/storage.py``:
every function takes the SQLAlchemy session first, returns ORM objects
(or simple projections), never sees the request layer.

Invariants enforced here (not the schema):

  • The parent ``workspace_id`` MUST exist in the ``workspaces`` table.
    The schema doesn't carry an FK constraint (SQLite portability), so
    ``create_project`` checks explicitly.

  • ``slug`` is unique WITHIN a workspace. The composite index handles
    enforcement; the helper translates the IntegrityError into a
    ``ProjectError("slug already taken")`` the router maps to 409.

  • ``cloud`` ∈ {azure, aws, gcp}. ``status`` ∈ {draft, generating,
    ready}. Validated at the helper layer so the router can return
    422 with a useful message before the DB sees the bad value.

Archive semantics:

  • ``archive_project`` sets ``archived_at`` to now without deleting.
  • ``restore_project`` clears it.
  • ``list_projects`` filters them out by default; pass
    ``include_archived=True`` to see archived rows.
  • ``delete_project`` is hard-delete — irreversible, callers should
    require explicit confirmation in the UI.
"""
from __future__ import annotations

import re
import uuid
from datetime import UTC, datetime
from typing import Any, Literal

from sqlalchemy import select
from sqlalchemy.exc import IntegrityError
from sqlalchemy.orm import Session as OrmSession

from ...db import SessionLocal
from ...db.models import Project, Workspace

Cloud = Literal["azure", "aws", "gcp"]
Status = Literal["draft", "generating", "ready"]

_VALID_CLOUDS = {"azure", "aws", "gcp"}
_VALID_STATUSES = {"draft", "generating", "ready"}


def _new_id() -> str:
    return uuid.uuid4().hex


def _utc_now() -> datetime:
    return datetime.now(UTC)


def normalize_slug(raw: str) -> str:
    """``"Payments API"`` → ``"payments-api"``. Returns "" if nothing
    usable survives normalisation; callers treat that as a validation
    failure and surface a 422."""
    s = raw.strip().lower()
    s = re.sub(r"[^a-z0-9]+", "-", s)
    s = re.sub(r"-+", "-", s).strip("-")
    return s[:128]


class ProjectError(ValueError):
    """Storage-layer rejection — routes map to 400/409/422 as appropriate."""


# ── Create ────────────────────────────────────────────────────────


def create_project(
    db: OrmSession,
    *,
    workspace_id: str,
    name: str,
    cloud: Cloud,
    slug: str | None = None,
    owner: str | None = None,
    data_class: str | None = None,
    compliance: list[str] | None = None,
    region: str | None = None,
    iac_format: str | None = None,
    plan: dict[str, Any] | None = None,
    environments: list[dict[str, Any]] | None = None,
) -> Project:
    """Insert a new project. Raises ``ProjectError`` on unknown
    workspace (router → 404), invalid cloud/status (422), or slug
    collision within the workspace (409)."""
    clean_name = name.strip()
    if not clean_name:
        raise ProjectError("Project name is required")

    if cloud not in _VALID_CLOUDS:
        raise ProjectError(f"Unknown cloud {cloud!r}; expected one of {sorted(_VALID_CLOUDS)}")

    final_slug = normalize_slug(slug or clean_name)
    if not final_slug:
        raise ProjectError("Project slug could not be derived from name")

    if db.get(Workspace, workspace_id) is None:
        raise ProjectError(f"Unknown workspace {workspace_id}")

    project = Project(
        id=_new_id(),
        workspace_id=workspace_id,
        name=clean_name,
        slug=final_slug,
        cloud=cloud,
        status="draft",
        owner=owner.strip() if owner else None,
        data_class=data_class,
        compliance_json=compliance or [],
        region=region,
        iac_format=iac_format,
        plan_json=plan or {},
        environments_json=environments or [],
        created_at=_utc_now(),
        updated_at=_utc_now(),
    )
    db.add(project)
    try:
        db.flush()
    except IntegrityError as e:
        db.rollback()
        # The only realistic IntegrityError on this insert is the
        # (workspace_id, slug) uniqueness index.
        raise ProjectError(
            f"A project with slug '{final_slug}' already exists in this workspace"
        ) from e
    return project


# ── Read ──────────────────────────────────────────────────────────


def get_project(db: OrmSession, project_id: str) -> Project | None:
    return db.get(Project, project_id)


def get_project_by_slug(
    db: OrmSession, workspace_id: str, slug: str,
) -> Project | None:
    """Within-workspace slug lookup — the URL-friendly id we'll use
    when project-scoped routes adopt slugs (today they use the UUID
    `id`)."""
    return db.execute(
        select(Project).where(
            Project.workspace_id == workspace_id, Project.slug == slug
        )
    ).scalar_one_or_none()


def list_projects(
    db: OrmSession,
    *,
    workspace_id: str,
    include_archived: bool = False,
    status: Status | None = None,
    limit: int = 200,
) -> list[Project]:
    """List projects in a workspace, newest first. Archived projects
    are hidden by default to match the OrgHome grid's default view."""
    stmt = select(Project).where(Project.workspace_id == workspace_id)
    if not include_archived:
        stmt = stmt.where(Project.archived_at.is_(None))
    if status is not None:
        if status not in _VALID_STATUSES:
            raise ProjectError(f"Unknown status {status!r}")
        stmt = stmt.where(Project.status == status)
    stmt = stmt.order_by(Project.updated_at.desc()).limit(limit)
    return list(db.execute(stmt).scalars())


# ── Update ────────────────────────────────────────────────────────


def update_project(
    db: OrmSession,
    project_id: str,
    *,
    name: str | None = None,
    status: Status | None = None,
    owner: str | None = None,
    data_class: str | None = None,
    compliance: list[str] | None = None,
    region: str | None = None,
    iac_format: str | None = None,
    plan: dict[str, Any] | None = None,
    environments: list[dict[str, Any]] | None = None,
) -> Project | None:
    """Patch-style update. Returns None when the project doesn't
    exist. Raises ``ProjectError`` on validation failures."""
    p = db.get(Project, project_id)
    if p is None:
        return None

    if name is not None:
        clean = name.strip()
        if not clean:
            raise ProjectError("Project name cannot be blank")
        p.name = clean
    if status is not None:
        if status not in _VALID_STATUSES:
            raise ProjectError(f"Unknown status {status!r}")
        p.status = status
    if owner is not None:
        p.owner = owner.strip() or None
    if data_class is not None:
        p.data_class = data_class or None
    if compliance is not None:
        p.compliance_json = list(compliance)
    if region is not None:
        p.region = region or None
    if iac_format is not None:
        p.iac_format = iac_format or None
    if plan is not None:
        p.plan_json = dict(plan)
    if environments is not None:
        # Replace wholesale — the FE owns the entire env tree on
        # autosave today. Partial-update semantics arrive when the
        # nested envs/architectures get their own routes.
        p.environments_json = list(environments)

    return p


def archive_project(db: OrmSession, project_id: str) -> Project | None:
    p = db.get(Project, project_id)
    if p is None:
        return None
    p.archived_at = _utc_now()
    return p


def restore_project(db: OrmSession, project_id: str) -> Project | None:
    p = db.get(Project, project_id)
    if p is None:
        return None
    p.archived_at = None
    return p


# ── Delete ────────────────────────────────────────────────────────


def delete_project(db: OrmSession, project_id: str) -> bool:
    """Hard delete. Returns True if a row was removed."""
    p = db.get(Project, project_id)
    if p is None:
        return False
    db.delete(p)
    return True


# ── State-backend config (0013) ───────────────────────────────────
#
# These two helpers are deliberately session-less — they open
# ``SessionLocal`` internally and commit before returning, matching
# the cloud_connect/storage pattern. The router doesn't pass a
# request-scoped ``db`` because the column is small, the surface is
# narrow (read or replace, never partial-merge), and the deploy path
# (terraform executor) calls ``get_state_backend`` outside any
# FastAPI request scope.


def get_state_backend(project_id: str) -> dict | None:
    """Return the saved StateBackendConfig dict, or None if unset.

    Returns None for either "project not found" or "project found but
    no backend chosen yet" — callers don't need to distinguish; both
    mean "fall back to local state / prompt the user to pick one".
    """
    with SessionLocal() as db:
        p = db.get(Project, project_id)
        if p is None:
            return None
        cfg = p.state_backend_config_json
        return dict(cfg) if cfg else None


def set_state_backend(
    project_id: str,
    config: dict,
    *,
    create_if_missing: bool = False,
    name: str | None = None,
    cloud: str | None = None,
) -> None:
    """Persist the StateBackendConfig dict on the project. Idempotent —
    a subsequent call with a different config simply replaces the value.

    When ``create_if_missing=True``, an unknown project_id triggers a
    lazy insert using the supplied ``name`` / ``cloud`` (defaults: the
    project_id itself + ``"azure"``). The lazy row is parented under
    the first workspace it can find in the DB — the UI today owns its
    projects in localStorage so the backend may never have seen this
    id before its first state-backend save. Without lazy-create the
    save 404s and the user loses their chosen backend.

    Raises ``ProjectError`` when the project doesn't exist AND
    create_if_missing is False, so the router can map it to 404.
    Commits before returning."""
    with SessionLocal() as db:
        p = db.get(Project, project_id)
        if p is None:
            if not create_if_missing:
                raise ProjectError(f"Unknown project {project_id}")
            ws = db.execute(
                select(Workspace).order_by(Workspace.created_at.asc()).limit(1)
            ).scalar_one_or_none()
            if ws is None:
                raise ProjectError(
                    "No workspace exists to attach the project to. Create a workspace first."
                )
            clean_name = (name or project_id).strip() or project_id
            chosen_cloud = (cloud or "azure").lower()
            if chosen_cloud not in _VALID_CLOUDS:
                chosen_cloud = "azure"
            final_slug = normalize_slug(clean_name) or project_id.lower()
            p = Project(
                id=project_id,
                workspace_id=ws.id,
                name=clean_name,
                slug=final_slug,
                cloud=chosen_cloud,
                status="draft",
                iac_format="terraform",
                compliance_json=[],
                plan_json={},
                environments_json=[],
                state_backend_config_json=dict(config),
                created_at=_utc_now(),
                updated_at=_utc_now(),
            )
            db.add(p)
        else:
            p.state_backend_config_json = dict(config)
            p.updated_at = _utc_now()
        db.commit()


def clear_state_backend(project_id: str) -> bool:
    """Forget the saved state-backend for this project. Used when the
    operator has manually deleted the SA in the cloud and wants to
    force a fresh auto-bootstrap on the next deploy.

    Returns True when a config existed and was cleared, False when the
    project didn't exist or already had no backend saved. Never raises
    — the operation is a no-op when there's nothing to clear."""
    with SessionLocal() as db:
        p = db.get(Project, project_id)
        if p is None or not p.state_backend_config_json:
            return False
        p.state_backend_config_json = None
        p.updated_at = _utc_now()
        db.commit()
        return True
