"""Proposal generation agent.

Takes a confirmed StructuredSpec, returns a structured `Proposal` document
ready for the UI to render or the salesperson to download as DOCX.

Usage:
    from matrix_mado.modules.agents.agents.proposal import generate_proposal

    proposal, usage = generate_proposal(spec)
    print(proposal.title)
    print(proposal.executive_summary)

The optional `context_chunks` argument is the seam where RAG over past
Northwind proposals plugs in — pass retrieved excerpts and the agent
will treat them as style/structure references.
"""
from __future__ import annotations

import structlog

from ....core import load_prompt, run_structured_agent
from ....llm import LLMUsage
from ....settings import settings
from ..retrieval import get_retriever
from ..schemas import Proposal, StructuredSpec

log: structlog.stdlib.BoundLogger = structlog.get_logger()

_SYSTEM_PROMPT = load_prompt(__file__, "proposal")


def generate_proposal(
    spec: StructuredSpec,
    context_chunks: list[str] | None = None,
) -> tuple[Proposal, LLMUsage]:
    """Run the proposal agent on a confirmed spec.

    `context_chunks`, when explicitly provided, are used verbatim as the
    RAG context (useful for tests and for letting callers swap in their
    own retriever). When None, we delegate to the configured retriever
    (`settings.proposal_retriever`) and pass its top-k chunks.
    """
    if context_chunks is None:
        retriever = get_retriever()
        context_chunks = retriever.retrieve(spec, top_k=settings.proposal_rag_top_k)
        log.info(
            "proposal.retrieval",
            backend=settings.proposal_retriever,
            chunks_retrieved=len(context_chunks),
        )

    user_parts = [f"Confirmed spec:\n```json\n{spec.model_dump_json(indent=2)}\n```"]
    if context_chunks:
        joined = "\n\n---\n\n".join(context_chunks)
        user_parts.append(
            "Reference excerpts from past Northwind proposals (use only for style "
            f"and structure, do not copy content verbatim):\n\n{joined}"
        )
    user_message = "\n\n".join(user_parts)

    # Proposal output is the largest of any pre-sales agent — scope (5-8
    # items), timeline (4-6 phases), risks (3-5), full paragraphs for
    # exec_summary / pricing / compliance / governance. 8192 leaves room
    # without forcing the model to truncate mid-section, which is what
    # causes "thin" proposals.
    return run_structured_agent(
        model=settings.agent_proposal_model,
        system_prompt=_SYSTEM_PROMPT,
        user_message=user_message,
        response_model=Proposal,
        schema_name="Proposal",
        max_tokens=8192,
        temperature=0.3,
    )
