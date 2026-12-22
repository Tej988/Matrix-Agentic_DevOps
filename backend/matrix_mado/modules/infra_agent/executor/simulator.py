"""Simulator executor — the slice-1 stub, now an Executor implementation.

Walks the approval through applying → applied with a synthesised
TF-style log. Useful for:
  • Local dev without Foundry / Azure creds.
  • Live demos where you can't risk a real apply.
  • CI / test runs.

Behaviour is identical to the old in-line `simulate_apply` so users
who don't flip MADO_EXECUTOR_BACKEND see no change in the UX.
"""
from __future__ import annotations

import time
from datetime import UTC, datetime

from .base import (
    Executor,
    read_approval_args,
    set_status,
    update_execution_log,
    _utc_now,
)


# Tunable so tests can knock the delays down. Production-safe defaults.
APPLY_MS_BEFORE_APPLYING = 500
APPLY_MS_WORK = 3500
APPLY_PER_RESOURCE_MS = 80


class SimulatorExecutor(Executor):
    """The default executor — no cloud touched."""

    name = "simulator"

    def execute(self, approval_id: str) -> None:
        # Read context up front
        args = read_approval_args(approval_id)
        if args is None:
            return
        ui = args.get("ui", {})
        action = (args.get("action") or "").lower() or "apply"
        target = ui.get("target", "(target)")
        diff = ui.get("diff") or ""
        resource_count = sum(1 for line in diff.splitlines() if line.startswith("+ "))

        # ── 1. flip approved → applying ──
        started_at = datetime.now(UTC)
        started_mono = time.monotonic()
        update_execution_log(
            approval_id,
            new_lines=[f"$ executor=simulate · target={target} · action={action}"],
            started_at=started_at,
            status="applying",
        )

        time.sleep(APPLY_MS_BEFORE_APPLYING / 1000)

        # ── 2. simulated work ──
        work_ms = APPLY_MS_WORK + max(0, resource_count) * APPLY_PER_RESOURCE_MS
        time.sleep(work_ms / 1000)

        # ── 3. synthesize log + finalize ──
        lines = _synth_execution_lines(action, target, resource_count)
        duration_ms = int((time.monotonic() - started_mono) * 1000)
        update_execution_log(
            approval_id,
            new_lines=lines,
            completed_at=datetime.now(UTC),
            duration_ms=duration_ms,
            status="applied",
        )


def _synth_execution_lines(action: str, target: str, resource_count: int) -> list[str]:
    is_tf = "terraform" in action.lower() or "tf" in action.lower() or "apply" in action.lower()
    lines: list[str] = []
    if is_tf and resource_count > 0:
        lines.append("Initializing the backend...")
        lines.append("Initializing provider plugins...")
        lines.append("Terraform has been successfully initialized!")
        lines.append("")
        lines.append(f"Plan: {resource_count} to add, 0 to change, 0 to destroy.")
        lines.append("")
        lines.append("Applying changes...")
        for i in range(min(resource_count, 8)):
            lines.append(f"  · resource_{i + 1:02d} · Creation complete after 4s")
        if resource_count > 8:
            lines.append(f"  · ... +{resource_count - 8} more resources")
        lines.append("")
        lines.append(
            f"Apply complete! Resources: {resource_count} added, 0 changed, 0 destroyed."
        )
    elif "runbook" in action.lower():
        lines.append(f"Step 1 · drain target from load balancer ✓")
        lines.append(f"Step 2 · execute remediation on {target} ✓")
        lines.append(f"Step 3 · re-attach target + verify health probe ✓")
        lines.append(f"Runbook completed; ticket marked resolved.")
    elif "credential" in action.lower() or "service-principal" in action.lower():
        lines.append(f"Provisioning new credential for {target}...")
        lines.append(f"Updating trust + revoking old credential after grace window.")
        lines.append(f"Done.")
    else:
        lines.append(f"Executing {action} on {target}...")
        lines.append(f"Done.")
    return lines
