"""ORM models.

Two domains:

1. Pre-sales `sessions` — original table (one row per pre-sales engagement).
2. L1 Operations — multi-table set powering the L1 Operations Console:
   `tickets`, `runbooks`, `workflow_runs`, `approvals`, `shifts`,
   `integration_credentials`. These move the in-memory IT-for-IT and
   tickets-store layers to durable shared state so a 200-person L1
   team works against one queue.

JSON columns hold structured payloads verbatim — same trade-off as
`sessions.artifacts`. We normalise into per-field tables only when we
need to query across the structure (none of the L1 use-cases require
it yet).

Schema choices:
- `id` is a UUIDv4 hex everywhere. Stable across DB engines, URL-safe,
  no sequence-allocation roundtrip on insert.
- `*_json` columns are explicit about their wire format so the column
  name carries the contract.
- Timestamps are `DateTime(timezone=True)` UTC; we never store naive
  times.
- Indexes are scoped to the queries each table actually serves
  (`status + updated_at`, `project_id + assignee`, etc.).
"""
from __future__ import annotations

import uuid
from datetime import UTC, datetime
from typing import Any

from sqlalchemy import JSON, Boolean, DateTime, Float, Index, Integer, String, Text
from sqlalchemy.orm import DeclarativeBase, Mapped, mapped_column


class Base(DeclarativeBase):
    """Shared declarative base for every model."""


def _utc_now() -> datetime:
    return datetime.now(UTC)


def _new_id() -> str:
    return uuid.uuid4().hex


# ── Pre-sales ──────────────────────────────────────────────────────


class Session(Base):
    """One pre-sales engagement, from intake to bundle download."""

    __tablename__ = "sessions"

    id: Mapped[str] = mapped_column(String(32), primary_key=True, default=_new_id)
    brief: Mapped[str] = mapped_column(Text, nullable=False)
    # The intent-extracted (then user-confirmed) StructuredSpec. Null until
    # the intent agent has run AND the user has confirmed on the UI.
    spec: Mapped[dict[str, Any] | None] = mapped_column(JSON, nullable=True)
    selected_artifacts: Mapped[list[str]] = mapped_column(JSON, nullable=False, default=list)
    # Sparse map: artifact_name → full agent response. See module docstring.
    artifacts: Mapped[dict[str, Any]] = mapped_column(JSON, nullable=False, default=dict)
    status: Mapped[str] = mapped_column(
        String(32),
        nullable=False,
        default="draft",
        doc="draft | intent_extracted | confirmed | generating | ready | failed",
    )
    created_by: Mapped[str | None] = mapped_column(String(255), nullable=True)
    created_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True), nullable=False, default=_utc_now
    )
    updated_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True), nullable=False, default=_utc_now, onupdate=_utc_now
    )

    def __repr__(self) -> str:  # for logs only
        return f"<Session id={self.id[:8]} status={self.status} artifacts={list(self.artifacts.keys())}>"


# ── L1 Operations ──────────────────────────────────────────────────


class Ticket(Base):
    """One incident / request / change ticket.

    The schema captures everything the frontend tickets-store carries
    (severity, status, assignee, AI artefacts) plus the external system
    binding (`external_id` for ServiceNow / Jira sync). `history_json`
    stores TicketEvent dicts for the audit trail without exploding into
    a per-event row table — we never query across event content.
    """

    __tablename__ = "tickets"

    id: Mapped[str] = mapped_column(String(32), primary_key=True, default=_new_id)
    project_id: Mapped[str] = mapped_column(String(64), nullable=False, index=True)
    title: Mapped[str] = mapped_column(String(512), nullable=False)
    description: Mapped[str] = mapped_column(Text, nullable=False)
    severity: Mapped[str] = mapped_column(String(8), nullable=False, default="SEV3")
    status: Mapped[str] = mapped_column(
        String(32),
        nullable=False,
        default="open",
        doc="open | triaging | in_progress | resolved",
    )
    assignee: Mapped[str] = mapped_column(String(128), nullable=False, default="unassigned")
    # AI artefacts (nullable until the right agent has run).
    triage_json: Mapped[dict[str, Any] | None] = mapped_column(JSON, nullable=True)
    rca_json: Mapped[dict[str, Any] | None] = mapped_column(JSON, nullable=True)
    mitigation_json: Mapped[dict[str, Any] | None] = mapped_column(JSON, nullable=True)
    arch_node: Mapped[str | None] = mapped_column(String(255), nullable=True)
    # Audit log — list of TicketEvent dicts.
    history_json: Mapped[list[dict[str, Any]]] = mapped_column(JSON, nullable=False, default=list)
    # Cross-system identifier (e.g. ServiceNow sys_id, Jira key).
    external_id: Mapped[str | None] = mapped_column(String(128), nullable=True, index=True)
    created_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True), nullable=False, default=_utc_now
    )
    updated_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True), nullable=False, default=_utc_now, onupdate=_utc_now
    )

    __table_args__ = (
        Index("ix_tickets_project_assignee", "project_id", "assignee"),
        Index("ix_tickets_status_updated", "status", "updated_at"),
    )

    def __repr__(self) -> str:
        return f"<Ticket id={self.id[:8]} {self.severity} {self.status} @{self.assignee}>"


