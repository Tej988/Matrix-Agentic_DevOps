"""Projects HTTP surface — mounted under ``/api/projects``.

   GET    /api/projects?workspace_id=…              list (member-only on workspace's org)
   POST   /api/projects                              create (admin/owner)
   GET    /api/projects/{project_id}                fetch (member-only)
   PATCH  /api/projects/{project_id}                update (admin/owner)
   POST   /api/projects/{project_id}/archive        archive (admin/owner)
   POST   /api/projects/{project_id}/restore        restore (admin/owner)
   DELETE /api/projects/{project_id}?confirm=true   hard delete (admin/owner)

Authorisation flow: every route lifts the project → workspace →
org chain and gates on the requesting user's role in that org. The
helper ``_require_workspace_role(workspace_id, …)`` does the lift
once + caches the membership object.

Identity comes from the same ``X-User-Email`` header the orgs router
uses; real OAuth replaces this in the next Phase 1 item.
"""
from __future__ import annotations

from datetime import datetime
from typing import Any, Literal

from fastapi import APIRouter, Depends, HTTPException, Query
from pydantic import BaseModel, Field
from sqlalchemy.orm import Session as OrmSession

from ..db import get_db
from ..db.models import Project, Workspace
from ..modules.orgs import storage as orgs_store
from ..modules.projects import storage as projects_store
from ..modules.projects.storage import ProjectError
from ..modules.state_backend import StateBackendConfig
from .orgs import current_user_email

router = APIRouter(prefix="/api/projects", tags=["projects"])

Role = Literal["owner", "admin", "member"]
Cloud = Literal["azure", "aws", "gcp"]
Status = Literal["draft", "generating", "ready"]


# ── Wire models ───────────────────────────────────────────────────


class ProjectOut(BaseModel):
    id: str
    workspace_id: str
    name: str
    slug: str
    cloud: Cloud
    status: Status
    owner: str | None
    data_class: str | None
    compliance: list[str]
    region: str | None
    iac_format: str | None
    plan: dict[str, Any]
    environments: list[dict[str, Any]]
    archived_at: str | None
    created_at: str
    updated_at: str

    @classmethod
    def from_orm_row(cls, p: Project) -> ProjectOut:
        return cls(
            id=p.id,
            workspace_id=p.workspace_id,
            name=p.name,
            slug=p.slug,
            cloud=p.cloud,  # type: ignore[arg-type]
            status=p.status,  # type: ignore[arg-type]
            owner=p.owner,
            data_class=p.data_class,
            compliance=list(p.compliance_json or []),
            region=p.region,
            iac_format=p.iac_format,
            plan=dict(p.plan_json or {}),
            environments=list(p.environments_json or []),
            archived_at=_isoformat(p.archived_at),
            created_at=p.created_at.isoformat(),
            updated_at=p.updated_at.isoformat(),
        )


def _isoformat(dt: datetime | None) -> str | None:
    return dt.isoformat() if dt else None


class CreateProjectRequest(BaseModel):
    workspace_id: str = Field(..., min_length=1)
    name: str = Field(..., min_length=1, max_length=255)
    cloud: Cloud
    slug: str | None = Field(default=None, max_length=128)
    owner: str | None = Field(default=None, max_length=255)
    data_class: str | None = Field(default=None, max_length=32)
    compliance: list[str] | None = None
    region: str | None = Field(default=None, max_length=64)
    iac_format: str | None = Field(default=None, max_length=32)
    plan: dict[str, Any] | None = None
    environments: list[dict[str, Any]] | None = None


class UpdateProjectRequest(BaseModel):
    name: str | None = Field(default=None, min_length=1, max_length=255)
    status: Status | None = None
    owner: str | None = Field(default=None, max_length=255)
    data_class: str | None = Field(default=None, max_length=32)
    compliance: list[str] | None = None
    region: str | None = Field(default=None, max_length=64)
    iac_format: str | None = Field(default=None, max_length=32)
    plan: dict[str, Any] | None = None
    environments: list[dict[str, Any]] | None = None


# ── Authz helpers ─────────────────────────────────────────────────


