"""L1 Operations base — tickets, runbooks, workflow_runs, approvals, shifts, integration_credentials.

Revision ID: 0002
Revises: 0001
Create Date: 2026-05-29

Adds the L1 Operations Console persistence layer alongside the
existing `sessions` table. One migration, six tables — all the new
domain state the IT-for-IT + L1 ops tracks need to share across the
200-engineer team.

Mirrors `matrix_mado.db.models` (Ticket, Runbook, WorkflowRun,
Approval, Shift, IntegrationCredential). Portable SQLAlchemy types
so the same migration runs against SQLite (dev) + Postgres (prod).
"""
from __future__ import annotations

from collections.abc import Sequence

import sqlalchemy as sa
from alembic import op

revision: str = "0002"
down_revision: str | None = "0001"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None


def upgrade() -> None:
    # ── tickets ────────────────────────────────────────────────────
    op.create_table(
        "tickets",
        sa.Column("id", sa.String(length=32), primary_key=True),
        sa.Column("project_id", sa.String(length=64), nullable=False),
        sa.Column("title", sa.String(length=512), nullable=False),
        sa.Column("description", sa.Text(), nullable=False),
        sa.Column("severity", sa.String(length=8), nullable=False, server_default="SEV3"),
        sa.Column("status", sa.String(length=32), nullable=False, server_default="open"),
        sa.Column("assignee", sa.String(length=128), nullable=False, server_default="unassigned"),
        sa.Column("triage_json", sa.JSON(), nullable=True),
        sa.Column("rca_json", sa.JSON(), nullable=True),
        sa.Column("mitigation_json", sa.JSON(), nullable=True),
        sa.Column("arch_node", sa.String(length=255), nullable=True),
        sa.Column("history_json", sa.JSON(), nullable=False, server_default="[]"),
        sa.Column("external_id", sa.String(length=128), nullable=True),
        sa.Column("created_at", sa.DateTime(timezone=True), nullable=False),
        sa.Column("updated_at", sa.DateTime(timezone=True), nullable=False),
    )
    op.create_index("ix_tickets_project_id", "tickets", ["project_id"])
    op.create_index("ix_tickets_external_id", "tickets", ["external_id"])
    op.create_index("ix_tickets_project_assignee", "tickets", ["project_id", "assignee"])
    op.create_index("ix_tickets_status_updated", "tickets", ["status", "updated_at"])

    # ── runbooks ───────────────────────────────────────────────────
    op.create_table(
        "runbooks",
        sa.Column("id", sa.String(length=64), primary_key=True),
        sa.Column("title", sa.String(length=255), nullable=False),
        sa.Column("category", sa.String(length=64), nullable=False),
        sa.Column("cloud", sa.String(length=16), nullable=False),
        sa.Column("severity_hint", sa.String(length=8), nullable=False, server_default="SEV3"),
        sa.Column("prerequisites_json", sa.JSON(), nullable=False, server_default="[]"),
        sa.Column("steps_json", sa.JSON(), nullable=False, server_default="[]"),
        sa.Column("expected_outcome", sa.Text(), nullable=False, server_default=""),
        sa.Column("updated_at", sa.DateTime(timezone=True), nullable=False),
    )
    op.create_index("ix_runbooks_category", "runbooks", ["category"])
    op.create_index("ix_runbooks_cloud", "runbooks", ["cloud"])

    # ── workflow_runs ──────────────────────────────────────────────
    op.create_table(
        "workflow_runs",
        sa.Column("id", sa.String(length=32), primary_key=True),
        sa.Column("workflow_id", sa.String(length=64), nullable=False),
        sa.Column("project_id", sa.String(length=64), nullable=True),
        sa.Column("triggered_by", sa.String(length=128), nullable=True),
        sa.Column("started_at", sa.DateTime(timezone=True), nullable=False),
        sa.Column("finished_at", sa.DateTime(timezone=True), nullable=True),
        sa.Column("status", sa.String(length=32), nullable=False, server_default="running"),
        sa.Column("steps_json", sa.JSON(), nullable=False, server_default="[]"),
        sa.Column("total_cost_usd", sa.Float(), nullable=False, server_default="0.0"),
        sa.Column("context_json", sa.JSON(), nullable=False, server_default="{}"),
    )
    op.create_index("ix_workflow_runs_workflow_id", "workflow_runs", ["workflow_id"])
    op.create_index("ix_workflow_runs_project_id", "workflow_runs", ["project_id"])

    # ── approvals ──────────────────────────────────────────────────
    op.create_table(
        "approvals",
        sa.Column("id", sa.String(length=32), primary_key=True),
        sa.Column("workflow_run_id", sa.String(length=32), nullable=False),
        sa.Column("step_id", sa.String(length=64), nullable=False),
        sa.Column("agent_id", sa.String(length=64), nullable=False),
        sa.Column("action", sa.String(length=255), nullable=False),
        sa.Column("args_json", sa.JSON(), nullable=False, server_default="{}"),
        sa.Column("risk", sa.String(length=16), nullable=False, server_default="medium"),
        sa.Column("status", sa.String(length=16), nullable=False, server_default="pending"),
        sa.Column("requested_at", sa.DateTime(timezone=True), nullable=False),
        sa.Column("decided_at", sa.DateTime(timezone=True), nullable=True),
        sa.Column("decided_by", sa.String(length=128), nullable=True),
        sa.Column("decision_note", sa.Text(), nullable=True),
    )
    op.create_index("ix_approvals_workflow_run_id", "approvals", ["workflow_run_id"])
    op.create_index("ix_approvals_status_requested", "approvals", ["status", "requested_at"])

    # ── shifts ─────────────────────────────────────────────────────
    op.create_table(
        "shifts",
        sa.Column("id", sa.String(length=32), primary_key=True),
        sa.Column("engineer_handle", sa.String(length=128), nullable=False),
        sa.Column("started_at", sa.DateTime(timezone=True), nullable=False),
        sa.Column("ended_at", sa.DateTime(timezone=True), nullable=True),
        sa.Column("tickets_touched_json", sa.JSON(), nullable=False, server_default="[]"),
        sa.Column("handoff_markdown", sa.Text(), nullable=True),
        sa.Column("published_to_json", sa.JSON(), nullable=False, server_default="[]"),
    )
    op.create_index("ix_shifts_engineer_handle", "shifts", ["engineer_handle"])

    # ── integration_credentials ────────────────────────────────────
    op.create_table(
        "integration_credentials",
        sa.Column("id", sa.String(length=32), primary_key=True),
        sa.Column("kind", sa.String(length=32), nullable=False),
        sa.Column("label", sa.String(length=255), nullable=False),
        sa.Column("endpoint", sa.String(length=512), nullable=False),
        sa.Column("account", sa.String(length=255), nullable=True),
        sa.Column("secret_ref", sa.String(length=255), nullable=True),
        sa.Column("connected_at", sa.DateTime(timezone=True), nullable=False),
        sa.Column("updated_at", sa.DateTime(timezone=True), nullable=False),
    )
    op.create_index("ix_integration_credentials_kind", "integration_credentials", ["kind"])


def downgrade() -> None:
    # Reverse order — drop the tables that depend on others first.
    op.drop_index("ix_integration_credentials_kind", table_name="integration_credentials")
    op.drop_table("integration_credentials")

    op.drop_index("ix_shifts_engineer_handle", table_name="shifts")
    op.drop_table("shifts")

    op.drop_index("ix_approvals_status_requested", table_name="approvals")
    op.drop_index("ix_approvals_workflow_run_id", table_name="approvals")
    op.drop_table("approvals")

    op.drop_index("ix_workflow_runs_project_id", table_name="workflow_runs")
    op.drop_index("ix_workflow_runs_workflow_id", table_name="workflow_runs")
    op.drop_table("workflow_runs")

    op.drop_index("ix_runbooks_cloud", table_name="runbooks")
    op.drop_index("ix_runbooks_category", table_name="runbooks")
    op.drop_table("runbooks")

    op.drop_index("ix_tickets_status_updated", table_name="tickets")
    op.drop_index("ix_tickets_project_assignee", table_name="tickets")
    op.drop_index("ix_tickets_external_id", table_name="tickets")
    op.drop_index("ix_tickets_project_id", table_name="tickets")
    op.drop_table("tickets")
