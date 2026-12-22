"""Matrix AI — Enterprise Platform Engineer HTTP surface.

Routes
------
- ``POST /api/matrix-ai/ask``                          — synchronous one-off (no thread)
- ``POST /api/matrix-ai/conversations``                — create a thread
- ``GET  /api/matrix-ai/conversations``                — list recent threads
- ``GET  /api/matrix-ai/conversations/{id}``           — thread + full message history
- ``POST /api/matrix-ai/conversations/{id}/messages``  — send a turn, SSE-stream the response
- ``DELETE /api/matrix-ai/conversations/{id}``         — soft-archive
- ``GET  /api/matrix-ai/tools``                        — tool registry

C3 changes
~~~~~~~~~~
The /ask path stays for the floating launcher's "Quick Ask" mode +
backward compatibility. The new conversations endpoints persist the
exchange to Postgres + stream the response via SSE so the panel can
animate "Matrix AI is reasoning…" while the LLM call is in flight,
and the user can resume threads across sessions.
"""
from __future__ import annotations

import logging
from collections.abc import Iterator
from datetime import UTC, datetime
from typing import Any, Literal


def _iso_utc(dt: datetime | None) -> str | None:
    """Serialize a datetime as ISO with an explicit UTC marker.

    SQLite strips ``tzinfo`` on store even when the column declares
    ``DateTime(timezone=True)`` — so values come back NAIVE. Calling
    ``.isoformat()`` directly then produces a string like
    ``2026-06-17T15:30:00`` that the browser interprets as LOCAL
    time, which makes a just-sent message look hours in the past
    for any user not on UTC. Anchor naive values to UTC before
    emitting so ``new Date(iso)`` round-trips correctly on the FE.
    """
    if dt is None:
        return None
    if dt.tzinfo is None:
        dt = dt.replace(tzinfo=UTC)
    return dt.isoformat()

from fastapi import APIRouter, Depends, HTTPException, Query
from fastapi.responses import StreamingResponse
from pydantic import BaseModel
from sqlalchemy.orm import Session as OrmSession

from ..db import get_db
from ..modules.platform_engineer import (
    TOOL_REGISTRY,
    Event,
    ImplementationStep,
    PlatformEngineerRequest,
    PlatformEngineerResponse,
    ToolSpec,
    format_sse,
    get_tool,
)
from ..modules.platform_engineer.agents.platform_engineer import run_platform_engineer
from ..modules.platform_engineer.schemas import ChatMessage, WorkspaceContext
from ..modules.platform_engineer.storage import (
    append_assistant_message,
    append_user_message,
    archive_conversation,
    create_approvals_for_message,
    create_conversation,
    decide_approval,
    get_approval,
    get_conversation,
    list_approvals_for_conversation,
    list_approvals_for_message,
    list_conversations,
    list_messages,
    record_execution,
)
from ._helpers import call_agent

log = logging.getLogger(__name__)

router = APIRouter(prefix="/api/matrix-ai", tags=["matrix-ai"])


# ─── Pydantic envelopes ──────────────────────────────────────────────


class HydratedStep(ImplementationStep):
    """Implementation step + the tool metadata resolved from the registry."""

    tool_label: str | None = None
    tool_description: str | None = None
    tool_risk_tier: Literal["read", "write", "approval"] | None = None


class ApprovalOut(BaseModel):
    """Approval row surfaced to the UI for the inline banner."""

    id: str
    conversation_id: str
    message_id: str
    step_index: int
    tool_id: str
    tool_args: list[dict]
    title: str
    rationale: str
    risk_tier: Literal["read", "write", "approval"]
    status: Literal["pending", "approved", "rejected", "executed", "failed"]
    decided_by: str | None = None
    decision_note: str | None = None
    decided_at: str | None = None
    executed_at: str | None = None
    execution_result: dict | None = None
    requested_at: str


class HydratedResponse(BaseModel):
    """Same shape as ``PlatformEngineerResponse`` + telemetry."""

    summary: str
    analysis: str
    risks: list[dict]
    recommended_action: str
    implementation_plan: list[HydratedStep]
    validation_steps: list[dict]
    rollback_plan: str
    model: str
    input_tokens: int
    output_tokens: int
    cost_usd: float


class CreateConversationRequest(BaseModel):
    project_id: str | None = None
    user_email: str | None = None
    active_module: str | None = None
    title: str | None = None