def _require_workspace_role(
    db: OrmSession, workspace_id: str, user_email: str, *, min_role: Role,
) -> tuple[Workspace, Role]:
    """Lift workspace → org, then gate on the requesting user's role
    in that org. Returns (workspace, role). Raises 404 on unknown
    workspace OR non-membership (existence isn't leaked), 403 when
    membership exists but role is insufficient."""
    workspace = db.get(Workspace, workspace_id)
    if workspace is None:
        raise HTTPException(status_code=404, detail="Workspace not found")
    membership = orgs_store.get_membership(
        db, org_id=workspace.org_id, user_email=user_email
    )
    if membership is None:
        # Don't leak existence: same 404 as unknown workspace.
        raise HTTPException(status_code=404, detail="Workspace not found")
    role: Role = membership.role  # type: ignore[assignment]
    ranks = {"member": 0, "admin": 1, "owner": 2}
    if ranks[role] < ranks[min_role]:
        raise HTTPException(
            status_code=403,
            detail=f"Requires {min_role} role; you are a {role}",
        )
    return workspace, role


def _project_or_404(db: OrmSession, project_id: str) -> Project:
    p = projects_store.get_project(db, project_id)
    if p is None:
        raise HTTPException(status_code=404, detail="Project not found")
    return p


# ── Routes ────────────────────────────────────────────────────────


@router.get("", response_model=list[ProjectOut])
def list_projects(
    workspace_id: str = Query(..., min_length=1),
    include_archived: bool = Query(default=False),
    status: Status | None = Query(default=None),
    db: OrmSession = Depends(get_db),
    user: str = Depends(current_user_email),
) -> list[ProjectOut]:
    _require_workspace_role(db, workspace_id, user, min_role="member")
    try:
        projects = projects_store.list_projects(
            db, workspace_id=workspace_id,
            include_archived=include_archived, status=status,
        )
    except ProjectError as e:
        raise HTTPException(status_code=422, detail=str(e)) from e
    return [ProjectOut.from_orm_row(p) for p in projects]


@router.post("", response_model=ProjectOut, status_code=201)
def create_project(
    req: CreateProjectRequest,
    db: OrmSession = Depends(get_db),
    user: str = Depends(current_user_email),
) -> ProjectOut:
    _require_workspace_role(db, req.workspace_id, user, min_role="admin")
    try:
        p = projects_store.create_project(
            db, workspace_id=req.workspace_id, name=req.name, cloud=req.cloud,
            slug=req.slug, owner=req.owner, data_class=req.data_class,
            compliance=req.compliance, region=req.region,
            iac_format=req.iac_format, plan=req.plan,
            environments=req.environments,
        )
        db.commit()
    except ProjectError as e:
        # Slug collision is 409 ("already exists in this workspace"
        # message); other validation rejections are 422.
        status_code = 409 if "already exists" in str(e) else 422
        if "Unknown workspace" in str(e):
            status_code = 404
        raise HTTPException(status_code=status_code, detail=str(e)) from e
    db.refresh(p)
    return ProjectOut.from_orm_row(p)


@router.get("/{project_id}", response_model=ProjectOut)
def get_project(
    project_id: str,
    db: OrmSession = Depends(get_db),
    user: str = Depends(current_user_email),
) -> ProjectOut:
    p = _project_or_404(db, project_id)
    _require_workspace_role(db, p.workspace_id, user, min_role="member")
    return ProjectOut.from_orm_row(p)


@router.patch("/{project_id}", response_model=ProjectOut)
def update_project(
    project_id: str,
    req: UpdateProjectRequest,
    db: OrmSession = Depends(get_db),
    user: str = Depends(current_user_email),
) -> ProjectOut:
    p = _project_or_404(db, project_id)
    _require_workspace_role(db, p.workspace_id, user, min_role="admin")
    try:
        updated = projects_store.update_project(
            db, project_id,
            name=req.name, status=req.status, owner=req.owner,
            data_class=req.data_class, compliance=req.compliance,
            region=req.region, iac_format=req.iac_format,
            plan=req.plan, environments=req.environments,
        )
        if updated is None:
            raise HTTPException(status_code=404, detail="Project not found")
        db.commit()
    except ProjectError as e:
        raise HTTPException(status_code=422, detail=str(e)) from e
    db.refresh(updated)
    return ProjectOut.from_orm_row(updated)