class Runbook(Base):
    """A codified runbook the L1 Runbook Executor agent walks.

    Steps are a JSON list of `RunbookStep` dicts. `is_write` per step
    drives the approval gate at execution time. Tenant-wide for now
    (no project_id) — runbooks are shared org capabilities.
    """

    __tablename__ = "runbooks"

    id: Mapped[str] = mapped_column(String(64), primary_key=True)
    title: Mapped[str] = mapped_column(String(255), nullable=False)
    category: Mapped[str] = mapped_column(String(64), nullable=False, index=True)
    cloud: Mapped[str] = mapped_column(String(16), nullable=False, index=True, doc="aws | azure | cross")
    severity_hint: Mapped[str] = mapped_column(String(8), nullable=False, default="SEV3")
    prerequisites_json: Mapped[list[str]] = mapped_column(JSON, nullable=False, default=list)
    # List of { order, action, why, expected_result, is_write, tool_hint? }
    steps_json: Mapped[list[dict[str, Any]]] = mapped_column(JSON, nullable=False, default=list)
    expected_outcome: Mapped[str] = mapped_column(Text, nullable=False, default="")
    updated_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True), nullable=False, default=_utc_now, onupdate=_utc_now
    )

    def __repr__(self) -> str:
        return f"<Runbook id={self.id} {self.cloud} {self.category}>"


class WorkflowRun(Base):
    """One execution of a custom workflow (authored or seeded).

    `steps_json` snapshots the WorkflowStep[] at run time so a later
    edit to the workflow definition doesn't retroactively change a
    completed run's history. `context_json` is the shared dict that
    flows through agent steps.
    """

    __tablename__ = "workflow_runs"

    id: Mapped[str] = mapped_column(String(32), primary_key=True, default=_new_id)
    workflow_id: Mapped[str] = mapped_column(String(64), nullable=False, index=True)
    project_id: Mapped[str | None] = mapped_column(String(64), nullable=True, index=True)
    triggered_by: Mapped[str | None] = mapped_column(String(128), nullable=True)
    started_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True), nullable=False, default=_utc_now
    )
    finished_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True), nullable=True)
    status: Mapped[str] = mapped_column(
        String(32),
        nullable=False,
        default="running",
        doc="running | awaiting_approval | completed | failed | cancelled",
    )
    # Snapshot of the workflow's steps + per-step status (queued | running |
    # awaiting_approval | completed | failed). The streaming endpoint
    # updates this in place as it emits events.
    steps_json: Mapped[list[dict[str, Any]]] = mapped_column(JSON, nullable=False, default=list)
    total_cost_usd: Mapped[float] = mapped_column(nullable=False, default=0.0)
    # Free-form context dict (ticket id, target, runbook id, ...). Agents
    # both read and write here.
    context_json: Mapped[dict[str, Any]] = mapped_column(JSON, nullable=False, default=dict)

    def __repr__(self) -> str:
        return f"<WorkflowRun id={self.id[:8]} wf={self.workflow_id} {self.status}>"


class Approval(Base):
    """A pending or decided approval gate within a WorkflowRun.

    The orchestrator inserts a row when a write step asks for sign-off;
    the frontend polls + accepts the decision via the approvals router.
    The row stays for audit (resolved approvals never get deleted).
    """

    __tablename__ = "approvals"

    id: Mapped[str] = mapped_column(String(32), primary_key=True, default=_new_id)
    workflow_run_id: Mapped[str] = mapped_column(String(32), nullable=False, index=True)
    step_id: Mapped[str] = mapped_column(String(64), nullable=False)
    agent_id: Mapped[str] = mapped_column(String(64), nullable=False)
    action: Mapped[str] = mapped_column(String(255), nullable=False)
    # Args the operation will run with — surfaced to the L1 for review.
    args_json: Mapped[dict[str, Any]] = mapped_column(JSON, nullable=False, default=dict)
    risk: Mapped[str] = mapped_column(String(16), nullable=False, default="medium")
    status: Mapped[str] = mapped_column(
        String(16),
        nullable=False,
        default="pending",
        doc="pending | approved | rejected | expired",
    )
    requested_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True), nullable=False, default=_utc_now
    )
    decided_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True), nullable=True)
    decided_by: Mapped[str | None] = mapped_column(String(128), nullable=True)
    decision_note: Mapped[str | None] = mapped_column(Text, nullable=True)

    __table_args__ = (Index("ix_approvals_status_requested", "status", "requested_at"),)

    def __repr__(self) -> str:
        return f"<Approval id={self.id[:8]} {self.status} {self.action}>"


class Shift(Base):
    """One engineer's shift — what they worked on + the hand-off note."""

    __tablename__ = "shifts"

    id: Mapped[str] = mapped_column(String(32), primary_key=True, default=_new_id)
    engineer_handle: Mapped[str] = mapped_column(String(128), nullable=False, index=True)
    started_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True), nullable=False, default=_utc_now
    )
    ended_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True), nullable=True)
    # Tickets touched in this shift — list of ticket ids the agent uses to
    # compose the hand-off note.
    tickets_touched_json: Mapped[list[str]] = mapped_column(JSON, nullable=False, default=list)
    handoff_markdown: Mapped[str | None] = mapped_column(Text, nullable=True)
    published_to_json: Mapped[list[str]] = mapped_column(
        JSON, nullable=False, default=list, doc="['servicenow', 'slack', ...]"
    )

    def __repr__(self) -> str:
        ended = "open" if self.ended_at is None else self.ended_at.isoformat()
        return f"<Shift id={self.id[:8]} @{self.engineer_handle} ended={ended}>"


class IntegrationCredential(Base):
    """Connected external system (ServiceNow / Jira / Slack / PagerDuty).

    `secret_ref` is a pointer (env var name, secret-manager key) — we
    never store the raw secret in this table. Real OAuth lands in Q2;
    until then this row holds the configured endpoint + account label.
    """

    __tablename__ = "integration_credentials"

    id: Mapped[str] = mapped_column(String(32), primary_key=True, default=_new_id)
    kind: Mapped[str] = mapped_column(String(32), nullable=False, index=True)
    label: Mapped[str] = mapped_column(String(255), nullable=False)
    endpoint: Mapped[str] = mapped_column(String(512), nullable=False)
    account: Mapped[str | None] = mapped_column(String(255), nullable=True)
    secret_ref: Mapped[str | None] = mapped_column(String(255), nullable=True)
    connected_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True), nullable=False, default=_utc_now
    )
    updated_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True), nullable=False, default=_utc_now, onupdate=_utc_now
    )

    def __repr__(self) -> str:
        return f"<IntegrationCredential {self.kind}={self.label!r}>"


