"""Adversarial verifier panel for Matrix AI (Layer 4).

After the main Platform Engineer agent produces a 7-section
response, this verifier runs a single LLM call that critiques the
plan through three lenses simultaneously — Security, Cost,
Reliability — and returns up to 9 additional risks (3 per lens)
with ``flagged_by`` set to the lens that raised each.

The runner merges these into the main response's ``risks`` field
so the UI surfaces them inline alongside the main agent's risks,
each tagged with a small "flagged by <lens>" badge.

Gated by ``settings.agent_platform_engineer_verifier_enabled`` —
default OFF since it doubles per-turn LLM cost. Flip on for
production-quality turns where the extra catch is worth the spend.
"""
from __future__ import annotations

from ....core import load_prompt, run_structured_agent
from ....llm import LLMUsage
from ....settings import settings
from ..schemas import PlatformEngineerResponse, VerifierPanelResponse

_VERIFIER_PROMPT = load_prompt(__file__, "verifier_panel")


def _format_user_message(
    user_question: str,
    main_response: PlatformEngineerResponse,
) -> str:
    """Pack the original user question + the main agent's plan into
    a single user message the verifier reads + critiques."""
    parts: list[str] = ["## Original user question\n", user_question, "\n\n"]
    parts.append("## Plan to audit\n")
    parts.append(f"**Summary:** {main_response.summary}\n\n")
    parts.append(f"**Analysis:**\n{main_response.analysis}\n\n")
    parts.append(f"**Recommended action:** {main_response.recommended_action}\n\n")
    parts.append("**Implementation plan:**\n")
    for i, step in enumerate(main_response.implementation_plan, start=1):
        args_render = (
            ", ".join(f"{a.name}={a.value}" for a in step.tool_args)
            if step.tool_args else "(no args)"
        )
        parts.append(
            f"  {i}. **{step.title}** — tool: ``{step.tool}`` "
            f"({step.side_effect}); args: {args_render}\n"
            f"     rationale: {step.rationale}\n"
        )
    if main_response.risks:
        parts.append("\n**Risks the main agent already flagged (do NOT restate):**\n")
        for r in main_response.risks:
            parts.append(f"  - {r.title}\n")
    if main_response.rollback_plan:
        parts.append(f"\n**Rollback plan:** {main_response.rollback_plan}\n")
    parts.append(
        "\n---\n"
        "Return JSON matching ``VerifierPanelResponse``. Cap each lens "
        "at 3 risks. Set ``flagged_by`` on every entry. Empty list is a "
        "valid answer if the plan is solid."
    )
    return "".join(parts)


def run_verifier_panel(
    user_question: str,
    main_response: PlatformEngineerResponse,
) -> tuple[VerifierPanelResponse, LLMUsage]:
    """Run the adversarial verifier panel. Returns extra risks + LLM
    usage. Safe to call on any ``PlatformEngineerResponse`` — empty
    plans return an empty list quickly."""
    return run_structured_agent(
        model=settings.agent_platform_engineer_verifier_model,
        system_prompt=_VERIFIER_PROMPT,
        user_message=_format_user_message(user_question, main_response),
        response_model=VerifierPanelResponse,
        schema_name="VerifierPanelResponse",
        max_tokens=2048,
        temperature=0.3,
    )
