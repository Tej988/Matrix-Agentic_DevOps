"""L1 Agent request / response schemas."""
from __future__ import annotations

from pydantic import BaseModel, Field

from ..l1_ops.schemas import TicketContext, TriageResult


class L1AgentRequest(BaseModel):
    """Trigger an L1 Ops Agent run.

    `ticket` is the ServiceNow / Jira / synthetic incident the agent
    should triage. If omitted the router synthesises a demo ticket so
    the inbox loop is reachable without a real ServiceNow webhook.
    """

    ticket: TicketContext | None = None
    agent_run_id: str | None = None
    skip_sandbox: bool = False


class L1AgentResponse(BaseModel):
    """The runner's output. `approval_id` is the row the user should
    review in the Approval Inbox."""

    approval_id: str
    triage: TriageResult
    summary: str = Field(
        ...,
        description="One-line wrap-up the router echoes back to the UI.",
    )