# ── Orgs + workspaces + memberships ────────────────────────────────
#
# Two-level tenancy (Org → Workspace) per the post-login flow the
# Login revamp introduced. Projects (next migration) FK to a workspace;
# tickets / runbooks / workflow_runs already in place stay project-
# scoped and inherit org/workspace through the project FK once that
# migration lands. Today they're independent — that's intentional so
# the L1 ops migration could ship before this one.
#
# Memberships join users (by email — Q2 will introduce a User table
# behind real OAuth) to orgs with a role. ``role`` ∈ {owner, admin,
# member}; ``owner`` is the user who created the org (or any user
# explicitly promoted later). Owner is required — a constraint
# enforced at the application layer (storage.create_org auto-inserts
# the owner membership). Without that enforcement an org can become
# orphaned, so don't bypass the helper.


class Org(Base):
    """One tenant — a company / customer the platform serves.

    `slug` is the URL-friendly identifier (kebab-case, lowercase) and
    must be unique tenant-wide. `plan` drives the badge + feature gates
    in the UI (free / team / enterprise).
    """

    __tablename__ = "orgs"

    id: Mapped[str] = mapped_column(String(32), primary_key=True, default=_new_id)
    name: Mapped[str] = mapped_column(String(255), nullable=False)
    slug: Mapped[str] = mapped_column(String(64), nullable=False, unique=True, index=True)
    plan: Mapped[str] = mapped_column(
        String(16),
        nullable=False,
        default="enterprise",
        doc="free | team | enterprise",
    )
    initials: Mapped[str | None] = mapped_column(String(4), nullable=True)
    created_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True), nullable=False, default=_utc_now
    )
    updated_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True), nullable=False, default=_utc_now, onupdate=_utc_now
    )

    def __repr__(self) -> str:
        return f"<Org id={self.id[:8]} {self.name!r} plan={self.plan}>"


class Workspace(Base):
    """One environment / division inside an Org.

    A workspace is the unit projects belong to ("Production", "R&D",
    "Customer X"). When projects migrate to Postgres they'll add a
    ``workspace_id`` FK.

    ``mode`` (added in 0007) splits the workspace into one of three
    journeys — Build (greenfield design + IaC), Operate (brownfield
    IT4IT + SRE), or Hybrid (show everything). Drives sidebar
    filtering, Matrix AI persona selection, Command Center layout,
    and webhook intake. ``None`` means the user hasn't picked yet;
    the frontend treats null as ``hybrid``.
    """

    __tablename__ = "workspaces"

    id: Mapped[str] = mapped_column(String(32), primary_key=True, default=_new_id)
    org_id: Mapped[str] = mapped_column(String(32), nullable=False, index=True)
    name: Mapped[str] = mapped_column(String(255), nullable=False)
    description: Mapped[str | None] = mapped_column(Text, nullable=True)
    mode: Mapped[str | None] = mapped_column(
        String(16), nullable=True, doc="build | operate | hybrid"
    )
    created_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True), nullable=False, default=_utc_now
    )
    updated_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True), nullable=False, default=_utc_now, onupdate=_utc_now
    )

    __table_args__ = (
        Index("ix_workspaces_org_name", "org_id", "name"),
    )

    def __repr__(self) -> str:
        return f"<Workspace id={self.id[:8]} org={self.org_id[:8]} {self.name!r}>"


class OrgMembership(Base):
    """User membership in an org with a role.

    Until a User table lands behind real OAuth, the user is identified
    by ``user_email``. The (org_id, user_email) pair is unique — a user
    can hold only one role per org. To change a role, update the
    existing row rather than insert a new one (handled by the storage
    helper).
    """

    __tablename__ = "org_memberships"

    id: Mapped[str] = mapped_column(String(32), primary_key=True, default=_new_id)
    org_id: Mapped[str] = mapped_column(String(32), nullable=False, index=True)
    user_email: Mapped[str] = mapped_column(String(255), nullable=False, index=True)
    role: Mapped[str] = mapped_column(
        String(16),
        nullable=False,
        default="member",
        doc="owner | admin | member",
    )
    joined_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True), nullable=False, default=_utc_now
    )

    __table_args__ = (
        # (org, user) uniqueness — drives "is the user already a
        # member?" queries cheaply and prevents accidental duplicates.
        Index("ix_org_memberships_org_user", "org_id", "user_email", unique=True),
    )

    def __repr__(self) -> str:
        return f"<OrgMembership org={self.org_id[:8]} user={self.user_email} role={self.role}>"


# ── Projects ──────────────────────────────────────────────────────
#
# Top-level unit of work. Belongs to a workspace (FK at the
# application layer — see ``modules/projects/storage.create_project``),
# which in turn belongs to an Org (via the 0003 migration). The
# environments + architectures + canvas state live in
# ``environments_json`` as nested arrays — same pattern as
# ``Ticket.history_json`` / ``WorkflowRun.steps_json``. We don't
# query across the nested shape today; the moment we need to (e.g.
# "all production environments across all projects"), the nested
# field gets normalised into its own table — that's a deliberate
# future migration, not a constraint we need to pre-pay for.


