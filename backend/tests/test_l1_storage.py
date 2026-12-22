"""Storage-layer tests for the L1 Operations module.

These exercise the typed repository functions in
``matrix_mado.modules.l1_ops.storage`` against an in-memory SQLite DB
seeded from the live ORM metadata (no Alembic — keeps the test fast +
isolates schema bugs from migration bugs).

No LLM calls; no Foundry. Plain pytest, no marks.
"""
from __future__ import annotations

import pytest
from sqlalchemy import create_engine
from sqlalchemy.orm import sessionmaker

from matrix_mado.db.models import Base
from matrix_mado.modules.l1_ops import storage


@pytest.fixture()
def db():
    """Fresh in-memory SQLite per test. Build the full schema from the
    ORM metadata so every model class participates."""
    engine = create_engine("sqlite:///:memory:", future=True)
    Base.metadata.create_all(engine)
    Session = sessionmaker(bind=engine, autoflush=False, autocommit=False, future=True)
    s = Session()
    try:
        yield s
    finally:
        s.close()


# ── Tickets ────────────────────────────────────────────────────────


def test_create_and_get_ticket(db) -> None:
    t = storage.create_ticket(
        db,
        project_id="payments-platform",
        title="payments-api 503",
        description="503s on /checkout after 14:02 deploy",
        severity="SEV2",
        assignee="amelia",
    )
    db.commit()

    fetched = storage.get_ticket(db, t.id)
    assert fetched is not None
    assert fetched.title == "payments-api 503"
    assert fetched.severity == "SEV2"
    assert fetched.assignee == "amelia"
    assert fetched.status == "open"
    assert len(fetched.history_json) == 1
    assert fetched.history_json[0]["type"] == "created"


def test_list_tickets_filters(db) -> None:
    storage.create_ticket(db, project_id="payments-platform", title="A", description="x", severity="SEV1", assignee="amelia")
    storage.create_ticket(db, project_id="payments-platform", title="B", description="y", severity="SEV3", assignee="priya")
    storage.create_ticket(db, project_id="data-lakehouse", title="C", description="z", severity="SEV2", assignee="amelia")
    db.commit()

    # Filter by project.
    rows = storage.list_tickets(db, project_id="payments-platform")
    assert {t.title for t in rows} == {"A", "B"}

    # Filter by project + assignee.
    rows = storage.list_tickets(db, project_id="payments-platform", assignee="amelia")
    assert [t.title for t in rows] == ["A"]

    # Different project — assignee="amelia" returns the lakehouse ticket only.
    rows = storage.list_tickets(db, project_id="data-lakehouse", assignee="amelia")
    assert [t.title for t in rows] == ["C"]


def test_update_ticket_status(db) -> None:
    t = storage.create_ticket(
        db, project_id="p", title="x", description="x", severity="SEV3", assignee="a",
    )
    db.commit()

    storage.update_ticket_status(db, t.id, "in_progress", actor="amelia")
    db.commit()
    refreshed = storage.get_ticket(db, t.id)
    assert refreshed is not None
    assert refreshed.status == "in_progress"
    # history grew by one entry (created + status change).
    assert len(refreshed.history_json) == 2
    assert refreshed.history_json[-1]["type"] == "status"

    # Idempotent — same status doesn't add a new history row.
    storage.update_ticket_status(db, t.id, "in_progress")
    db.commit()
    refreshed = storage.get_ticket(db, t.id)
    assert refreshed is not None
    assert len(refreshed.history_json) == 2


def test_attach_ai_artefacts(db) -> None:
    t = storage.create_ticket(
        db, project_id="p", title="x", description="x", severity="SEV3", assignee="a",
    )
    db.commit()

    storage.attach_ai_artefacts(
        db, t.id,
        triage_json={"severity_assessed": "SEV2", "impacted": []},
        rca_json={"ranked": [{"title": "Memory exhaustion", "likelihood": "high"}]},
    )
    db.commit()
    refreshed = storage.get_ticket(db, t.id)
    assert refreshed is not None
    assert refreshed.triage_json["severity_assessed"] == "SEV2"
    assert refreshed.rca_json["ranked"][0]["title"] == "Memory exhaustion"


def test_external_id_lookup(db) -> None:
    t = storage.create_ticket(
        db, project_id="p", title="from servicenow", description="x",
        severity="SEV3", assignee="a", external_id="INC0012345",
    )
    db.commit()
    fetched = storage.get_ticket_by_external_id(db, "INC0012345")
    assert fetched is not None
    assert fetched.id == t.id
    # Different external id returns None.
    assert storage.get_ticket_by_external_id(db, "INC9999999") is None


# ── Runbooks ───────────────────────────────────────────────────────


def test_upsert_runbook_is_idempotent(db) -> None:
    rb = storage.upsert_runbook(
        db, id="eks-mem-exhaustion", title="EKS node memory exhaustion",
        category="compute", cloud="aws", severity_hint="SEV2",
        prerequisites=["read-only access to EKS"],
        steps=[
            {"order": 1, "action": "Describe nodegroup", "is_write": False},
            {"order": 2, "action": "Scale to 5 nodes", "is_write": True},
        ],
        expected_outcome="Pods stop OOMKill events",
    )
    db.commit()
    assert rb.id == "eks-mem-exhaustion"
    assert len(rb.steps_json) == 2

    # Update title; verify the same row mutates (not a second row).
    rb2 = storage.upsert_runbook(
        db, id="eks-mem-exhaustion", title="EKS node memory exhaustion (v2)",
        category="compute", cloud="aws", severity_hint="SEV1",
        prerequisites=[], steps=[], expected_outcome="",
    )
    db.commit()
    assert rb2.id == rb.id
    assert rb2.title.endswith("v2)")
    assert rb2.severity_hint == "SEV1"

    rows = storage.list_runbooks(db)
    assert len(rows) == 1


