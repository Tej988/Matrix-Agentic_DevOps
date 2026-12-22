"""Server-side Policy Studio override store.

Revision ID: 0014
Revises: 0013
Create Date: 2026-06-30

Adds the ``policy_overrides`` table so Stage 4 (Governance) policy
authoring — enabled frameworks, disabled built-in rules, severity
overrides, custom policies, native primitives — stops living in
localStorage.

Tenant-scoped via ``tenant_id`` (matches CloudConnection +
GitProviderConfig conventions). One row per (tenant_id, project_id)
tuple. ``config_json`` holds the verbatim PolicyOverrides object the
UI already builds — same shape both sides so the client-side store
can round-trip without a transformer.
"""
from __future__ import annotations

from collections.abc import Sequence

import sqlalchemy as sa
from alembic import op

revision: str = "0014"
down_revision: str | None = "0013"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None


def upgrade() -> None:
    op.create_table(
        "policy_overrides",
        sa.Column("id", sa.String(length=32), primary_key=True),
        sa.Column("tenant_id", sa.String(length=64), nullable=False),
        sa.Column("project_id", sa.String(length=64), nullable=False),
        sa.Column("cloud", sa.String(length=16), nullable=False),
        sa.Column(
            "config_json", sa.JSON(), nullable=False,
            comment=(
                "PolicyOverrides shape from "
                "ui/features/governance/policy-store.ts: "
                "enabledFrameworks, disabledBuiltInRules, "
                "severityOverrides, customPolicies, nativePrimitives, "
                "updatedAt."
            ),
        ),
        sa.Column(
            "created_at", sa.DateTime(timezone=True), nullable=False,
            server_default=sa.func.current_timestamp(),
        ),
        sa.Column(
            "updated_at", sa.DateTime(timezone=True), nullable=False,
            server_default=sa.func.current_timestamp(),
        ),
    )
    op.create_index(
        "ix_policy_overrides_tenant_id",
        "policy_overrides", ["tenant_id"], unique=False,
    )
    op.create_index(
        "ix_policy_overrides_project_id",
        "policy_overrides", ["project_id"], unique=False,
    )
    op.create_index(
        "ix_policy_overrides_lookup",
        "policy_overrides", ["tenant_id", "project_id"], unique=True,
    )


def downgrade() -> None:
    op.drop_index("ix_policy_overrides_lookup", table_name="policy_overrides")
    op.drop_index("ix_policy_overrides_project_id", table_name="policy_overrides")
    op.drop_index("ix_policy_overrides_tenant_id", table_name="policy_overrides")
    op.drop_table("policy_overrides")