class Project(Base):
    """One platform-engineering project — the unit users open in
    Architecture Studio + the parent of every artefact downstream
    (IaC bundles, deploy events, tickets that reference it).

    `slug` is unique WITHIN a workspace (two projects with the same
    name in different workspaces is fine, two in the same workspace
    is a UX trap). Enforced at the application layer in
    ``storage.create_project``.

    ``status`` ∈ {draft, generating, ready} matches the FE state
    machine so the UI doesn't need a translation layer.

    Governance metadata (``owner``, ``data_class``, ``compliance``,
    ``region``) is set once at creation by the new-project wizard
    and surfaces on the project card + in the IaC tags.
    """

    __tablename__ = "projects"

    id: Mapped[str] = mapped_column(String(32), primary_key=True, default=_new_id)
    workspace_id: Mapped[str] = mapped_column(String(32), nullable=False, index=True)
    name: Mapped[str] = mapped_column(String(255), nullable=False)
    slug: Mapped[str] = mapped_column(String(128), nullable=False)
    cloud: Mapped[str] = mapped_column(String(8), nullable=False, doc="azure | aws | gcp")
    status: Mapped[str] = mapped_column(
        String(16),
        nullable=False,
        default="draft",
        doc="draft | generating | ready",
    )

    # Governance metadata captured at creation. Optional because
    # legacy projects (pre-wizard) may not have all fields.
    owner: Mapped[str | None] = mapped_column(String(255), nullable=True)
    data_class: Mapped[str | None] = mapped_column(String(32), nullable=True)
    compliance_json: Mapped[list[str]] = mapped_column(JSON, nullable=False, default=list)
    region: Mapped[str | None] = mapped_column(String(64), nullable=True)
    iac_format: Mapped[str | None] = mapped_column(
        String(32), nullable=True,
        doc="terraform | arm | cloudformation | deployment-manager",
    )

    # AI-assisted ProjectPlan (free-form JSON the wizard locks before
    # the user opens the Studio). Empty dict until generated.
    plan_json: Mapped[dict[str, Any]] = mapped_column(JSON, nullable=False, default=dict)

    state_backend_config_json: Mapped[dict[str, Any] | None] = mapped_column(
        JSON, nullable=True,
        doc="StateBackendConfig dict — Azure Storage Account hosting terraform state. None until first deploy.",
    )

    # Environments → architectures tree. Stored verbatim so the FE
    # round-trip is lossless. When we want to query across this
    # tree (e.g. "every architecture using EKS"), the schema migration
    # extracts it.
    environments_json: Mapped[list[dict[str, Any]]] = mapped_column(JSON, nullable=False, default=list)

    archived_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True), nullable=True)
    created_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True), nullable=False, default=_utc_now
    )
    updated_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True), nullable=False, default=_utc_now, onupdate=_utc_now
    )

    __table_args__ = (
        # Within a workspace, (workspace_id, slug) is unique — drives
        # "is this slug already taken in this workspace?" lookups + the
        # collision rejection in storage.create_project. Cross-workspace
        # duplicates are fine.
        Index("ix_projects_workspace_slug", "workspace_id", "slug", unique=True),
        Index("ix_projects_workspace_status", "workspace_id", "status"),
    )

    def __repr__(self) -> str:
        return f"<Project id={self.id[:8]} ws={self.workspace_id[:8]} {self.name!r}>"


# ── Matrix AI conversations (C3) ───────────────────────────────────
#
# Persisted chat with the Enterprise Platform Engineer agent. A
# conversation is a sequence of user + assistant turns. Assistant
# turns carry the full structured 7-section response as JSON so
# replay + audit work without re-running the LLM. Scoped optionally
# to a project + a user — both nullable so an unauthenticated /
# project-less ad-hoc question (e.g. the "Quick Ask" path) still
# works.


class MatrixConversation(Base):
    """One Matrix AI chat thread.

    ``title`` is auto-derived from the first user message (truncated
    to ~120 chars). ``last_message_at`` drives the recent-threads
    list in the launcher's history dropdown. ``archived_at`` is the
    soft-delete column — archived threads stay queryable for audit
    but disappear from the recent list.
    """

    __tablename__ = "matrix_conversations"

    id: Mapped[str] = mapped_column(String(32), primary_key=True, default=_new_id)
    project_id: Mapped[str | None] = mapped_column(String(64), nullable=True)
    user_email: Mapped[str | None] = mapped_column(String(255), nullable=True)
    title: Mapped[str] = mapped_column(String(255), nullable=False, default="New conversation")
    active_module: Mapped[str | None] = mapped_column(String(64), nullable=True)
    archived_at: Mapped[datetime | None] = mapped_column(
        DateTime(timezone=True), nullable=True
    )
    last_message_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True), nullable=False, default=_utc_now
    )
    created_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True), nullable=False, default=_utc_now
    )
    updated_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True), nullable=False, default=_utc_now, onupdate=_utc_now
    )

    __table_args__ = (
        Index("ix_matrix_conversations_project_user", "project_id", "user_email"),
        Index("ix_matrix_conversations_last_message", "last_message_at"),
    )

    def __repr__(self) -> str:
        return f"<MatrixConversation id={self.id[:8]} project={self.project_id} {self.title!r}>"


class MatrixMessage(Base):
    """One turn in a Matrix AI conversation.

    User turns carry plain ``content`` + a null ``response_json``.
    Assistant turns store both: ``content`` is the rendered summary
    (so the recent-threads dropdown can preview cheaply), and
    ``response_json`` is the full ``PlatformEngineerResponse`` (with
    hydrated tool metadata) for replay.

    ``sequence`` is 1-based within a conversation and uniqued so the
    panel renders messages in the order they were sent — without a
    timestamp SORT BY that two near-simultaneous inserts could race.
    """

    __tablename__ = "matrix_messages"

    id: Mapped[str] = mapped_column(String(32), primary_key=True, default=_new_id)
    conversation_id: Mapped[str] = mapped_column(String(32), nullable=False)
    sequence: Mapped[int] = mapped_column(Integer, nullable=False)
    role: Mapped[str] = mapped_column(String(16), nullable=False, doc="user | assistant")
    content: Mapped[str] = mapped_column(Text, nullable=False)
    response_json: Mapped[dict[str, Any] | None] = mapped_column(JSON, nullable=True)
    model: Mapped[str | None] = mapped_column(String(64), nullable=True)
    input_tokens: Mapped[int] = mapped_column(Integer, nullable=False, default=0)
    output_tokens: Mapped[int] = mapped_column(Integer, nullable=False, default=0)
    cost_usd: Mapped[float] = mapped_column(Float, nullable=False, default=0.0)
    created_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True), nullable=False, default=_utc_now
    )

    __table_args__ = (
        Index(
            "ix_matrix_messages_conversation_sequence",
            "conversation_id",
            "sequence",
            unique=True,
        ),
    )

    def __repr__(self) -> str:
        return f"<MatrixMessage conv={self.conversation_id[:8]} seq={self.sequence} {self.role}>"


