"""Security hardening — auth_failures, audit_events, password_reset_tokens.

Revision ID: 0010
Revises: 0009
Create Date: 2026-05-31

Step 4 of the entry flow. Three new tables:

  * ``auth_failures`` — sliding-window failed-login tracking, keyed by
    (email, ip). Powers the 5-fails-in-15-min lockout middleware.
  * ``audit_events`` — append-only event log. Every auth action lands
    here; admin pages query it filtered + paginated.
  * ``password_reset_tokens`` — short-lived (30 min) admin-issued
    reset tokens. ``token_hash`` is sha256; raw tokens never persisted.

All three are local-provider only — Entra / SAML / OIDC failures and
audit are tracked by the IdP."""
from __future__ import annotations

from collections.abc import Sequence

import sqlalchemy as sa
from alembic import op

revision: str = "0010"
down_revision: str | None = "0009"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None


def upgrade() -> None:
    op.create_table(
        "auth_failures",
        sa.Column("id", sa.String(length=32), primary_key=True),
        sa.Column("email", sa.String(length=255), nullable=False),
        sa.Column("ip_addr", sa.String(length=64), nullable=False),
        sa.Column(
            "occurred_at",
            sa.DateTime(timezone=True),
            nullable=False,
        ),
        sa.Column(
            "reason",
            sa.String(length=64),
            nullable=False,
            server_default="bad_password",
            comment="bad_password | unknown_user | provider_mismatch",
        ),
    )
    op.create_index(
        "ix_auth_failures_email_ip_occurred",
        "auth_failures",
        ["email", "ip_addr", "occurred_at"],
    )
    op.create_index(
        "ix_auth_failures_email_occurred",
        "auth_failures",
        ["email", "occurred_at"],
    )

    op.create_table(
        "audit_events",
        sa.Column("id", sa.String(length=32), primary_key=True),
        sa.Column("ts", sa.DateTime(timezone=True), nullable=False),
        sa.Column("actor_user_id", sa.String(length=32), nullable=True),
        sa.Column("actor_email", sa.String(length=255), nullable=True),
        sa.Column("tenant_id", sa.String(length=32), nullable=True),
        sa.Column(
            "action",
            sa.String(length=64),
            nullable=False,
            comment=(
                "auth.login.success | auth.login.failure | auth.logout | "
                "auth.lockout | auth.unlock | auth.register | "
                "auth.password.reset_requested | auth.password.reset_completed"
            ),
        ),
        sa.Column("target_type", sa.String(length=32), nullable=True),
        sa.Column("target_id", sa.String(length=64), nullable=True),
        sa.Column("ip_addr", sa.String(length=64), nullable=True),
        sa.Column("user_agent", sa.String(length=255), nullable=True),
        sa.Column(
            "outcome",
            sa.String(length=16),
            nullable=False,
            server_default="success",
            comment="success | failure",
        ),
        sa.Column(
            "metadata_json",
            sa.JSON(),
            nullable=False,
            server_default="{}",
        ),
    )
    op.create_index("ix_audit_events_ts", "audit_events", ["ts"])
    op.create_index(
        "ix_audit_events_actor_ts",
        "audit_events",
        ["actor_user_id", "ts"],
    )
    op.create_index(
        "ix_audit_events_action_ts",
        "audit_events",
        ["action", "ts"],
    )

    op.create_table(
        "password_reset_tokens",
        sa.Column("id", sa.String(length=32), primary_key=True),
        sa.Column("user_id", sa.String(length=32), nullable=False),
        sa.Column(
            "token_hash",
            sa.String(length=64),
            nullable=False,
            comment="sha256(raw_token) — raw never persisted",
        ),
        sa.Column("issued_by_email", sa.String(length=255), nullable=False),
        sa.Column("created_at", sa.DateTime(timezone=True), nullable=False),
        sa.Column("expires_at", sa.DateTime(timezone=True), nullable=False),
        sa.Column("used_at", sa.DateTime(timezone=True), nullable=True),
    )
    op.create_index(
        "ix_password_reset_tokens_token_hash",
        "password_reset_tokens",
        ["token_hash"],
        unique=True,
    )
    op.create_index(
        "ix_password_reset_tokens_user_id",
        "password_reset_tokens",
        ["user_id"],
    )


def downgrade() -> None:
    op.drop_index(
        "ix_password_reset_tokens_user_id", table_name="password_reset_tokens",
    )
    op.drop_index(
        "ix_password_reset_tokens_token_hash", table_name="password_reset_tokens",
    )
    op.drop_table("password_reset_tokens")
    op.drop_index("ix_audit_events_action_ts", table_name="audit_events")
    op.drop_index("ix_audit_events_actor_ts", table_name="audit_events")
    op.drop_index("ix_audit_events_ts", table_name="audit_events")
    op.drop_table("audit_events")
    op.drop_index(
        "ix_auth_failures_email_occurred", table_name="auth_failures",
    )
    op.drop_index(
        "ix_auth_failures_email_ip_occurred", table_name="auth_failures",
    )
    op.drop_table("auth_failures")
