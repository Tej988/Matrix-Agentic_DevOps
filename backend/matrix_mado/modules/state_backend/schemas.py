"""Pydantic shapes for the customer-owned state-backend module.

These four shapes are the entire wire contract between the router
layer, the SDK callers (bootstrap / probe / list), and the frontend.
Kept minimal — the four fields of `StateBackendConfig` are exactly
what gets pasted into `backend "azurerm" { ... }`, nothing more.
"""
from __future__ import annotations

from pydantic import BaseModel, Field


class StateBackendConfig(BaseModel):
    """The four fields that go into `backend "azurerm" { ... }`.

    `storage_account_name` is globally unique across Azure (DNS-style),
    so callers must be ready for collisions and bump the suffix via
    `suggest_storage_account_name(..., seq=N)`.
    """

    subscription_id: str = Field(..., description="Customer subscription owning the SA.")
    resource_group_name: str = Field(..., description="RG containing the storage account.")
    storage_account_name: str = Field(
        ..., description="3-24 lowercase alphanumeric, globally unique.",
    )
    container_name: str = Field(default="tfstate", description="Blob container for state files.")
    key: str = Field(..., description="Blob key, e.g. 'my-project/prod.terraform.tfstate'.")


class ProbeResult(BaseModel):
    """Outcome of probing an existing SA + container for state-backend
    suitability. Never raises — failures land in `detail`."""

    ok: bool
    reachable: bool = Field(..., description="Could we read the container?")
    versioning_enabled: bool = Field(..., description="Blob versioning on the SA?")
    soft_delete_enabled: bool = Field(..., description="Blob soft-delete on the SA?")
    soft_delete_days: int = Field(default=0, description="0 if disabled.")
    detail: str = Field(default="", description="Human-readable status / error string.")


class RgInfo(BaseModel):
    """One resource group as returned by `list_resource_groups`."""

    name: str
    location: str


class SaInfo(BaseModel):
    """One storage account as returned by `list_storage_accounts`. The
    `has_versioning` / `has_soft_delete` flags let the UI pre-filter to
    SAs that are already state-backend-ready."""

    name: str
    resource_group_name: str
    location: str
    has_versioning: bool = Field(default=False, description="Blob versioning_enabled.")
    has_soft_delete: bool = Field(default=False, description="Blob soft-delete retention enabled.")
