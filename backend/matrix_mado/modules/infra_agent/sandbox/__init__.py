"""Sandbox validation for the Infra Agent.

Two-tier model per [ADR-003](../../../../_workspace/adr/003-sandbox-validation-strategy.md):

  • Tier 1 — Floci local Docker emulation (default).
  • Tier 2 — Ephemeral budget-capped real-cloud RG (fallback for
    resources Floci doesn't cover).

The agent calls `validate_iac_bundle(bundle)` and gets a uniform
`SandboxResult` back regardless of which tier ran. Routing happens
inside `floci.run_sandbox()` via `tier_map.choose_tier()`.

Slice-1 ships the contract + Tier-1 stub (synthesises plausible output
so the Approval Inbox demo works end-to-end without a running Floci).
Real Floci wiring + Tier-2 ephemeral-RG cleanup function is slice 2.
"""
from .floci import run_sandbox
from .tier_map import SandboxTier, choose_tier

__all__ = ["run_sandbox", "SandboxTier", "choose_tier"]