class ConversationSummary(BaseModel):
    """Lightweight projection — drives the launcher's history dropdown."""

    id: str
    project_id: str | None
    user_email: str | None
    title: str
    active_module: str | None
    last_message_at: str
    created_at: str
    archived: bool


class MessageOut(BaseModel):
    id: str
    sequence: int
    role: Literal["user", "assistant"]
    content: str
    response: HydratedResponse | None = None
    approvals: list[ApprovalOut] = []
    created_at: str


class ConversationDetail(BaseModel):
    conversation: ConversationSummary
    messages: list[MessageOut]


class DecideApprovalRequest(BaseModel):
    decision: Literal["approved", "rejected"]
    note: str | None = None


class RecordExecutionRequest(BaseModel):
    """Frontend reports the outcome of a client-side tool call.

    Architecture write tools execute in the browser (they mutate
    ``ui/lib/projects.ts`` state); the FE POSTs the result here so
    the audit trail closes."""

    ok: bool
    result: dict = {}


class PostMessageRequest(BaseModel):
    """One user turn against an existing conversation.

    ``context`` is the workspace context snapshot at send-time; the
    server uses it both for grounding the LLM call AND for keeping
    the conversation's ``active_module`` fresh. The full message
    history is loaded from the DB so the client doesn't need to
    re-send prior turns.
    """

    content: str
    context: WorkspaceContext


# ─── Helpers ────────────────────────────────────────────────────────


def _hydrate_response(resp: PlatformEngineerResponse, usage_model: str, usage) -> HydratedResponse:
    """Resolve each step's tool id against the registry + attach telemetry."""
    hydrated_steps: list[HydratedStep] = []
    for step in resp.implementation_plan:
        meta = get_tool(step.tool)
        hydrated_steps.append(
            HydratedStep(
                title=step.title,
                tool=step.tool,
                rationale=step.rationale,
                side_effect=step.side_effect,
                tool_args=step.tool_args,
                tool_label=meta["label"] if meta else None,
                tool_description=meta["description"] if meta else None,
                tool_risk_tier=meta["risk_tier"] if meta else None,
            )
        )
    return HydratedResponse(
        summary=resp.summary,
        analysis=resp.analysis,
        risks=[r.model_dump() for r in resp.risks],
        recommended_action=resp.recommended_action,
        implementation_plan=hydrated_steps,
        validation_steps=[v.model_dump() for v in resp.validation_steps],
        rollback_plan=resp.rollback_plan,
        model=usage_model,
        input_tokens=usage.input_tokens,
        output_tokens=usage.output_tokens,
        cost_usd=usage.cost_usd,
    )


def _convo_to_summary(convo) -> ConversationSummary:
    return ConversationSummary(
        id=convo.id,
        project_id=convo.project_id,
        user_email=convo.user_email,
        title=convo.title,
        active_module=convo.active_module,
        last_message_at=_iso_utc(convo.last_message_at) or "",
        created_at=_iso_utc(convo.created_at) or "",
        archived=convo.archived_at is not None,
    )


def _approval_to_out(row) -> ApprovalOut:
    return ApprovalOut(
        id=row.id,
        conversation_id=row.conversation_id,
        message_id=row.message_id,
        step_index=row.step_index,
        tool_id=row.tool_id,
        tool_args=list(row.tool_args_json or []),
        title=row.title,
        rationale=row.rationale,
        risk_tier=row.risk_tier,
        status=row.status,
        decided_by=row.decided_by,
        decision_note=row.decision_note,
        decided_at=_iso_utc(row.decided_at),
        executed_at=_iso_utc(row.executed_at),
        execution_result=row.execution_result_json,
        requested_at=_iso_utc(row.requested_at) or "",
    )


def _message_to_out(msg, db: OrmSession | None = None) -> MessageOut:
    response: HydratedResponse | None = None
    if msg.response_json is not None:
        try:
            response = HydratedResponse.model_validate(msg.response_json)
        except Exception:  # pragma: no cover — corrupted row tolerated
            response = None
    approvals: list[ApprovalOut] = []
    if db is not None and msg.role == "assistant":
        approvals = [_approval_to_out(r) for r in list_approvals_for_message(db, msg.id)]
    return MessageOut(
        id=msg.id,
        sequence=msg.sequence,
        role=msg.role,
        content=msg.content,
        response=response,
        approvals=approvals,
        created_at=_iso_utc(msg.created_at) or "",
    )


