"""Per-project Terraform state-backend config.

Revision ID: 0013
Revises: 0012
Create Date: 2026-06-23

Adds the ``projects.state_backend_config_json`` JSON column — the
``StateBackendConfig`` dict the customer chose (or that MATRIX
bootstrapped) for the Azure Storage Account hosting this project's
terraform state. Nullable until the first deploy picks / creates a
backend; subsequent deploys read this column and inject the matching
``backend.tf`` into the executor workdir.

Mirrors the 0011 cadence: small additive change, no server_default,
``with op.batch_alter_table`` so SQLite can do it via copy-and-swap.
"""
from __future__ import annotations

from collections.abc import Sequence

import sqlalchemy as sa
from alembic import op

revision: str = "0013"
down_revision: str | None = "0012"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None


def upgrade() -> None:
    with op.batch_alter_table("projects") as batch:
        batch.add_column(
            sa.Column(
                "state_backend_config_json",
                sa.JSON(),
                nullable=True,
                comment=(
                    "StateBackendConfig dict — Azure Storage Account hosting "
                    "terraform state. None until first deploy."
                ),
            )
        )


def downgrade() -> None:
    with op.batch_alter_table("projects") as batch:
        batch.drop_column("state_backend_config_json")
