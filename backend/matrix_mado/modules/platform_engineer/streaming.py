"""SSE event format for Matrix AI conversations.

C3 streams a tiny event sequence per turn:

  • ``started``    — emitted immediately when the request hits the
                     router; carries the conversation_id + the
                     persisted user_message_id.
  • ``thinking``   — emitted before the LLM call (the agent is doing
                     work). Future commits can replace this with
                     token-level streaming once the OpenAI streaming
                     SDK is wired in.
  • ``final``      — the full hydrated 7-section response + telemetry.
  • ``error``      — anything that throws between started + final.

Same framing as ``modules/orchestration/streaming.py`` — one Pydantic
event model + ``format_sse()`` helper. Browsers consume via
``EventSource``.
"""
from __future__ import annotations

from datetime import UTC, datetime
from typing import Any, Literal

from pydantic import BaseModel, Field

EventType = Literal["started", "thinking", "final", "error"]


class Event(BaseModel):
    """One SSE event."""

    type: EventType
    ts: str = Field(default_factory=lambda: datetime.now(UTC).isoformat())
    payload: dict[str, Any] = Field(default_factory=dict)


def format_sse(event: Event) -> str:
    """Render one ``Event`` as an SSE message frame.

    The blank line at the end is part of the SSE spec — the browser
    treats it as the end-of-message marker."""
    return f"event: {event.type}\ndata: {event.model_dump_json()}\n\n"


def heartbeat() -> str:
    """Comment-line heartbeat. Used during long LLM waits to keep
    corporate proxies from buffering the stream."""
    return ": keep-alive\n\n"