# ─── Synchronous one-off (unchanged from C2) ────────────────────────


@router.post("/ask", response_model=HydratedResponse)
def post_ask(req: PlatformEngineerRequest) -> HydratedResponse:
    """One-shot ask. No persistence, no SSE. Used by the launcher's
    Quick Ask path + any caller that doesn't want a thread."""
    resp, usage = call_agent(
        run_platform_engineer,
        req,
        agent_label="Matrix AI Platform Engineer",
    )
    return _hydrate_response(resp, usage.model, usage)


# ─── Conversation CRUD ──────────────────────────────────────────────


@router.post("/conversations", response_model=ConversationSummary)
def post_conversation(
    req: CreateConversationRequest,
    db: OrmSession = Depends(get_db),
) -> ConversationSummary:
    convo = create_conversation(
        db,
        project_id=req.project_id,
        user_email=req.user_email,
        active_module=req.active_module,
        title=req.title or "New conversation",
    )
    return _convo_to_summary(convo)


@router.get("/conversations", response_model=list[ConversationSummary])
def get_conversations(
    project_id: str | None = Query(default=None),
    user_email: str | None = Query(default=None),
    include_archived: bool = Query(default=False),
    limit: int = Query(default=50, ge=1, le=200),
    db: OrmSession = Depends(get_db),
) -> list[ConversationSummary]:
    convos = list_conversations(
        db,
        project_id=project_id,
        user_email=user_email,
        include_archived=include_archived,
        limit=limit,
    )
    return [_convo_to_summary(c) for c in convos]


@router.get("/conversations/{conversation_id}", response_model=ConversationDetail)
def get_conversation_detail(
    conversation_id: str,
    db: OrmSession = Depends(get_db),
) -> ConversationDetail:
    convo = get_conversation(db, conversation_id)
    if convo is None:
        raise HTTPException(status_code=404, detail="Conversation not found")
    msgs = list_messages(db, conversation_id)
    return ConversationDetail(
        conversation=_convo_to_summary(convo),
        messages=[_message_to_out(m, db) for m in msgs],
    )


@router.delete("/conversations/{conversation_id}", response_model=ConversationSummary)
def delete_conversation(
    conversation_id: str,
    db: OrmSession = Depends(get_db),
) -> ConversationSummary:
    convo = archive_conversation(db, conversation_id)
    if convo is None:
        raise HTTPException(status_code=404, detail="Conversation not found")
    return _convo_to_summary(convo)


# ─── SSE streaming turn ─────────────────────────────────────────────


