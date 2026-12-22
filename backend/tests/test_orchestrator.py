"""Custom-workflow orchestrator — offline tests.

Covers the BE C3 surface:
  • Topo-sort (positive, cycle, unknown-dep).
  • Approval-gate decision (every branch of ``_needs_approval``).
  • End-to-end ``run_workflow``:
        - read-only tool workflow → completes without approval
        - write-tool workflow with approval → approve → completes
        - write-tool workflow with approval → reject → step skipped
        - agent workflow (no approval needed; uses mock LLM)
        - bad topology → ``run_failed`` event
        - failed tool step → ``run_failed`` event
  • Approval endpoint helpers (``approve`` / ``reject`` are idempotent
    + return ``not_found`` for missing rows).

All tests run against an in-memory SQLite — we monkey-patch
``SessionLocal`` in the orchestrator module so its short-lived
sessions go to the test DB instead of the dev mado.db file.
"""
from __future__ import annotations

import pytest
from sqlalchemy import create_engine
from sqlalchemy.orm import sessionmaker

from matrix_mado.db.models import Approval, Base, WorkflowRun
from matrix_mado.modules.orchestration import run_workflow as rw_module
from matrix_mado.modules.orchestration.run_workflow import (
    _needs_approval,
    approve,
    reject,
    run_workflow,
    topo_sort,
)
from matrix_mado.modules.orchestration.streaming import Event, format_sse, heartbeat
from matrix_mado.modules.orchestration.workflows import (
    WorkflowDefinition,
    WorkflowStepDef,
)

# ── Test DB / session fixtures ────────────────────────────────────


@pytest.fixture
def test_db(monkeypatch: pytest.MonkeyPatch):
    """Spin up an in-memory engine + patch the orchestrator's SessionLocal.

    Tightens approval polling so tests don't sit on a 15-minute timeout."""
    engine = create_engine("sqlite:///:memory:")
    Base.metadata.create_all(engine)
    TestSession = sessionmaker(bind=engine)
    monkeypatch.setattr(rw_module, "SessionLocal", TestSession)
    monkeypatch.setattr(rw_module, "APPROVAL_POLL_INTERVAL_S", 0.05)
    monkeypatch.setattr(rw_module, "APPROVAL_TIMEOUT_S", 5)
    monkeypatch.setenv("MADO_LLM_PROVIDER", "mock")
    yield TestSession
    engine.dispose()


# ── Topo sort ─────────────────────────────────────────────────────


def _step(sid: str, depends_on: list[str] | None = None, *, kind: str = "agent", agent_or_tool: str = "l1_triage") -> WorkflowStepDef:
    return WorkflowStepDef(id=sid, kind=kind, agent_or_tool=agent_or_tool, depends_on=depends_on or [])


def test_topo_sort_orders_linear_chain() -> None:
    order = topo_sort([
        _step("c", ["b"]),
        _step("a"),
        _step("b", ["a"]),
    ])
    assert [s.id for s in order] == ["a", "b", "c"]


def test_topo_sort_orders_diamond() -> None:
    # a → b → d
    # a → c → d
    order = topo_sort([
        _step("d", ["b", "c"]),
        _step("b", ["a"]),
        _step("c", ["a"]),
        _step("a"),
    ])
    assert order[0].id == "a"
    assert order[-1].id == "d"


def test_topo_sort_rejects_cycle() -> None:
    with pytest.raises(ValueError, match="cycle"):
        topo_sort([
            _step("a", ["b"]),
            _step("b", ["a"]),
        ])


def test_topo_sort_rejects_unknown_dep() -> None:
    with pytest.raises(ValueError, match="unknown"):
        topo_sort([_step("a", ["ghost"])])


# ── Approval-gate decision ────────────────────────────────────────


def test_needs_approval_agent_step_returns_false() -> None:
    needs, _risk, _label = _needs_approval(_step("s", kind="agent", agent_or_tool="l1_triage"))
    assert needs is False


def test_needs_approval_agent_step_with_high_risk_override_returns_true() -> None:
    s = WorkflowStepDef(id="s", kind="agent", agent_or_tool="l1_triage", risk_override="high")
    needs, risk, _label = _needs_approval(s)
    assert needs is True
    assert risk == "high"


def test_needs_approval_tool_read_returns_false() -> None:
    needs, risk, _label = _needs_approval(
        _step("s", kind="tool", agent_or_tool="aws.eks.describe_cluster")
    )
    assert needs is False
    assert risk == "low"


