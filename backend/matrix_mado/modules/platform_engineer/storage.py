"""Thin storage helpers for Matrix AI conversations + messages.

Same pattern as ``modules/l1_ops/storage.py`` and
``modules/projects/storage.py`` — these functions own SELECT / INSERT /
UPDATE on the ORM models; the router stays a one-liner per endpoint."""
from __future__ import annotations

from datetime import UTC, datetime
from typing import Any

from sqlalchemy import select
from sqlalchemy.orm import Session as OrmSession

from ...db import MatrixApproval, MatrixConversation, MatrixMessage


# ─── Conversations ───────────────────────────────────────────────────


def create_conversation(
    db: OrmSession,
    *,
    project_id: str | None,
    user_email: str | None,
    active_module: str | None,
    title: str = "New conversation",
) -> MatrixConversation:
    """Insert a new conversation row + return it."""
    convo = MatrixConversation(
        project_id=project_id,
        user_email=user_email,
        active_module=active_module,
        title=title[:255] if title else "New conversation",
    )
    db.add(convo)
    db.commit()
    db.refresh(convo)
    return convo


def get_conversation(db: OrmSession, conversation_id: str) -> MatrixConversation | None:
    return db.get(MatrixConversation, conversation_id)


def list_conversations(
    db: OrmSession,
    *,
    project_id: str | None,
    user_email: str | None,
    include_archived: bool = False,
    limit: int = 50,
) -> list[MatrixConversation]:
    """Recent conversations, newest first.

    Filters by project + user when supplied; both ``None`` returns the
    most recent global threads (admin / cross-project view). Archived
    threads are hidden unless explicitly asked for.
    """
    stmt = select(MatrixConversation)
    if project_id is not None:
        stmt = stmt.where(MatrixConversation.project_id == project_id)
    if user_email is not None:
        stmt = stmt.where(MatrixConversation.user_email == user_email)
    if not include_archived:
        stmt = stmt.where(MatrixConversation.archived_at.is_(None))
    stmt = stmt.order_by(MatrixConversation.last_message_at.desc()).limit(limit)
    return list(db.execute(stmt).scalars().all())


def archive_conversation(db: OrmSession, conversation_id: str) -> MatrixConversation | None:
    """Soft-delete a conversation. Returns the row or None if missing."""
    convo = db.get(MatrixConversation, conversation_id)
    if convo is None:
        return None
    convo.archived_at = datetime.now(UTC)
    db.commit()
    db.refresh(convo)
    return convo


def update_conversation_title(
    db: OrmSession, conversation_id: str, title: str
) -> MatrixConversation | None:
    convo = db.get(MatrixConversation, conversation_id)
    if convo is None:
        return None
    convo.title = title[:255]
    db.commit()
    db.refresh(convo)
    return convo


# ─── Messages ────────────────────────────────────────────────────────


def list_messages(db: OrmSession, conversation_id: str) -> list[MatrixMessage]:
    stmt = (
        select(MatrixMessage)
        .where(MatrixMessage.conversation_id == conversation_id)
        .order_by(MatrixMessage.sequence.asc())
    )
    return list(db.execute(stmt).scalars().all())


def _next_sequence(db: OrmSession, conversation_id: str) -> int:
    """Pick the next sequence number for a conversation. 1-based."""
    last = db.execute(
        select(MatrixMessage.sequence)
        .where(MatrixMessage.conversation_id == conversation_id)
        .order_by(MatrixMessage.sequence.desc())
        .limit(1)
    ).scalar_one_or_none()
    return (last or 0) + 1


def append_user_message(
    db: OrmSession, conversation_id: str, content: str
) -> MatrixMessage:
    """Append a user turn + bump the conversation's last_message_at.

    Auto-titles the conversation from this message if the title is
    still the default ``"New conversation"`` and this is the first
    user message in the thread. Truncated to 120 chars at a word
    boundary so the dropdown list stays scannable.
    """
    seq = _next_sequence(db, conversation_id)
    msg = MatrixMessage(
        conversation_id=conversation_id,
        sequence=seq,
        role="user",
        content=content,
    )
    db.add(msg)
    _touch_conversation(db, conversation_id, content if seq == 1 else None)
    db.commit()
    db.refresh(msg)
    return msg


def append_assistant_message(
    db: OrmSession,
    conversation_id: str,
    *,
    summary: str,
    response: dict[str, Any],
    model: str,
    input_tokens: int,
    output_tokens: int,
    cost_usd: float,
) -> MatrixMessage:
    """Append an assistant turn carrying the full 7-section response."""
    seq = _next_sequence(db, conversation_id)
    msg = MatrixMessage(
        conversation_id=conversation_id,
        sequence=seq,
        role="assistant",
        content=summary,
        response_json=response,
        model=model,
        input_tokens=input_tokens,
        output_tokens=output_tokens,
        cost_usd=cost_usd,
    )
    db.add(msg)
    _touch_conversation(db, conversation_id, None)
    db.commit()
    db.refresh(msg)
    return msg


