"""Live test for the IaC composition agent.

Marked @pytest.mark.live — actually hits Foundry. Costs a few cents per run.

Run with:
    cd backend
    uv run pytest -v -s -m live tests/test_iac.py
"""
from __future__ import annotations

import pytest

from matrix_mado.modules.agents.agents.iac import generate_iac_bundle
from matrix_mado.modules.agents.schemas import IaCBundle, StructuredSpec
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
    must_haves=["Daily ADF ingestion from SAP BW", "Private connectivity to on-prem SAP"],
)


@pytest.fixture(autouse=True, scope="session")
def _check_creds() -> None:
    have_azure = bool(settings.azure_openai_endpoint and settings.azure_openai_api_key)
    have_anthropic = bool(settings.anthropic_api_key)
    if not (have_azure or have_anthropic):
        pytest.skip("No LLM credentials in backend/.env")


def test_generates_modules_for_lakehouse() -> None:
    bundle, usage = generate_iac_bundle(LAKEHOUSE_SPEC)

    print(f"\ntool       : {bundle.tool}")
    print(f"summary    : {bundle.summary[:120]}")
    print(f"modules    : {len(bundle.modules)}")
    for m in bundle.modules:
        print(f"  - {m.name} :: deps={m.depends_on}  vars={len(m.variables)}")
    print(f"cost       : ${usage.cost_usd:.4f}")

    # ─── Terraform unless spec explicitly asked otherwise ────────
    assert bundle.tool == "terraform", f"expected terraform, got {bundle.tool}"

    # ─── Reasonable module decomposition ─────────────────────────
    assert len(bundle.modules) >= 4, f"too few modules: {len(bundle.modules)}"
    assert len(bundle.modules) <= 15, f"too many modules (noise): {len(bundle.modules)}"

    # ─── At least one network + one data-platform module ─────────
    module_names = " ".join(m.name.lower() for m in bundle.modules)
    assert "network" in module_names or "vnet" in module_names or "hub" in module_names, \
        f"expected a network module, got: {[m.name for m in bundle.modules]}"
    assert "databricks" in module_names or "lakehouse" in module_names or "data" in module_names, \
        f"expected a lakehouse / data module, got: {[m.name for m in bundle.modules]}"

    # ─── Representative HCL has at least 'resource' keyword ──────
    hcl_blob = "\n".join(m.representative_hcl for m in bundle.modules)
    assert "resource" in hcl_blob.lower(), "representative HCL should contain 'resource' blocks"

    # ─── Repo layout has envs/ and modules/ ──────────────────────
    layout = " ".join(bundle.repo_layout).lower()
    assert "modules/" in layout, f"repo_layout missing modules/: {bundle.repo_layout}"
    assert "envs/" in layout or "environments/" in layout, \
        f"repo_layout missing envs/: {bundle.repo_layout}"

    # ─── State backend mentions remote storage ───────────────────
    assert bundle.state_backend, "state_backend must not be empty"
    assert "storage" in bundle.state_backend.lower() or "azurerm" in bundle.state_backend.lower(), \
        "state_backend should describe azurerm remote state"

    # ─── Naming convention non-empty ─────────────────────────────
    assert bundle.naming_convention, "naming_convention must not be empty"

    assert usage.cost_usd < 2.50, "iac generation should cost < $2.50"


def test_returns_valid_pydantic() -> None:
    bundle, _ = generate_iac_bundle(LAKEHOUSE_SPEC)
    assert isinstance(bundle, IaCBundle)
    d = bundle.model_dump()
    bundle2 = IaCBundle.model_validate(d)
    assert bundle2 == bundle
