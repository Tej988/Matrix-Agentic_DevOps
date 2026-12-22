"""Tests for the Azure stencil catalog loader.

All pure-Python — no LLM, runs on every CI pass.
"""
from __future__ import annotations

from matrix_mado.modules.agents.stencils import (
    catalog_for_prompt,
    load_catalog,
    lookup,
)


def test_catalog_loads_with_expected_entries() -> None:
    cat = load_catalog()
    # Spot-check a representative slice — these names appear in the prompt
    # examples so the LLM relies on them being present.
    for key in ("data_factory", "databricks", "aks", "ai_foundry", "key_vault", "private_endpoint"):
        assert key in cat, f"missing {key} from stencil catalog"
    # Every entry has a real mscae shape
    for sten in cat.values():
        assert sten.shape.startswith("shape=mscae/"), sten


def test_lookup_is_case_and_whitespace_insensitive() -> None:
    assert lookup("Azure Data Factory") is not None
    assert lookup("azure data factory").key == "data_factory"
    assert lookup("ADF").key == "data_factory"
    assert lookup("  azure-data-factory  ").key == "data_factory"
    assert lookup("AzureDataFactory").key == "data_factory"


def test_lookup_returns_none_for_unknown() -> None:
    assert lookup("Imaginary Service 9000") is None
    assert lookup("") is None


def test_modern_services_are_present() -> None:
    """Regression guard: previous prompt hardcoded a thin catalog that
    omitted Container Apps, AI Foundry, Cosmos DB, Front Door."""
    for name in ("Azure Container Apps", "Azure AI Foundry", "Azure Cosmos DB", "Azure Front Door"):
        assert lookup(name) is not None, f"catalog should contain {name}"


def test_catalog_for_prompt_renders_markdown_table() -> None:
    md = catalog_for_prompt()
    assert "### data" in md
    assert "### compute" in md
    assert "| Name |" in md
    assert "Azure Data Factory" in md
    assert "Azure Kubernetes Service" in md
