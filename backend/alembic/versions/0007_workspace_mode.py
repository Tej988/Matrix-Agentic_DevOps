"""Workspace mode — Build / Operate / Hybrid split.

Revision ID: 0007
Revises: 0006
Create Date: 2026-05-30

Adds the ``workspaces.mode`` column so a workspace can be tagged as a
greenfield/build workspace, a brownfield/operate (IT4IT) workspace, or
hybrid. The mode drives:

  • which modules render in the sidebar
  • which Matrix AI persona answers (Principal Engineer vs SRE Responder)
  • which Command Center home layout shows
  • whether webhook intake is enabled

Nullable so existing workspaces stay valid (treated as ``hybrid`` by
the frontend until the user picks a mode in settings)."""
from __future__ import annotations

from collections.abc import Sequence

import sqlalchemy as sa
from alembic import op

revision: str = "0007"
down_revision: str | None = "0006"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None


def upgrade() -> None:
    with op.batch_alter_table("workspaces") as batch:
        batch.add_column(
            sa.Column(
                "mode",
                sa.String(length=16),
                nullable=True,
                comment="build | operate | hybrid",
            )
        )


def downgrade() -> None:
    with op.batch_alter_table("workspaces") as batch:
        batch.drop_column("mode")
