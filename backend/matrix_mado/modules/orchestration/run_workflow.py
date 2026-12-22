"""Custom-workflow orchestrator — the engine that runs a ``WorkflowDefinition``
end-to-end, yields SSE events, and pauses on approval gates.

The orchestrator is a **generator function** (``Iterator[Event]``) rather
than an async coroutine. SSE is naturally a "yield from a synchronous
loop" shape; FastAPI's ``StreamingResponse`` accepts a sync iterator
and pumps it on a thread, which is the simplest concurrency model for
a per-request long-lived stream.

Execution model:

  1. ``run_started`` event — workflow_id, name, run_id.
  2. Topo-sort steps by ``depends_on``. Cycles → ``run_failed``.
  3. For each step in topo order:
       a. ``step_started``.
       b. Decide if the step needs approval:
            • tool step + the operation is a write → yes
            • risk_override is "high" or "medium" → yes
            • everything else → no
       c. If yes:
            • Insert a pending ``Approval`` row.
            • ``approval_required`` event with the approval id.
            • Poll the DB every 2 seconds until status flips. Cap at
              ``APPROVAL_TIMEOUT_S`` (15 minutes).
            • ``approval_decided`` event with the verdict.
            • Rejected / expired → skip the step (continue) or fail
              the run (configurable; default = skip).
       d. ``thinking`` event (compact trace line).
       e. Dispatch to the right handler:
            • ``kind="agent"`` → look up in ``AGENT_HANDLERS``, call,
              get ``(result_dict, LLMUsage)``.
            • ``kind="tool"`` → look up the op in ``aws_ops``/``azure_ops``,
              execute, get ``(OperationResult, None)``.
            • ``kind="manual"`` → no-op execute; the approval gate is
              the whole point.
            • ``tool_use`` event for tool dispatches.
       f. Persist the result into ``WorkflowRun.context_json`` keyed by
          ``step.id`` so downstream steps can read it.
       g. ``step_completed`` with status + result summary + cost.
  4. ``run_completed`` with the total cost + a one-line summary.

Sessions: the orchestrator opens its own ``SessionLocal`` for DB writes
on each step boundary, rather than sharing the request session — SSE
generators outlive the request's session lifecycle and SQLAlchemy
sessions are not safe to hold across long awaits / sleeps.
"""
from __future__ import annotations

import logging
import time
from collections.abc import Callable, Iterator
from typing import Any

from ...db import SessionLocal
from ..l1_ops.agents import (
    aws_ops,
    azure_ops,
    draft_escalation,
    plan_runbook_step,
    triage_ticket,
    write_shift_report,
)
from ..l1_ops.schemas import (
    RunbookCatalogEntry,
    RunbookStepContext,
    RunHistoryEvent,
    ShiftTicketSummary,
    TicketContext,
    TriageResult,
)
from ..l1_ops.storage import (
    create_workflow_run,
    decide_approval,
    finalize_workflow_run,
    get_approval,
    request_approval,
)
from .streaming import Event
from .workflows import WorkflowDefinition, WorkflowStepDef

log = logging.getLogger(__name__)

# How long to wait for an approval before timing out the gate.
# 15 minutes balances "human has time to grab a coffee" against
# "stuck workflows pin a connection forever."
APPROVAL_TIMEOUT_S = 15 * 60
APPROVAL_POLL_INTERVAL_S = 2


# ── Step handler registry ─────────────────────────────────────────


StepHandler = Callable[[dict[str, Any], dict[str, Any]], tuple[dict[str, Any], float]]


def _handle_l1_triage(context: dict[str, Any], inputs: dict[str, Any]) -> tuple[dict[str, Any], float]:
    """Triage agent handler.

    Reads ``ticket`` and ``runbook_catalog`` from context (or from
    inputs as a fallback). Returns ``(triage_dict, cost_usd)``.
    """
    raw_ticket = inputs.get("ticket") or context.get("ticket")
    raw_catalog = inputs.get("runbook_catalog") or context.get("runbook_catalog") or []
    if raw_ticket is None:
        raise ValueError("l1_triage step needs a 'ticket' in inputs or context")
    ticket = TicketContext.model_validate(raw_ticket)
    catalog = [RunbookCatalogEntry.model_validate(rb) for rb in raw_catalog]
    result, usage = triage_ticket(ticket, catalog)
    return result.model_dump(), usage.cost_usd


