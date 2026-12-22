"""L1 Operations agents + stubs + runbook library — offline tests.

Every test runs against the mock LLM provider (set by the test runner's
``MADO_LLM_PROVIDER=mock`` env var) so no Foundry credentials are
required. The mock returns schema-valid JSON for each agent's
``response_format``, which lets us assert:

  • The agent's Pydantic schema validates against what the agent emits
    (round-trip correctness, ``additionalProperties=false`` honoured).
  • The user-message construction doesn't crash on edge cases
    (empty runbook catalog, no prior history, etc.).
  • The two operation stubs (``aws_ops``, ``azure_ops``) dispatch every
    registered action through the canned-response path.
  • ``boot_seed_runbooks`` is idempotent and the seeded count matches
    the library definition.
"""
from __future__ import annotations

import pytest
from sqlalchemy import create_engine
from sqlalchemy.orm import sessionmaker

from matrix_mado.db.models import Base, Runbook
from matrix_mado.modules.l1_ops import runbook_library
from matrix_mado.modules.l1_ops.agents import (
    aws_ops,
    azure_ops,
    draft_escalation,
    plan_runbook_step,
    triage_ticket,
    write_shift_report,
)
from matrix_mado.modules.l1_ops.runbook_library import (
    SEEDED_RUNBOOK_IDS,
    SEEDED_RUNBOOKS,
    boot_seed_runbooks,
    runbook_to_catalog_entry,
)
from matrix_mado.modules.l1_ops.schemas import (
    EscalationDraft,
    RunbookCatalogEntry,
    RunbookStepContext,
    RunbookStepPlan,
    RunHistoryEvent,
    ShiftReport,
    ShiftTicketSummary,
    TicketContext,
    TriageResult,
)

# ── Test DB fixture ───────────────────────────────────────────────


@pytest.fixture
def db_session(monkeypatch: pytest.MonkeyPatch):
    """Fresh in-memory SQLite session — every test gets a clean DB."""
    monkeypatch.setenv("MADO_LLM_PROVIDER", "mock")
    engine = create_engine("sqlite:///:memory:")
    Base.metadata.create_all(engine)
    Session = sessionmaker(bind=engine)
    db = Session()
    try:
        yield db
    finally:
        db.close()
        engine.dispose()


# ── L1 Triage agent ───────────────────────────────────────────────


def test_triage_agent_returns_valid_result_with_empty_catalog(monkeypatch: pytest.MonkeyPatch) -> None:
    """Sanity: a triage call with an empty runbook catalog still validates."""
    monkeypatch.setenv("MADO_LLM_PROVIDER", "mock")
    ticket = TicketContext(
        ticket_id="t-1", project_id="p-1",
        title="payments-api 5xx burst", description="5xx rate climbed at 14:02 UTC.",
    )
    triage, usage = triage_ticket(ticket, runbook_catalog=[])
    assert isinstance(triage, TriageResult)
    assert usage.model  # any non-empty string is fine for the mock


def test_triage_agent_with_populated_catalog(monkeypatch: pytest.MonkeyPatch) -> None:
    """Catalog rows are formatted into the user message — agent shouldn't crash."""
    monkeypatch.setenv("MADO_LLM_PROVIDER", "mock")
    ticket = TicketContext(
        ticket_id="t-2", project_id="p-1",
        title="EKS pods Pending", description="Pods stuck Pending in prod-eks.",
        severity="SEV2",
    )
    catalog = [
        RunbookCatalogEntry(
            id="aws-eks-nodegroup-capacity",
            title="EKS nodegroup at capacity",
            category="kubernetes", cloud="aws", severity_hint="SEV2",
            one_liner="Scales an EKS nodegroup when pods are Pending.",
        ),
    ]
    triage, _ = triage_ticket(ticket, runbook_catalog=catalog)
    assert isinstance(triage, TriageResult)


# ── Runbook Executor agent ────────────────────────────────────────


