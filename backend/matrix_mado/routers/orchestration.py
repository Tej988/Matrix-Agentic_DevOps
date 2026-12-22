"""Orchestration HTTP surface — mounted under ``/api/orchestration``.

Two endpoint families live here:

1. **Supervisor (pre-sales)** — original prompt → ExecutionPlan flow.
       POST /api/orchestration/plan
       POST /api/orchestration/run

2. **Custom workflows (L1 Operations)** — SSE-streamed run of a
   ``WorkflowDefinition`` with approval gates on writes (BE C3).
       POST /api/orchestration/workflows/run
       POST /api/orchestration/approvals/{id}/approve
       POST /api/orchestration/approvals/{id}/reject
"""
from __future__ import annotations

from collections.abc import Iterator

from fastapi import APIRouter, HTTPException
from fastapi.responses import StreamingResponse

from ..modules.orchestration.run_workflow import (
    approve as approve_gate,
)
from ..modules.orchestration.run_workflow import (
    reject as reject_gate,
)
from ..modules.orchestration.run_workflow import (
    run_workflow,
)
from ..modules.orchestration.schemas import (
    ExecutionPlan,
    OrchestrateRequest,
    WorkflowResult,
)
from ..modules.orchestration.streaming import format_sse
from ..modules.orchestration.supervisor import plan as supervisor_plan
from ..modules.orchestration.supervisor import run as supervisor_run
from ..modules.orchestration.workflows import (
    ApprovalDecisionRequest,
    WorkflowDefinition,
)

router = APIRouter(prefix="/api/orchestration", tags=["orchestration"])


# ── Supervisor (pre-sales) — unchanged ────────────────────────────


@router.post("/plan", response_model=ExecutionPlan)
def post_plan(req: OrchestrateRequest) -> ExecutionPlan:
    return supervisor_plan(req.prompt, req.cloud)


@router.post("/run", response_model=WorkflowResult)
def post_run(req: OrchestrateRequest) -> WorkflowResult:
    return supervisor_run(req.prompt, req.cloud)


# ── Custom workflows (L1 Operations) ──────────────────────────────


@router.post("/workflows/run")
def post_workflow_run(definition: WorkflowDefinition) -> StreamingResponse:
    """Kick off a workflow and stream SSE events as it executes.

    Each event is one of:
      • ``run_started`` — run_id, workflow_id, step_count
      • ``step_started`` — kind + agent_or_tool + depends_on
      • ``thinking`` — compact trace line
      • ``tool_use`` — operation name + args (tool steps only)
      • ``approval_required`` — approval_id + action + args + risk
      • ``approval_decided`` — approval_id + verdict
      • ``step_completed`` — status + summary + cost_usd
      • ``run_completed`` — total_cost_usd, succeeded_count
      • ``run_failed`` — reason, failed_step_id

    Response is ``text/event-stream``; the UI should consume with
    ``EventSource`` or ``fetch`` + a stream reader.
    """
    def _gen() -> Iterator[str]:
        for event in run_workflow(definition):
            yield format_sse(event)

    return StreamingResponse(
        _gen(),
        media_type="text/event-stream",
        headers={
            # SSE under nginx / corp proxies needs these to avoid buffering.
            "Cache-Control": "no-cache, no-transform",
            "X-Accel-Buffering": "no",
            "Connection": "keep-alive",
        },
    )


@router.post("/approvals/{approval_id}/approve")
def post_approve(approval_id: str, req: ApprovalDecisionRequest) -> dict[str, str]:
    """Approve a pending approval gate.

    Idempotent — re-approving an already-approved gate returns the
    current status without erroring. Returns 404 if no row matches.
    """
    status = approve_gate(approval_id, decided_by=req.decided_by, note=req.note)
    if status == "not_found":
        raise HTTPException(status_code=404, detail=f"approval {approval_id} not found")
    return {"approval_id": approval_id, "status": status}


@router.post("/approvals/{approval_id}/reject")
def post_reject(approval_id: str, req: ApprovalDecisionRequest) -> dict[str, str]:
    status = reject_gate(approval_id, decided_by=req.decided_by, note=req.note)
    if status == "not_found":
        raise HTTPException(status_code=404, detail=f"approval {approval_id} not found")
    return {"approval_id": approval_id, "status": status}
