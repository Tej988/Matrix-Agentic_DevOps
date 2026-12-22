"""Live test for the policy + guardrails agent.

Marked @pytest.mark.live — actually hits Foundry. Costs a few cents per run.

Run with:
    cd backend
    uv run pytest -v -s -m live tests/test_policy.py
"""
from __future__ import annotations

import pytest

from matrix_mado.modules.agents.agents.policy import generate_policy_bundle
from matrix_mado.modules.agents.schemas import PolicyBundle, StructuredSpec
from matrix_mado.settings import settings

pytestmark = pytest.mark.live


REGULATED_SPEC = StructuredSpec(
    client_name="ACME Logistics",
    industry="Logistics & Transportation",
    primary_regions=["UK South"],
    secondary_regions=["Central India"],
    compliance_regimes=["GDPR"],
    workload_kinds=["data-platform", "lakehouse"],
    scale_tier="large",
    environments=["dev", "staging", "prod"],
    must_haves=["Private connectivity to on-prem SAP"],
)


@pytest.fixture(autouse=True, scope="session")
def _check_creds() -> None:
    have_azure = bool(settings.azure_openai_endpoint and settings.azure_openai_api_key)
    have_anthropic = bool(settings.anthropic_api_key)
    if not (have_azure or have_anthropic):
        pytest.skip("No LLM credentials in backend/.env")


def test_generates_policies_for_gdpr_lakehouse() -> None:
    bundle, usage = generate_policy_bundle(REGULATED_SPEC)

    print(f"\nsummary    : {bundle.summary[:120]}")
    print(f"item count : {len(bundle.items)}")
    print(f"cost       : ${usage.cost_usd:.4f}")
    for p in bundle.items[:5]:
        print(f"  - {p.name} [{p.effect}] · {p.kind} · {p.scope}")

    # ─── Has a reasonable number of items ────────────────────────
    assert len(bundle.items) >= 6, f"too few policies: {len(bundle.items)}"
    assert len(bundle.items) <= 20, f"too many policies (noise): {len(bundle.items)}"

    # ─── Every regime in the spec is named in at least one rationale ─
    rationale_blob = " ".join(p.rationale for p in bundle.items).upper()
    assert "GDPR" in rationale_blob, "GDPR must be named in at least one item's rationale"

    # ─── At least one Deny effect (hard guardrails) ──────────────
    effects = {p.effect for p in bundle.items}
    assert "Deny" in effects, f"expected at least one Deny policy, got: {effects}"

    # ─── Enforcement strategy paragraph present ──────────────────
    assert bundle.enforcement_strategy, "enforcement_strategy must not be empty"
    assert len(bundle.enforcement_strategy) > 80, "enforcement_strategy looks too short"

    # ─── Cost sanity ─────────────────────────────────────────────
    assert usage.cost_usd < 1.50, "policy generation should cost < $1.50"


def test_returns_valid_pydantic() -> None:
    bundle, _ = generate_policy_bundle(REGULATED_SPEC)
    assert isinstance(bundle, PolicyBundle)
    d = bundle.model_dump()
    bundle2 = PolicyBundle.model_validate(d)
    assert bundle2 == bundle
