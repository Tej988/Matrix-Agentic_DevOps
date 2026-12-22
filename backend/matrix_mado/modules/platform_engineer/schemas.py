"""Pydantic shapes for the Matrix AI Enterprise Platform Engineer.

The response is the **7-section structured answer** the persona is
contracted to produce: Summary / Analysis / Risks / Recommended Action /
Implementation Plan / Validation / Rollback. The frontend renders each
section as a discrete card and dispatches each ``ImplementationStep``
to its named tool.

Strict-mode JSON schema (``additionalProperties: false`` + every
property listed in ``required``) — same convention every other agent
in this codebase uses. See ``core/agent_runner.py``."""
from __future__ import annotations

from typing import Literal

from pydantic import BaseModel, Field


# ─── Inbound ─────────────────────────────────────────────────────────


class ChatMessage(BaseModel):
    """One turn of conversation."""

    role: Literal["user", "assistant"]
    content: str


class ProjectRef(BaseModel):
    """Lightweight project descriptor — listed in WorkspaceContext so
    Matrix AI knows what already exists in the workspace before
    proposing to ``portal.create_project``."""

    id: str
    name: str
    cloud: Literal["azure", "aws", "gcp"]
    status: str = "ready"
    arch_count: int = 0


class SubnetRef(BaseModel):
    name: str
    purpose: str
    service_count: int = 0


class VNetRef(BaseModel):
    name: str
    role: str
    cidr: str
    subnets: list[SubnetRef] = Field(default_factory=list)


class ArchitectureDetail(BaseModel):
    """The active architecture's tree, surfaced to the agent so it
    can reason about what to mutate next without guessing names."""

    vnets: list[VNetRef] = Field(default_factory=list)
    connection_count: int = 0


WorkspaceMode = Literal["build", "operate", "hybrid"]


class WorkspaceContext(BaseModel):
    """Snapshot of the user's active project + workspace so the agent
    reasons against real state, not hypothetical state.

    All fields optional — a brand-new workspace produces an empty
    context and the agent still answers (it just can't cite specific
    services or arch state).
    """

    project_id: str | None = None
    project_name: str | None = None
    clouds: list[Literal["azure", "aws", "gcp"]] = Field(default_factory=list)
    has_architecture: bool = False
    architecture_summary: str | None = None
    open_tickets: int = 0
    active_module: str | None = None
    # Workspace mode drives which persona answers — "build" loads
    # the Principal Platform Engineer prompt, "operate" loads the
    # Autonomous SRE Responder prompt, "hybrid" defaults to build.
    workspace_mode: WorkspaceMode = "hybrid"
    # Layer 1 — portal awareness. The agent uses these to decide
    # whether to create or mutate, and to pick the right names.
    projects: list[ProjectRef] = Field(default_factory=list)
    active_architecture: ArchitectureDetail | None = None
    active_env_id: str | None = None
    active_arch_id: str | None = None


class PlatformEngineerRequest(BaseModel):
    """Inbound payload — the conversation so far + workspace state."""

    messages: list[ChatMessage]
    context: WorkspaceContext = Field(default_factory=WorkspaceContext)


# ─── Outbound — the 7-section structured response ────────────────────


RiskLikelihood = Literal["low", "medium", "high"]
RiskImpact = Literal["low", "medium", "high", "critical"]
StepSideEffect = Literal["read", "write", "approval"]


VerifierLens = Literal["", "security", "cost", "reliability"]


class Risk(BaseModel):
    """One risk identified for the proposed action.

    ``flagged_by`` is set when the risk was raised by the
    adversarial verifier panel (L4) rather than the main agent.
    Empty string ("") means the main agent surfaced it itself.
    The UI uses this to render a "flagged by <lens>" badge on
    verifier-raised rows."""

    title: str = Field(description="Short label, e.g. 'IAM blast radius'.")
    likelihood: RiskLikelihood
    impact: RiskImpact
    mitigation: str = Field(description="How to keep this risk inside acceptable bounds.")
    flagged_by: VerifierLens = Field(
        default="",
        description="Empty = main agent. 'security' | 'cost' | 'reliability' = verifier-flagged.",
    )