class MatrixApproval(Base):
    """One pending or decided approval gate inside a Matrix AI plan.

    Each ``write``-tier step of an assistant message creates a row
    here. The frontend renders an inline Approve / Reject banner per
    row; the decide endpoint flips the status. Resolved rows stay
    forever for audit — they never delete.

    ``tool_args_json`` is the list of ``{name, value}`` pairs the
    agent proposed (the user reviews these inside the banner). On
    execution success the result lands in ``execution_result_json``
    (e.g. ``{"applied": true, "summary": "Added compute service
    'payments-api' to subnet snet-app"}``) — surfaced as the banner's
    "Applied ✓" footer.
    """

    __tablename__ = "matrix_approvals"

    id: Mapped[str] = mapped_column(String(32), primary_key=True, default=_new_id)
    conversation_id: Mapped[str] = mapped_column(String(32), nullable=False)
    message_id: Mapped[str] = mapped_column(String(32), nullable=False)
    step_index: Mapped[int] = mapped_column(Integer, nullable=False)
    tool_id: Mapped[str] = mapped_column(String(128), nullable=False)
    tool_args_json: Mapped[list[dict[str, Any]]] = mapped_column(
        JSON, nullable=False, default=list
    )
    title: Mapped[str] = mapped_column(String(512), nullable=False)
    rationale: Mapped[str] = mapped_column(Text, nullable=False, default="")
    risk_tier: Mapped[str] = mapped_column(
        String(16), nullable=False, default="write",
        doc="read | write | approval",
    )
    status: Mapped[str] = mapped_column(
        String(16), nullable=False, default="pending",
        doc="pending | approved | rejected | executed | failed",
    )
    decided_by: Mapped[str | None] = mapped_column(String(255), nullable=True)
    decision_note: Mapped[str | None] = mapped_column(Text, nullable=True)
    decided_at: Mapped[datetime | None] = mapped_column(
        DateTime(timezone=True), nullable=True
    )
    executed_at: Mapped[datetime | None] = mapped_column(
        DateTime(timezone=True), nullable=True
    )
    execution_result_json: Mapped[dict[str, Any] | None] = mapped_column(
        JSON, nullable=True
    )
    requested_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True), nullable=False, default=_utc_now
    )

    __table_args__ = (
        Index(
            "ix_matrix_approvals_conversation_status",
            "conversation_id",
            "status",
        ),
        Index("ix_matrix_approvals_message", "message_id"),
    )

    def __repr__(self) -> str:
        return f"<MatrixApproval id={self.id[:8]} {self.tool_id} {self.status}>"


# ── Users + auth sessions (0008) ───────────────────────────────────


class User(Base):
    """One human user. ``provider`` picks how they authenticate:

      • ``local`` — email + ``password_hash`` (scrypt).
      • ``entra`` — Microsoft Entra ID OAuth; ``external_id`` is the
        Entra ``oid`` (immutable user object id), ``tenant_id`` is
        the directory.
      • ``google`` / ``github`` — future providers, same shape.

    Email is unique tenant-wide (lowercased). A user can only have
    one provider — the first sign-up wins; the same email signing in
    via a different provider is rejected at the route layer with a
    clear error so admins know to consolidate or rotate."""

    __tablename__ = "users"

    id: Mapped[str] = mapped_column(String(32), primary_key=True, default=_new_id)
    email: Mapped[str] = mapped_column(String(255), nullable=False, unique=True, index=True)
    name: Mapped[str | None] = mapped_column(String(255), nullable=True)
    provider: Mapped[str] = mapped_column(
        String(16), nullable=False, default="local",
        doc="local | entra | google | github",
    )
    password_hash: Mapped[str | None] = mapped_column(Text, nullable=True)
    external_id: Mapped[str | None] = mapped_column(String(255), nullable=True)
    tenant_id: Mapped[str | None] = mapped_column(String(255), nullable=True)
    created_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True), nullable=False, default=_utc_now
    )
    updated_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True), nullable=False, default=_utc_now, onupdate=_utc_now
    )
    last_login_at: Mapped[datetime | None] = mapped_column(
        DateTime(timezone=True), nullable=True
    )

    __table_args__ = (
        Index("ix_users_provider_external", "provider", "external_id"),
    )

    def __repr__(self) -> str:
        return f"<User id={self.id[:8]} {self.email} provider={self.provider}>"


