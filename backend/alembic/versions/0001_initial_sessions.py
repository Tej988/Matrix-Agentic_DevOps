"""initial sessions table

Revision ID: 0001
Revises:
Create Date: 2026-05-21

Mirrors `matrix_mado.db.models.Session`. The columns are typed against
SQLAlchemy's portable type system (`String`, `JSON`, `DateTime`) so the
same migration runs against SQLite (dev) and Postgres (prod).
"""
from __future__ import annotations

from collections.abc import Sequence

import sqlalchemy as sa
from alembic import op

revision: str = "0001"
down_revision: str | None = None
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None


def upgrade() -> None:
    op.create_table(
        "sessions",
        sa.Column("id", sa.String(length=32), primary_key=True),
        sa.Column("brief", sa.Text(), nullable=False),
        sa.Column("spec", sa.JSON(), nullable=True),
        sa.Column("selected_artifacts", sa.JSON(), nullable=False, server_default="[]"),
        sa.Column("artifacts", sa.JSON(), nullable=False, server_default="{}"),
        sa.Column("status", sa.String(length=32), nullable=False, server_default="draft"),
        sa.Column("created_by", sa.String(length=255), nullable=True),
        sa.Column("created_at", sa.DateTime(timezone=True), nullable=False),
        sa.Column("updated_at", sa.DateTime(timezone=True), nullable=False),
    )
    # Useful for the "resume an old session" UX — list by status+recency.
    op.create_index("ix_sessions_status_updated", "sessions", ["status", "updated_at"])


def downgrade() -> None:
    op.drop_index("ix_sessions_status_updated", table_name="sessions")
    op.drop_table("sessions")
