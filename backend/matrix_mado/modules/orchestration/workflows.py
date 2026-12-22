"""Workflow definition + step types for the L1 orchestrator.

Distinct from the pre-sales ``Supervisor``'s ``ExecutionPlan`` /
``WorkflowStep`` types in ``schemas.py`` — those are for the
deterministic Supervisor that decomposes a prompt into a one-shot
plan. THIS module defines the **custom workflow** type: a directed
acyclic graph of agent + tool steps the L1 console kicks off, with
approval gates on writes and SSE event streaming.

Naming chosen so the two sets of types don't shadow each other:
  • Supervisor (existing): ``ExecutionPlan``, ``TaskContract``,
    ``WorkflowStep`` (a *report* step, post-execution), ``WorkflowResult``.
  • Custom workflow (new):  ``WorkflowDefinition``, ``WorkflowStepDef``
    (a *definition* step, pre-execution).
"""
from __future__ import annotations

from typing import Any, Literal

from pydantic import BaseModel, Field

StepKind = Literal["agent", "tool", "manual"]
RiskLevel = Literal["low", "medium", "high"]


class WorkflowStepDef(BaseModel):
    """One step in a workflow definition (pre-execution).

    ``agent_or_tool`` is the lookup key — for ``kind="agent"`` it's one
    of the registered L1 agent handlers (``l1_triage``,
    ``runbook_executor``, ``escalation_drafter``, ``shift_reporter``);
    for ``kind="tool"`` it's an operation name (``aws.eks.describe_cluster``,
    ``azure.aks.scale_agent_pool``, …); for ``kind="manual"`` it's the
    human action label and ``risk_override`` should be set so the
    approval gate fires.
    """

    id: str = Field(..., description="Step id, unique within the workflow.")
    kind: StepKind
    agent_or_tool: str
    inputs: dict[str, Any] = Field(
        default_factory=dict,
        description="Step-specific inputs the handler maps onto agent/tool args.",
    )
    depends_on: list[str] = Field(
        default_factory=list,
        description="Other step ids that must complete before this one runs.",
    )
    risk_override: RiskLevel | None = Field(
        default=None,
        description="Force the approval gate to use this risk level regardless of the tool's default.",
    )
    is_write_override: bool | None = Field(
        default=None,
        description="Force the step to be treated as a write (or read) regardless of the tool's default.",
    )


class WorkflowDefinition(BaseModel):
    """A complete workflow the orchestrator runs end-to-end.

    ``initial_context`` is the shared dict every step reads/writes from.
    The triage workflow seeds it with ``{"ticket": <TicketContext dict>,
    "runbook_catalog": [<RunbookCatalogEntry dicts>]}``; the runbook
    workflow seeds it with ``{"ticket": ..., "runbook": <Runbook>}``.
    Steps can read upstream step results from the same dict —
    ``context[step_id]`` is automatically populated with the step's
    output after it completes.
    """

    workflow_id: str = Field(..., description="Workflow type key (e.g. 'l1_triage', 'runbook_execute').")
    name: str = Field(..., description="Human-readable label shown in the UI.")
    steps: list[WorkflowStepDef]
    initial_context: dict[str, Any] = Field(default_factory=dict)
    project_id: str | None = Field(
        default=None,
        description="Project the run is scoped to. None for tenant-wide workflows.",
    )
    triggered_by: str | None = Field(
        default=None,
        description="User handle / system that kicked off the run.",
    )


class ApprovalDecisionRequest(BaseModel):
    """Body for POST /api/orchestration/approvals/{id}/approve|reject."""

    decided_by: str = Field(..., min_length=1, description="Engineer handle deciding the approval.")
    note: str | None = Field(default=None, description="Optional rationale for the decision.")