def _handle_runbook_executor(context: dict[str, Any], inputs: dict[str, Any]) -> tuple[dict[str, Any], float]:
    """Runbook Executor agent handler — plans ONE step at a time.

    Inputs:
      • ``step`` — RunbookStepContext-shaped dict (action, why, expected_result, …).
      • ``prior_results`` — optional list of RunHistoryEvent dicts.
    Ticket is read from context.
    """
    raw_ticket = inputs.get("ticket") or context.get("ticket")
    raw_step = inputs.get("step")
    if raw_ticket is None or raw_step is None:
        raise ValueError("runbook_executor step needs 'ticket' (context) + 'step' (inputs)")
    ticket = TicketContext.model_validate(raw_ticket)
    step = RunbookStepContext.model_validate(raw_step)
    prior_raw = inputs.get("prior_results") or context.get("prior_results") or []
    prior = [RunHistoryEvent.model_validate(p) for p in prior_raw]
    result, usage = plan_runbook_step(ticket, step, prior_results=prior or None)
    return result.model_dump(), usage.cost_usd


def _handle_escalation_drafter(context: dict[str, Any], inputs: dict[str, Any]) -> tuple[dict[str, Any], float]:
    raw_ticket = inputs.get("ticket") or context.get("ticket")
    raw_triage = inputs.get("triage") or context.get("triage")
    raw_history = inputs.get("run_history") or context.get("run_history") or []
    if raw_ticket is None or raw_triage is None:
        raise ValueError("escalation_drafter needs 'ticket' + 'triage' in context/inputs")
    ticket = TicketContext.model_validate(raw_ticket)
    triage = TriageResult.model_validate(raw_triage)
    history = [RunHistoryEvent.model_validate(h) for h in raw_history]
    tier = inputs.get("tier") or context.get("tier") or "L2"
    result, usage = draft_escalation(ticket, triage, history, tier=tier)
    return result.model_dump(), usage.cost_usd


def _handle_shift_reporter(context: dict[str, Any], inputs: dict[str, Any]) -> tuple[dict[str, Any], float]:
    engineer = inputs.get("engineer_handle") or context.get("engineer_handle")
    duration = inputs.get("duration_text") or context.get("duration_text") or ""
    raw_tickets = inputs.get("tickets") or context.get("tickets") or []
    publishes_to = inputs.get("publishes_to") or context.get("publishes_to") or []
    if not engineer:
        raise ValueError("shift_reporter step needs 'engineer_handle'")
    tickets = [ShiftTicketSummary.model_validate(t) for t in raw_tickets]
    result, usage = write_shift_report(
        engineer_handle=engineer,
        duration_text=duration,
        tickets=tickets,
        publishes_to=tuple(publishes_to),
    )
    return result.model_dump(), usage.cost_usd


AGENT_HANDLERS: dict[str, StepHandler] = {
    "l1_triage": _handle_l1_triage,
    "runbook_executor": _handle_runbook_executor,
    "escalation_drafter": _handle_escalation_drafter,
    "shift_reporter": _handle_shift_reporter,
}


# ── Topo sort ────────────────────────────────────────────────────


def topo_sort(steps: list[WorkflowStepDef]) -> list[WorkflowStepDef]:
    """Kahn's algorithm. Raises ``ValueError`` on a cycle or unknown
    dependency reference."""
    by_id = {s.id: s for s in steps}
    indeg = {s.id: 0 for s in steps}
    rdeps: dict[str, list[str]] = {s.id: [] for s in steps}
    for s in steps:
        for dep in s.depends_on:
            if dep not in by_id:
                raise ValueError(f"step {s.id!r} depends on unknown step {dep!r}")
            indeg[s.id] += 1
            rdeps[dep].append(s.id)
    ready = [sid for sid, n in indeg.items() if n == 0]
    out: list[WorkflowStepDef] = []
    while ready:
        sid = ready.pop(0)
        out.append(by_id[sid])
        for r in rdeps[sid]:
            indeg[r] -= 1
            if indeg[r] == 0:
                ready.append(r)
    if len(out) != len(steps):
        cycle_ids = [sid for sid, n in indeg.items() if n > 0]
        raise ValueError(f"workflow has a cycle involving: {cycle_ids}")
    return out


# ── Approval-gate decision ───────────────────────────────────────


