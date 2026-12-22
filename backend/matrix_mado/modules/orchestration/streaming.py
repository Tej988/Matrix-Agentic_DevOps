"""SSE event format for the L1 workflow orchestrator.

Server-Sent Events (SSE) is a one-way text/event-stream protocol where
the server pushes named events to a long-held HTTP connection. Each
event is framed as:

    event: <event_type>
    data: <json>
    \n

Browsers consume this via ``EventSource`` (or ``fetch`` + a stream
reader); our UI's ``agentic-runner`` is being refactored to read from
this stream in FE C6.

We model events as a single ``Event`` Pydantic class with a typed
``type`` enum + a free-form ``payload`` dict. The orchestrator yields
events; the router wraps each one in ``format_sse()`` and hands it
to FastAPI's ``StreamingResponse``.
"""
from __future__ import annotations

from datetime import UTC, datetime
from typing import Any, Literal

from pydantic import BaseModel, Field

EventType = Literal[
    # Lifecycle
    "run_started",        # emitted once at the top of run_workflow
    "run_completed",      # emitted once at the bottom on success
    "run_failed",         # emitted once at the bottom on hard failure
    # Per-step
    "step_started",       # right before a step executes
    "thinking",           # mid-step trace — e.g. "matching runbook…"
    "tool_use",           # before a tool dispatcher fires (AWS/Azure op)
    "step_completed",     # after a step's success/failure result is known
    # Approval gate
    "approval_required",  # blocks the orchestrator's poll loop
    "approval_decided",   # emitted once the approval row flips
]


class Event(BaseModel):
    """One SSE event, JSON-serialisable.

    ``payload`` is intentionally loose — different event types carry
    different shapes (a ``step_completed`` carries a result summary +
    cost; an ``approval_required`` carries the approval_id + action +
    args). The FE parses by ``type`` and trusts the payload accordingly.
    """

    type: EventType
    ts: str = Field(default_factory=lambda: datetime.now(UTC).isoformat())
    step_id: str | None = None
    payload: dict[str, Any] = Field(default_factory=dict)


def format_sse(event: Event) -> str:
    """Render one Event as an SSE message line.

    The blank line at the end is part of the SSE spec — it tells the
    browser the message is complete. Without it the client buffers
    indefinitely.
    """
    return f"event: {event.type}\ndata: {event.model_dump_json()}\n\n"


def heartbeat() -> str:
    """A no-op SSE comment line.

    Some corporate proxies buffer SSE streams unless they see traffic
    within ~15 seconds. Periodically yielding ``heartbeat()`` keeps the
    connection live during long approval-gate waits. Comments start
    with ``:`` and are ignored by browsers' ``EventSource`` parser.
    """
    return ": keep-alive\n\n"
