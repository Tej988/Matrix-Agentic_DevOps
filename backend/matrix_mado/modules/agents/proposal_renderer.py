"""Render a `Proposal` Pydantic model to Markdown.

Two callers today:

1. The **promote-to-corpus** flow ([routers/agents.py]).
   When the salesperson decides a generated proposal was good (or, in a
   later iteration, after edits + export), we render it back into the
   `_workspace/corpus/proposals/_promoted/` folder so the retriever
   picks it up on the next request. This is the loop that makes the
   proposal agent get smarter as the platform is used.

2. The (future) DOCX renderer. Markdown is a clean intermediate
   representation — pandoc-style — that python-docx can walk to emit
   the Word document the client actually sees.

Conventions:
- One `## Section heading` per Proposal field. The chunker keys
  retrieval off these headings, so they must match the field names the
  proposal prompt mentions (executive_summary, scope_of_work, etc.).
- A YAML-style metadata block at the top (`client: ACME, industry: Logistics`)
  so the retriever has high-signal vocabulary about *who* a past
  proposal was for — boosts BM25 scoring for similar customers.
- No emojis, no fancy formatting. Plain paragraphs and dash-bullets.
  Anything else risks polluting the corpus with markdown noise that
  shows up verbatim in future generated proposals.
"""
from __future__ import annotations

from datetime import UTC, datetime

from .schemas import Proposal, StructuredSpec


def render_proposal_md(
    proposal: Proposal,
    spec: StructuredSpec | None = None,
    session_id: str | None = None,
) -> str:
    """Return a Markdown document representing this proposal.

    Includes a small metadata block at the top with the source spec's
    `client_name`, `industry`, `primary_regions`, `compliance_regimes`,
    and `workload_kinds`. These are the exact fields the retriever's
    BM25 query uses, so the metadata block effectively becomes the
    document's retrieval anchor.
    """
    lines: list[str] = [f"# {proposal.title}", ""]

    # ─── Metadata header ────────────────────────────────────────────
    if spec is not None or session_id is not None:
        lines.append("## Document metadata")
        lines.append("")
        if session_id:
            lines.append(f"- Session ID: {session_id}")
        lines.append(f"- Generated: {datetime.now(UTC).strftime('%Y-%m-%d')}")
        if spec is not None:
            if spec.client_name:
                lines.append(f"- Client: {spec.client_name}")
            if spec.industry:
                lines.append(f"- Industry: {spec.industry}")
            if spec.primary_regions:
                lines.append(f"- Primary regions: {', '.join(spec.primary_regions)}")
            if spec.compliance_regimes:
                lines.append(f"- Compliance: {', '.join(spec.compliance_regimes)}")
            if spec.workload_kinds:
                lines.append(f"- Workloads: {', '.join(spec.workload_kinds)}")
            if spec.scale_tier:
                lines.append(f"- Scale: {spec.scale_tier}")
        lines.append("")

    # ─── Proposal sections ──────────────────────────────────────────
    lines.extend([
        "## Executive Summary",
        "",
        proposal.executive_summary,
        "",
        "## Scope of Work",
        "",
        *_bullets(proposal.scope_of_work),
        "",
        "## Out of Scope",
        "",
        *_bullets(proposal.out_of_scope),
        "",
        "## Assumptions",
        "",
        *_bullets(proposal.assumptions),
        "",
        "## Deliverables",
        "",
        *_bullets(proposal.deliverables),
        "",
        "## Timeline",
        "",
    ])
    for phase in proposal.timeline:
        lines.extend([
            f"### {phase.name} ({phase.duration_weeks} weeks)",
            "",
            phase.description,
            "",
        ])

    lines.extend([
        "## Pricing Approach",
        "",
        proposal.pricing_approach,
        "",
        "## Compliance and Security",
        "",
        proposal.compliance_security,
        "",
        "## Risks",
        "",
    ])
    for r in proposal.risks:
        lines.extend([
            f"- **{r.risk}** ({r.likelihood} likelihood)",
            f"  - Mitigation: {r.mitigation}",
        ])
    if not proposal.risks:
        lines.append("_No risks identified._")

    lines.extend([
        "",
        "## Acceptance Criteria",
        "",
        *_bullets(proposal.acceptance_criteria),
        "",
        "## Governance",
        "",
        proposal.governance,
        "",
    ])

    return "\n".join(lines).rstrip() + "\n"


def _bullets(items: list[str]) -> list[str]:
    if not items:
        return ["_None._"]
    return [f"- {item}" for item in items]
