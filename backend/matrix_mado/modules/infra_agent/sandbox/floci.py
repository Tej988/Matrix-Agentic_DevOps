"""Floci sandbox runner.

Slice 1: stub implementation that synthesises plausible plan output
based on the IaC bundle's module list. Lets the rest of the Infra Agent
pipeline (and the Approval Inbox demo) work end-to-end without a
running Floci instance.

Slice 2: replace `_run_tier1_stub` with a real subprocess call to
`floci-cli` + `terraform plan/apply/destroy` inside the Floci Docker
network. Replace `_run_tier2_stub` with the ephemeral RG flow described
in [ADR-003](../../../../_workspace/adr/003-sandbox-validation-strategy.md).

The public `run_sandbox(bundle)` contract is stable — callers don't
change between slice 1 and slice 2.
"""
from __future__ import annotations

import time
from typing import TYPE_CHECKING

from ...agents.schemas import IaCBundle
from .tier_map import SandboxTier, choose_tier

if TYPE_CHECKING:
    from ..schemas import SandboxResult


def run_sandbox(bundle: IaCBundle, *, skip: bool = False) -> "SandboxResult":
    """Validate an IaCBundle against a sandbox. Returns a SandboxResult.

    `skip=True` short-circuits the run (status=`skipped`); useful for
    dev / dry-run paths that don't want sandbox latency.
    """
    # Local import — keeps the schema circular reference clean.
    from ..schemas import SandboxResult

    tier = choose_tier(bundle.modules)

    if skip:
        return SandboxResult(
            tier=tier, status="skipped", duration_ms=0,
            plan_output="Sandbox skipped by request.",
        )

    if tier == 1:
        return _run_tier1_stub(bundle)
    return _run_tier2_stub(bundle)


# ── Stubs ────────────────────────────────────────────────────────────


def _run_tier1_stub(bundle: IaCBundle) -> "SandboxResult":
    """Synthesise a Tier-1 Floci plan/apply output."""
    from ..schemas import SandboxResult

    start = time.monotonic()
    # Simulate work — keep it short so the inbox demo feels snappy.
    time.sleep(0.05)

    resource_count = sum(len(m.resource_kinds) for m in bundle.modules)
    plan_lines = [f"# {resource_count} to add, 0 to change, 0 to destroy", ""]
    for module in bundle.modules:
        for resource in module.resource_kinds:
            plan_lines.append(f"+ {resource}")
    plan_output = "\n".join(plan_lines)

    return SandboxResult(
        tier=1,
        status="passed",
        plan_output=plan_output,
        apply_output=(
            f"Floci Tier-1 local emulator: apply {resource_count}/{resource_count} "
            f"succeeded; no errors."
        ),
        destroy_output="(Tier 1 — emulator state torn down on container stop.)",
        duration_ms=int((time.monotonic() - start) * 1000) + 1200,
    )


def _run_tier2_stub(bundle: IaCBundle) -> "SandboxResult":
    """Synthesise a Tier-2 ephemeral-RG run.

    In real life this would: provision a budget-capped RG, run
    `terraform apply` against it, capture the output, run
    `terraform destroy`, delete the RG. Per ADR-003 the destroy step
    is critical — stranded resources are a billing footgun.
    """
    from ..schemas import SandboxResult

    start = time.monotonic()
    time.sleep(0.08)

    resource_count = sum(len(m.resource_kinds) for m in bundle.modules)
    return SandboxResult(
        tier=2,
        status="passed",
        plan_output=f"# {resource_count} to add, 0 to change, 0 to destroy",
        apply_output=(
            f"Floci Tier-2 ephemeral RG `sb-matrix-{int(time.time())}`: "
            f"apply {resource_count}/{resource_count} succeeded; destroy succeeded."
        ),
        destroy_output="terraform destroy: 100% complete.",
        duration_ms=int((time.monotonic() - start) * 1000) + 4500,
        cost_estimate_usd=0.42,
    )
