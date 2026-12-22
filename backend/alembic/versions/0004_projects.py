"""Projects — top-level platform-engineering unit, FK to workspaces.

Revision ID: 0004
Revises: 0003
Create Date: 2026-05-30

Adds the ``projects`` table that the FE ``ui/lib/projects.ts``
localStorage store migrates to in the FE swap commit (next).

Schema choices:

  • One table. ``environments_json`` carries the
    environments → architectures tree as nested JSON — same pattern
    as ``Ticket.history_json`` and ``WorkflowRun.steps_json``. No
    query across that tree exists today; the moment one does, this
    field gets normalised into its own table.

  • (workspace_id, slug) is the uniqueness key. A duplicate-named
    project in a different workspace is fine; in the same workspace
    it's a UX trap, so we forbid it at the index level.

  • (workspace_id, status) is the read-pattern index for the OrgHome
    project grid which filters by status + sorts by updated_at.

  • workspace_id is NOT a foreign-key constraint at the DB layer
    because of the SQLite-vs-Postgres portability story (SQLite needs
    PRAGMA foreign_keys=ON, which we don't set by default for dev).
    Referential integrity is enforced at the application layer in
    ``storage.create_project``.

Portable SQLAlchemy types — same migration runs against SQLite (dev)
+ Postgres (prod). Downgrade reverses cleanly.
"""
from __future__ import annotations

from collections.abc import Sequence

import sqlalchemy as sa
from alembic import op

revision: str = "0004"
down_revision: str | None = "0003"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None


def upgrade() -> None:
    op.create_table(
        "projects",
        sa.Column("id", sa.String(length=32), primary_key=True),
        sa.Column("workspace_id", sa.String(length=32), nullable=False),
        sa.Column("name", sa.String(length=255), nullable=False),
        sa.Column("slug", sa.String(length=128), nullable=False),
        sa.Column("cloud", sa.String(length=8), nullable=False),
        sa.Column("status", sa.String(length=16), nullable=False, server_default="draft"),
        sa.Column("owner", sa.String(length=255), nullable=True),
        sa.Column("data_class", sa.String(length=32), nullable=True),
        sa.Column("compliance_json", sa.JSON(), nullable=False, server_default="[]"),
        sa.Column("region", sa.String(length=64), nullable=True),
        sa.Column("iac_format", sa.String(length=32), nullable=True),
        sa.Column("plan_json", sa.JSON(), nullable=False, server_default="{}"),
        sa.Column("environments_json", sa.JSON(), nullable=False, server_default="[]"),
        sa.Column("archived_at", sa.DateTime(timezone=True), nullable=True),
        sa.Column("created_at", sa.DateTime(timezone=True), nullable=False),
        sa.Column("updated_at", sa.DateTime(timezone=True), nullable=False),
    )
    op.create_index(
        "ix_projects_workspace_slug",
        "projects",
        ["workspace_id", "slug"],
        unique=True,
    )
    op.create_index(
        "ix_projects_workspace_status",
        "projects",
        ["workspace_id", "status"],
    )
    op.create_index("ix_projects_workspace_id", "projects", ["workspace_id"])


def downgrade() -> None:
    op.drop_index("ix_projects_workspace_id", table_name="projects")
    op.drop_index("ix_projects_workspace_status", table_name="projects")
    op.drop_index("ix_projects_workspace_slug", table_name="projects")
    op.drop_table("projects")
