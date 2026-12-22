"""Runners HTTP surface — Slice 12.D milestone of ADR 007.

Endpoints:
  POST /api/runners/provision   — kick off a real Azure VM provision,
                                  returns the runner row immediately
                                  with status="provisioning". The VM
                                  itself spawns in a background thread;
                                  the caller polls /api/runners/{id}.
  GET  /api/runners/{id}        — current status + last_step string.
  GET  /api/runners             — list (optionally filtered by project).

The provision endpoint blocks long enough to validate the cloud
connection and kick the background task; the actual Azure SDK calls run
in `asyncio.to_thread` so the HTTP request returns within ~100ms.
"""
from __future__ import annotations

import asyncio

import structlog
from fastapi import APIRouter, HTTPException

from ..modules.cloud_connect import storage as cc_storage
from ..modules.cloud_connect.schemas import AzureSpAuth
from ..modules.runners import provision as runner_provision
from ..modules.runners import registry as runner_registry
from ..modules.runners.schemas import (
    ProvisionRequest,
    ProvisionStatus,
    ResourceGroupInfo,
    RgSuggestion,
)

log = structlog.get_logger(__name__)
router = APIRouter(prefix="/api/runners", tags=["runners"])


def _to_status(info: runner_registry.RunnerInfo) -> ProvisionStatus:
    return ProvisionStatus(
        runner_id=info.runner_id,
        status=info.status,  # type: ignore[arg-type]
        label=info.label,
        vm_size=info.vm_size,
        region=info.region,
        public_ip=info.public_ip,
        resource_group=info.resource_group,
        vm_resource_id=info.vm_resource_id,
        last_step=info.last_step,
        error=info.error,
    )


@router.get("/resource-groups", response_model=list[ResourceGroupInfo])
def list_resource_groups(cloud_connection_id: str, region: str | None = None) -> list[ResourceGroupInfo]:
    """List resource groups in the customer's subscription via the
    supplied cloud connection. Optional ?region=eastus filter so the
    UI's "Use existing" dropdown only shows RGs that match where the
    VM will land."""
    conn = cc_storage.get_connection("default-tenant", cloud_connection_id)
    if conn is None or not isinstance(conn.auth, AzureSpAuth):
        raise HTTPException(status_code=404, detail="Azure SP cloud connection not found.")
    try:
        from azure.identity import ClientSecretCredential
        try:
            from azure.mgmt.resource.resources import ResourceManagementClient
        except ImportError:  # pragma: no cover — pre-v26 SDK
            from azure.mgmt.resource import ResourceManagementClient  # type: ignore[no-redef]
    except ImportError as e:  # pragma: no cover — dep gate
        raise HTTPException(status_code=500, detail="azure-mgmt-resource not installed.") from e
    cred = ClientSecretCredential(
        tenant_id=conn.auth.tenant_id,
        client_id=conn.auth.client_id,
        client_secret=conn.auth.client_secret,
    )
    rmc = ResourceManagementClient(cred, conn.auth.subscription_id)
    rgs: list[ResourceGroupInfo] = []
    try:
        for rg in rmc.resource_groups.list():
            if region and (rg.location or "").lower() != region.lower():
                continue
            rgs.append(ResourceGroupInfo(
                name=rg.name,
                location=rg.location or "",
                tags=dict(rg.tags or {}),
            ))
    except Exception as e:
        log.warning("runners.rg.list_failed", error=str(e)[:200])
        raise HTTPException(status_code=502, detail=f"Azure RG list failed: {e}") from e
    return rgs


@router.get("/suggest-rg", response_model=RgSuggestion)
def suggest_rg(region: str = "eastus") -> RgSuggestion:
    """CAF-style suggestion for the runner RG. Deterministic — same
    inputs → same name, so it's safe to call repeatedly and feed
    straight into the provision request."""
    name = f"rg-matrix-runners-{region}"
    return RgSuggestion(
        name=name,
        rationale=(
            "CAF naming: `rg-` prefix · `matrix-runners` workload · region suffix. "
            "Shared across all runners in this region (one VNet + NSG, per-runner VMs) "
            "so quota stays low. Lifecycle separate from state — safe to delete."
        ),
    )


@router.post("/provision", response_model=ProvisionStatus, status_code=202)
async def provision(req: ProvisionRequest) -> ProvisionStatus:
    """Validate the cloud connection up-front, register the runner row,
    fire the background provisioning task, return the row so the UI can
    start polling."""
    conn = cc_storage.get_connection("default-tenant", req.cloud_connection_id)
    if conn is None:
        raise HTTPException(status_code=404, detail=f"Cloud connection {req.cloud_connection_id} not found.")
    if not isinstance(conn.auth, AzureSpAuth):
        raise HTTPException(status_code=400, detail="Self-hosted provisioning requires an Azure SP connection.")

    label = req.label or f"auto-{req.region}-{req.vm_size.lower().replace('_', '')}"
    info = runner_registry.register_runner(
        project_id=req.project_id,
        cloud_connection_id=req.cloud_connection_id,
        label=label,
        vm_size=req.vm_size,
        region=req.region,
        resource_group=req.resource_group,
    )
    # Run the SDK calls in a worker thread so the event loop stays free.
    # We don't await the task — the UI polls GET /api/runners/{id}.
    asyncio.create_task(asyncio.to_thread(runner_provision.provision_runner, info.runner_id))
    log.info(
        "runners.provision.queued",
        runner_id=info.runner_id,
        cloud_connection_id=req.cloud_connection_id,
        vm_size=req.vm_size,
        region=req.region,
    )
    return _to_status(info)


@router.get("/{runner_id}", response_model=ProvisionStatus)
def get(runner_id: str) -> ProvisionStatus:
    info = runner_registry.get_runner(runner_id)
    if info is None:
        raise HTTPException(status_code=404, detail=f"Runner {runner_id} not found.")
    return _to_status(info)


@router.get("", response_model=list[ProvisionStatus])
def list_(project_id: str | None = None) -> list[ProvisionStatus]:
    rows = runner_registry.list_runners(project_id=project_id)
    return [_to_status(r) for r in rows]
