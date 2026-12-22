"""Offline test that the proposal agent wires through the configured retriever.

Mocks `get_client` so we don't hit the LLM — the assertion is purely:
"when context_chunks is None, the agent calls the retriever, and the
retriever's chunks land in the user message".
"""
from __future__ import annotations

from pathlib import Path
from unittest.mock import MagicMock, patch

import pytest

from matrix_mado.llm import LLMUsage
from matrix_mado.modules.agents.agents import proposal as proposal_module
from matrix_mado.modules.agents.agents.proposal import generate_proposal
from matrix_mado.modules.agents.schemas import Proposal, StructuredSpec
from matrix_mado.settings import settings

_FAKE_PROPOSAL_JSON = """{
  "title": "Solution proposal — ACME · Lakehouse",
  "executive_summary": "Two sentences that summarise the engagement.",
  "scope_of_work": ["Bronze ingestion", "Silver curation", "Gold serving"],
  "out_of_scope": ["Customer data cleanup"],
  "assumptions": ["Azure AD tenant in place"],
  "deliverables": ["Production lakehouse", "Runbooks", "Training"],
  "timeline": [
    {"name": "Discovery", "duration_weeks": 4, "description": "Workshops"},
    {"name": "Build", "duration_weeks": 16, "description": "Core delivery"},
    {"name": "Cutover", "duration_weeks": 4, "description": "Go-live"}
  ],
  "pricing_approach": "T&M with cap.",
  "compliance_security": "GDPR honoured via private endpoints and CMK.",
  "risks": [{"risk": "CDC unavailability", "likelihood": "Medium", "mitigation": "Fallback to nightly batch"}],
  "acceptance_criteria": ["50TB ingest in <72h"],
  "governance": "Weekly steerco; daily standup."
}"""


def _spec() -> StructuredSpec:
    return StructuredSpec(
        client_name="ACME",
        industry="Logistics",
        primary_regions=["UK South"],
        workload_kinds=["lakehouse"],
        compliance_regimes=["GDPR"],
        must_haves=["SAP BW ingestion"],
    )


def _fake_client_returning(json_payload: str) -> MagicMock:
    """Build a MagicMock that mimics the LLM client.chat() return shape."""
    response = MagicMock()
    response.content = json_payload
    response.usage = LLMUsage(model="fake", input_tokens=100, output_tokens=200, cost_usd=0.001)
    client = MagicMock()
    client.chat.return_value = response
    return client


def test_proposal_uses_retriever_when_context_not_provided(
    monkeypatch: pytest.MonkeyPatch, tmp_path: Path
) -> None:
    """When context_chunks is None, the agent should call get_retriever() and
    splice retrieved chunks into the user message."""
    # Configure filesystem retriever pointed at a tiny corpus
    (tmp_path / "lakehouse.md").write_text(
        "Lakehouse Databricks ADLS GDPR proposal text — house style snippet.",
        encoding="utf-8",
    )
    monkeypatch.setattr(settings, "proposal_retriever", "filesystem")
    monkeypatch.setattr(settings, "proposal_corpus_dir", tmp_path)
    monkeypatch.setattr(settings, "proposal_rag_top_k", 3)

    fake_client = _fake_client_returning(_FAKE_PROPOSAL_JSON)
    with patch("matrix_mado.core.agent_runner.get_client", return_value=fake_client):
        proposal, _ = generate_proposal(_spec())

    assert isinstance(proposal, Proposal)
    # The user message passed to the LLM must contain the retrieved snippet
    user_msg = fake_client.chat.call_args.kwargs["messages"][-1].content
    assert "house style snippet" in user_msg
    assert "Reference excerpts from past Northwind proposals" in user_msg


def test_proposal_skips_retrieval_when_context_explicitly_passed(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """If the caller passes context_chunks, the retriever is not called."""
    monkeypatch.setattr(settings, "proposal_retriever", "filesystem")

    fake_client = _fake_client_returning(_FAKE_PROPOSAL_JSON)
    sentinel_retriever = MagicMock()
    sentinel_retriever.retrieve.return_value = ["should-not-appear"]

    with (
        patch("matrix_mado.core.agent_runner.get_client", return_value=fake_client),
        patch.object(proposal_module, "get_retriever", return_value=sentinel_retriever),
    ):
        generate_proposal(_spec(), context_chunks=["caller-provided chunk"])

    sentinel_retriever.retrieve.assert_not_called()
    user_msg = fake_client.chat.call_args.kwargs["messages"][-1].content
    assert "caller-provided chunk" in user_msg
    assert "should-not-appear" not in user_msg


def test_proposal_with_null_retriever_emits_no_context_section(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """Default null retriever -> no 'Reference excerpts' block in the prompt."""
    monkeypatch.setattr(settings, "proposal_retriever", "null")
    fake_client = _fake_client_returning(_FAKE_PROPOSAL_JSON)
    with patch("matrix_mado.core.agent_runner.get_client", return_value=fake_client):
        generate_proposal(_spec())

    user_msg = fake_client.chat.call_args.kwargs["messages"][-1].content
    assert "Reference excerpts" not in user_msg
    assert "Confirmed spec" in user_msg
