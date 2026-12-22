"""Cache table for AI-curated, provider-validated resource schemas.

Implements the schema-registry design discussed in V3_BUILD_PLAN.md §
Schema validation. A row per (provider, provider_version, resource_type)
holds the curated ResourceSchema as JSON. The UI fetches schemas by
key; on cache miss the backend pulls from the vendored provider schema,
runs the AI curator, validates with `terraform validate`, and writes
back. Net effect: every resource type works on first `terraform apply`
without hand-coding.
"""
from __future__ import annotations

from collections.abc import Sequence

import sqlalchemy as sa
from alembic import op

revision: str = "0012"
down_revision: str | None = "0011"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None


def upgrade() -> None:
    op.create_table(
        "schema_cache",
        sa.Column("id", sa.String(length=255), primary_key=True),
        sa.Column(
            "provider", sa.String(length=32), nullable=False,
            comment="azurerm | aws | google",
        ),
        sa.Column(
            "provider_version", sa.String(length=32), nullable=False,
            comment="Semver of the Terraform provider, e.g. '4.78.0'.",
        ),
        sa.Column(
            "resource_type", sa.String(length=128), nullable=False,
            comment="Provider resource type, e.g. 'azurerm_linux_virtual_machine'.",
        ),
        sa.Column(
            "curated_schema_json", sa.JSON(), nullable=False,
            comment="Full ResourceSchema as JSON (fields, defaults, groups).",
        ),
        sa.Column(
            "block_template", sa.Text(), nullable=True,
            comment="Mustache-lite HCL template for nested blocks within the resource.",
        ),
        sa.Column(
            "extra_templates_json", sa.JSON(), nullable=False, server_default="[]",
            comment="List of {when, hcl} template strings for companion sibling resources.",
        ),
        sa.Column(
            "sanitize_rules_json", sa.JSON(), nullable=True,
            comment="Optional sanitization rules for the resource's `name` attr.",
        ),
        sa.Column(
            "validated", sa.Boolean(), nullable=False, server_default=sa.text("0"),
            comment="True once a fixture rendered from this schema passed `terraform validate`.",
        ),
        sa.Column("validation_attempts", sa.Integer(), nullable=False, server_default="0"),
        sa.Column("validation_log", sa.Text(), nullable=True),
        sa.Column("llm_tokens_in", sa.Integer(), nullable=True),
        sa.Column("llm_tokens_out", sa.Integer(), nullable=True),
        sa.Column("created_at", sa.DateTime(timezone=True), nullable=False),
        sa.Column("updated_at", sa.DateTime(timezone=True), nullable=False),
    )
    op.create_index(
        "ix_schema_cache_lookup",
        "schema_cache",
        ["provider", "provider_version", "resource_type"],
        unique=True,
    )


def downgrade() -> None:
    op.drop_index("ix_schema_cache_lookup", table_name="schema_cache")
    op.drop_table("schema_cache")