class Tenant(Base):
    """Step 2 of the entry flow — domain-driven enterprise resolver.

    A Tenant is the routing layer: the user types ``acme.com``, we
    look up this row, return the IdP + products + region + compliance
    posture + SSO-required flag. The Sign-In panel adapts to the
    resolution (collapses password fields under SSO-required, etc.).

    Tenants are populated by an admin / IT seed; one tenant per
    enterprise domain. Provider-specific extras (Entra tenant id,
    SAML metadata URL) live in ``identity_provider_config_json`` so
    the table doesn't grow a column per IdP variant."""

    __tablename__ = "tenants"

    id: Mapped[str] = mapped_column(String(32), primary_key=True, default=_new_id)
    name: Mapped[str] = mapped_column(String(255), nullable=False)
    domain: Mapped[str] = mapped_column(
        String(255), nullable=False, unique=True, index=True
    )
    identity_provider: Mapped[str] = mapped_column(
        String(32), nullable=False, default="local",
        doc="local | entra | saml | google | github",
    )
    identity_provider_config_json: Mapped[dict[str, Any]] = mapped_column(
        JSON, nullable=False, default=dict,
    )
    enabled_products_json: Mapped[list[str]] = mapped_column(
        JSON, nullable=False, default=list,
    )
    region: Mapped[str] = mapped_column(String(32), nullable=False, default="us-east")
    compliance_profile: Mapped[str] = mapped_column(
        String(32), nullable=False, default="enterprise",
        doc="public | enterprise | regulated",
    )
    sso_required: Mapped[bool] = mapped_column(Boolean, nullable=False, default=False)
    created_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True), nullable=False, default=_utc_now
    )
    updated_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True), nullable=False, default=_utc_now, onupdate=_utc_now
    )

    def __repr__(self) -> str:
        return f"<Tenant {self.domain} → {self.identity_provider} sso={self.sso_required}>"


class AuthSession(Base):
    """One authenticated browser session. The opaque token in
    ``Authorization: Bearer <token>`` is never stored as-is — we
    keep ``sha256(token)`` and constant-time compare on validate.

    Sessions expire (default 30 days from ``created_at``). Logout
    flips ``revoked_at``; the row stays forever for audit."""

    __tablename__ = "auth_sessions"

    id: Mapped[str] = mapped_column(String(32), primary_key=True, default=_new_id)
    user_id: Mapped[str] = mapped_column(String(32), nullable=False, index=True)
    token_hash: Mapped[str] = mapped_column(
        String(64), nullable=False, unique=True, index=True
    )
    expires_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True), nullable=False
    )
    user_agent: Mapped[str | None] = mapped_column(String(255), nullable=True)
    ip_addr: Mapped[str | None] = mapped_column(String(64), nullable=True)
    created_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True), nullable=False, default=_utc_now
    )
    last_used_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True), nullable=False, default=_utc_now
    )
    revoked_at: Mapped[datetime | None] = mapped_column(
        DateTime(timezone=True), nullable=True
    )

    def __repr__(self) -> str:
        state = "revoked" if self.revoked_at else "active"
        return f"<AuthSession id={self.id[:8]} user={self.user_id[:8]} {state}>"


# ── Security hardening (0010) ──────────────────────────────────────


class AuthFailure(Base):
    """One failed local-login attempt — row per failure, never updated.

    The lockout middleware queries for rows in a sliding window
    (last 15 min, same email + ip) and locks the account when the
    count exceeds the threshold. Keying on (email, ip) prevents an
    attacker from locking a victim out — they'd have to hammer from
    the victim's IP."""

    __tablename__ = "auth_failures"

    id: Mapped[str] = mapped_column(String(32), primary_key=True, default=_new_id)
    email: Mapped[str] = mapped_column(String(255), nullable=False)
    ip_addr: Mapped[str] = mapped_column(String(64), nullable=False)
    occurred_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True), nullable=False, default=_utc_now,
    )
    reason: Mapped[str] = mapped_column(
        String(64), nullable=False, default="bad_password",
        doc="bad_password | unknown_user | provider_mismatch",
    )

    __table_args__ = (
        Index(
            "ix_auth_failures_email_ip_occurred",
            "email", "ip_addr", "occurred_at",
        ),
        Index("ix_auth_failures_email_occurred", "email", "occurred_at"),
    )

    def __repr__(self) -> str:
        return f"<AuthFailure {self.email} from {self.ip_addr} ({self.reason})>"


class AuditEvent(Base):
    """One append-only audit log entry.

    Every authentication-relevant action records here: logins (success
    + failure), lockouts, logouts, registrations, password-reset
    issuance + completion. The admin audit page reads from this table
    paginated by ``ts DESC``.

    ``metadata_json`` carries action-specific extras (lockout window,
    failure reason, the admin who issued a reset token, …) so the
    table doesn't sprout a column per action variant.

    No FK to ``users`` — the actor may be unknown (failed login for a
    non-existent email) or the user may be hard-deleted later; the
    event still needs to survive."""

    __tablename__ = "audit_events"

    id: Mapped[str] = mapped_column(String(32), primary_key=True, default=_new_id)
    ts: Mapped[datetime] = mapped_column(
        DateTime(timezone=True), nullable=False, default=_utc_now,
    )
    actor_user_id: Mapped[str | None] = mapped_column(String(32), nullable=True)
    actor_email: Mapped[str | None] = mapped_column(String(255), nullable=True)
    tenant_id: Mapped[str | None] = mapped_column(String(32), nullable=True)
    action: Mapped[str] = mapped_column(
        String(64), nullable=False,
        doc=(
            "auth.login.success | auth.login.failure | auth.logout | "
            "auth.lockout | auth.unlock | auth.register | "
            "auth.password.reset_requested | auth.password.reset_completed"
        ),
    )
    target_type: Mapped[str | None] = mapped_column(String(32), nullable=True)
    target_id: Mapped[str | None] = mapped_column(String(64), nullable=True)
    ip_addr: Mapped[str | None] = mapped_column(String(64), nullable=True)
    user_agent: Mapped[str | None] = mapped_column(String(255), nullable=True)
    outcome: Mapped[str] = mapped_column(
        String(16), nullable=False, default="success",
        doc="success | failure",
    )
    metadata_json: Mapped[dict[str, Any]] = mapped_column(
        JSON, nullable=False, default=dict,
    )

    __table_args__ = (
        Index("ix_audit_events_ts", "ts"),
        Index("ix_audit_events_actor_ts", "actor_user_id", "ts"),
        Index("ix_audit_events_action_ts", "action", "ts"),
    )

    def __repr__(self) -> str:
        return f"<AuditEvent {self.action} actor={self.actor_email} {self.outcome}>"


