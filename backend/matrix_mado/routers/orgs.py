"""Orgs + workspaces HTTP surface — mounted under ``/api/orgs``.

   GET    /api/orgs                                   → list current user's orgs
   POST   /api/orgs                                   → create org (caller = owner)
   GET    /api/orgs/{org_id}                          → fetch one (member-only)
   PATCH  /api/orgs/{org_id}                          → update (admin/owner)
   GET    /api/orgs/{org_id}/workspaces               → list (member-only)
   POST   /api/orgs/{org_id}/workspaces               → create (admin/owner)
   PATCH  /api/orgs/{org_id}/workspaces/{ws_id}       → update (admin/owner)
   GET    /api/orgs/{org_id}/members                  → list (member-only)
   POST   /api/orgs/{org_id}/members                  → add / upsert role (admin/owner)
   DELETE /api/orgs/{org_id}/members/{email}          → remove (admin/owner; last-owner refused)

User identity: read from the ``X-User-Email`` header for now. When
real Entra ID + Google OIDC land (the next Phase 1 item) this becomes
a validated JWT subject claim — the storage layer doesn't change.
"""
from __future__ import annotations

from typing import Literal

from fastapi import APIRouter, Depends, Header, HTTPException
from pydantic import BaseModel, Field
from sqlalchemy.orm import Session as OrmSession

from ..db import get_db
from ..db.models import Org, OrgMembership, Workspace
from ..modules.orgs import storage as orgs_store
from ..modules.orgs.storage import OrgError

router = APIRouter(prefix="/api/orgs", tags=["orgs"])

Role = Literal["owner", "admin", "member"]


# ── Wire models ───────────────────────────────────────────────────


class WorkspaceOut(BaseModel):
    id: str
    org_id: str
    name: str
    description: str | None
    created_at: str
    updated_at: str

    @classmethod
    def from_orm_row(cls, w: Workspace) -> WorkspaceOut:
        return cls(
            id=w.id,
            org_id=w.org_id,
            name=w.name,
            description=w.description,
            created_at=w.created_at.isoformat(),
            updated_at=w.updated_at.isoformat(),
        )


class OrgOut(BaseModel):
    id: str
    name: str
    slug: str
    plan: Literal["free", "team", "enterprise"]
    initials: str | None
    role: Role = Field(..., description="The requesting user's role in this org.")
    workspaces: list[WorkspaceOut]
    created_at: str
    updated_at: str

    @classmethod
    def from_orm_row(
        cls,
        org: Org,
        *,
        role: Role,
        workspaces: list[Workspace],
    ) -> OrgOut:
        return cls(
            id=org.id,
            name=org.name,
            slug=org.slug,
            plan=org.plan,  # type: ignore[arg-type]
            initials=org.initials,
            role=role,
            workspaces=[WorkspaceOut.from_orm_row(w) for w in workspaces],
            created_at=org.created_at.isoformat(),
            updated_at=org.updated_at.isoformat(),
        )


class MemberOut(BaseModel):
    user_email: str
    role: Role
    joined_at: str

    @classmethod
    def from_orm_row(cls, m: OrgMembership) -> MemberOut:
        return cls(user_email=m.user_email, role=m.role, joined_at=m.joined_at.isoformat())  # type: ignore[arg-type]


class CreateOrgRequest(BaseModel):
    name: str = Field(..., min_length=1, max_length=255)
    slug: str | None = Field(default=None, max_length=64)
    plan: Literal["free", "team", "enterprise"] = "enterprise"
    initials: str | None = Field(default=None, max_length=4)
    # Optional one-shot first workspace, so the post-onboarding flow
    # creates "Acme" + "Production" in a single POST.
    first_workspace_name: str | None = Field(default=None, max_length=255)


class UpdateOrgRequest(BaseModel):
    name: str | None = Field(default=None, min_length=1, max_length=255)
    plan: Literal["free", "team", "enterprise"] | None = None
    initials: str | None = Field(default=None, max_length=4)


class CreateWorkspaceRequest(BaseModel):
    name: str = Field(..., min_length=1, max_length=255)
    description: str | None = Field(default=None, max_length=1000)


