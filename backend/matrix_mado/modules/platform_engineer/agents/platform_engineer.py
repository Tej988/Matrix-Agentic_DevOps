"""Matrix AI Enterprise Platform Engineer agent.

~15-line wrapper around ``run_structured_agent`` per the DRY-foundation
convention. The system prompt is loaded from
``prompts/platform_engineer.md``; the per-turn user message packs:
- the workspace context (project name + clouds + arch presence + active module),
- the conversation so far,
- the live tool registry (so the model picks tool ids from a real list),
- the current user question.

Returns a strict 7-section ``PlatformEngineerResponse`` validated
against the strict-mode JSON schema."""
from __future__ import annotations

import logging

from ....core import load_prompt, run_structured_agent
from ....llm import LLMUsage
from ....settings import settings
from ..schemas import PlatformEngineerRequest, PlatformEngineerResponse, WorkspaceMode
from ..tool_registry import render_tool_block
from .verifier import run_verifier_panel

log = logging.getLogger(__name__)

# Two personas loaded at module import. ``platform_engineer`` is the
# Build / greenfield persona (Principal Platform Engineer); ``sre_
# responder`` is the Operate / brownfield persona (Autonomous SRE +
# IT4IT Responder). The workspace mode on the request picks one.
_BUILD_PROMPT = load_prompt(__file__, "platform_engineer")
_OPERATE_PROMPT = load_prompt(__file__, "sre_responder")


def _select_prompt(mode: WorkspaceMode) -> str:
    """Pick the persona by workspace mode. Hybrid defaults to Build
    because most users in hybrid lean toward design work; an Operate
    user can still switch by setting ``workspace_mode='operate'`` on
    the request."""
    return _OPERATE_PROMPT if mode == "operate" else _BUILD_PROMPT


def _format_user_message(req: PlatformEngineerRequest) -> str:
    """Pack the workspace context + history + tools + question into a
    single user message. The model sees this block once per turn."""
    ctx = req.context
    parts: list[str] = []

    # Workspace context — grounds the agent in real state.
    parts.append("## Workspace context\n")
    if ctx.project_name:
        parts.append(f"- Active project: **{ctx.project_name}** (id={ctx.project_id})\n")
    else:
        parts.append("- No active project selected\n")
    if ctx.clouds:
        parts.append(f"- Active project's cloud: {', '.join(ctx.clouds)}\n")
    if ctx.active_module:
        parts.append(f"- User is currently in module: `{ctx.active_module}`\n")
    if ctx.open_tickets:
        parts.append(f"- Open operational tickets: {ctx.open_tickets}\n")

    # Other projects in the workspace — the agent picks from these
    # before proposing portal.create_project so we don't accidentally
    # create duplicates. Capped to keep the prompt tight.
    if ctx.projects:
        parts.append("\n### Other projects in this workspace\n")
        for p in ctx.projects[:20]:
            marker = " (active)" if p.id == ctx.project_id else ""
            parts.append(
                f"- `{p.id}` — **{p.name}** "
                f"({p.cloud} · {p.status} · {p.arch_count} arch){marker}\n"
            )
        if len(ctx.projects) > 20:
            parts.append(f"- … +{len(ctx.projects) - 20} more (not shown)\n")

    # Active architecture's tree — drives canvas mutations against
    # real names, not hypothetical ones.
    if ctx.active_architecture and ctx.active_architecture.vnets:
        parts.append("\n### Active architecture tree\n")
        parts.append(
            f"_envId={ctx.active_env_id or '(unknown)'} · "
            f"archId={ctx.active_arch_id or '(unknown)'} · "
            f"{ctx.active_architecture.connection_count} connection(s)_\n"
        )
        for v in ctx.active_architecture.vnets:
            parts.append(f"- **{v.name}** ({v.role} · {v.cidr})\n")
            for s in v.subnets:
                parts.append(
                    f"  - `{s.name}` ({s.purpose}, {s.service_count} service(s))\n"
                )
    elif ctx.has_architecture and ctx.architecture_summary:
        parts.append(f"\n### Active architecture\n- {ctx.architecture_summary}\n")
    elif not ctx.has_architecture:
        parts.append("\n_No architecture defined yet for the active project._\n")

    # Tools available — rendered from the registry, prioritised by
    # the active workspace mode. Matrix AI is the bridge: the
    # primary list is mode-filtered but the full registry stays
    # available for genuine cross-mode actions.
    parts.append("\n")
    parts.append(render_tool_block(req.context.workspace_mode))

    # Conversation history (excluding the final user turn, which we
    # show separately so the model knows which one to answer).
    if len(req.messages) > 1:
        parts.append("\n## Conversation so far\n")
        for m in req.messages[:-1]:
            parts.append(f"\n**{m.role.upper()}:** {m.content}\n")

    parts.append(f"\n## Current user question\n{req.messages[-1].content}\n")
    return "".join(parts)


def run_platform_engineer(
    req: PlatformEngineerRequest,
) -> tuple[PlatformEngineerResponse, LLMUsage]:
    """Run the Matrix AI agent and return the 7-section response.

    Picks the persona by ``req.context.workspace_mode`` —
    Build/Hybrid → Principal Platform Engineer prompt;
    Operate → Autonomous SRE Responder prompt.

    When ``settings.agent_platform_engineer_verifier_enabled`` is on,
    runs the adversarial verifier panel (L4) after the main response
    and merges its risks into the response with ``flagged_by`` set.
    Failures in the verifier are swallowed — the main response is
    returned as-is so a verifier outage never breaks the user's turn.
    """
    response, usage = run_structured_agent(
        model=settings.agent_platform_engineer_model,
        system_prompt=_select_prompt(req.context.workspace_mode),
        user_message=_format_user_message(req),
        response_model=PlatformEngineerResponse,
        schema_name="PlatformEngineerResponse",
        max_tokens=4096,
        temperature=0.2,
    )

    if not settings.agent_platform_engineer_verifier_enabled:
        return response, usage

    # Adversarial verifier — wrap in a broad try/except so a
    # verifier-side failure never breaks the main turn.
    try:
        user_question = req.messages[-1].content if req.messages else ""
        panel, panel_usage = run_verifier_panel(user_question, response)
        if panel.additional_risks:
            response.risks = list(response.risks) + list(panel.additional_risks)
        # Sum usages so the caller's telemetry reflects the true cost.
        usage = type(usage)(
            model=usage.model,
            input_tokens=usage.input_tokens + panel_usage.input_tokens,
            output_tokens=usage.output_tokens + panel_usage.output_tokens,
            cost_usd=usage.cost_usd + panel_usage.cost_usd,
            cached_input_tokens=usage.cached_input_tokens + panel_usage.cached_input_tokens,
        )
    except Exception as e:  # pragma: no cover — verifier outage tolerated
        log.warning("matrix_ai.verifier.failed err=%s", e)

    return response, usage