class PasswordResetToken(Base):
    """One admin-issued password-reset token.

    Admins call ``POST /api/auth/admin/reset-password`` to issue a
    token; the response includes the raw token exactly once (admins
    paste it into chat / phone the user). The DB only stores
    ``sha256(raw)`` so a DB compromise can't replay tokens.

    TTL = 30 minutes from ``created_at``. ``used_at`` is flipped on
    successful redemption; the row stays for audit (admins can see
    "who issued, who consumed, when")."""

    __tablename__ = "password_reset_tokens"

    id: Mapped[str] = mapped_column(String(32), primary_key=True, default=_new_id)
    user_id: Mapped[str] = mapped_column(String(32), nullable=False)
    token_hash: Mapped[str] = mapped_column(
        String(64), nullable=False, unique=True, index=True,
        doc="sha256(raw_token) — raw never persisted",
    )
    issued_by_email: Mapped[str] = mapped_column(String(255), nullable=False)
    created_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True), nullable=False, default=_utc_now,
    )
    expires_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True), nullable=False,
    )
    used_at: Mapped[datetime | None] = mapped_column(
        DateTime(timezone=True), nullable=True,
    )

    __table_args__ = (
        Index("ix_password_reset_tokens_user_id", "user_id"),
    )

    def __repr__(self) -> str:
        state = "used" if self.used_at else "pending"
        return f"<PasswordResetToken user={self.user_id[:8]} {state}>"


# ── Cloud connections + Git provider configs (0011) ────────────────
#
# Both tables persist credentials the operator pastes in via the UI
# (Azure SP for deploy, GitHub PAT / ADO PAT for push). Plaintext at
# rest is unacceptable — `encrypted_secret` holds a Fernet-encrypted
# blob (see ``matrix_mado.core.secrets``). The DB only ever sees
# ciphertext; decryption happens in the storage layer on read.
#
# Both tables existed in-memory before — the operator had to re-enter
# creds on every uvicorn restart. The 0011 migration moves them to
# durable storage with encryption-at-rest.


class CloudConnection(Base):
    """One pasted-in cloud credential (Azure SP / AWS access key / etc).

    ``encrypted_secret`` is a Fernet ciphertext over the auth payload's
    JSON dump — the field names + values that vary per cloud
    (tenant_id / client_id / client_secret / subscription_id for Azure;
    access_key_id / secret_access_key / region for AWS).

    The non-secret status fields (``status``, ``scope_summary``,
    ``last_tested_at``, ``detail``) stay plaintext so list/query
    paths don't have to decrypt every row just to render the inbox.

    Per CLAUDE.md tenant scoping: until real auth lands, every row
    is keyed to ``tenant_id="default-tenant"`` — matches the existing
    in-memory store the cloud_connect router uses today.
    """

    __tablename__ = "cloud_connections"

    id: Mapped[str] = mapped_column(String(32), primary_key=True, default=_new_id)
    tenant_id: Mapped[str] = mapped_column(String(64), nullable=False, index=True)
    label: Mapped[str] = mapped_column(String(255), nullable=False)
    cloud: Mapped[str] = mapped_column(String(16), nullable=False, doc="azure | aws | gcp")
    auth_kind: Mapped[str] = mapped_column(
        String(32), nullable=False,
        doc="azure_sp | aws_access_key | aws_assume_role",
    )
    encrypted_secret: Mapped[str] = mapped_column(
        Text, nullable=False,
        doc="Fernet ciphertext over a JSON dump of the auth payload.",
    )
    status: Mapped[str] = mapped_column(
        String(16), nullable=False, default="draft",
        doc="draft | connected | auth_failed | scope_failed | error",
    )
    scope_summary: Mapped[str] = mapped_column(String(512), nullable=False, default="")
    last_tested_at: Mapped[str | None] = mapped_column(String(64), nullable=True)
    last_scanned_at: Mapped[str | None] = mapped_column(String(64), nullable=True)
    detail: Mapped[str] = mapped_column(Text, nullable=False, default="")
    created_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True), nullable=False, default=_utc_now,
    )
    updated_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True), nullable=False, default=_utc_now, onupdate=_utc_now,
    )

    __table_args__ = (
        Index("ix_cloud_connections_tenant", "tenant_id"),
    )

    def __repr__(self) -> str:
        return f"<CloudConnection {self.cloud}/{self.label!r} status={self.status}>"


class GitProviderConfig(Base):
    """One pasted-in Git-provider configuration (GitHub / Azure DevOps /
    GitLab / Bitbucket). Replaces the in-memory ``_runtime_overrides``
    dict in ``modules.gitops.providers``.

    ``encrypted_secret`` holds the PAT / token / app_password — the
    only field that's actually sensitive. ``config_json`` holds the
    non-secret fields (owner / repo / org_url / project / workspace)
    in plaintext so list views can render them.

    One row per (tenant_id, provider) tuple — configuring a provider
    twice updates the existing row.
    """

    __tablename__ = "git_provider_configs"

    id: Mapped[str] = mapped_column(String(32), primary_key=True, default=_new_id)
    tenant_id: Mapped[str] = mapped_column(String(64), nullable=False, index=True)
    provider: Mapped[str] = mapped_column(
        String(32), nullable=False,
        doc="github | gitlab | bitbucket | azure_devops",
    )
    encrypted_secret: Mapped[str] = mapped_column(
        Text, nullable=False, default="",
        doc="Fernet ciphertext over the provider's PAT / app_password.",
    )
    config_json: Mapped[dict[str, Any]] = mapped_column(
        JSON, nullable=False, default=dict,
        doc=(
            "Non-secret fields keyed by the settings attribute they "
            "override: github_owner, github_repo, ado_org_url, "
            "ado_project, ado_repo, etc."
        ),
    )
    created_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True), nullable=False, default=_utc_now,
    )
    updated_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True), nullable=False, default=_utc_now, onupdate=_utc_now,
    )

    __table_args__ = (
        Index("ix_git_provider_configs_tenant_provider", "tenant_id", "provider", unique=True),
    )

    def __repr__(self) -> str:
        return f"<GitProviderConfig {self.provider} tenant={self.tenant_id[:8]}>"


