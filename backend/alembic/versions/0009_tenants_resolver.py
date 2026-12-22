"""Tenants — domain-driven enterprise resolver.

Revision ID: 0009
Revises: 0008
Create Date: 2026-05-31

Step 2 of the entry flow: before login, MATRIX resolves the user's
organization from their typed domain → returns identity provider,
enabled products, region, compliance profile, and the SSO-required
flag. The Sign-In panel uses the resolution to route the user to
the right IdP button (or collapse password fields when SSO is
required tenant-wide).

Schema choices match the founder spec verbatim. Provider-specific
extras (Entra tenant_id, SAML metadata URL) land in
``identity_provider_config_json`` so the table doesn't sprout a
column per IdP variant."""
from __future__ import annotations

from collections.abc import Sequence

import sqlalchemy as sa
from alembic import op

revision: str = "0009"
down_revision: str | None = "0008"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None


def upgrade() -> None:
    op.create_table(
        "tenants",
        sa.Column("id", sa.String(length=32), primary_key=True),
        sa.Column("name", sa.String(length=255), nullable=False),
        sa.Column(
            "domain",
            sa.String(length=255),
            nullable=False,
            comment="Lower-cased — matched against the user-typed input",
        ),
        sa.Column(
            "identity_provider",
            sa.String(length=32),
            nullable=False,
            server_default="local",
            comment="local | entra | saml | google | github",
        ),
        sa.Column(
            "identity_provider_config_json",
            sa.JSON(),
            nullable=False,
            server_default="{}",
            comment="Provider-specific extras: Entra tenant_id, SAML metadata_url, etc.",
        ),
        sa.Column(
            "enabled_products_json",
            sa.JSON(),
            nullable=False,
            server_default="[]",
            comment="Subset of ['build', 'operate']",
        ),
        sa.Column("region", sa.String(length=32), nullable=False, server_default="us-east"),
        sa.Column(
            "compliance_profile",
            sa.String(length=32),
            nullable=False,
            server_default="enterprise",
            comment="public | enterprise | regulated",
        ),
        sa.Column("sso_required", sa.Boolean(), nullable=False, server_default=sa.text("0")),
        sa.Column("created_at", sa.DateTime(timezone=True), nullable=False),
        sa.Column("updated_at", sa.DateTime(timezone=True), nullable=False),
    )
    op.create_index("ix_tenants_domain", "tenants", ["domain"], unique=True)


def downgrade() -> None:
    op.drop_index("ix_tenants_domain", table_name="tenants")
    op.drop_table("tenants")
