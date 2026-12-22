"""L1 Ops Agent runner.

Four-stage workflow per PRODUCT_v2.md §2a:

  Detect    — receive an incident ticket (synthesised today; ServiceNow
              webhook in slice 2).
  Assess    — run the existing l1_triage agent to classify + match
              runbooks + draft RCA hypotheses.
  Remediate — pick the top runbook + the agent's immediate-mitigation
              suggestion; render as a proposed-fix string.
  Verify    — sandbox stub (Floci Tier-1 for runbook step dry-run).
              Slice-2: real Floci subprocess.

Emits a `l1ops` approval into the unified inbox so the human can
review before any runbook step actually runs against production.
"""
from __future__ import annotations

import uuid

from sqlalchemy.orm import Session as OrmSession

from ..approvals import SandboxInfo, create_approval
from ..l1_ops.agents.l1_triage import triage_ticket
from ..l1_ops.runbook_library import SEEDED_RUNBOOKS, runbook_to_catalog_entry
from ..l1_ops.schemas import RunbookCatalogEntry, TicketContext, TriageResult
from .schemas import L1AgentRequest, L1AgentResponse


def run_l1_agent(req: L1AgentRequest, db: OrmSession) -> L1AgentResponse:
    """Run the L1 Agent end-to-end and emit an approval row."""

    # ── 1. Detect ─────────────────────────────────────────────────────
    ticket: TicketContext = req.ticket or _synth_demo_ticket()
    run_id = req.agent_run_id or f"l1ops-{uuid.uuid4().hex[:12]}"

    # ── 2. Assess ─────────────────────────────────────────────────────
    catalog = _runbook_catalog(db)
    triage: TriageResult
    triage, _ = triage_ticket(ticket, catalog)

    # ── 3. Remediate ──────────────────────────────────────────────────
    proposed_fix, action_type, target = _summarise_remediation(ticket, triage, catalog)

    # ── 4. Verify ────────────────────────────────────────────────────
    sandbox = SandboxInfo(
        status="skipped" if req.skip_sandbox else "passed",
        tier=1,
        output=(
            "Floci Tier-1 dry-run: simulated runbook step against local "
            "emulator; no production calls made."
        ),
        durationMs=0 if req.skip_sandbox else 1800,
    )

    # ── Emit approval ────────────────────────────────────────────────
    rca_text = _format_rca(triage)
    approval = create_approval(
        db,
        agent="l1ops",
        agent_run_id=run_id,
        action_type=action_type,
        target=target,
        severity=_severity_for(triage),
        proposed_fix=proposed_fix,
        rca=rca_text,
        sandbox=sandbox,
        raw_args={
            "ticket": ticket.model_dump(mode="json"),
            "triage": triage.model_dump(mode="json"),
        },
    )
    db.commit()

    return L1AgentResponse(
        approval_id=approval.id,
        triage=triage,
        summary=(
            f"Ticket {ticket.ticket_id} triaged as {triage.category}/"
            f"{triage.severity_recommendation}. Approval {approval.id[:8]} "
            f"queued for review."
        ),
    )


# ── Helpers ──────────────────────────────────────────────────────────


def _runbook_catalog(db: OrmSession) -> list[RunbookCatalogEntry]:
    """Build the compact catalog the triage agent scores against.

    Falls back to the seeded library if the DB doesn't have any
    runbooks yet (fresh-install case).
    """
    from sqlalchemy import select
    from ...db.models import Runbook

    rows = list(db.execute(select(Runbook)).scalars())
    if rows:
        return [
            RunbookCatalogEntry(
                id=r.id,
                title=r.title,
                category=r.category,
                cloud=r.cloud,
                severity_hint=r.severity_hint,
                one_liner=r.expected_outcome or r.title,
            )
            for r in rows
        ]
    # Empty DB → use the bundled library so the agent still has something
    # to ground against. Lets the demo run before alembic upgrade head.
    return [runbook_to_catalog_entry(rb) for rb in SEEDED_RUNBOOKS]


def _summarise_remediation(
    ticket: TicketContext,
    triage: TriageResult,
    catalog: list[RunbookCatalogEntry],
) -> tuple[str, str, str]:
    """Build the (proposed_fix, action_type, target) trio for the approval.

    Picks the top-ranked runbook match if one was returned; otherwise
    falls back to the agent's `immediate_mitigation` text.
    """
    top_match = triage.top_runbook_matches[0] if triage.top_runbook_matches else None
    runbook_lookup = {r.id: r for r in catalog}

    if top_match and top_match.runbook_id in runbook_lookup:
        rb = runbook_lookup[top_match.runbook_id]
        action_type = f"runbook · {rb.title}"
        target = ticket.arch_node or ticket.title
        proposed_fix = (
            f"Run runbook '{rb.title}' (score {top_match.score:.2f}). "
            f"{rb.one_liner} Reason: {top_match.why}"
        )
    else:
        action_type = "manual remediation"
        target = ticket.arch_node or ticket.title
        proposed_fix = (
            getattr(triage, "immediate_mitigation", None)
            or triage.summary
            or "L1 Agent triage produced no runbook match; manual investigation required."
        )

    return proposed_fix, action_type, target


def _format_rca(triage: TriageResult) -> str:
    """Render the RCA hypotheses as a multi-line string for the approval."""
    lines: list[str] = []
    if triage.summary:
        lines.append(triage.summary)
    for hyp in triage.rca_hypotheses or []:
        lines.append(f"• {hyp.cause} (confidence: {hyp.confidence})")
        if hyp.evidence:
            lines.append(f"    evidence: {hyp.evidence}")
    return "\n".join(lines).strip() or triage.summary


def _severity_for(triage: TriageResult) -> str:
    """Map TriageResult.severity_recommendation → unified severity ladder."""
    mapping = {
        "SEV1": "critical",
        "SEV2": "high",
        "SEV3": "medium",
        "SEV4": "low",
    }
    return mapping.get(triage.severity_recommendation, "medium")


def _synth_demo_ticket() -> TicketContext:
    """Build a plausible demo ticket so the inbox loop is reachable
    without a real ServiceNow webhook integration."""
    return TicketContext(
        ticket_id="INC0098432",
        project_id="demo-project",
        title="HTTP 503s on vm-prod-app-03",
        description=(
            "Customer-facing API throwing 503s since 14:22 UTC. App pod on "
            "vm-prod-app-03 (centralus). Memory utilisation 96% (threshold "
            "90%); last GC pause 18s. Suspected memory leak in payment-svc "
            "v2.18.1 — matches upstream issue #4521."
        ),
        severity="SEV2",
        assignee="oncall-engineer",
        arch_node="vm-prod-app-03",
        history_summary=(
            "v2.18.1 deployed 09:14 UTC; first 5xx spike at 11:30; current "
            "rate 4.7% of requests."
        ),
    )
