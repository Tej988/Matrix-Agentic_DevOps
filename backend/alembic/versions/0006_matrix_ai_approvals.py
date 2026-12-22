"""Matrix AI — per-step approval rows.

Revision ID: 0006
Revises: 0005
Create Date: 2026-05-30

Every implementation step whose ``side_effect`` is ``write`` (or
``approval``) gets one row here when the assistant message is
persisted. The row carries the tool id + arguments the agent
proposed, the step's risk tier, and the human's decision. The
frontend renders an Approve / Reject banner per row inline in the
plan; the decision endpoint flips the status + (later) triggers
execution.

Schema mirrors the existing ``approvals`` table from the L1 ops
orchestrator (BE C3) so the audit story is consistent — both feed
into the future replay UI without a translation layer."""
from __future__ import annotations

from collections.abc import Sequence

import sqlalchemy as sa
from alembic import op

revision: str = "0006"
down_revision: str | None = "0005"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None


def upgrade() -> None:
    op.create_table(
        "matrix_approvals",
        sa.Column("id", sa.String(length=32), primary_key=True),
        sa.Column("conversation_id", sa.String(length=32), nullable=False),
        sa.Column("message_id", sa.String(length=32), nullable=False),
        sa.Column("step_index", sa.Integer(), nullable=False),
        sa.Column("tool_id", sa.String(length=128), nullable=False),
        sa.Column("tool_args_json", sa.JSON(), nullable=False, server_default="[]"),
        sa.Column("title", sa.String(length=512), nullable=False),
        sa.Column("rationale", sa.Text(), nullable=False, server_default=""),
        sa.Column(
            "risk_tier",
            sa.String(length=16),
            nullable=False,
            server_default="write",
            comment="read | write | approval",
        ),
        sa.Column(
            "status",
            sa.String(length=16),
            nullable=False,
            server_default="pending",
            comment="pending | approved | rejected | executed | failed",
        ),
        sa.Column("decided_by", sa.String(length=255), nullable=True),
        sa.Column("decision_note", sa.Text(), nullable=True),
        sa.Column("decided_at", sa.DateTime(timezone=True), nullable=True),
        sa.Column("executed_at", sa.DateTime(timezone=True), nullable=True),
        sa.Column("execution_result_json", sa.JSON(), nullable=True),
        sa.Column("requested_at", sa.DateTime(timezone=True), nullable=False),
    )
    op.create_index(
        "ix_matrix_approvals_conversation_status",
        "matrix_approvals",
        ["conversation_id", "status"],
    )
    op.create_index(
        "ix_matrix_approvals_message",
        "matrix_approvals",
        ["message_id"],
    )


def downgrade() -> None:
    op.drop_index("ix_matrix_approvals_message", table_name="matrix_approvals")
    op.drop_index(
        "ix_matrix_approvals_conversation_status", table_name="matrix_approvals"
    )
    op.drop_table("matrix_approvals")