def test_list_runbooks_filters(db) -> None:
    storage.upsert_runbook(db, id="a", title="t1", category="compute", cloud="aws")
    storage.upsert_runbook(db, id="b", title="t2", category="storage", cloud="aws")
    storage.upsert_runbook(db, id="c", title="t3", category="compute", cloud="azure")
    db.commit()

    assert {r.id for r in storage.list_runbooks(db, cloud="aws")} == {"a", "b"}
    assert {r.id for r in storage.list_runbooks(db, category="compute")} == {"a", "c"}
    assert {r.id for r in storage.list_runbooks(db, category="compute", cloud="aws")} == {"a"}


# ── Workflow runs + approvals ──────────────────────────────────────


def test_workflow_run_lifecycle(db) -> None:
    run = storage.create_workflow_run(
        db,
        workflow_id="seed_incident-resolution",
        project_id="payments-platform",
        triggered_by="amelia",
        initial_steps=[{"step_id": "s1", "agent_id": "l1-triage", "status": "queued"}],
        initial_context={"ticket_title": "x"},
    )
    db.commit()
    assert run.status == "running"
    assert run.steps_json[0]["agent_id"] == "l1-triage"

    storage.finalize_workflow_run(db, run.id, status="completed", total_cost_usd=0.42)
    db.commit()
    refreshed = storage.get_workflow_run(db, run.id)
    assert refreshed is not None
    assert refreshed.status == "completed"
    assert refreshed.total_cost_usd == pytest.approx(0.42)
    assert refreshed.finished_at is not None


def test_approval_lifecycle(db) -> None:
    run = storage.create_workflow_run(
        db, workflow_id="x", project_id=None, triggered_by=None,
        initial_steps=[], initial_context={},
    )
    db.commit()

    approval = storage.request_approval(
        db,
        workflow_run_id=run.id,
        step_id="s2",
        agent_id="aws-ops",
        action="aws.eks.update_nodegroup_config",
        args={"cluster": "eks-prod", "desired_size": 5},
        risk="high",
    )
    db.commit()
    assert approval.status == "pending"

    decided = storage.decide_approval(db, approval.id, decision="approved", decided_by="amelia", note="LGTM")
    db.commit()
    assert decided is not None
    assert decided.status == "approved"
    assert decided.decided_by == "amelia"

    # Idempotent — a second decide is a no-op, not an error.
    again = storage.decide_approval(db, approval.id, decision="rejected", decided_by="priya")
    db.commit()
    assert again is not None
    assert again.status == "approved"

    # Bad decision value raises.
    with pytest.raises(ValueError):
        storage.decide_approval(db, approval.id, decision="maybe", decided_by="amelia")


# ── Shifts ─────────────────────────────────────────────────────────


def test_shift_lifecycle(db) -> None:
    s = storage.start_shift(db, engineer_handle="amelia")
    db.commit()
    assert s.ended_at is None

    open_shift = storage.get_open_shift(db, engineer_handle="amelia")
    assert open_shift is not None
    assert open_shift.id == s.id

    storage.touch_shift_ticket(db, s.id, "tkt_abc")
    storage.touch_shift_ticket(db, s.id, "tkt_abc")  # dedupe
    storage.touch_shift_ticket(db, s.id, "tkt_def")
    db.commit()
    refreshed = db.get(type(s), s.id)
    assert refreshed.tickets_touched_json == ["tkt_abc", "tkt_def"]

    storage.end_shift(
        db, s.id, handoff_markdown="# Handoff\n\n- Resolved 4 tickets.\n",
        published_to=["servicenow", "slack"],
    )
    db.commit()
    closed = db.get(type(s), s.id)
    assert closed.ended_at is not None
    assert closed.handoff_markdown.startswith("# Handoff")
    assert closed.published_to_json == ["servicenow", "slack"]

    # No open shift after end.
    assert storage.get_open_shift(db, engineer_handle="amelia") is None


# ── Integration credentials ────────────────────────────────────────


def test_integration_credentials_upsert_replaces(db) -> None:
    ic = storage.upsert_integration_credential(
        db, kind="servicenow", label="ServiceNow", endpoint="https://acme.service-now.com",
        account="matrix-bot@acme",
    )
    db.commit()
    assert ic.kind == "servicenow"
    assert ic.endpoint == "https://acme.service-now.com"

    # Re-connect = update, not insert.
    ic2 = storage.upsert_integration_credential(
        db, kind="servicenow", label="ServiceNow (prod)",
        endpoint="https://acme-prod.service-now.com",
    )
    db.commit()
    assert ic2.id == ic.id
    assert ic2.label == "ServiceNow (prod)"
    assert ic2.account is None  # cleared on re-upsert without the field

    rows = storage.list_integration_credentials(db)
    assert len(rows) == 1

    assert storage.remove_integration_credential(db, "servicenow") is True
    db.commit()
    assert storage.list_integration_credentials(db) == []
    # Removing again returns False (idempotent).
    assert storage.remove_integration_credential(db, "servicenow") is False
