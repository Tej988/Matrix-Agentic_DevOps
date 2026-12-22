"""IaC Assistant HTTP surface.

POST /api/iac-assistant/chat  →  IacChatResponse (assistant message + edits)

Single endpoint for now. The Composer's chat panel posts the current bundle +
conversation here; the agent returns a textual response with zero-or-more
concrete edit suggestions. The MCP server endpoint (P1) will reuse the same
agent behind an MCP resource/tool surface so external Claude Code clients
can connect.

Stays stateless per the standing convention: a broken assistant only takes
itself down, never the rest of the module.
"""
from __future__ import annotations

from fastapi import APIRouter

from ..modules.iac_assistant.agents.assistant import chat
from ..modules.iac_assistant.schemas import IacChatRequest, IacChatResponse
from ._helpers import call_agent

router = APIRouter(prefix="/api/iac-assistant", tags=["iac-assistant"])


@router.post("/chat", response_model=IacChatResponse)
def post_chat(req: IacChatRequest) -> IacChatResponse:
    """Run the IaC Assistant against the active bundle + conversation."""
    response, _usage = call_agent(chat, req, agent_label="IaC assistant")
    return response