def test_needs_approval_tool_write_returns_true() -> None:
    needs, risk, _label = _needs_approval(
        _step("s", kind="tool", agent_or_tool="aws.eks.update_nodegroup_config")
    )
    assert needs is True
    assert risk == "medium"


def test_needs_approval_high_risk_tool_write_returns_high() -> None:
    needs, risk, _label = _needs_approval(
        _step("s", kind="tool", agent_or_tool="aws.iam.delete_access_key")
    )
    assert needs is True
    assert risk == "high"


def test_needs_approval_unknown_tool_op_treated_as_high_risk() -> None:
    needs, risk, _label = _needs_approval(
        _step("s", kind="tool", agent_or_tool="aws.never.exists")
    )
    assert needs is True
    assert risk == "high"


def test_needs_approval_manual_step_always_true() -> None:
    needs, _risk, _label = _needs_approval(
        _step("s", kind="manual", agent_or_tool="ask-the-DBA")
    )
    assert needs is True


# ── End-to-end run_workflow ───────────────────────────────────────


def _collect_events(definition: WorkflowDefinition, *, approve_first: bool = False, reject_first: bool = False) -> list[Event]:
    """Run a workflow + collect every emitted event.

    When ``approve_first`` is True, the first ``approval_required``
    event triggers a synchronous ``approve()`` call before resuming
    the generator (the next poll inside ``_wait_for_approval`` will
    see the flipped status and return immediately).
    """
    events: list[Event] = []
    gen = run_workflow(definition)
    for event in gen:
        events.append(event)
        if event.type == "approval_required":
            approval_id = event.payload["approval_id"]
            if approve_first:
                approve(approval_id, decided_by="test-engineer", note="auto-approved by test")
            elif reject_first:
                reject(approval_id, decided_by="test-engineer", note="auto-rejected by test")
    return events


def test_read_only_tool_workflow_completes_without_approval(test_db) -> None:
    """An all-read workflow flows through every step without gating."""
    definition = WorkflowDefinition(
        workflow_id="test_read_only",
        name="read-only test",
        steps=[
            WorkflowStepDef(id="s1", kind="tool", agent_or_tool="aws.eks.describe_cluster",
                            inputs={"name": "prod-eks"}),
            WorkflowStepDef(id="s2", kind="tool", agent_or_tool="aws.rds.describe_db_instances",
                            depends_on=["s1"], inputs={"DBInstanceIdentifier": "payments-prod"}),
        ],
    )
    events = _collect_events(definition)
    types = [e.type for e in events]
    assert types[0] == "run_started"
    assert types[-1] == "run_completed"
    assert "approval_required" not in types
    assert types.count("step_completed") == 2
    # Run row persisted as completed
    Session = test_db
    with Session() as db:
        run = db.query(WorkflowRun).first()
        assert run is not None
        assert run.status == "completed"
        # context_json carries the per-step results
        assert "s1" in run.context_json
        assert "s2" in run.context_json


def test_write_tool_workflow_blocks_on_approval_and_resumes(test_db) -> None:
    """A write step pauses on approval_required; auto-approving lets the run finish."""
    definition = WorkflowDefinition(
        workflow_id="test_with_write",
        name="write test",
        steps=[
            WorkflowStepDef(id="read", kind="tool", agent_or_tool="aws.eks.describe_cluster",
                            inputs={"name": "prod-eks"}),
            WorkflowStepDef(id="scale", kind="tool", agent_or_tool="aws.eks.update_nodegroup_config",
                            depends_on=["read"], inputs={"nodegroupName": "default-ng", "desiredSize": 5}),
        ],
    )
    events = _collect_events(definition, approve_first=True)
    types = [e.type for e in events]
    assert "approval_required" in types
    assert "approval_decided" in types
    # The decided event carries 'approved' as the verdict
    decided = next(e for e in events if e.type == "approval_decided")
    assert decided.payload["decision"] == "approved"
    # And the run still completed
    assert types[-1] == "run_completed"
    # Persisted approval row reflects the decision
    Session = test_db
    with Session() as db:
        approval = db.query(Approval).first()
        assert approval is not None
        assert approval.status == "approved"
        assert approval.decided_by == "test-engineer"


