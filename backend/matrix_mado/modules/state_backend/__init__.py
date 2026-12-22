"""State-backend module — customer-owned Terraform state on Azure Storage.

MATRIX is stateless compute; the customer's subscription owns the
storage account that holds tfstate (locked via blob lease, versioning
+ soft-delete on). This module is the SDK-side surface for:

  • discovering RGs / SAs / containers in the customer's subscription
  • bootstrapping a fresh state backend (RG + SA + container, idempotent)
  • probing an existing SA + container for "is this usable for state?"
  • generating CAF-compliant default names

The router layer wires these into the API; nothing here imports FastAPI.
"""
from __future__ import annotations

from .bootstrap import bootstrap_state_backend
from .list_storage import list_containers, list_resource_groups, list_storage_accounts
from .naming import default_state_backend_for, suggest_storage_account_name
from .probe import probe_state_backend
from .schemas import ProbeResult, RgInfo, SaInfo, StateBackendConfig

__all__ = [
    "StateBackendConfig",
    "ProbeResult",
    "RgInfo",
    "SaInfo",
    "default_state_backend_for",
    "suggest_storage_account_name",
    "bootstrap_state_backend",
    "probe_state_backend",
    "list_resource_groups",
    "list_storage_accounts",
    "list_containers",
]
