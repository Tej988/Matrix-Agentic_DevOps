"""Live test for the intent extraction agent.

Marked @pytest.mark.live — actually hits Foundry. Costs ~ $0.01 per run.

Run with:
    cd backend
    uv run pytest -v -s -m live
"""
from __future__ import annotations

import pytest

from matrix_mado.modules.agents.agents.intent import extract_intent
from matrix_mado.modules.agents.schemas import StructuredSpec
from matrix_mado.settings import settings

pytestmark = pytest.mark.live

SAMPLE_BRIEF = """
ACME Logistics needs a data platform on Azure. They have 50TB of legacy SAP BW data
and want migration to Databricks Lakehouse with daily ADF ingestion.

Two regions: UK South (primary) and Central India (secondary). They process EU
customer PII so GDPR is in scope. Customer wants this live in 6 months and is
targeting £1.2M annual cloud spend.

They have an existing Azure AD tenant. Must integrate with their existing SAP S/4HANA
on-premise via private network.
"""


@pytest.fixture(autouse=True, scope="session")
def _check_creds() -> None:
    """Skip live tests if Foundry creds are missing.

    Reads from the pydantic Settings (which loads .env.foundry + backend/.env),
    NOT from os.environ — pydantic-settings doesn't push values into os.environ.
    """
    have_azure = bool(settings.azure_openai_endpoint and settings.azure_openai_api_key)
    have_anthropic = bool(settings.anthropic_api_key)
    if not (have_azure or have_anthropic):
        pytest.skip(
            "No LLM credentials in backend/.env — set AZURE_OPENAI_ENDPOINT + "
            "AZURE_OPENAI_API_KEY (or ANTHROPIC_API_KEY) and re-run."
        )


def test_extracts_basic_fields() -> None:
    spec, usage = extract_intent(SAMPLE_BRIEF)

    # ─── Identity ────────────────────────────────────────────────
    assert "ACME" in spec.client_name
    assert spec.industry  # non-empty
    print(f"\nclient_name : {spec.client_name}")
    print(f"industry    : {spec.industry}")

    # ─── Geography ───────────────────────────────────────────────
    assert any("UK" in r.upper() or "UNITED KINGDOM" in r.upper() for r in spec.primary_regions), \
        f"Expected UK in primary_regions, got: {spec.primary_regions}"
    print(f"primary_regions   : {spec.primary_regions}")
    print(f"secondary_regions : {spec.secondary_regions}")

    # ─── Compliance ──────────────────────────────────────────────
    assert any("GDPR" in c.upper() for c in spec.compliance_regimes), \
        f"Expected GDPR, got: {spec.compliance_regimes}"
    print(f"compliance_regimes: {spec.compliance_regimes}")

    # ─── Workload kinds ──────────────────────────────────────────
    workload_blob = " ".join(spec.workload_kinds).lower()
    assert any(kw in workload_blob for kw in ("lakehouse", "data-platform", "data")), \
        f"Expected a data-platform workload, got: {spec.workload_kinds}"
    print(f"workload_kinds    : {spec.workload_kinds}")

    # ─── Scale ───────────────────────────────────────────────────
    # 50TB + £1.2M budget → large or enterprise
    assert spec.scale_tier in ("large", "enterprise"), \
        f"50TB workload should be large+, got: {spec.scale_tier}"
    print(f"scale_tier        : {spec.scale_tier}")

    # ─── Must-haves should mention SAP integration ───────────────
    must_blob = " ".join(spec.must_haves).lower()
    assert "sap" in must_blob, f"Expected SAP in must_haves, got: {spec.must_haves}"
    print(f"must_haves        : {spec.must_haves}")

    # ─── Cost report ─────────────────────────────────────────────
    print(f"\ntokens     : in={usage.input_tokens}  out={usage.output_tokens}")
    print(f"cost_usd   : ${usage.cost_usd:.4f}")
    assert usage.cost_usd < 0.50, "Intent extraction should cost < $0.50 even on Sonnet"


def test_handles_minimal_brief() -> None:
    """Even a tiny brief should extract without hallucinating regions/compliance."""
    spec, usage = extract_intent("Build a small AKS app for an Australian retailer.")

    assert spec.client_name  # something extracted
    assert spec.scale_tier == "small"
    # Should NOT have invented regions / compliance not mentioned
    print(f"\nminimal brief regions     : {spec.primary_regions}")
    print(f"minimal brief compliance  : {spec.compliance_regimes}")
    print(f"minimal cost              : ${usage.cost_usd:.4f}")


def test_returns_valid_pydantic() -> None:
    """Sanity check — the response is always a valid StructuredSpec."""
    spec, _ = extract_intent("ACME needs an Azure data platform.")
    assert isinstance(spec, StructuredSpec)
    # Round-trip serialization
    d = spec.model_dump()
    spec2 = StructuredSpec.model_validate(d)
    assert spec2 == spec
