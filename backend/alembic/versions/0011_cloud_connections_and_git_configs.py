"""Persistence for cloud connections + git provider configs.

Revision ID: 0011
Revises: 0010
Create Date: 2026-06-20

Both rows persist credentials the operator pastes via the UI:
  * ``cloud_connections`` — Azure SP / AWS access key, used by the
    Infra Agent for real `terraform apply`.
  * ``git_provider_configs`` — GitHub / Azure DevOps / GitLab /
    Bitbucket tokens, used by the GitOps push flow.

Both tables existed in-memory before — the operator had to re-enter
creds on every uvicorn restart. This migration moves them to durable
storage with Fernet encryption-at-rest (see
``matrix_mado.core.secrets``). Plaintext at rest is unacceptable; a
stolen `mado.db` would leak every customer's deploy creds.
"""
from __future__ import annotations

from collections.abc import Sequence

import sqlalchemy as sa
from alembic import op

revision: str = "0011"
down_revision: str | None = "0010"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None


def upgrade() -> None:
    op.create_table(
        "cloud_connections",
        sa.Column("id", sa.String(length=32), primary_key=True),
        sa.Column("tenant_id", sa.String(length=64), nullable=False),
        sa.Column("label", sa.String(length=255), nullable=False),
        sa.Column(
            "cloud", sa.String(length=16), nullable=False,
            comment="azure | aws | gcp",
        ),
        sa.Column(
            "auth_kind", sa.String(length=32), nullable=False,
            comment="azure_sp | aws_access_key | aws_assume_role",
        ),
        sa.Column(
            "encrypted_secret", sa.Text(), nullable=False,
            comment="Fernet ciphertext over a JSON dump of the auth payload.",
        ),
        sa.Column(
            "status", sa.String(length=16), nullable=False,
            server_default="draft",
            comment="draft | connected | auth_failed | scope_failed | error",
        ),
        sa.Column("scope_summary", sa.String(length=512), nullable=False, server_default=""),
        sa.Column("last_tested_at", sa.String(length=64), nullable=True),
        sa.Column("last_scanned_at", sa.String(length=64), nullable=True),
        sa.Column("detail", sa.Text(), nullable=False, server_default=""),
        sa.Column("created_at", sa.DateTime(timezone=True), nullable=False),
        sa.Column("updated_at", sa.DateTime(timezone=True), nullable=False),
    )
    op.create_index("ix_cloud_connections_tenant", "cloud_connections", ["tenant_id"])

    op.create_table(
        "git_provider_configs",
        sa.Column("id", sa.String(length=32), primary_key=True),
        sa.Column("tenant_id", sa.String(length=64), nullable=False),
        sa.Column(
            "provider", sa.String(length=32), nullable=False,
            comment="github | gitlab | bitbucket | azure_devops",
        ),
        sa.Column(
            "encrypted_secret", sa.Text(), nullable=False, server_default="",
            comment="Fernet ciphertext over the provider's PAT / app_password.",
        ),
        sa.Column(
            "config_json", sa.JSON(), nullable=False, server_default="{}",
            comment="Non-secret config: owner/repo/org_url/etc.",
        ),
        sa.Column("created_at", sa.DateTime(timezone=True), nullable=False),
        sa.Column("updated_at", sa.DateTime(timezone=True), nullable=False),
    )
    op.create_index(
        "ix_git_provider_configs_tenant_provider",
        "git_provider_configs",
        ["tenant_id", "provider"],
        unique=True,
    )


def downgrade() -> None:
    op.drop_index("ix_git_provider_configs_tenant_provider", table_name="git_provider_configs")
    op.drop_table("git_provider_configs")
    op.drop_index("ix_cloud_connections_tenant", table_name="cloud_connections")
    op.drop_table("cloud_connections")
