"""Users + auth sessions.

Revision ID: 0008
Revises: 0007
Create Date: 2026-05-30

Real authentication — replaces the mock-everything LoginPage with
two flows:

  • **local** — email + password (scrypt-hashed). The default
    on-prem / single-tenant deployment uses this.
  • **entra** — Microsoft Entra ID OAuth code flow. The first
    third-party provider; google + github come later under the
    same User shape.

Each authenticated session is a row in ``auth_sessions``. The token
the client sends in ``Authorization: Bearer <token>`` is never
stored as-is — we keep a SHA-256 hash and compare in constant time
on validate. Sessions expire (default 30 days) and can be revoked
(``revoked_at`` non-null) without deleting the audit row.
"""
from __future__ import annotations

from collections.abc import Sequence

import sqlalchemy as sa
from alembic import op

revision: str = "0008"
down_revision: str | None = "0007"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None


def upgrade() -> None:
    op.create_table(
        "users",
        sa.Column("id", sa.String(length=32), primary_key=True),
        sa.Column("email", sa.String(length=255), nullable=False),
        sa.Column("name", sa.String(length=255), nullable=True),
        sa.Column(
            "provider",
            sa.String(length=16),
            nullable=False,
            server_default="local",
            comment="local | entra | google | github",
        ),
        sa.Column(
            "password_hash",
            sa.Text(),
            nullable=True,
            comment="scrypt-hashed password — only set for provider=local",
        ),
        sa.Column(
            "external_id",
            sa.String(length=255),
            nullable=True,
            comment="Entra ``oid`` / Google ``sub`` — provider-specific stable id",
        ),
        sa.Column(
            "tenant_id",
            sa.String(length=255),
            nullable=True,
            comment="Entra tenant for provider=entra; null otherwise",
        ),
        sa.Column("created_at", sa.DateTime(timezone=True), nullable=False),
        sa.Column("updated_at", sa.DateTime(timezone=True), nullable=False),
        sa.Column("last_login_at", sa.DateTime(timezone=True), nullable=True),
    )
    op.create_index(
        "ix_users_email",
        "users",
        ["email"],
        unique=True,
    )
    op.create_index(
        "ix_users_provider_external",
        "users",
        ["provider", "external_id"],
    )

    op.create_table(
        "auth_sessions",
        sa.Column("id", sa.String(length=32), primary_key=True),
        sa.Column("user_id", sa.String(length=32), nullable=False),
        sa.Column(
            "token_hash",
            sa.String(length=64),
            nullable=False,
            comment="SHA-256 of the bearer token (hex)",
        ),
        sa.Column("expires_at", sa.DateTime(timezone=True), nullable=False),
        sa.Column("user_agent", sa.String(length=255), nullable=True),
        sa.Column("ip_addr", sa.String(length=64), nullable=True),
        sa.Column("created_at", sa.DateTime(timezone=True), nullable=False),
        sa.Column("last_used_at", sa.DateTime(timezone=True), nullable=False),
        sa.Column(
            "revoked_at",
            sa.DateTime(timezone=True),
            nullable=True,
            comment="non-null = explicitly logged out; audit row kept forever",
        ),
    )
    op.create_index(
        "ix_auth_sessions_token_hash",
        "auth_sessions",
        ["token_hash"],
        unique=True,
    )
    op.create_index(
        "ix_auth_sessions_user_id",
        "auth_sessions",
        ["user_id"],
    )


def downgrade() -> None:
    op.drop_index("ix_auth_sessions_user_id", table_name="auth_sessions")
    op.drop_index("ix_auth_sessions_token_hash", table_name="auth_sessions")
    op.drop_table("auth_sessions")
    op.drop_index("ix_users_provider_external", table_name="users")
    op.drop_index("ix_users_email", table_name="users")
    op.drop_table("users")