class ToolArg(BaseModel):
    """One named argument to a tool call.

    Strict-mode JSON schema rejects free-form ``dict[str, str]`` so
    we use a list-of-pairs (same convention every other agent in this
    codebase uses for dict-shaped fields). ``value`` is always a
    string — callers JSON-stringify complex values."""

    name: str
    value: str


class ImplementationStep(BaseModel):
    """One step in the execution plan.

    The ``tool`` field names a tool from ``tool_registry.TOOL_REGISTRY``.
    For advisory turns where no tool fires (e.g. 'Document the change
    in the runbook'), use ``tool="advisory"`` and leave
    ``tool_args=[]``.

    ``tool_args`` carries the arguments the agent wants this tool to
    run with. For write/approval-gated tools, these are surfaced to the
    user inside the Approve banner so the human can see exactly what
    will execute before consenting. For advisory steps, this is empty.
    """

    title: str = Field(description="Imperative one-liner — 'Create the IAM role.'")
    tool: str = Field(description="Tool id from the registry, or 'advisory'.")
    rationale: str = Field(description="Why this step + what it produces.")
    side_effect: StepSideEffect = Field(
        description="read = auto-run; write = approval-gated; approval = confirm-only.",
    )
    tool_args: list[ToolArg] = Field(
        default_factory=list,
        description=(
            "Named arguments for the tool. Empty for advisory steps. "
            "For write tools, the user reviews these before approving. "
            "Use clear, single-word names (e.g. vnetName, subnetName, "
            "serviceKind, serviceName)."
        ),
    )


class ValidationCheck(BaseModel):
    """One verification step."""

    description: str = Field(description="What we're checking.")
    method: str = Field(description="How — concrete command, query, or observation.")


class PlatformEngineerResponse(BaseModel):
    """The structured 7-section answer.

    Every field is required (strict mode). Empty lists are valid for
    sections that genuinely don't apply to this turn (e.g. ``risks=[]``
    for a pure-discovery question, ``rollback_plan=""`` for a
    read-only answer).
    """

    summary: str = Field(description="One-paragraph header.")
    analysis: str = Field(description="Markdown body of technical reasoning.")
    risks: list[Risk] = Field(description="Structured risk list. Empty if none.")
    recommended_action: str = Field(description="The single preferred next move.")
    implementation_plan: list[ImplementationStep] = Field(
        description="Ordered execution steps. Each routes to a tool.",
    )
    validation_steps: list[ValidationCheck] = Field(
        description="How success will be verified.",
    )
    rollback_plan: str = Field(
        description="How to revert. Empty string when no rollback applies.",
    )

    @classmethod
    def json_schema_for_llm(cls) -> dict:
        """Strict-mode schema — OpenAI's structured-output gate."""
        schema = cls.model_json_schema()
        _add_no_additional_properties(schema)
        return schema


# ─── Verifier panel (Layer 4) ────────────────────────────────────────


class VerifierPanelResponse(BaseModel):
    """Adversarial verifier output — extra risks the main agent
    missed, grouped by lens. The runner merges these into the main
    response's ``risks`` field with ``flagged_by`` set."""

    additional_risks: list[Risk] = Field(
        default_factory=list,
        description="Up to 9 risks total (3 per lens). Empty list = main agent's plan was solid.",
    )

    @classmethod
    def json_schema_for_llm(cls) -> dict:
        schema = cls.model_json_schema()
        _add_no_additional_properties(schema)
        return schema


# ─── Strict-mode helper (duplicated from modules/l1_ops/schemas.py) ──


def _add_no_additional_properties(schema: dict) -> None:
    """Recursively set ``additionalProperties=false`` on every object
    + mark every property as required.

    OpenAI strict-mode rejects schemas that permit extra keys or
    declare anything optional. Pydantic's default schema doesn't do
    either, so this walks the tree once after build."""
    if isinstance(schema, dict):
        if schema.get("type") == "object":
            schema["additionalProperties"] = False
            props = schema.get("properties", {})
            schema["required"] = list(props.keys())
        for v in schema.values():
            if isinstance(v, dict):
                _add_no_additional_properties(v)
            elif isinstance(v, list):
                for item in v:
                    if isinstance(item, dict):
                        _add_no_additional_properties(item)