@router.post("/conversations/{conversation_id}/messages")
def post_message(
    conversation_id: str,
    req: PostMessageRequest,
    db: OrmSession = Depends(get_db),
) -> StreamingResponse:
    """Send one user turn against an existing conversation.

    Persists the user turn immediately, then streams an SSE sequence:

      • ``started``  — conversation_id + user_message_id
      • ``thinking`` — emitted before the LLM call
      • ``final``    — the full hydrated 7-section response + the
                       newly-inserted assistant_message_id
      • ``error``    — on any exception path

    The LLM call is synchronous inside the generator — true token
    streaming arrives once the OpenAI streaming SDK is wired in.
    For now the value is: heartbeat + clean event framing + the
    plumbing already in place for the token path.
    """
    convo = get_conversation(db, conversation_id)
    if convo is None:
        raise HTTPException(status_code=404, detail="Conversation not found")

    # Persist the user turn before opening the stream so a client
    # disconnect mid-LLM doesn't lose the question.
    user_msg = append_user_message(db, conversation_id, req.content)

    # Keep ``active_module`` fresh — useful for the recent-threads UI
    # which shows the module the user was in when they asked.
    if req.context.active_module and convo.active_module != req.context.active_module:
        convo.active_module = req.context.active_module
        db.commit()

    # Load the full message history so the agent sees prior turns —
    # the client doesn't re-send them.
    history_msgs = list_messages(db, conversation_id)
    chat_history = [
        ChatMessage(role=m.role, content=m.content) for m in history_msgs
    ]

    agent_request = PlatformEngineerRequest(
        messages=chat_history,
        context=req.context,
    )

    def event_stream() -> Iterator[str]:
        # ``started`` — UI uses this to swap in the conversation id +
        # render the user message immediately, even before the LLM
        # responds.
        yield format_sse(Event(
            type="started",
            payload={
                "conversation_id": conversation_id,
                "user_message_id": user_msg.id,
                "user_sequence": user_msg.sequence,
            },
        ))

        # ``thinking`` — the panel renders an animated reasoning
        # indicator. One pre-call event is enough for C3; a follow-up
        # commit can multiplex token-level events while the LLM runs.
        yield format_sse(Event(
            type="thinking",
            payload={"message": "Matrix AI is reasoning through your question…"},
        ))

        try:
            resp, usage = run_platform_engineer(agent_request)
        except Exception as e:  # pragma: no cover — wire-up safety net
            log.exception("matrix_ai.stream.failed")
            yield format_sse(Event(
                type="error",
                payload={"message": f"Matrix AI failed: {e}"},
            ))
            return

        hydrated = _hydrate_response(resp, usage.model, usage)

        # Persist the assistant turn so a later GET returns the full
        # response — important for replay + audit.
        assistant_msg = append_assistant_message(
            db,
            conversation_id,
            summary=hydrated.summary,
            response=hydrated.model_dump(),
            model=hydrated.model,
            input_tokens=hydrated.input_tokens,
            output_tokens=hydrated.output_tokens,
            cost_usd=hydrated.cost_usd,
        )

        # Open one approval row per write/approval-tier step. The
        # frontend renders an inline Approve / Reject banner per row
        # and POSTs the decision to /approvals/{id}/decide.
        approval_rows = create_approvals_for_message(
            db,
            conversation_id=conversation_id,
            message_id=assistant_msg.id,
            implementation_plan=[s.model_dump() for s in hydrated.implementation_plan],
        )

        yield format_sse(Event(
            type="final",
            payload={
                "assistant_message_id": assistant_msg.id,
                "assistant_sequence": assistant_msg.sequence,
                "response": hydrated.model_dump(),
                "approvals": [_approval_to_out(r).model_dump() for r in approval_rows],
            },
        ))

    return StreamingResponse(
        event_stream(),
        media_type="text/event-stream",
        # Disable proxy buffering so events flush as they're written.
        headers={
            "Cache-Control": "no-cache",
            "X-Accel-Buffering": "no",
        },
    )


# ─── Approvals — decide + record execution ──────────────────────────


@router.get("/approvals", response_model=list[ApprovalOut])
def get_approvals(
    conversation_id: str = Query(...),
    status: str | None = Query(default=None),
    db: OrmSession = Depends(get_db),
) -> list[ApprovalOut]:
    rows = list_approvals_for_conversation(db, conversation_id, status=status)
    return [_approval_to_out(r) for r in rows]


@router.post("/approvals/{approval_id}/decide", response_model=ApprovalOut)
def post_decide_approval(
    approval_id: str,
    req: DecideApprovalRequest,
    db: OrmSession = Depends(get_db),
) -> ApprovalOut:
    """Flip a pending approval to approved or rejected.

    Idempotent — re-deciding a row that's already approved/rejected
    returns the existing state without changing it. The frontend
    executor only runs when ``decision="approved"`` AND the row was
    actually pending; the response indicates which case applied.
    """
    row = get_approval(db, approval_id)
    if row is None:
        raise HTTPException(status_code=404, detail="Approval not found")
    updated = decide_approval(
        db, approval_id, decision=req.decision, note=req.note
    )
    return _approval_to_out(updated or row)


@router.post("/approvals/{approval_id}/execution", response_model=ApprovalOut)
def post_record_execution(
    approval_id: str,
    req: RecordExecutionRequest,
    db: OrmSession = Depends(get_db),
) -> ApprovalOut:
    """Record the outcome of a client-side tool run.

    The frontend's tool executor calls this after running an
    architecture mutation locally — ``ok=True`` if the mutation
    landed, ``False`` with details in ``result`` otherwise. Closes
    the audit trail."""
    row = get_approval(db, approval_id)
    if row is None:
        raise HTTPException(status_code=404, detail="Approval not found")
    updated = record_execution(db, approval_id, ok=req.ok, result=req.result)
    return _approval_to_out(updated or row)


# ─── Tool registry (unchanged from C2) ──────────────────────────────


@router.get("/tools", response_model=list[ToolSpec])
def list_tools() -> list[ToolSpec]:
    return TOOL_REGISTRY
