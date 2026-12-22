"""Runbook Executor agent.

Given a runbook step + the ticket context, plans how to execute the
step: which tool to call, what args, whether it needs an approval gate,
what success looks like.

The orchestrator (BE C3) takes the returned `RunbookStepPlan.decision`
and either fires the tool immediately (`auto_run`), opens an approval
row (`needs_approval`), or marks the step skipped/blocked. The agent
itself does NOT execute anything — the SDK wrappers in BE C4 do.

Usage:
    from matrix_mado.modules.l1_ops.agents.runbook_executor import plan_runbook_step

    plan, usage = plan_runbook_step(ticket_context, step_context, prior_results=[...])
"""
from __future__ import annotations

from ....core import load_prompt, run_structured_agent
from ....llm import LLMUsage
from ....settings import settings
from ..schemas import (
    RunbookStepContext,
    RunbookStepPlan,
    RunHistoryEvent,
    TicketContext,
)

_SYSTEM_PROMPT = load_prompt(__file__, "runbook_executor")


def plan_runbook_step(
    ticket: TicketContext,
    step: RunbookStepContext,
    prior_results: list[RunHistoryEvent] | None = None,
) -> tuple[RunbookStepPlan, LLMUsage]:
    """Plan one step of a runbook for one incident.

    `prior_results` lets the agent see what's already happened — if
    step 2's `expected_signal` failed, step 3 can decide to skip rather
    than charging ahead.
    """
    prior_block = ""
    if prior_results:
        prior_block = "\n\nPrior step outcomes:\n" + "\n".join(
            f"  - step={ev.step_id} status={ev.status} · {ev.summary}"
            for ev in prior_results
        )

    user_message = (
        "Ticket context:\n"
        f"```json\n{ticket.model_dump_json(indent=2)}\n```\n\n"
        "Step to plan:\n"
        f"```json\n{step.model_dump_json(indent=2)}\n```"
        f"{prior_block}\n\n"
        "Produce a RunbookStepPlan per the schema."
    )

    return run_structured_agent(
        model=settings.agent_runbook_executor_model,
        system_prompt=_SYSTEM_PROMPT,
        user_message=user_message,
        response_model=RunbookStepPlan,
        schema_name="RunbookStepPlan",
        max_tokens=1500,
        temperature=0.1,  # we want deterministic, conservative planning
    )
