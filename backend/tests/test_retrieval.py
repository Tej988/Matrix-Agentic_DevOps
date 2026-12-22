"""Tests for the proposal RAG retriever.

All offline — uses a tiny on-disk fixture corpus written into a tmp dir.
"""
from __future__ import annotations

from pathlib import Path

import pytest

from matrix_mado.modules.agents.retrieval import (
    FilesystemRetriever,
    NullRetriever,
    get_retriever,
)
from matrix_mado.modules.agents.schemas import StructuredSpec
from matrix_mado.settings import settings

# Retriever cache invalidation is handled by the autouse fixture in
# `tests/conftest.py` — without it, the module-level cache in
# `retrieval.get_retriever()` would leak instances between tests.


def _spec(workloads: list[str] | None = None, industry: str = "Logistics") -> StructuredSpec:
    return StructuredSpec(
        client_name="ACME",
        industry=industry,
        primary_regions=["UK South"],
        workload_kinds=workloads or ["data-platform"],
        compliance_regimes=["GDPR"],
        must_haves=["SAP integration"],
    )


def test_null_retriever_returns_empty_list() -> None:
    assert NullRetriever().retrieve(_spec(), top_k=5) == []


def test_filesystem_retriever_returns_empty_when_dir_missing(tmp_path: Path) -> None:
    r = FilesystemRetriever(tmp_path / "does-not-exist")
    assert r.retrieve(_spec(), top_k=5) == []


def test_filesystem_retriever_ranks_by_topic_overlap(tmp_path: Path) -> None:
    """A spec about lakehouse + GDPR should surface the lakehouse doc, not the SAP doc."""
    (tmp_path / "lakehouse_proposal.md").write_text(
        "# Lakehouse modernisation for Logistics\n\n"
        "We delivered a Databricks lakehouse with ADLS Gen2 and ADF "
        "ingestion under GDPR. Private endpoints across the data plane.\n"
        "Bronze, silver, gold medallion architecture. Unity Catalog.\n",
        encoding="utf-8",
    )
    (tmp_path / "sap_migration.md").write_text(
        "# SAP S/4HANA migration to Azure\n\n"
        "Lift-and-shift SAP workloads onto Azure VMs with NetApp Files. "
        "ExpressRoute to on-prem ECC.\n",
        encoding="utf-8",
    )
    (tmp_path / "ai_chatbot.md").write_text(
        "# Customer service chatbot on Azure OpenAI\n\n"
        "RAG-based chatbot with AI Foundry orchestration.\n",
        encoding="utf-8",
    )

    r = FilesystemRetriever(tmp_path)
    spec = _spec(workloads=["lakehouse", "data-platform"])
    chunks = r.retrieve(spec, top_k=2)
    assert chunks, "should retrieve at least one chunk"
    # Top chunk should be the lakehouse one, not SAP or AI
    top = chunks[0]
    assert "Lakehouse" in top or "Databricks" in top
    assert "SAP S/4HANA migration" not in top


def test_filesystem_retriever_respects_top_k(tmp_path: Path) -> None:
    for i in range(5):
        (tmp_path / f"doc_{i}.md").write_text(
            f"Lakehouse Databricks GDPR ADLS proposal #{i}", encoding="utf-8"
        )
    r = FilesystemRetriever(tmp_path)
    chunks = r.retrieve(_spec(workloads=["lakehouse"]), top_k=3)
    assert len(chunks) <= 3


def test_get_retriever_defaults_to_null() -> None:
    """With no env override, retriever is null (safe default)."""
    assert isinstance(get_retriever(), NullRetriever)


def test_get_retriever_filesystem_falls_back_to_null_when_no_corpus(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setattr(settings, "proposal_retriever", "filesystem")
    monkeypatch.setattr(settings, "proposal_corpus_dir", None)
    assert isinstance(get_retriever(), NullRetriever)


def test_get_retriever_filesystem_returns_filesystem_when_dir_set(
    monkeypatch: pytest.MonkeyPatch, tmp_path: Path
) -> None:
    monkeypatch.setattr(settings, "proposal_retriever", "filesystem")
    monkeypatch.setattr(settings, "proposal_corpus_dir", tmp_path)
    r = get_retriever()
    assert isinstance(r, FilesystemRetriever)