# ── Schema cache (0012) ────────────────────────────────────────────
#
# One row per (provider, provider_version, resource_type). Holds the
# AI-curated, provider-validated ResourceSchema as JSON so the UI
# never has to ship a hand-coded schema for every Azure / AWS / GCP
# resource type. Cache hit → return rows from here; miss → backend
# generates via the LLM curator, validates with `terraform validate`,
# writes back, returns. See modules/schema_registry/.


class SchemaCache(Base):
    """Curated UI schema + HCL templates for a single TF resource type.

    ``curated_schema_json`` is the full ResourceSchema (fields, defaults,
    groups, best-practice flags) the canvas form renders from.
    ``block_template`` + ``extra_templates_json`` are Mustache-lite HCL
    template strings the emitter renders at TF generation time. Storing
    them as text (not JS callbacks) lets the cache survive a restart
    and lets the LLM curator produce them.

    ``validated`` flips true after a fixture rendered from this schema
    passes ``terraform validate`` against the actual provider binary.
    Untrusted (validated=False) rows are still cached so we don't pay
    the LLM cost twice — but the UI labels them "experimental" and the
    deploy path can choose to gate on validation."""

    __tablename__ = "schema_cache"

    id: Mapped[str] = mapped_column(String(255), primary_key=True)
    provider: Mapped[str] = mapped_column(
        String(32), nullable=False,
        doc="azurerm | aws | google",
    )
    provider_version: Mapped[str] = mapped_column(String(32), nullable=False)
    resource_type: Mapped[str] = mapped_column(String(128), nullable=False)
    curated_schema_json: Mapped[dict[str, Any]] = mapped_column(JSON, nullable=False)
    block_template: Mapped[str | None] = mapped_column(Text, nullable=True)
    extra_templates_json: Mapped[list[dict[str, Any]]] = mapped_column(
        JSON, nullable=False, default=list,
    )
    sanitize_rules_json: Mapped[dict[str, Any] | None] = mapped_column(JSON, nullable=True)
    validated: Mapped[bool] = mapped_column(Boolean, nullable=False, default=False)
    validation_attempts: Mapped[int] = mapped_column(Integer, nullable=False, default=0)
    validation_log: Mapped[str | None] = mapped_column(Text, nullable=True)
    llm_tokens_in: Mapped[int | None] = mapped_column(Integer, nullable=True)
    llm_tokens_out: Mapped[int | None] = mapped_column(Integer, nullable=True)
    created_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True), nullable=False, default=_utc_now,
    )
    updated_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True), nullable=False, default=_utc_now, onupdate=_utc_now,
    )

    __table_args__ = (
        Index(
            "ix_schema_cache_lookup",
            "provider", "provider_version", "resource_type",
            unique=True,
        ),
    )

    def __repr__(self) -> str:
        status = "✓" if self.validated else "?"
        return f"<SchemaCache {status} {self.provider}@{self.provider_version}/{self.resource_type}>"


class PolicyOverride(Base):
    """Stage-4 Policy Studio server-side store.

    Was localStorage-only through 2026-06-29. Moving to the DB unlocks
    two things the UI-only version couldn't do:

    * **Tenant isolation** — every row carries ``tenant_id``, the same
      convention CloudConnection + GitProviderConfig follow. A tenant
      never sees another tenant's overrides even if they share a project id.
    * **Cross-device continuity** — a customer who authored an override
      on their laptop sees it when they open Matrix on a Codespace
      session. localStorage stayed on one browser profile.

    One row per (tenant_id, project_id) tuple. ``config_json`` is the
    verbatim PolicyOverrides object the UI already builds; we don't
    normalise its inner shape (frameworks / customPolicies / native
    primitives) into per-field tables because no query needs to
    filter inside them. When we do — e.g. "find every tenant that has
    a specific custom-policy rule" — we'll add computed columns then.

    Compare to CloudConnection: the same on-disk pattern minus the
    Fernet encryption, because policy overrides aren't secrets — they
    describe rules, not credentials.
    """

    __tablename__ = "policy_overrides"

    id: Mapped[str] = mapped_column(String(32), primary_key=True, default=_new_id)
    tenant_id: Mapped[str] = mapped_column(String(64), nullable=False, index=True)
    project_id: Mapped[str] = mapped_column(String(64), nullable=False, index=True)
    cloud: Mapped[str] = mapped_column(String(16), nullable=False, doc="azure | aws | gcp")
    config_json: Mapped[dict[str, Any]] = mapped_column(
        JSON, nullable=False,
        doc=(
            "PolicyOverrides shape from ui/features/governance/policy-store.ts: "
            "enabledFrameworks, disabledBuiltInRules, severityOverrides, "
            "customPolicies, nativePrimitives, updatedAt."
        ),
    )
    created_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True), nullable=False, default=_utc_now,
    )
    updated_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True), nullable=False, default=_utc_now, onupdate=_utc_now,
    )

    __table_args__ = (
        # Only one active override document per project per tenant.
        Index(
            "ix_policy_overrides_lookup",
            "tenant_id", "project_id",
            unique=True,
        ),
    )

    def __repr__(self) -> str:
        return f"<PolicyOverride tenant={self.tenant_id} project={self.project_id} cloud={self.cloud}>"
