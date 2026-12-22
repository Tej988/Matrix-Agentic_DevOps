"""Runners — customer-owned Azure VMs that run terraform on the customer's
network. Counterpart to the in-process matrix-managed runner.

See ADR 007 (`_workspace/adr/007-runner-modes-matrix-vs-self-hosted.md`)
for the full design. This module ships the first Slice 12.D milestone:
real Azure VM provisioning via SP credentials, so the self-hosted picker
in the deploy modal actually creates a VM the customer can see in their
Azure portal.

The in-memory registry survives a uvicorn run but not a restart — durable
storage lands when the model table is migrated (Slice 12.A). For the
launch demo this is fine; the VM itself lives in Azure and persists.
"""

from .registry import RunnerInfo, get_runner, list_runners, register_runner, update_runner
from .schemas import ProvisionRequest, ProvisionStatus

__all__ = [
    "ProvisionRequest",
    "ProvisionStatus",
    "RunnerInfo",
    "get_runner",
    "list_runners",
    "register_runner",
    "update_runner",
]
