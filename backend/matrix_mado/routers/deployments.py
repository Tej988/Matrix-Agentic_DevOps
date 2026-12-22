"""Deployments — the user-facing noun for "a cloud-deploy attempt".

A Deployment is the lifecycle view over a single Infra-Agent approval:

    PENDING_APPROVAL → APPROVED → RUNNING → SUCCESS / FAILED
                              ↘ DENIED / TIMEOUT

Today it's a 1:1 read-only projection of the approvals table, scoped
to Infra Agent rows. The UI Deployments page consumes this so it
doesn't have to mentally translate the fine-grained approval state
machine into platform-engineering vocabulary every time.

If/when one approval ever fans into multiple deploys (e.g. multi-
region), the routes here stay the same — only the storage layer
behind ``list_deployments`` changes.
"""
from __future__ import annotations

from fastapi import APIRouter, Depends, HTTPException, Query
from sqlalchemy.orm import Session as OrmSession

from ..db import get_db
from ..modules.approvals import DeploymentOut, get_approval, list_deployments, to_deployment

router = APIRouter(prefix="/api/deployments", tags=["deployments"])


@router.get("", response_model=list[DeploymentOut])
def get_deployments(
    status: str | None = Query(default=None),
    project_id: str | None = Query(default=None),
    db: OrmSession = Depends(get_db),
) -> list[DeploymentOut]:
    """List deployments visible to the current session.

    ``status`` filters by lifecycle vocabulary (PENDING_APPROVAL /
    APPROVED / RUNNING / SUCCESS / FAILED / DENIED / TIMEOUT).
    ``project_id`` narrows to a specific project — used when the
    Projects page wants its own deploy timeline.
    """
    return list_deployments(db, status=status, project_id=project_id)


@router.get("/{deployment_id}", response_model=DeploymentOut)
def get_deployment(
    deployment_id: str,
    db: OrmSession = Depends(get_db),
) -> DeploymentOut:
    row = get_approval(db, deployment_id)
    if row is None:
        raise HTTPException(status_code=404, detail="Deployment not found")
    return to_deployment(row)
