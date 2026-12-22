"""L1 Operations Pydantic schemas.

Two domains live here:

1. **Agent input shapes** (``TicketContext``, ``RunbookStepContext``,
   ``ShiftContext``, …). These are constructed by the router from
   the ORM + Postgres state. They are *not* persisted; they're the
   compact view we hand each agent so its token cost stays small.

2. **Agent output shapes** (``TriageResult``, ``RunbookStepPlan``,
   ``EscalationDraft``, ``ShiftReport``). These ARE persisted — into
   ``Ticket.triage_json`` / ``Ticket.rca_json`` / ``Shift.handoff_markdown``
   / ``WorkflowRun.steps_json`` — so every field carries a stable wire
   contract.

Every output schema exposes ``json_schema_for_llm()`` which forces
``additionalProperties=false`` on every object — OpenAI's strict-mode
``response_format`` rejects free-form dicts. The pre-sales schemas file
has the same helper; we duplicate the 13-line implementation here
rather than cross a module boundary to import a private symbol.

OpenAI strict-mode also rejects ``dict[K, V]`` types — every "map"
is modelled as ``list[Pair]`` with explicit ``key``/``value`` fields.
"""
from __future__ import annotations

from typing import Literal

from pydantic import BaseModel, Field

# ─── Shared enums ──────────────────────────────────────────────────

Severity = Literal["SEV1", "SEV2", "SEV3", "SEV4"]
Cloud = Literal["aws", "azure", "cross"]
Risk = Literal["low", "medium", "high"]
Confidence = Literal["low", "medium", "high"]
ActionKind = Literal["read", "write", "verify", "escalate"]
StepDecision = Literal["auto_run", "needs_approval", "skip", "block"]
TriageCategory = Literal[
    "compute", "storage", "network", "database", "identity",
    "kubernetes", "messaging", "observability", "cost", "unknown",
]
EscalationTier = Literal["L2", "L3", "vendor"]


# ─── Agent input shapes (NOT persisted) ───────────────────────────


class TicketContext(BaseModel):
    """The compact ticket view the L1 Triage / Runbook Executor agents see.

    Free-form ``description`` is kept; the bigger inputs (architecture
    graph, recent deploys, scan findings) are added in BE C9 via a
    separate ``ArchitectureContext`` field. Keeping the v1 shape lean
    means the agent isn't paying for context it doesn't need yet.
    """

    ticket_id: str
    project_id: str
    title: str
    description: str
    severity: Severity = "SEV3"
    assignee: str = "unassigned"
    arch_node: str | None = None
    history_summary: str | None = Field(
        default=None,
        description="One-line summary of prior history events (status changes, comments).",
    )


class RunbookCatalogEntry(BaseModel):
    """The runbook catalog entry the Triage agent picks from.

    Stripped to the fields a matcher actually scores on. The full
    ``Runbook`` (with all steps) is loaded only after the Triage agent
    picks an id, so we don't blow the prompt budget on 12 full runbooks.
    """

    id: str
    title: str
    category: TriageCategory
    cloud: Cloud
    severity_hint: Severity
    one_liner: str = Field(..., description="What this runbook fixes, in one sentence.")


class RunbookStepContext(BaseModel):
    """One step from a runbook the Runbook Executor agent is about to run."""

    order: int = Field(..., ge=1)
    action: str = Field(..., description="What the step does, imperative tense.")
    why: str = Field(..., description="Why this step matters in the chain.")
    expected_result: str = Field(..., description="What success looks like.")
    is_write: bool = Field(
        default=False,
        description="When true, the orchestrator opens an approval gate.",
    )
    tool_hint: str | None = Field(
        default=None,
        description="e.g. 'aws.ec2.describe_instances', 'azure.compute.get_vm'. Optional.",
    )


class RunHistoryEvent(BaseModel):
    """One event in the workflow's run history — fed to the escalation
    drafter so the L2 / L3 page has the full trace."""

    ts: str
    step_id: str
    status: Literal["success", "failure", "skipped", "approved", "rejected"]
    summary: str


class ShiftTicketSummary(BaseModel):
    """One ticket the engineer touched this shift, summarised for the
    Shift Reporter agent. ``outcome`` is the closer the engineer or the
    runbook reached."""

    ticket_id: str
    title: str
    severity: Severity
    final_status: Literal["open", "triaging", "in_progress", "resolved"]
    outcome: str = Field(..., description="What happened — one or two sentences.")


# ─── Agent OUTPUT shapes (persisted) ──────────────────────────────


class RcaHypothesis(BaseModel):
    """One plausible cause + evidence for the failure.

    Top-3 lists are common; rank them by ``confidence`` desc. ``evidence``
    is what the agent looked at to arrive at the hypothesis (log line,
    deploy event, scan finding) — the L1 verifies it before acting.
    """

    cause: str = Field(..., description="One-line statement of the suspected cause.")
    evidence: str = Field(..., description="What points to this cause — log line, metric, deploy event.")
    confidence: Confidence
    next_check: str = Field(..., description="Cheapest action that confirms or refutes this hypothesis.")


class RunbookMatch(BaseModel):
    """One ranked runbook the Triage agent thinks fits this ticket."""

    runbook_id: str
    score: float = Field(..., ge=0.0, le=1.0, description="Match score, higher is better.")
    why: str = Field(..., description="Why this runbook applies — one sentence.")


