"""Live test for the proposal generation agent.

Marked @pytest.mark.live — actually hits Foundry. Costs a few cents per run
(longer outputs than intent).

Run with:
    cd backend
    uv run pytest -v -s -m live tests/test_proposal.py
"""
from __future__ import annotations

import pytest

from matrix_mado.modules.agents.agents.proposal import generate_proposal
from matrix_mado.modules.agents.schemas import Proposal, StructuredSpec
from matrix_mado.settings import settings

pytestmark = pytest.mark.live


SAMPLE_SPEC = StructuredSpec(
    client_name="ACME Logistics",
    industry="Logistics & Transportation",
    primary_regions=["UK South"],
    secondary_regions=["Central India"],
    compliance_regimes=["GDPR"],
    workload_kinds=["data-platform", "lakehouse"],
    scale_tier="large",
    target_go_live="2026-11-03",
    budget_band="1M-5M",
    environments=["dev", "staging", "prod"],
    must_haves=[
        "Daily ADF ingestion from SAP BW (50TB)",
        "Integration with SAP S/4HANA on-premise via private network",
    ],
    assumptions=["Customer has Azure AD tenant"],
)


@pytest.fixture(autouse=True, scope="session")
def _check_creds() -> None:
    have_azure = bool(settings.azure_openai_endpoint and settings.azure_openai_api_key)
    have_anthropic = bool(settings.anthropic_api_key)
    if not (have_azure or have_anthropic):
        pytest.skip("No LLM credentials in backend/.env")


def test_generates_full_proposal() -> None:
    proposal, usage = generate_proposal(SAMPLE_SPEC)

    # ─── Title carries the customer ──────────────────────────────
    assert "ACME" in proposal.title, f"client name missing from title: {proposal.title}"
    print(f"\ntitle: {proposal.title}")

    # ─── Sections are non-empty ──────────────────────────────────
    assert proposal.executive_summary
    assert len(proposal.scope_of_work) >= 3, f"too few scope items: {proposal.scope_of_work}"
    assert len(proposal.deliverables) >= 3
    assert len(proposal.timeline) >= 3
    assert proposal.pricing_approach
    assert proposal.compliance_security
    assert len(proposal.risks) >= 1
    assert proposal.governance

    print(f"scope items   : {len(proposal.scope_of_work)}")
    print(f"deliverables  : {len(proposal.deliverables)}")
    print(f"phases        : {len(proposal.timeline)}")
    print(f"risks         : {len(proposal.risks)}")

    # ─── Compliance section honours the spec ────────────────────
    assert "GDPR" in proposal.compliance_security.upper(), \
        "GDPR should be named in compliance_security when spec lists it"

    # ─── Must-haves appear in scope or deliverables ─────────────
    blob = (
        " ".join(proposal.scope_of_work)
        + " ".join(proposal.deliverables)
    ).lower()
    assert "sap" in blob, "SAP integration must-have should land in scope/deliverables"

    # ─── Cost sanity ─────────────────────────────────────────────
    print(f"\ntokens : in={usage.input_tokens}  out={usage.output_tokens}")
    print(f"cost   : ${usage.cost_usd:.4f}")
    assert usage.cost_usd < 1.00, "proposal should cost < $1 on gpt-4o"


def test_returns_valid_pydantic() -> None:
    proposal, _ = generate_proposal(SAMPLE_SPEC)
    assert isinstance(proposal, Proposal)
    d = proposal.model_dump()
    proposal2 = Proposal.model_validate(d)
    assert proposal2 == proposal
