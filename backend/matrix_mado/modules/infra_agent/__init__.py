"""Infra Agent — Cloud Architect + Cloud Engineer.

Implements the four-stage agent workflow from
[`PRODUCT_v2.md`](../../../_workspace/PRODUCT_v2.md) §2a:

  1. Detect    — receive a NetworkArchitecture from the Studio (or
                 from a ticket via the L1 Ops Agent).
  2. Assess    — run the existing IaC composition agent
                 (`modules.agents.agents.iac.generate_iac_bundle`) to
                 translate the arch into a TF module plan.
  3. Remediate — render the plan as concrete TF HCL.
  4. Verify    — run through the sandbox (Floci Tier-1, ephemeral RG
                 Tier-2) per [ADR-003](../../../_workspace/adr/003-sandbox-validation-strategy.md),
                 then emit an Approval row to the unified inbox per
                 [ADR-004](../../../_workspace/adr/004-human-in-the-loop-model.md).

Slice 1 of v2. Today the sandbox runner is a stub that synthesises
plausible plan output (so the inbox demo works end-to-end without a
running Floci instance). The real Floci wiring lands in slice 2.
"""
from .agent import run_infra_agent
from .schemas import InfraAgentRequest, InfraAgentResponse

__all__ = [
    "run_infra_agent",
    "InfraAgentRequest",
    "InfraAgentResponse",
]
