"""Orgs + workspaces + org_memberships — two-level tenancy.

Revision ID: 0003
Revises: 0002
Create Date: 2026-05-30

Adds the multi-tenant spine that the post-login Org Selector + the
upcoming projects-Postgres migration both depend on. Three tables:

  • orgs                — the tenant ("Northwind Technologies")
  • workspaces          — environments inside an org ("Production")
  • org_memberships     — joins users (by email) to orgs with a role

No FKs from existing tables to these — the L1 ops tables shipped
project-scoped without a workspace pointer and stay that way until
projects-Postgres lands. The next migration adds projects with a
``workspace_id`` FK, and L1 ops inherits through that.

Portable SQLAlchemy types — same migration runs against SQLite (dev)
+ Postgres (prod). Downgrade reverses cleanly.
"""
from __future__ import annotations

from collections.abc import Sequence

import sqlalchemy as sa
from alembic import op

revision: str = "0003"
down_revision: str | None = "0002"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None


def upgrade() -> None:
    # ── orgs ───────────────────────────────────────────────────────
    op.create_table(
        "orgs",
        sa.Column("id", sa.String(length=32), primary_key=True),
        sa.Column("name", sa.String(length=255), nullable=False),
        sa.Column("slug", sa.String(length=64), nullable=False),
        sa.Column("plan", sa.String(length=16), nullable=False, server_default="enterprise"),
        sa.Column("initials", sa.String(length=4), nullable=True),
        sa.Column("created_at", sa.DateTime(timezone=True), nullable=False),
        sa.Column("updated_at", sa.DateTime(timezone=True), nullable=False),
        sa.UniqueConstraint("slug", name="uq_orgs_slug"),
    )
    op.create_index("ix_orgs_slug", "orgs", ["slug"])

    # ── workspaces ─────────────────────────────────────────────────
    op.create_table(
        "workspaces",
        sa.Column("id", sa.String(length=32), primary_key=True),
        sa.Column("org_id", sa.String(length=32), nullable=False),
        sa.Column("name", sa.String(length=255), nullable=False),
        sa.Column("description", sa.Text(), nullable=True),
        sa.Column("created_at", sa.DateTime(timezone=True), nullable=False),
        sa.Column("updated_at", sa.DateTime(timezone=True), nullable=False),
    )
    op.create_index("ix_workspaces_org_id", "workspaces", ["org_id"])
    op.create_index("ix_workspaces_org_name", "workspaces", ["org_id", "name"])

    # ── org_memberships ────────────────────────────────────────────
    op.create_table(
        "org_memberships",
        sa.Column("id", sa.String(length=32), primary_key=True),
        sa.Column("org_id", sa.String(length=32), nullable=False),
        sa.Column("user_email", sa.String(length=255), nullable=False),
        sa.Column("role", sa.String(length=16), nullable=False, server_default="member"),
        sa.Column("joined_at", sa.DateTime(timezone=True), nullable=False),
    )
    op.create_index("ix_org_memberships_org_id", "org_memberships", ["org_id"])
    op.create_index("ix_org_memberships_user_email", "org_memberships", ["user_email"])
    op.create_index(
        "ix_org_memberships_org_user",
        "org_memberships",
        ["org_id", "user_email"],
        unique=True,
    )


def downgrade() -> None:
    op.drop_index("ix_org_memberships_org_user", table_name="org_memberships")
    op.drop_index("ix_org_memberships_user_email", table_name="org_memberships")
    op.drop_index("ix_org_memberships_org_id", table_name="org_memberships")
    op.drop_table("org_memberships")

    op.drop_index("ix_workspaces_org_name", table_name="workspaces")
    op.drop_index("ix_workspaces_org_id", table_name="workspaces")
    op.drop_table("workspaces")

    op.drop_index("ix_orgs_slug", table_name="orgs")
    op.drop_table("orgs")
