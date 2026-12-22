"""IaC Assistant agent — ~15-line wrapper around run_structured_agent.

Composes the system prompt with the IaC bundle context + the chat history,
then calls gpt-4.1 with strict JSON-mode for `IacChatResponse`.
"""
from __future__ import annotations

from ....core import load_prompt, run_structured_agent
from ....llm import LLMUsage
from ....settings import settings
from ..schemas import IacChatRequest, IacChatResponse

_SYSTEM_PROMPT = load_prompt(__file__, "iac_assistant")


def _format_user_message(req: IacChatRequest) -> str:
    """Pack the IaC bundle + conversation into a single user message."""
    parts: list[str] = []
    parts.append(f"## Context\nCloud: {req.cloud}\nIaC format: {req.iac_format}\n")
    if req.iac_files:
        parts.append("\n## Files\n")
        for f in req.iac_files:
            parts.append(f"\n### {f.path}\n```\n{f.content}\n```\n")
    if req.messages:
        parts.append("\n## Conversation so far\n")
        for m in req.messages[:-1]:
            parts.append(f"\n**{m.role.upper()}:** {m.content}\n")
        parts.append(f"\n## Current user question\n{req.messages[-1].content}\n")
    return "".join(parts)


def chat(req: IacChatRequest) -> tuple[IacChatResponse, LLMUsage]:
    """Answer the user's question against the staged IaC bundle.

    Returns the assistant message + concrete edit suggestions + LLM usage
    record. Self-repairs on schema-invalid output (handled by run_structured_agent).
    """
    return run_structured_agent(
        model=settings.agent_iac_assistant_model,
        system_prompt=_SYSTEM_PROMPT,
        user_message=_format_user_message(req),
        response_model=IacChatResponse,
        schema_name="IacChatResponse",
        max_tokens=4096,
        temperature=0.2,
    )
