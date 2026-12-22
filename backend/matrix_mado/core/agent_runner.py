"""Shared LLM-agent execution path.

Every specialist agent does the same five things:

1. Load a system prompt from a `.md` file.
2. Build a per-agent user message (the part that *is* specific).
3. Ask the LLM for JSON that matches a Pydantic schema.
4. Strip any stray ```json fences a model might emit.
5. Parse + validate into the Pydantic model.

Steps 1, 3, 4, 5 are identical for every agent — they live here.
Step 2 stays in the per-agent module (it's the one piece that varies).

Keeping this one function as the single LLM seam means:
- Every agent gets the same logging, error envelope, and json-mode fallback.
- Future cross-cutting concerns (prompt caching, eval recording) only have
  to be added in one place.
- **Self-repair on validation failure.** If the model emits invalid JSON
  or output that fails Pydantic validation, we send the parse / validation
  error back in a follow-up turn and ask the model to fix it. Capped at
  `MAX_REPAIR_ATTEMPTS` retries. Token counts and cost accumulate across
  retries so the caller sees the true bill.
- **Vendor-agnostic.** No call here knows whether the model behind
  `mado-llm-heavy` is GPT-4o or Sonnet — the `LLMClient` handles that.
  When schemas drift between providers (Anthropic is less strict about
  `response_format` than OpenAI's strict mode), the repair loop is the
  safety net that keeps the agent contract intact.
"""
from __future__ import annotations

import json
from dataclasses import replace
from pathlib import Path
from typing import TypeVar

import structlog
from pydantic import BaseModel, ValidationError

from ..llm import ChatMessage, LLMUsage, get_client

log: structlog.stdlib.BoundLogger = structlog.get_logger()

T = TypeVar("T", bound=BaseModel)

# Max self-repair turns after the first call. 2 is plenty in practice:
# - turn 0: initial generation
# - turn 1: "fix this validation error"
# - turn 2: "fix this validation error (still wrong)"
# A model that needs 3+ attempts is signalling a deeper prompt / schema
# problem and we want to surface that as a failed call, not paper over it.
MAX_REPAIR_ATTEMPTS = 2


def load_prompt(agent_file: str, prompt_name: str) -> str:
    """Read `prompts/<prompt_name>.md` relative to the agent's package.

    `agent_file` is the agent module's `__file__`; we walk up one level to
    `modules/<module>/prompts/<name>.md`. Lets every agent stay a one-liner:

        _PROMPT = load_prompt(__file__, "iac")
    """
    return (Path(agent_file).parent.parent / "prompts" / f"{prompt_name}.md").read_text(
        encoding="utf-8"
    )


def _strip_fences(raw: str) -> str:
    """Drop any ```json … ``` wrappers a model might emit despite instructions."""
    raw = raw.strip()
    if raw.startswith("```"):
        raw = raw.strip("`").lstrip("json").strip()
    return raw


def _accumulate(a: LLMUsage, b: LLMUsage) -> LLMUsage:
    """Sum two usage records — model name stays as a's (the first call)."""
    return replace(
        a,
        input_tokens=a.input_tokens + b.input_tokens,
        output_tokens=a.output_tokens + b.output_tokens,
        cost_usd=a.cost_usd + b.cost_usd,
        cached_input_tokens=a.cached_input_tokens + b.cached_input_tokens,
    )


def _resolve_schema(response_model: type[T]) -> dict:
    """Pick the strict-mode schema if available; fall back to Pydantic's default."""
    if hasattr(response_model, "json_schema_for_llm"):
        return response_model.json_schema_for_llm()  # type: ignore[attr-defined]
    return response_model.model_json_schema()


def run_structured_agent(
    *,
    model: str,
    system_prompt: str,
    user_message: str,
    response_model: type[T],
    schema_name: str,
    max_tokens: int = 4096,
    temperature: float = 0.2,
) -> tuple[T, LLMUsage]:
    """Run an LLM agent that must return JSON matching `response_model`.

    `model` is a role-based deployment alias (e.g. `"mado-llm-heavy"`),
    NOT a vendor model name — agents always read the alias from settings.

    Returns the validated Pydantic instance + the LLMUsage record so callers
    can surface token/cost telemetry. Self-repairs up to `MAX_REPAIR_ATTEMPTS`
    times if the model returns invalid JSON or output that fails the schema.
    """
    log.info(
        "agent.run.start",
        agent=schema_name,
        model=model,
        user_msg_chars=len(user_message),
    )

    client = get_client()
    response_format = {
        "type": "json_schema",
        "json_schema": {
            "name": schema_name,
            "strict": True,
            "schema": _resolve_schema(response_model),
        },
    }

    messages: list[ChatMessage] = [
        ChatMessage(role="system", content=system_prompt),
        ChatMessage(role="user", content=user_message),
    ]

    cumulative_usage: LLMUsage | None = None
    last_error: Exception | None = None

    for attempt in range(MAX_REPAIR_ATTEMPTS + 1):
        response = client.chat(
            model=model,
            messages=messages,
            max_tokens=max_tokens,
            temperature=temperature,
            response_format=response_format,
        )
        cumulative_usage = (
            response.usage if cumulative_usage is None
            else _accumulate(cumulative_usage, response.usage)
        )

        raw_json = _strip_fences(response.content)
        try:
            data = json.loads(raw_json)
            result = response_model.model_validate(data)
        except (json.JSONDecodeError, ValidationError) as e:
            last_error = e
            if attempt >= MAX_REPAIR_ATTEMPTS:
                break
            # Feed the failure back. Keep the assistant turn (so the model
            # sees what it produced) and add a user turn asking for a fix.
            log.warning(
                "agent.run.repair",
                agent=schema_name,
                attempt=attempt + 1,
                error_type=type(e).__name__,
                error_brief=str(e)[:200],
            )
            messages.extend([
                ChatMessage(role="assistant", content=response.content),
                ChatMessage(
                    role="user",
                    content=(
                        "Your previous response failed validation:\n\n"
                        f"```\n{e}\n```\n\n"
                        "Return ONLY a corrected JSON object that matches the schema. "
                        "Do not include explanations, prose, or markdown fences."
                    ),
                ),
            ])
            continue

        log.info(
            "agent.run.done",
            agent=schema_name,
            attempts=attempt + 1,
            cost_usd=round(cumulative_usage.cost_usd, 4),
            tokens_in=cumulative_usage.input_tokens,
            tokens_out=cumulative_usage.output_tokens,
        )
        return result, cumulative_usage

    # Exhausted repair budget — surface as ValueError so the router maps
    # to a 502 with a useful detail. The original exception chain is preserved.
    log.error(
        "agent.run.failed",
        agent=schema_name,
        attempts=MAX_REPAIR_ATTEMPTS + 1,
        error_brief=str(last_error)[:200] if last_error else "unknown",
    )
    raise ValueError(
        f"{schema_name} agent failed schema validation after "
        f"{MAX_REPAIR_ATTEMPTS + 1} attempts: {last_error}"
    ) from last_error
