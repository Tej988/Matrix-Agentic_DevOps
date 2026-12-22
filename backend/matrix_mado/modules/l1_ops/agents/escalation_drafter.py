"""Escalation Drafter agent.

Composes a send-ready escalation note when L1 couldn't resolve the
incident. The drafter sees the full run history (every step that was
tried + outcome) plus the triage verdict, so the L2/L3 page contains
everything they need to pick the ticket up without back-and-forth.

Usage:
    from matrix_mado.modules.l1_ops.agents.escalation_drafter import draft_escalation

    draft, usage = draft_escalation(ticket, triage, run_history, tier="L2")
    print(draft.subject)
    print(draft.body_markdown)
"""
from __future__ import annotations

from ....core import load_prompt, run_structured_agent
from ....llm import LLMUsage
from ....settings import settings
from ..schemas import (
    EscalationDraft,
    EscalationTier,
    RunHistoryEvent,
    TicketContext,
    TriageResult,
)

_SYSTEM_PROMPT = load_prompt(__file__, "escalation_drafter")


def draft_escalation(
    ticket: TicketContext,
    triage: TriageResult,
    run_history: list[RunHistoryEvent],
    tier: EscalationTier = "L2",
) -> tuple[EscalationDraft, LLMUsage]:
    """Draft an L2/L3/vendor escalation note for a ticket L1 couldn't close."""
    history_block = "\n".join(
        f"  - {ev.ts} · step={ev.step_id} · {ev.status} · {ev.summary}"
        for ev in run_history
    ) or "  (no steps were run before escalating)"

    user_message = (
        "Incident ticket:\n"
        f"```json\n{ticket.model_dump_json(indent=2)}\n```\n\n"
        "Triage verdict:\n"
        f"```json\n{triage.model_dump_json(indent=2)}\n```\n\n"
        f"Run history ({len(run_history)} events):\n"
        f"{history_block}\n\n"
        f"Target escalation tier: {tier}\n\n"
        "Produce an EscalationDraft per the schema."
    )

    return run_structured_agent(
        model=settings.agent_escalation_drafter_model,
        system_prompt=_SYSTEM_PROMPT,
        user_message=user_message,
        response_model=EscalationDraft,
        schema_name="EscalationDraft",
        max_tokens=2500,
        temperature=0.2,
    )
