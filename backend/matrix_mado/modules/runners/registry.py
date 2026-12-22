"""In-memory runner registry — survives a uvicorn run, not a restart.

Slice 12.A will migrate this to a `runners` table; the API surface here
is the same shape so the swap is a search-replace. For the launch demo
the VM lives in Azure (the customer's portal shows it forever), so the
in-memory registry just tracks "which runner_id maps to which VM
resource id" for the duration of a single backend process."""
from __future__ import annotations

import secrets
import threading
from dataclasses import dataclass, field
from datetime import UTC, datetime


@dataclass
class RunnerInfo:
    runner_id: str
    label: str
    project_id: str | None
    cloud_connection_id: str
    vm_size: str
    region: str
    status: str  # "provisioning" | "online" | "failed"
    last_step: str = ""
    # User-chosen resource group for the VM. None means "let the
    # provision step pick the CAF default rg-matrix-runners-<region>".
    # When set on register, the choice is preserved verbatim; the
    # provision flow ensures the RG exists or creates it.
    resource_group: str | None = None
    public_ip: str | None = None
    vm_resource_id: str | None = None
    error: str | None = None
    ssh_private_key_pem: str | None = None  # encrypted-at-rest in a future milestone
    created_at: datetime = field(default_factory=lambda: datetime.now(UTC))
    updated_at: datetime = field(default_factory=lambda: datetime.now(UTC))


_runners: dict[str, RunnerInfo] = {}
_lock = threading.Lock()


def _new_id() -> str:
    # NO underscore — Azure rejects underscores in Linux computer_name,
    # and runner_id propagates straight into the VM hostname (`vm-<id>`).
    # Format: `rnr` + 8 lowercase hex chars = 11 chars total. Short
    # enough that `vm-<id>` stays well under the 15-char Windows /
    # 64-char Linux hostname limits even if we ever target Windows.
    return "rnr" + secrets.token_hex(4)


def register_runner(
    *,
    project_id: str | None,
    cloud_connection_id: str,
    label: str,
    vm_size: str,
    region: str,
    resource_group: str | None = None,
) -> RunnerInfo:
    with _lock:
        runner_id = _new_id()
        info = RunnerInfo(
            runner_id=runner_id,
            label=label,
            project_id=project_id,
            cloud_connection_id=cloud_connection_id,
            vm_size=vm_size,
            region=region,
            status="provisioning",
            last_step="Queued",
            resource_group=resource_group,
        )
        _runners[runner_id] = info
        return info


def update_runner(runner_id: str, **patch) -> RunnerInfo | None:
    with _lock:
        info = _runners.get(runner_id)
        if info is None:
            return None
        for k, v in patch.items():
            if hasattr(info, k):
                setattr(info, k, v)
        info.updated_at = datetime.now(UTC)
        return info


def get_runner(runner_id: str) -> RunnerInfo | None:
    with _lock:
        return _runners.get(runner_id)


def list_runners(project_id: str | None = None) -> list[RunnerInfo]:
    with _lock:
        if project_id is None:
            return list(_runners.values())
        return [r for r in _runners.values() if r.project_id == project_id]
