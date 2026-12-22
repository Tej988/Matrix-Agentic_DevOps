"""Live test for the branching strategy agent.

Marked @pytest.mark.live — actually hits Foundry. Cheap (~$0.005 per run
on gpt-4o-mini).

Run with:
    cd backend
    uv run pytest -v -s -m live tests/test_branching.py
"""
from __future__ import annotations

import pytest

from matrix_mado.modules.agents.agents.branching import generate_branching_strategy
from matrix_mado.modules.agents.schemas import BranchingStrategy, StructuredSpec
from matrix_mado.settings import settings

pytestmark = pytest.mark.live


LARGE_SPEC = StructuredSpec(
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
    must_haves=["Daily ADF ingestion from SAP BW"],
)

SMALL_SPEC = StructuredSpec(
    client_name="Indie Retail",
    industry="Retail",
    primary_regions=["Australia East"],
    compliance_regimes=[],
    workload_kinds=["web-app"],
    scale_tier="small",
    environments=["dev", "prod"],
)


@pytest.fixture(autouse=True, scope="session")
def _check_creds() -> None:
    have_azure = bool(settings.azure_openai_endpoint and settings.azure_openai_api_key)
    have_anthropic = bool(settings.anthropic_api_key)
    if not (have_azure or have_anthropic):
        pytest.skip("No LLM credentials in backend/.env")


def test_generates_strategy_for_large_regulated() -> None:
    strategy, usage = generate_branching_strategy(LARGE_SPEC)

    print(f"\nmodel    : {strategy.model}")
    print(f"rationale: {strategy.rationale[:120]}")
    print(f"branches : {[b.name for b in strategy.branch_types]}")
    print(f"protected: {strategy.protected_branches}")
    print(f"cost     : ${usage.cost_usd:.4f}")

    # ─── Always has main and at least one feature/work branch ────
    branch_names = [b.name.lower() for b in strategy.branch_types]
    assert any("main" in n or "master" in n for n in branch_names), \
        f"main branch missing: {branch_names}"
    assert len(strategy.branch_types) >= 2, "expect at least main + a feature/release branch"

    # ─── Protected branches include main ─────────────────────────
    assert any("main" in b.lower() for b in strategy.protected_branches), \
        f"main should be protected, got: {strategy.protected_branches}"

    # ─── Compliance pulled through to PR policy ──────────────────
    assert strategy.pr_policy, "pr_policy must not be empty"
    assert strategy.hotfix_flow, "hotfix_flow must not be empty"

    # ─── env map covers spec environments ────────────────────────
    env_map_keys = {k.lower() for k in strategy.environments_to_branch_map}
    # Allow partial — at minimum prod should be mapped for a large workload
    assert "prod" in env_map_keys, f"prod missing from env map: {env_map_keys}"

    assert usage.cost_usd < 0.20, "branching should stay under $0.20 on light model"


def test_generates_strategy_for_small_team() -> None:
    """Small / no-compliance teams should NOT get gitflow."""
    strategy, _ = generate_branching_strategy(SMALL_SPEC)
    print(f"\nsmall-team model: {strategy.model}")
    assert strategy.model in ("trunk-based", "github-flow", "release-flow"), \
        f"small team shouldn't be on gitflow: {strategy.model}"


def test_returns_valid_pydantic() -> None:
    strategy, _ = generate_branching_strategy(LARGE_SPEC)
    assert isinstance(strategy, BranchingStrategy)
    d = strategy.model_dump()
    strategy2 = BranchingStrategy.model_validate(d)
    assert strategy2 == strategy