def _needs_approval(step: WorkflowStepDef) -> tuple[bool, str, str]:
    """Decide whether this step needs an approval gate.

    Returns ``(needs, risk, action_label)``. The action label is what
    the L1 sees on the approval card.
    """
    if step.kind == "manual":
        # Manual steps always have a human action; treat as approval-gated
        # unless explicitly written read-only.
        risk = step.risk_override or "medium"
        return True, risk, step.agent_or_tool

    if step.kind == "tool":
        registry = aws_ops if step.agent_or_tool.startswith("aws.") else azure_ops
        spec = registry.lookup(step.agent_or_tool)
        if spec is None:
            # Unknown op — treat as high risk + require approval so an
            # operator can decide what to do.
            return True, "high", step.agent_or_tool
        is_write = step.is_write_override if step.is_write_override is not None else spec.is_write
        risk = step.risk_override or spec.risk
        return is_write, risk, step.agent_or_tool

    # kind=="agent": LLM agents have no side effects → no approval.
    if step.risk_override in ("medium", "high"):
        return True, step.risk_override, step.agent_or_tool
    return False, "low", step.agent_or_tool


# ── Approval polling ─────────────────────────────────────────────


def _wait_for_approval(approval_id: str) -> str:
    """Poll the DB for the approval's decision.

    Returns the final status (``approved`` / ``rejected`` / ``expired``).
    Uses its own SessionLocal session per poll iteration so we don't hold
    a connection open across the whole wait.
    """
    deadline = time.time() + APPROVAL_TIMEOUT_S
    while time.time() < deadline:
        with SessionLocal() as db:
            a = get_approval(db, approval_id)
            if a is None:
                # Approval row was deleted out from under us — treat as rejection.
                return "rejected"
            if a.status != "pending":
                return a.status
        time.sleep(APPROVAL_POLL_INTERVAL_S)

    # Timed out — flip the row to expired so the audit trail is honest.
    with SessionLocal() as db:
        a = get_approval(db, approval_id)
        if a is not None and a.status == "pending":
            a.status = "expired"
            db.commit()
    return "expired"


# ── Main orchestrator ────────────────────────────────────────────


def _summarize_result(result: dict[str, Any]) -> str:
    """One-line summary the SSE step_completed payload carries — keeps the
    UI rendering crisp without forcing every consumer to inspect the full
    result dict."""
    if not result:
        return ""
    # Triage agent's `summary` is the most useful single line; fall back
    # to the canonical first short string field.
    for key in ("summary_markdown", "summary", "output_summary", "subject", "decision"):
        v = result.get(key)
        if isinstance(v, str) and v:
            return v[:240]
    return ""


