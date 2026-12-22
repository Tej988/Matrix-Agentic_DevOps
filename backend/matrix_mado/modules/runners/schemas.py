"""Pydantic shapes for the runners API."""
from __future__ import annotations

from typing import Literal

from pydantic import BaseModel, Field


class ProvisionRequest(BaseModel):
    """Input to `POST /api/runners/provision`. The cloud_connection_id
    is the only secret-bearing field — its Service Principal is what
    Matrix uses to create the VM in the customer's subscription."""

    cloud_connection_id: str = Field(..., description="Existing Azure SP connection id (cc_…).")
    project_id: str | None = Field(default=None, description="Project to attach the runner to.")
    label: str | None = Field(default=None, description="Friendly label (defaults to `auto-<region>-<size>`).")
    vm_size: str = Field(default="Standard_B2s", description="Azure VM SKU. B2s is the cheapest sane runner.")
    region: str = Field(default="eastus", description="Azure region for the VM + its resource group.")
    # Resource group for the VM + its shared VNet/NSG. When None, the
    # backend uses the CAF default `rg-matrix-runners-<region>`. UI
    # supplies this so operators can match their existing tagging /
    # billing strategy.
    resource_group: str | None = Field(
        default=None,
        description="Resource group for the VM. Created if missing. Default: rg-matrix-runners-<region>.",
    )


class ResourceGroupInfo(BaseModel):
    """Shape returned by `GET /api/runners/resource-groups`."""

    name: str
    location: str
    tags: dict[str, str] | None = None


class RgSuggestion(BaseModel):
    """Shape returned by `GET /api/runners/suggest-rg`."""

    name: str
    rationale: str


class ProvisionStatus(BaseModel):
    """Result of a provision call. The provision endpoint runs
    synchronously today (Slice 12.D follow-up moves it to async + a
    progress stream). When `status == "online"`, the VM is reachable
    and ready to receive jobs."""

    runner_id: str
    status: Literal["provisioning", "online", "failed"]
    label: str
    vm_size: str
    region: str
    public_ip: str | None = None
    resource_group: str | None = None
    vm_resource_id: str | None = None
    last_step: str
    error: str | None = None
