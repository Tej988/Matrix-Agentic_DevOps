"""Pick an Executor at runtime based on the approval's action_type
and env config.

Routers don't know about the concrete executor classes — they call
``get_executor_for(approval_id)`` (or the legacy ``get_executor()``
that returns the env-default). Swapping the cloud-apply backend is
still a single env-var flip; routing a different approval kind to a
different executor (Git push vs Azure apply) keys off the row's
``action`` column so the two flows can coexist on the same inbox.
"""
from __future__ import annotations

from typing import Any

from ....settings import settings
from .base import Executor
from .gitops import GitOpsExecutor
from .simulator import SimulatorExecutor
from .terraform import TerraformExecutor


def get_executor() -> Executor:
    """Return the env-default cloud-apply executor.

    Used by the approvals router's simulate_apply path when the
    action_type doesn't otherwise opt into a specific executor.
    """
    backend = settings.executor_backend
    if backend == "terraform-azure":
        return TerraformExecutor()
    return SimulatorExecutor()


def get_executor_for(action_type: str, raw_args: dict[str, Any] | None = None) -> Executor:
    """Pick the right executor for an approval's action_type + raw_args.

    Routing precedence:

      • ``push to git`` / ``pr deploy`` action → GitOpsExecutor.
      • Row carries ``sp_credentials`` → **TerraformExecutor** even when
        the env-default would be the simulator. The whole point of
        snapshotting per-connection SP creds onto an approval is "this
        operator wants a real cloud-tenant deploy" — silently running
        the simulator behind that intention is the bug that made
        approvals report "Done in 4s" while Azure stayed empty.
      • Otherwise → env-default (``MADO_EXECUTOR_BACKEND``). Defaults
        to simulate so a fresh checkout never touches cloud by accident.
    """
    action = (action_type or "").strip().lower()
    if action in {"push to git", "pr deploy", "gitops push"}:
        return GitOpsExecutor()
    sp_creds = (raw_args or {}).get("sp_credentials") if isinstance(raw_args, dict) else None
    if isinstance(sp_creds, dict) and sp_creds.get("subscription_id"):
        return TerraformExecutor()
    return get_executor()