class UpdateWorkspaceRequest(BaseModel):
    name: str | None = Field(default=None, min_length=1, max_length=255)
    description: str | None = Field(default=None, max_length=1000)


class AddMemberRequest(BaseModel):
    user_email: str = Field(..., min_length=3)
    role: Role = "member"


# ── Identity dependency ───────────────────────────────────────────


def current_user_email(
    x_user_email: str | None = Header(default=None, alias="X-User-Email"),
) -> str:
    """The caller's identity — header-bound for now, JWT-bound later.

    Raises 401 if the header is missing. Routes that explicitly allow
    anonymous access (none today on this router) would skip this
    dependency.
    """
    if not x_user_email or not x_user_email.strip():
        raise HTTPException(status_code=401, detail="Missing X-User-Email header")
    return x_user_email.strip().lower()


def _require_role(
    db: OrmSession, org_id: str, user_email: str, *, min_role: Role,
) -> Role:
    """Return the user's role in the org, raising 403 if they don't
    meet the minimum requirement. The role ordering is
    member < admin < owner; admin/owner satisfy any member-required
    route, owner satisfies any admin-required route."""
    membership = orgs_store.get_membership(
        db, org_id=org_id, user_email=user_email
    )
    if membership is None:
        raise HTTPException(status_code=404, detail="Org not found")
    role: Role = membership.role  # type: ignore[assignment]
    ranks = {"member": 0, "admin": 1, "owner": 2}
    if ranks[role] < ranks[min_role]:
        raise HTTPException(
            status_code=403,
            detail=f"Requires {min_role} role; you are a {role}",
        )
    return role


# ── Org routes ────────────────────────────────────────────────────


@router.get("", response_model=list[OrgOut])
def list_orgs(
    db: OrmSession = Depends(get_db),
    user: str = Depends(current_user_email),
) -> list[OrgOut]:
    """Every org the caller belongs to. Each result includes the
    workspaces nested inside it (one round-trip per org, but the org
    cardinality is small per user)."""
    orgs = orgs_store.list_orgs_for_user(db, user)
    out: list[OrgOut] = []
    for org in orgs:
        membership = orgs_store.get_membership(db, org_id=org.id, user_email=user)
        workspaces = orgs_store.list_workspaces(db, org.id)
        out.append(
            OrgOut.from_orm_row(
                org,
                role=(membership.role if membership else "member"),  # type: ignore[arg-type]
                workspaces=workspaces,
            )
        )
    return out


@router.post("", response_model=OrgOut, status_code=201)
def create_org(
    req: CreateOrgRequest,
    db: OrmSession = Depends(get_db),
    user: str = Depends(current_user_email),
) -> OrgOut:
    try:
        org = orgs_store.create_org(
            db,
            name=req.name,
            slug=req.slug,
            plan=req.plan,
            initials=req.initials,
            owner_email=user,
        )
        if req.first_workspace_name:
            orgs_store.create_workspace(
                db, org_id=org.id, name=req.first_workspace_name
            )
        db.commit()
    except OrgError as e:
        # 409 for slug collision; 422 for validation rejections.
        status = 409 if "already taken" in str(e) else 422
        raise HTTPException(status_code=status, detail=str(e)) from e
    db.refresh(org)
    workspaces = orgs_store.list_workspaces(db, org.id)
    return OrgOut.from_orm_row(org, role="owner", workspaces=workspaces)


@router.get("/{org_id}", response_model=OrgOut)
def get_org(
    org_id: str,
    db: OrmSession = Depends(get_db),
    user: str = Depends(current_user_email),
) -> OrgOut:
    role = _require_role(db, org_id, user, min_role="member")
    org = orgs_store.get_org(db, org_id)
    if org is None:
        raise HTTPException(status_code=404, detail="Org not found")
    workspaces = orgs_store.list_workspaces(db, org.id)
    return OrgOut.from_orm_row(org, role=role, workspaces=workspaces)