@router.post("/{project_id}/archive", response_model=ProjectOut)
def archive_project(
    project_id: str,
    db: OrmSession = Depends(get_db),
    user: str = Depends(current_user_email),
) -> ProjectOut:
    p = _project_or_404(db, project_id)
    _require_workspace_role(db, p.workspace_id, user, min_role="admin")
    updated = projects_store.archive_project(db, project_id)
    if updated is None:
        raise HTTPException(status_code=404, detail="Project not found")
    db.commit()
    db.refresh(updated)
    return ProjectOut.from_orm_row(updated)


@router.post("/{project_id}/restore", response_model=ProjectOut)
def restore_project(
    project_id: str,
    db: OrmSession = Depends(get_db),
    user: str = Depends(current_user_email),
) -> ProjectOut:
    p = _project_or_404(db, project_id)
    _require_workspace_role(db, p.workspace_id, user, min_role="admin")
    updated = projects_store.restore_project(db, project_id)
    if updated is None:
        raise HTTPException(status_code=404, detail="Project not found")
    db.commit()
    db.refresh(updated)
    return ProjectOut.from_orm_row(updated)


@router.delete("/{project_id}")
def delete_project(
    project_id: str,
    confirm: bool = Query(default=False),
    db: OrmSession = Depends(get_db),
    user: str = Depends(current_user_email),
) -> dict[str, str]:
    """Hard delete — requires ``?confirm=true``. The UI passes this only
    after an explicit confirmation prompt. Without ``confirm=true`` the
    endpoint returns 400 to make accidental DELETEs impossible."""
    if not confirm:
        raise HTTPException(
            status_code=400,
            detail="Hard delete requires ?confirm=true",
        )
    p = _project_or_404(db, project_id)
    _require_workspace_role(db, p.workspace_id, user, min_role="admin")
    removed = projects_store.delete_project(db, project_id)
    db.commit()
    return {"project_id": project_id, "removed": str(removed).lower()}


# ── State-backend selection ───────────────────────────────────────
#
# Persists the StateBackendConfig the operator picked (or that MATRIX
# bootstrapped) on the project row. Subsequent deploys read this from
# the row and inject the matching ``backend.tf`` into the executor
# workdir. Replacing the value is allowed — the next deploy uses the
# new bucket on the next `terraform init`.


@router.put("/{project_id}/state-backend", response_model=dict)
def update_project_state_backend(
    project_id: str,
    config: StateBackendConfig,
    name: str | None = None,
    cloud: str | None = None,
) -> dict:
    """Persist the chosen state backend on the project. Subsequent
    deploys use this config until changed.

    Lazy-creates the project row when missing — the UI keeps its
    projects in localStorage until the first server-side persist, so
    state-backend save is often the first time the backend hears of
    a given project id. Pass ``?name=…&cloud=…`` to supply the
    metadata; otherwise the project_id and ``azure`` are used."""
    try:
        projects_store.set_state_backend(
            project_id, config.model_dump(mode="json"),
            create_if_missing=True, name=name, cloud=cloud,
        )
    except ProjectError as e:
        raise HTTPException(status_code=404, detail=str(e)) from e
    return {"ok": True}


@router.get("/{project_id}/state-backend", response_model=StateBackendConfig | None)
def get_project_state_backend(project_id: str) -> StateBackendConfig | None:
    """Return the saved state backend config for this project, or None
    if the user hasn't picked one yet. The Deploy modal pre-fills its
    "State backend" section from this so the user doesn't re-pick on
    every deploy."""
    cfg = projects_store.get_state_backend(project_id)
    if not cfg:
        return None
    return StateBackendConfig(**cfg)


@router.delete("/{project_id}/state-backend", response_model=dict)
def clear_project_state_backend(project_id: str) -> dict:
    """Forget the project's saved state backend. Used when the operator
    manually deleted the SA in the cloud (or otherwise wants a clean
    slate) and needs the next deploy to auto-bootstrap a fresh one
    instead of pre-filling the stale config. Idempotent — clearing
    an already-empty project returns {"ok": True, "cleared": False}."""
    cleared = projects_store.clear_state_backend(project_id)
    return {"ok": True, "cleared": cleared}