def _touch_conversation(
    db: OrmSession, conversation_id: str, auto_title: str | None
) -> None:
    """Bump ``last_message_at`` + auto-title if this is turn 1.

    Caller must commit; this helper only mutates the row in-session
    so the message + conversation update land in one transaction."""
    convo = db.get(MatrixConversation, conversation_id)
    if convo is None:
        return
    now = datetime.now(UTC)
    convo.last_message_at = now
    convo.updated_at = now
    if auto_title and (not convo.title or convo.title == "New conversation"):
        convo.title = _derive_title(auto_title)


def _derive_title(text: str, max_len: int = 120) -> str:
    """First non-empty line, truncated at a word boundary."""
    line = next(
        (chunk.strip() for chunk in text.splitlines() if chunk.strip()),
        text.strip() or "New conversation",
    )
    if len(line) <= max_len:
        return line
    cut = line[: max_len].rsplit(" ", 1)[0].rstrip(",.;:!?-")
    return f"{cut}…"


# ─── Approvals ───────────────────────────────────────────────────────


def create_approvals_for_message(
    db: OrmSession,
    *,
    conversation_id: str,
    message_id: str,
    implementation_plan: list[dict[str, Any]],
) -> list[MatrixApproval]:
    """Insert one approval row per write/approval-tier step.

    Read-tier and advisory steps don't create approvals (they
    auto-run client-side). Called inside the same SSE transaction
    that persists the assistant message so the rows are available
    the moment the ``final`` event lands.
    """
    rows: list[MatrixApproval] = []
    for idx, step in enumerate(implementation_plan):
        tier = step.get("side_effect") or step.get("tool_risk_tier")
        if tier not in ("write", "approval"):
            continue
        row = MatrixApproval(
            conversation_id=conversation_id,
            message_id=message_id,
            step_index=idx,
            tool_id=step.get("tool", "advisory"),
            tool_args_json=step.get("tool_args", []),
            title=str(step.get("title", ""))[:512],
            rationale=str(step.get("rationale", "")),
            risk_tier=tier,
        )
        db.add(row)
        rows.append(row)
    if rows:
        db.commit()
        for r in rows:
            db.refresh(r)
    return rows


def list_approvals_for_message(
    db: OrmSession, message_id: str
) -> list[MatrixApproval]:
    stmt = (
        select(MatrixApproval)
        .where(MatrixApproval.message_id == message_id)
        .order_by(MatrixApproval.step_index.asc())
    )
    return list(db.execute(stmt).scalars().all())


def list_approvals_for_conversation(
    db: OrmSession, conversation_id: str, *, status: str | None = None
) -> list[MatrixApproval]:
    stmt = select(MatrixApproval).where(
        MatrixApproval.conversation_id == conversation_id
    )
    if status:
        stmt = stmt.where(MatrixApproval.status == status)
    stmt = stmt.order_by(MatrixApproval.requested_at.asc())
    return list(db.execute(stmt).scalars().all())


def get_approval(db: OrmSession, approval_id: str) -> MatrixApproval | None:
    return db.get(MatrixApproval, approval_id)


def decide_approval(
    db: OrmSession,
    approval_id: str,
    *,
    decision: str,
    decided_by: str | None = None,
    note: str | None = None,
) -> MatrixApproval | None:
    """Flip a pending approval to approved/rejected.

    Returns the updated row or ``None`` if it's missing. A row that's
    already decided is a no-op (idempotent) — we return it as-is."""
    row = db.get(MatrixApproval, approval_id)
    if row is None:
        return None
    if row.status not in ("pending",):
        return row
    if decision not in ("approved", "rejected"):
        return row
    row.status = decision
    row.decided_at = datetime.now(UTC)
    row.decided_by = decided_by
    row.decision_note = note
    db.commit()
    db.refresh(row)
    return row


def record_execution(
    db: OrmSession,
    approval_id: str,
    *,
    ok: bool,
    result: dict[str, Any],
) -> MatrixApproval | None:
    """Mark an approval as executed / failed + store the result.

    Called by the frontend after running a client-side tool, OR by
    the backend tool-executor when one lands. The audit trail is
    closed once this lands."""
    row = db.get(MatrixApproval, approval_id)
    if row is None:
        return None
    row.status = "executed" if ok else "failed"
    row.executed_at = datetime.now(UTC)
    row.execution_result_json = result
    db.commit()
    db.refresh(row)
    return row