class TriageResult(BaseModel):
    """The L1 Triage agent's verdict.

    Persisted into ``Ticket.triage_json``. The Runbook Executor picks up
    where this leaves off — ``top_runbook_matches[0]`` is the canonical
    candidate, but the engineer can pick any of the three from the UI.
    """

    category: TriageCategory
    severity_recommendation: Severity = Field(
        ..., description="What the agent thinks the severity should be — may differ from the inbound value.",
    )
    summary: str = Field(..., description="Two-sentence plain-English read of what's wrong.")
    top_runbook_matches: list[RunbookMatch] = Field(
        default_factory=list,
        description="Up to 3 best-match runbooks, ranked by score desc.",
    )
    rca_hypotheses: list[RcaHypothesis] = Field(
        default_factory=list,
        description="Up to 3 plausible causes, ranked by confidence desc.",
    )
    immediate_mitigation: str = Field(
        ...,
        description="The cheapest reversible action the L1 can take right now to stop the bleeding.",
    )
    confidence: Confidence

    @classmethod
    def json_schema_for_llm(cls) -> dict:
        schema = cls.model_json_schema()
        _add_no_additional_properties(schema)
        return schema


class RunbookStepPlan(BaseModel):
    """The Runbook Executor agent's plan for ONE step.

    The orchestrator (BE C3) takes the ``decision`` and routes:
      • ``auto_run`` → fire the tool immediately (read-only)
      • ``needs_approval`` → open an Approval row, block until decided
      • ``skip`` → mark the step skipped with reasoning
      • ``block`` → halt the run; the precondition is unmet

    ``tool_call`` is the concrete operation + args the AWS/Azure ops
    wrapper will execute. ``expected_signal`` is what we check against
    the response to decide whether the step succeeded.
    """

    decision: StepDecision
    reasoning: str = Field(..., description="Why this decision — one or two sentences.")
    tool_call_action: str = Field(
        default="",
        description="Operation name, e.g. 'aws.eks.describe_cluster'. Empty when decision is skip/block.",
    )
    tool_call_args: list[PairStr] = Field(
        default_factory=list,
        description="Args as a list of {key, value} pairs (strict-mode-friendly).",
    )
    expected_signal: str = Field(
        ...,
        description="What the tool's response should show for the step to count as successful.",
    )
    risk: Risk = Field(default="low", description="Used by the approval gate to set urgency.")

    @classmethod
    def json_schema_for_llm(cls) -> dict:
        schema = cls.model_json_schema()
        _add_no_additional_properties(schema)
        return schema


class PairStr(BaseModel):
    """Strict-mode-friendly map entry — used in place of ``dict[str, str]``."""

    key: str
    value: str


class EscalationDraft(BaseModel):
    """The Escalation Drafter agent's hand-off note.

    Persisted into ``WorkflowRun.context_json["escalation_draft"]`` and
    can be POSTed to ServiceNow / Slack from the UI without further
    editing. The body MUST be ready to send — no [PLACEHOLDER] tokens.
    """

    target_tier: EscalationTier
    recipient_team_hint: str = Field(
        ...,
        description="e.g. 'Database SRE', 'Identity Platform' — used by the routing layer.",
    )
    subject: str = Field(..., max_length=180)
    body_markdown: str = Field(
        ...,
        description="Hand-off ready markdown. Include: what happened, what was tried, what we believe the root cause is, what we need from the next tier.",
    )
    severity_advice: Severity = Field(
        ..., description="Suggested severity for the escalated ticket.",
    )
    confidence: Confidence

    @classmethod
    def json_schema_for_llm(cls) -> dict:
        schema = cls.model_json_schema()
        _add_no_additional_properties(schema)
        return schema


class ShiftReport(BaseModel):
    """End-of-shift hand-off summary, persisted into ``Shift.handoff_markdown``.

    ``summary_markdown`` is what the engineer publishes to Slack /
    ServiceNow verbatim. The structured fields are for the UI to render
    a kanban-style view of the next shift's starting position.
    """

    summary_markdown: str = Field(
        ...,
        description=(
            "The full hand-off, ready to publish. Sections: Highlights · "
            "Open incidents · Hand-off actions · Notes for the next shift."
        ),
    )
    key_incidents: list[str] = Field(
        default_factory=list,
        description="Short bullets — the top 3-5 things the next shift needs to know.",
    )
    outstanding_followups: list[str] = Field(
        default_factory=list,
        description="What's still open + who owns the next step.",
    )
    handoff_actions: list[str] = Field(
        default_factory=list,
        description="Concrete asks of the next shift, imperative tense.",
    )

    @classmethod
    def json_schema_for_llm(cls) -> dict:
        schema = cls.model_json_schema()
        _add_no_additional_properties(schema)
        return schema


# ─── Strict-mode helper (duplicated from modules/agents/schemas.py) ─


def _add_no_additional_properties(schema: dict) -> None:
    """Recursively set ``additionalProperties=false`` on every object.

    OpenAI strict-mode ``response_format`` rejects schemas where any
    object permits extra keys, and also requires every property to be
    listed in ``required``. Pydantic's default JSON schema doesn't do
    either, so this walks the tree and applies both."""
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