def test_rejected_approval_skips_step_but_continues_run(test_db) -> None:
    """Rejecting an approval marks the step skipped; the workflow doesn't fail."""
    definition = WorkflowDefinition(
        workflow_id="test_reject",
        name="reject test",
        steps=[
            WorkflowStepDef(id="scale", kind="tool", agent_or_tool="aws.eks.update_nodegroup_config",
                            inputs={"nodegroupName": "default-ng", "desiredSize": 5}),
        ],
    )
    events = _collect_events(definition, reject_first=True)
    # The step_completed for the rejected step carries status=skipped
    step_done = next(e for e in events if e.type == "step_completed")
    assert step_done.payload["status"] == "skipped"
    assert "rejected" in step_done.payload["reason"]
    # Run still completes (the rejection doesn't fail the run — only an error does)
    assert events[-1].type == "run_completed"


def test_agent_workflow_runs_against_mock_llm(test_db) -> None:
    """An l1_triage agent step needs no approval and runs end-to-end via mock LLM."""
    ticket = {
        "ticket_id": "t-1", "project_id": "p-1",
        "title": "EKS pods Pending", "description": "Pods stuck Pending in prod-eks.",
        "severity": "SEV2", "assignee": "alice",
    }
    definition = WorkflowDefinition(
        workflow_id="test_triage_agent",
        name="agent test",
        steps=[
            WorkflowStepDef(id="triage", kind="agent", agent_or_tool="l1_triage",
                            inputs={"ticket": ticket, "runbook_catalog": []}),
        ],
    )
    events = _collect_events(definition)
    types = [e.type for e in events]
    assert "approval_required" not in types
    assert types[-1] == "run_completed"
    # The triage result was persisted into the run context
    Session = test_db
    with Session() as db:
        run = db.query(WorkflowRun).first()
        assert run is not None
        assert "triage" in run.context_json
        assert "category" in run.context_json["triage"]


def test_bad_topology_emits_run_failed(test_db) -> None:
    """A cycle produces run_failed at the very top, not a partial stream."""
    definition = WorkflowDefinition(
        workflow_id="test_cycle",
        name="cycle test",
        steps=[
            WorkflowStepDef(id="a", kind="agent", agent_or_tool="l1_triage", depends_on=["b"]),
            WorkflowStepDef(id="b", kind="agent", agent_or_tool="l1_triage", depends_on=["a"]),
        ],
    )
    events = _collect_events(definition)
    assert len(events) == 1
    assert events[0].type == "run_failed"
    assert "cycle" in events[0].payload["reason"]


def test_unknown_agent_handler_fails_run(test_db) -> None:
    definition = WorkflowDefinition(
        workflow_id="test_unknown",
        name="unknown agent",
        steps=[
            WorkflowStepDef(id="x", kind="agent", agent_or_tool="never_registered"),
        ],
    )
    events = _collect_events(definition)
    types = [e.type for e in events]
    assert "run_failed" in types
    # The step's step_completed carries the failure detail
    failed = next(e for e in events if e.type == "step_completed")
    assert failed.payload["status"] == "failure"


# ── Approval helpers ──────────────────────────────────────────────


def test_approve_returns_not_found_for_missing_row(test_db) -> None:
    assert approve("no-such-id", decided_by="alice") == "not_found"


def test_reject_returns_not_found_for_missing_row(test_db) -> None:
    assert reject("no-such-id", decided_by="alice") == "not_found"


def test_approve_is_idempotent(test_db) -> None:
    """Calling approve twice doesn't error — the second call is a no-op."""
    # Insert an Approval row directly
    Session = test_db
    with Session() as db:
        a = Approval(id="ap-1", workflow_run_id="r-1", step_id="s-1",
                     agent_id="aws.eks.update_nodegroup_config",
                     action="aws.eks.update_nodegroup_config",
                     args_json={}, risk="medium", status="pending")
        db.add(a)
        db.commit()

    assert approve("ap-1", decided_by="alice") == "approved"
    # Second call returns the cached status, doesn't mutate
    assert approve("ap-1", decided_by="bob") == "approved"
    with Session() as db:
        a = db.get(Approval, "ap-1")
        assert a.decided_by == "alice"  # first decider wins


# ── Streaming helpers ─────────────────────────────────────────────


def test_format_sse_produces_two_line_message_with_blank_terminator() -> None:
    ev = Event(type="thinking", step_id="s-1", payload={"trace": "matching runbook"})
    out = format_sse(ev)
    assert out.startswith("event: thinking\n")
    assert "\ndata: " in out
    assert out.endswith("\n\n")
    # Trailing blank line is required by the SSE spec; one event = exactly one blank-terminator
    assert out.count("\n\n") == 1


def test_heartbeat_is_an_sse_comment() -> None:
    """Heartbeats are SSE comments — start with `:` so browsers ignore them."""
    hb = heartbeat()
    assert hb.startswith(":")
    assert hb.endswith("\n\n")
