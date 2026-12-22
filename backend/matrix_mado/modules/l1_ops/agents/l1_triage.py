"""L1 Triage agent.

Classifies an inbound incident ticket, matches it against the runbook
catalog, drafts RCA hypotheses, and suggests an immediate mitigation.

Usage:
    from matrix_mado.modules.l1_ops.agents.l1_triage import triage_ticket

    triage, usage = triage_ticket(ticket_context, runbook_catalog)
    print(triage.severity_recommendation, triage.category)
    print(triage.immediate_mitigation)

The agent never invents runbooks — `runbook_catalog` is the canonical
list from Postgres. The Triage agent's matches are *recommendations*;
the L1 picks one (or none) from the UI.
"""
from __future__ import annotations

from ....core import load_prompt, run_structured_agent
from ....llm import LLMUsage
from ....settings import settings
from ..schemas import RunbookCatalogEntry, TicketContext, TriageResult

_SYSTEM_PROMPT = load_prompt(__file__, "l1_triage")


def triage_ticket(
    ticket: TicketContext,
    runbook_catalog: list[RunbookCatalogEntry],
) -> tuple[TriageResult, LLMUsage]:
    """Run the L1 Triage agent against one ticket + the runbook catalog."""
    catalog_json = "\n".join(
        f"  - id={rb.id} · {rb.cloud} · {rb.category} · {rb.severity_hint} · {rb.title} — {rb.one_liner}"
        for rb in runbook_catalog
    ) or "  (no runbooks available)"

    user_message = (
        "Incident ticket:\n"
        f"```json\n{ticket.model_dump_json(indent=2)}\n```\n\n"
        f"Available runbook catalog ({len(runbook_catalog)} runbooks):\n"
        f"{catalog_json}\n\n"
        "Produce a TriageResult per the schema."
    )

    return run_structured_agent(
        model=settings.agent_l1_triage_model,
        system_prompt=_SYSTEM_PROMPT,
        user_message=user_message,
        response_model=TriageResult,
        schema_name="TriageResult",
        max_tokens=2500,
        temperature=0.2,
    )