@router.patch("/{org_id}", response_model=OrgOut)
def update_org(
    org_id: str,
    req: UpdateOrgRequest,
    db: OrmSession = Depends(get_db),
    user: str = Depends(current_user_email),
) -> OrgOut:
    role = _require_role(db, org_id, user, min_role="admin")
    try:
        org = orgs_store.update_org(
            db, org_id,
            name=req.name, plan=req.plan, initials=req.initials,
        )
        if org is None:
            raise HTTPException(status_code=404, detail="Org not found")
        db.commit()
    except OrgError as e:
        raise HTTPException(status_code=422, detail=str(e)) from e
    db.refresh(org)
    workspaces = orgs_store.list_workspaces(db, org.id)
    return OrgOut.from_orm_row(org, role=role, workspaces=workspaces)


# ── Workspace routes ──────────────────────────────────────────────


@router.get("/{org_id}/workspaces", response_model=list[WorkspaceOut])
def list_workspaces(
    org_id: str,
    db: OrmSession = Depends(get_db),
    user: str = Depends(current_user_email),
) -> list[WorkspaceOut]:
    _require_role(db, org_id, user, min_role="member")
    workspaces = orgs_store.list_workspaces(db, org_id)
    return [WorkspaceOut.from_orm_row(w) for w in workspaces]


@router.post("/{org_id}/workspaces", response_model=WorkspaceOut, status_code=201)
def create_workspace(
    org_id: str,
    req: CreateWorkspaceRequest,
    db: OrmSession = Depends(get_db),
    user: str = Depends(current_user_email),
) -> WorkspaceOut:
    _require_role(db, org_id, user, min_role="admin")
    try:
        ws = orgs_store.create_workspace(
            db, org_id=org_id, name=req.name, description=req.description
        )
        db.commit()
    except OrgError as e:
        raise HTTPException(status_code=422, detail=str(e)) from e
    return WorkspaceOut.from_orm_row(ws)


@router.patch("/{org_id}/workspaces/{workspace_id}", response_model=WorkspaceOut)
def update_workspace(
    org_id: str,
    workspace_id: str,
    req: UpdateWorkspaceRequest,
    db: OrmSession = Depends(get_db),
    user: str = Depends(current_user_email),
) -> WorkspaceOut:
    _require_role(db, org_id, user, min_role="admin")
    try:
        ws = orgs_store.update_workspace(
            db, workspace_id, name=req.name, description=req.description
        )
        if ws is None or ws.org_id != org_id:
            raise HTTPException(status_code=404, detail="Workspace not found")
        db.commit()
    except OrgError as e:
        raise HTTPException(status_code=422, detail=str(e)) from e
    db.refresh(ws)
    return WorkspaceOut.from_orm_row(ws)


# ── Member routes ─────────────────────────────────────────────────


@router.get("/{org_id}/members", response_model=list[MemberOut])
def list_members(
    org_id: str,
    db: OrmSession = Depends(get_db),
    user: str = Depends(current_user_email),
) -> list[MemberOut]:
    _require_role(db, org_id, user, min_role="member")
    members = orgs_store.list_members(db, org_id)
    return [MemberOut.from_orm_row(m) for m in members]


@router.post("/{org_id}/members", response_model=MemberOut, status_code=201)
def add_member(
    org_id: str,
    req: AddMemberRequest,
    db: OrmSession = Depends(get_db),
    user: str = Depends(current_user_email),
) -> MemberOut:
    _require_role(db, org_id, user, min_role="admin")
    try:
        m = orgs_store.add_member(
            db, org_id=org_id, user_email=req.user_email, role=req.role
        )
        db.commit()
    except OrgError as e:
        raise HTTPException(status_code=422, detail=str(e)) from e
    return MemberOut.from_orm_row(m)


@router.delete("/{org_id}/members/{member_email}")
def remove_member(
    org_id: str,
    member_email: str,
    db: OrmSession = Depends(get_db),
    user: str = Depends(current_user_email),
) -> dict[str, str]:
    _require_role(db, org_id, user, min_role="admin")
    try:
        removed = orgs_store.remove_member(
            db, org_id=org_id, user_email=member_email
        )
        if not removed:
            raise HTTPException(status_code=404, detail="Member not found")
        db.commit()
    except OrgError as e:
        # 422 for last-owner refusal — semantically a validation failure
        # ("you cannot leave the org in this state") rather than 403.
        raise HTTPException(status_code=422, detail=str(e)) from e
    return {"org_id": org_id, "user_email": member_email, "removed": "true"}