def run_workflow(definition: WorkflowDefinition) -> Iterator[Event]:
    """Run a workflow end-to-end, yielding SSE events.

    The generator yields ``Event`` instances; the caller (FastAPI router)
    formats each one with ``format_sse()`` and writes it to the response
    body. The generator returns when the workflow completes or fails.
    """
    # Topo-sort up front so cycle errors surface as a single run_failed,
    # not a half-emitted stream.
    try:
        ordered_steps = topo_sort(definition.steps)
    except ValueError as e:
        yield Event(type="run_failed", payload={"reason": str(e), "stage": "topo_sort"})
        return

    # Open the run row.
    with SessionLocal() as db:
        run = create_workflow_run(
            db,
            workflow_id=definition.workflow_id,
            project_id=definition.project_id,
            triggered_by=definition.triggered_by,
            initial_steps=[{"id": s.id, "kind": s.kind, "agent_or_tool": s.agent_or_tool, "status": "queued"} for s in ordered_steps],
            initial_context=dict(definition.initial_context),
        )
        run_id = run.id
        db.commit()

    context: dict[str, Any] = dict(definition.initial_context)
    step_results: dict[str, dict[str, Any]] = {}
    total_cost = 0.0

    yield Event(
        type="run_started",
        payload={
            "run_id": run_id,
            "workflow_id": definition.workflow_id,
            "name": definition.name,
            "step_count": len(ordered_steps),
        },
    )

    for step in ordered_steps:
        yield Event(
            type="step_started",
            step_id=step.id,
            payload={"kind": step.kind, "agent_or_tool": step.agent_or_tool, "depends_on": step.depends_on},
        )

        needs_gate, risk, action_label = _needs_approval(step)
        if needs_gate:
            with SessionLocal() as db:
                approval = request_approval(
                    db,
                    workflow_run_id=run_id,
                    step_id=step.id,
                    agent_id=step.agent_or_tool,
                    action=action_label,
                    args=dict(step.inputs),
                    risk=risk,
                )
                approval_id = approval.id
                db.commit()

            yield Event(
                type="approval_required",
                step_id=step.id,
                payload={
                    "approval_id": approval_id,
                    "action": action_label,
                    "args": dict(step.inputs),
                    "risk": risk,
                    "timeout_s": APPROVAL_TIMEOUT_S,
                },
            )

            decision = _wait_for_approval(approval_id)
            yield Event(
                type="approval_decided",
                step_id=step.id,
                payload={"approval_id": approval_id, "decision": decision},
            )

            if decision in ("rejected", "expired"):
                yield Event(
                    type="step_completed",
                    step_id=step.id,
                    payload={"status": "skipped", "reason": f"approval {decision}"},
                )
                continue

        yield Event(type="thinking", step_id=step.id, payload={"trace": f"dispatching {step.kind} {step.agent_or_tool}"})

        # Execute
        result_dict: dict[str, Any] = {}
        step_cost = 0.0
        try:
            if step.kind == "agent":
                handler = AGENT_HANDLERS.get(step.agent_or_tool)
                if handler is None:
                    raise ValueError(f"no agent handler registered for {step.agent_or_tool!r}")
                result_dict, step_cost = handler(context, step.inputs)
            elif step.kind == "tool":
                yield Event(
                    type="tool_use",
                    step_id=step.id,
                    payload={"action": step.agent_or_tool, "args": dict(step.inputs)},
                )
                registry = aws_ops if step.agent_or_tool.startswith("aws.") else azure_ops
                op_result = registry.execute(step.agent_or_tool, dict(step.inputs))
                result_dict = {
                    "status": op_result.status,
                    "output_summary": op_result.output_summary,
                    "raw_response": op_result.raw_response,
                    "risk": op_result.risk,
                }
                if op_result.status == "failure":
                    raise RuntimeError(op_result.output_summary)
            elif step.kind == "manual":
                # Approval was the action — no execution body. Record the
                # approval id + the approver as the "result".
                result_dict = {"status": "success", "output_summary": f"manual step '{step.agent_or_tool}' completed"}
            else:
                raise ValueError(f"unknown step kind: {step.kind!r}")
        except Exception as e:
            yield Event(
                type="step_completed",
                step_id=step.id,
                payload={"status": "failure", "error": str(e), "cost_usd": step_cost},
            )
            yield Event(
                type="run_failed",
                payload={"reason": str(e), "failed_step_id": step.id, "total_cost_usd": total_cost + step_cost},
            )
            with SessionLocal() as db:
                finalize_workflow_run(db, run_id, status="failed", total_cost_usd=total_cost + step_cost)
                db.commit()
            return

        # Persist + propagate
        total_cost += step_cost
        step_results[step.id] = result_dict
        context[step.id] = result_dict

        yield Event(
            type="step_completed",
            step_id=step.id,
            payload={
                "status": "success",
                "summary": _summarize_result(result_dict),
                "cost_usd": step_cost,
            },
        )

    # Final state — finalise the run, snapshot the final context + per-step
    # results on the row so an auditor can replay it end-to-end. BE C10
    # expands this with a hash chain; for C3 the JSON snapshot is enough.
    from ...db.models import WorkflowRun
    with SessionLocal() as db:
        finalize_workflow_run(db, run_id, status="completed", total_cost_usd=total_cost)
        wr = db.get(WorkflowRun, run_id)
        if wr is not None:
            wr.context_json = context
            wr.steps_json = [
                {
                    "id": s.id,
                    "kind": s.kind,
                    "agent_or_tool": s.agent_or_tool,
                    "status": "success" if s.id in step_results else "skipped",
                    "result": step_results.get(s.id, {}),
                }
                for s in ordered_steps
            ]
        db.commit()

    yield Event(
        type="run_completed",
        payload={
            "run_id": run_id,
            "total_cost_usd": total_cost,
            "step_count": len(ordered_steps),
            "succeeded_count": len(step_results),
        },
    )


# ── Approval decision (called by the router endpoints) ───────────


def approve(approval_id: str, *, decided_by: str, note: str | None = None) -> str:
    """Approve a pending gate. Returns the resulting status.

    Idempotent — re-approving an already-approved gate is a no-op.
    """
    with SessionLocal() as db:
        a = decide_approval(db, approval_id, decision="approved", decided_by=decided_by, note=note)
        db.commit()
        return a.status if a else "not_found"


def reject(approval_id: str, *, decided_by: str, note: str | None = None) -> str:
    with SessionLocal() as db:
        a = decide_approval(db, approval_id, decision="rejected", decided_by=decided_by, note=note)
        db.commit()
        return a.status if a else "not_found"
