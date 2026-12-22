"""Shift Reporter agent.

Generates the end-of-shift hand-off note for a follow-the-sun L1 team.
The agent sees a structured summary of every ticket the engineer
touched + the shift's duration; it returns a markdown hand-off ready
to publish to Slack / ServiceNow verbatim.

Usage:
    from matrix_mado.modules.l1_ops.agents.shift_reporter import write_shift_report

    report, usage = write_shift_report(
        engineer_handle="alice@example.com",
        duration_text="8h 12m",
        tickets=[...],
        publishes_to=["slack", "servicenow"],
    )
    print(report.summary_markdown)
"""
from __future__ import annotations

from collections.abc import Sequence

from ....core import load_prompt, run_structured_agent
from ....llm import LLMUsage
from ....settings import settings
from ..schemas import ShiftReport, ShiftTicketSummary

_SYSTEM_PROMPT = load_prompt(__file__, "shift_reporter")


def write_shift_report(
    *,
    engineer_handle: str,
    duration_text: str,
    tickets: Sequence[ShiftTicketSummary],
    publishes_to: Sequence[str] = (),
) -> tuple[ShiftReport, LLMUsage]:
    """Compose the end-of-shift markdown hand-off report.

    `publishes_to` informs tone — Slack-only reports can be more
    informal than ones that also land in ServiceNow's audit record.
    """
    tickets_block = "\n".join(
        f"  - id={t.ticket_id} · {t.severity} · {t.final_status} · {t.title}\n"
        f"    outcome: {t.outcome}"
        for t in tickets
    ) or "  (no tickets touched this shift)"

    user_message = (
        f"Engineer: @{engineer_handle}\n"
        f"Shift duration: {duration_text}\n"
        f"Publishes to: {', '.join(publishes_to) or '(none specified)'}\n\n"
        f"Tickets touched this shift ({len(tickets)}):\n"
        f"{tickets_block}\n\n"
        "Produce a ShiftReport per the schema."
    )

    return run_structured_agent(
        model=settings.agent_shift_reporter_model,
        system_prompt=_SYSTEM_PROMPT,
        user_message=user_message,
        response_model=ShiftReport,
        schema_name="ShiftReport",
        max_tokens=2500,
        temperature=0.3,
    )
