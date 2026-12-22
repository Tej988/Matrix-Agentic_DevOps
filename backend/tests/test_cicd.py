"""Live test for the CI/CD pipeline agent.

Marked @pytest.mark.live — actually hits Foundry. Costs a few cents per run.

Run with:
    cd backend
    uv run pytest -v -s -m live tests/test_cicd.py
"""
from __future__ import annotations

import pytest

from matrix_mado.modules.agents.agents.cicd import generate_cicd_bundle
from matrix_mado.modules.agents.schemas import CICDBundle, StructuredSpec
from matrix_mado.settings import settings

pytestmark = pytest.mark.live


LAKEHOUSE_SPEC = StructuredSpec(
    client_name="ACME Logistics",
    industry="Logistics & Transportation",
    primary_regions=["UK South"],
    secondary_regions=["Central India"],
    compliance_regimes=["GDPR"],
    workload_kinds=["data-platform", "lakehouse"],
    scale_tier="large",
    environments=["dev", "staging", "prod"],
    must_haves=[
        "Daily ADF ingestion from SAP BW",
        "Terraform IaC for all infrastructure",
    ],
)


@pytest.fixture(autouse=True, scope="session")
def _check_creds() -> None:
    have_azure = bool(settings.azure_openai_endpoint and settings.azure_openai_api_key)
    have_anthropic = bool(settings.anthropic_api_key)
    if not (have_azure or have_anthropic):
        pytest.skip("No LLM credentials in backend/.env")


def test_generates_pipelines_for_lakehouse() -> None:
    bundle, usage = generate_cicd_bundle(LAKEHOUSE_SPEC)

    print(f"\nplatform   : {bundle.platform}")
    print(f"summary    : {bundle.summary[:120]}")
    print(f"pipelines  : {len(bundle.pipelines)}")
    for p in bundle.pipelines:
        stages = ", ".join(s.name for s in p.stages)
        print(f"  - {p.name} [{p.workload}] · stages: {stages}")
    print(f"cost       : ${usage.cost_usd:.4f}")

    # ─── At least one pipeline ───────────────────────────────────
    assert len(bundle.pipelines) >= 1, "expected at least one pipeline"
    assert len(bundle.pipelines) <= 8, f"too many pipelines (noise): {len(bundle.pipelines)}"

    # ─── Lakehouse spec → expect at least a terraform OR adf OR databricks pipeline ─
    workloads = {p.workload for p in bundle.pipelines}
    expected_overlap = workloads & {"terraform", "adf", "databricks-dab"}
    assert expected_overlap, \
        f"lakehouse spec should produce TF/ADF/DAB pipeline, got: {workloads}"

    # ─── Every pipeline has stages ───────────────────────────────
    for p in bundle.pipelines:
        assert p.stages, f"pipeline {p.name} has no stages"
        assert len(p.stages) >= 2, f"pipeline {p.name} only has {len(p.stages)} stage(s)"

    # ─── Prod stage requires approval ────────────────────────────
    has_prod_approval = False
    for p in bundle.pipelines:
        for s in p.stages:
            if "prod" in s.name.lower() and s.needs_approval:
                has_prod_approval = True
                break
    assert has_prod_approval or "prod" not in " ".join(
        s.name.lower() for p in bundle.pipelines for s in p.stages
    ), "if a prod stage exists, it should need_approval=True for regulated workloads"

    # ─── Approval + secrets policies present ─────────────────────
    assert bundle.approval_policy, "approval_policy must not be empty"
    assert bundle.secrets_management, "secrets_management must not be empty"
    assert bundle.branching_alignment, "branching_alignment must not be empty"

    assert usage.cost_usd < 2.00, "cicd generation should cost < $2.00"


def test_returns_valid_pydantic() -> None:
    bundle, _ = generate_cicd_bundle(LAKEHOUSE_SPEC)
    assert isinstance(bundle, CICDBundle)
    d = bundle.model_dump()
    bundle2 = CICDBundle.model_validate(d)
    assert bundle2 == bundle
