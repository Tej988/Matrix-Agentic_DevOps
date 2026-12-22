"""Executor base + shared helpers.

The Executor interface is intentionally minimal: one method, `execute`,
that takes an `approval_id` and is expected to walk the row from
`approved` → `applying` → `applied` (or `failed`) while streaming an
audit log into `args_json["ui"]["execution"]`.

Each concrete executor owns its own DB session(s). The router that
kicks `execute` should already have committed the `approved` state —
the executor reads the row, runs its work, and writes results back.

The status + execution-log shape are stable: simulator and terraform
executors both write the same structure so the UI doesn't care which
one ran.
"""
from __future__ import annotations

import threading
from abc import ABC, abstractmethod
from dataclasses import dataclass, field
from datetime import UTC, datetime
from typing import Any


@dataclass
class ExecutorResult:
    """Summary of what the executor did.

    Populated incrementally during execute(); the executor flushes
    intermediate state to the DB so the UI sees lines stream in over
    time.
    """

    started_at: datetime
    completed_at: datetime | None = None
    success: bool = False
    lines: list[str] = field(default_factory=list)
    duration_ms: int = 0


class Executor(ABC):
    """Walks one approval row through `applying` → `applied` / `failed`."""

    name: str = "executor"

    @abstractmethod
    def execute(self, approval_id: str) -> None:
        """Drive the approval to a terminal state.

        Implementations:
          1. Mark status = "applying" + persist.
          2. Do the work (subprocess / sleep / whatever) and append
             lines to args_json["ui"]["execution"]["lines"] as they
             arrive — flush every batch so the UI's 2s poll sees
             progress.
          3. Mark status = "applied" (success) or "failed" (exit !=0)
             with the final completed_at timestamp.

        Errors in the executor itself should be caught and recorded
        as a "failed" terminal state — never propagate out, since
        this runs as a FastAPI BackgroundTask and uncaught exceptions
        get lost in the server log.
        """
        raise NotImplementedError


# ── Helpers — used by both Simulator + Terraform executor ────────────


_FLUSH_LOCK = threading.Lock()


def _utc_now() -> datetime:
    return datetime.now(UTC)


def update_execution_log(
    approval_id: str,
    *,
    new_lines: list[str] | None = None,
    started_at: datetime | None = None,
    completed_at: datetime | None = None,
    duration_ms: int | None = None,
    status: str | None = None,
) -> None:
    """Append lines + optionally finalize the execution log on the row.

    Wraps the args_json["ui"]["execution"] dict-shape so call-sites
    don't have to know the wire format. Acquires a process-level lock
    so two threads writing to the same approval at once don't trample.
    """
    from sqlalchemy.orm import Session as OrmSession  # noqa: F401 — type hint reference
    from ....db import SessionLocal
    from ....db.models import Approval as ApprovalRow

    with _FLUSH_LOCK:
        with SessionLocal() as db:
            row = db.get(ApprovalRow, approval_id)
            if row is None:
                return
            args_json: dict[str, Any] = dict(row.args_json or {})
            ui = dict(args_json.get("ui", {}))
            execution = dict(ui.get("execution", {}))
            if started_at is not None and "started_at" not in execution:
                execution["started_at"] = started_at.isoformat()
            lines_existing = list(execution.get("lines", []))
            if new_lines:
                lines_existing.extend(new_lines)
                execution["lines"] = lines_existing
            if completed_at is not None:
                execution["completed_at"] = completed_at.isoformat()
            if duration_ms is not None:
                execution["duration_ms"] = duration_ms
            ui["execution"] = execution
            args_json["ui"] = ui
            row.args_json = args_json
            if status is not None:
                row.status = status
            db.commit()


def set_status(approval_id: str, status: str) -> None:
    """Fast-path single-field status update used by transitions
    (approved → applying, applying → applied/failed)."""
    from ....db import SessionLocal
    from ....db.models import Approval as ApprovalRow

    with SessionLocal() as db:
        row = db.get(ApprovalRow, approval_id)
        if row is None:
            return
        row.status = status
        db.commit()


def record_failure(
    approval_id: str,
    *,
    kind: str,
    reason: str,
    fix_action: str,
    retryable: bool = True,
) -> None:
    """Stamp a structured ErrorInfo onto the approval before flipping
    status=failed.

    The UI uses this to render the fix-action chip + the Retry button
    on the row. Without it, the operator would have to scroll the
    raw apply log to figure out *what* broke and *what to try next*.

    Kinds:
      • ``terraform`` — tf init/plan/apply non-zero exit
      • ``security`` — policy gate flipped to deny mid-apply
      • ``git`` — gitops push / PR open failed
      • ``preflight`` — missing CLI, bad creds, unreadable connection
      • ``runtime`` — uncaught exception in the executor
    """
    from ....db import SessionLocal
    from ....db.models import Approval as ApprovalRow

    with _FLUSH_LOCK:
        with SessionLocal() as db:
            row = db.get(ApprovalRow, approval_id)
            if row is None:
                return
            args_json: dict[str, Any] = dict(row.args_json or {})
            ui = dict(args_json.get("ui", {}))
            ui["error"] = {
                "kind": kind,
                "reason": reason,
                "fix_action": fix_action,
                "retryable": retryable,
            }
            args_json["ui"] = ui
            row.args_json = args_json
            db.commit()


def read_approval_args(approval_id: str) -> dict[str, Any] | None:
    """Return the row's args_json as a plain dict, or None if the row
    doesn't exist. Used by executors that need to read raw_args /
    ui.target / ui.diff to do their work."""
    from ....db import SessionLocal
    from ....db.models import Approval as ApprovalRow

    with SessionLocal() as db:
        row = db.get(ApprovalRow, approval_id)
        if row is None:
            return None
        return dict(row.args_json or {})
