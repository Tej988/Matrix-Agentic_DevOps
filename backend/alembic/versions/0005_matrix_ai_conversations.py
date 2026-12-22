"""Matrix AI — persisted conversations + messages.

Revision ID: 0005
Revises: 0004
Create Date: 2026-05-30

Two tables back the Matrix AI Platform Engineer chat:

- ``matrix_conversations`` — one thread the user can resume across
  sessions, scoped optionally to a project + a user. Title is
  auto-derived from the first user message (truncated to 120 chars).
- ``matrix_messages`` — one row per turn. User turns carry plain
  ``content``; assistant turns also store the full 7-section
  structured response as ``response_json`` so replay + audit work
  without re-running the LLM.

Schema choices match the rest of the L1-ops + projects migrations:
- UUIDv4 hex ids for cross-engine portability.
- ``response_json`` holds the structured payload verbatim — agent
  output schema evolves freely without a migration.
- (conversation_id, sequence) indexed so the chat panel renders in
  order without a SORT BY against the timestamp.
- Foreign-key relationships are enforced at the application layer
  (same pattern as projects ↔ workspaces) so the migration runs the
  same on SQLite (dev) + Postgres (prod).
"""
from __future__ import annotations

from collections.abc import Sequence

import sqlalchemy as sa
from alembic import op

revision: str = "0005"
down_revision: str | None = "0004"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None


def upgrade() -> None:
    op.create_table(
        "matrix_conversations",
        sa.Column("id", sa.String(length=32), primary_key=True),
        sa.Column("project_id", sa.String(length=64), nullable=True),
        sa.Column("user_email", sa.String(length=255), nullable=True),
        sa.Column("title", sa.String(length=255), nullable=False, server_default="New conversation"),
        sa.Column("active_module", sa.String(length=64), nullable=True),
        sa.Column("archived_at", sa.DateTime(timezone=True), nullable=True),
        sa.Column("last_message_at", sa.DateTime(timezone=True), nullable=False),
        sa.Column("created_at", sa.DateTime(timezone=True), nullable=False),
        sa.Column("updated_at", sa.DateTime(timezone=True), nullable=False),
    )
    op.create_index(
        "ix_matrix_conversations_project_user",
        "matrix_conversations",
        ["project_id", "user_email"],
    )
    op.create_index(
        "ix_matrix_conversations_last_message",
        "matrix_conversations",
        ["last_message_at"],
    )

    op.create_table(
        "matrix_messages",
        sa.Column("id", sa.String(length=32), primary_key=True),
        sa.Column("conversation_id", sa.String(length=32), nullable=False),
        sa.Column("sequence", sa.Integer(), nullable=False),
        sa.Column("role", sa.String(length=16), nullable=False),
        sa.Column("content", sa.Text(), nullable=False),
        sa.Column("response_json", sa.JSON(), nullable=True),
        sa.Column("model", sa.String(length=64), nullable=True),
        sa.Column("input_tokens", sa.Integer(), nullable=False, server_default="0"),
        sa.Column("output_tokens", sa.Integer(), nullable=False, server_default="0"),
        sa.Column("cost_usd", sa.Float(), nullable=False, server_default="0"),
        sa.Column("created_at", sa.DateTime(timezone=True), nullable=False),
    )
    op.create_index(
        "ix_matrix_messages_conversation_sequence",
        "matrix_messages",
        ["conversation_id", "sequence"],
        unique=True,
    )


def downgrade() -> None:
    op.drop_index(
        "ix_matrix_messages_conversation_sequence", table_name="matrix_messages"
    )
    op.drop_table("matrix_messages")
    op.drop_index(
        "ix_matrix_conversations_last_message", table_name="matrix_conversations"
    )
    op.drop_index(
        "ix_matrix_conversations_project_user", table_name="matrix_conversations"
    )
    op.drop_table("matrix_conversations")