def test_runbook_executor_plans_read_step(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setenv("MADO_LLM_PROVIDER", "mock")
    ticket = TicketContext(
        ticket_id="t-3", project_id="p-1",
        title="EKS pods Pending", description="Production EKS cluster prod-eks pods Pending.",
    )
    step = RunbookStepContext(
        order=1,
        action="Describe the affected EKS cluster",
        why="Confirm cluster is healthy + reads the nodegroup list.",
        expected_result="cluster.status == 'ACTIVE'",
        is_write=False,
        tool_hint="aws.eks.describe_cluster",
    )
    plan, _ = plan_runbook_step(ticket, step)
    assert isinstance(plan, RunbookStepPlan)


def test_runbook_executor_handles_prior_results(monkeypatch: pytest.MonkeyPatch) -> None:
    """Chained-step path: prior_results gets formatted into the prompt."""
    monkeypatch.setenv("MADO_LLM_PROVIDER", "mock")
    ticket = TicketContext(
        ticket_id="t-4", project_id="p-1",
        title="EKS pods Pending", description="Step 1 succeeded; planning step 2.",
    )
    step = RunbookStepContext(
        order=2, action="Increase nodegroup desired by 2",
        why="Adds capacity.", expected_result="update InProgress",
        is_write=True, tool_hint="aws.eks.update_nodegroup_config",
    )
    prior = [
        RunHistoryEvent(ts="2026-05-30T09:00:00Z", step_id="step-1",
                        status="success", summary="cluster active"),
    ]
    plan, _ = plan_runbook_step(ticket, step, prior_results=prior)
    assert isinstance(plan, RunbookStepPlan)


# ── Escalation Drafter agent ──────────────────────────────────────


def test_escalation_drafter_returns_valid_draft(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setenv("MADO_LLM_PROVIDER", "mock")
    ticket = TicketContext(
        ticket_id="t-5", project_id="p-1",
        title="payments-api 5xx burst",
        description="L1 tried scaling EKS + rebooting RDS replica; symptoms persist.",
        severity="SEV2",
    )
    triage = TriageResult(
        category="database", severity_recommendation="SEV2",
        summary="RDS connection pool exhaustion driving 5xx on payments-api.",
        top_runbook_matches=[], rca_hypotheses=[],
        immediate_mitigation="Scale read replica and shed traffic at the ALB.",
        confidence="medium",
    )
    history = [
        RunHistoryEvent(ts="2026-05-30T14:05:00Z", step_id="step-1",
                        status="success", summary="describe RDS read"),
        RunHistoryEvent(ts="2026-05-30T14:08:00Z", step_id="step-3",
                        status="failure", summary="reboot replica returned 500"),
    ]
    draft, _ = draft_escalation(ticket, triage, history, tier="L2")
    assert isinstance(draft, EscalationDraft)


# ── Shift Reporter agent ──────────────────────────────────────────


def test_shift_reporter_with_no_tickets(monkeypatch: pytest.MonkeyPatch) -> None:
    """Quiet shift — agent should still produce a valid report."""
    monkeypatch.setenv("MADO_LLM_PROVIDER", "mock")
    report, _ = write_shift_report(
        engineer_handle="alice@example.com",
        duration_text="8h 03m",
        tickets=[],
        publishes_to=("slack",),
    )
    assert isinstance(report, ShiftReport)


def test_shift_reporter_with_tickets(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setenv("MADO_LLM_PROVIDER", "mock")
    tickets = [
        ShiftTicketSummary(
            ticket_id="t-1", title="payments-api 5xx", severity="SEV2",
            final_status="resolved",
            outcome="Pool exhaustion resolved by replica reboot.",
        ),
        ShiftTicketSummary(
            ticket_id="t-2", title="EKS pods Pending", severity="SEV3",
            final_status="in_progress",
            outcome="Scaled nodegroup; awaiting verification.",
        ),
    ]
    report, _ = write_shift_report(
        engineer_handle="alice@example.com", duration_text="8h 12m",
        tickets=tickets, publishes_to=("slack", "servicenow"),
    )
    assert isinstance(report, ShiftReport)


# ── AWS / Azure operation stubs ───────────────────────────────────


@pytest.mark.parametrize("action", sorted(aws_ops.OPERATIONS.keys()))
def test_aws_ops_every_registered_action_returns_success(action: str) -> None:
    """Every action listed in OPERATIONS has a canned body in `_canned`."""
    result = aws_ops.execute(action, {})
    assert result.status == "success", f"{action} fell through to stub_unhandled"
    assert result.raw_response  # non-empty
    assert result.output_summary


@pytest.mark.parametrize("action", sorted(azure_ops.OPERATIONS.keys()))
def test_azure_ops_every_registered_action_returns_success(action: str) -> None:
    result = azure_ops.execute(action, {})
    assert result.status == "success", f"{action} fell through to stub_unhandled"
    assert result.raw_response
    assert result.output_summary


def test_aws_ops_unknown_action_returns_failure() -> None:
    result = aws_ops.execute("aws.totally.fake_op", {})
    assert result.status == "failure"
    assert "Unknown" in result.output_summary


def test_azure_ops_unknown_action_returns_failure() -> None:
    result = azure_ops.execute("azure.totally.fake_op", {})
    assert result.status == "failure"


def test_aws_ops_lookup_returns_metadata() -> None:
    spec = aws_ops.lookup("aws.eks.update_nodegroup_config")
    assert spec is not None
    assert spec.is_write is True
    assert spec.risk == "medium"


def test_aws_ops_lookup_unknown_returns_none() -> None:
    assert aws_ops.lookup("aws.never.exists") is None


def test_aws_ops_high_risk_writes_are_marked() -> None:
    """High-risk writes drive the approval-gate UI's urgency level."""
    spec = aws_ops.lookup("aws.iam.delete_access_key")
    assert spec is not None
    assert spec.is_write is True
    assert spec.risk == "high"


# ── Runbook library + seeding ─────────────────────────────────────


def test_seeded_runbooks_have_twelve_entries() -> None:
    """Plan target: 12 seeded runbooks."""
    assert len(SEEDED_RUNBOOKS) == 12
    assert len(SEEDED_RUNBOOK_IDS) == 12  # no dup ids


def test_seeded_runbook_ids_match_kebab_case_convention() -> None:
    """Every seeded id is kebab-case + cloud-prefixed (aws-/azure-/cross-)."""
    for rb in SEEDED_RUNBOOKS:
        rid = rb["id"]
        assert rid == rid.lower(), f"id not lowercase: {rid}"
        assert " " not in rid, f"id has spaces: {rid}"
        assert "_" not in rid, f"id uses underscores not hyphens: {rid}"
        assert rid.split("-")[0] in ("aws", "azure", "cross"), f"id missing cloud prefix: {rid}"


def test_seeded_runbooks_have_at_least_one_step_each() -> None:
    for rb in SEEDED_RUNBOOKS:
        assert rb["steps"], f"{rb['id']} has no steps"
        for step in rb["steps"]:
            assert step["order"] >= 1
            assert step["action"]
            assert step["why"]
            assert step["expected_result"]


def test_boot_seed_runbooks_inserts_all_twelve(db_session) -> None:
    seeded = boot_seed_runbooks(db_session)
    assert seeded == 12
    # Verify they all landed in the table
    rows = db_session.query(Runbook).all()
    assert {r.id for r in rows} == SEEDED_RUNBOOK_IDS


def test_boot_seed_runbooks_is_idempotent(db_session) -> None:
    """Running twice produces the same final state, no duplicates."""
    boot_seed_runbooks(db_session)
    first_count = db_session.query(Runbook).count()
    boot_seed_runbooks(db_session)
    second_count = db_session.query(Runbook).count()
    assert first_count == second_count == 12


def test_boot_seed_runbooks_overwrites_drifted_seed(db_session) -> None:
    """A seed runbook whose title was edited gets reset on next boot."""
    boot_seed_runbooks(db_session)
    rb = db_session.query(Runbook).filter(Runbook.id == "aws-eks-nodegroup-capacity").first()
    assert rb is not None
    rb.title = "EDITED BY OPERATOR"
    db_session.flush()
    boot_seed_runbooks(db_session)
    rb_again = db_session.query(Runbook).filter(Runbook.id == "aws-eks-nodegroup-capacity").first()
    assert rb_again.title == "EKS nodegroup at capacity — pods Pending"


def test_runbook_to_catalog_entry_extracts_one_liner_from_dict() -> None:
    """The seeded dict shape projects to a catalog entry cleanly."""
    rb = SEEDED_RUNBOOKS[0]
    entry = runbook_to_catalog_entry(rb)
    assert isinstance(entry, RunbookCatalogEntry)
    assert entry.id == rb["id"]
    assert entry.one_liner.endswith(".")
    # The leading sentence of `expected_outcome` is the one-liner.
    assert "Restores EKS nodegroup capacity" in entry.one_liner


def test_runbook_to_catalog_entry_from_orm_row(db_session) -> None:
    """Same projection from an ORM Runbook row."""
    boot_seed_runbooks(db_session)
    rb = db_session.query(Runbook).filter(Runbook.id == "aws-rds-pool-exhausted").first()
    entry = runbook_library.runbook_to_catalog_entry(rb)
    assert entry.id == "aws-rds-pool-exhausted"
    assert entry.cloud == "aws"
    assert entry.category == "database"
    assert entry.severity_hint == "SEV2"
    assert entry.one_liner  # non-empty
