"""Wire models for the orchestration (Supervisor) API."""
from __future__ import annotations

from pydantic import BaseModel, Field


class TaskContract(BaseModel):
    """A structured task the Supervisor delegates to a worker agent."""
    task_type: str                       # e.g. "terraform_generation"
    agent: str                           # worker agent id
    description: str
    depends_on: list[str] = Field(default_factory=list)
    constraints: dict[str, bool] = Field(default_factory=dict)


class ExecutionPlan(BaseModel):
    """The Supervisor's decomposition of a prompt into delegated tasks."""
    objective: str
    cloud: str
    constraints: dict[str, bool] = Field(default_factory=dict)
    tasks: list[TaskContract] = Field(default_factory=list)
    rationale: list[str] = Field(default_factory=list)


class WorkflowStep(BaseModel):
    agent: str
    task_type: str
    status: str                          # "completed" | "failed" | "skipped"
    summary: str
    cost_usd: float = 0.0


class WorkflowResult(BaseModel):
    objective: str
    cloud: str
    steps: list[WorkflowStep] = Field(default_factory=list)
    trace: list[str] = Field(default_factory=list)
    total_cost_usd: float = 0.0
    status: str                          # "ready" | "partial" | "failed"


class OrchestrateRequest(BaseModel):
    prompt: str = Field(..., min_length=8, description="What the user wants MATRIX to build")
    cloud: str = Field(default="azure")
    run: bool = Field(default=False, description="If true, execute the worker agents (needs Foundry); else plan only")
