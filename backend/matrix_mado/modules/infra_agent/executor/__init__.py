"""Post-approval executors.

When the human clicks Approve in the Inbox, this package decides
*what actually happens*. The choice is env-driven (settings.executor_backend):

  • `simulate` (default, safe) — replays a synthesised TF-style log to
    show the loop without touching cloud. Same code path that shipped
    in slice 1's `simulate_apply`.
  • `terraform-azure` — runs real `terraform init/plan/apply` against
    an ephemeral resource group in `MADO_AZURE_SANDBOX_SUB`, streams
    real stdout into the audit log, then auto-destroys the RG.

The factory function `get_executor()` returns whichever the operator
configured. Routers call `get_executor().execute(approval_id)` after
they've persisted the `approved` state; the executor takes over from
there and owns its own DB sessions.

Future executors slot in alongside `simulator.py` + `terraform.py`
(e.g. `floci.py` for Tier-1 Floci sandbox, `localstack.py` for AWS
local runs).
"""
from .base import Executor, ExecutorResult
from .factory import get_executor

__all__ = ["Executor", "ExecutorResult", "get_executor"]
