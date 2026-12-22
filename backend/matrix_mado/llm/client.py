"""Provider-agnostic LLM client.

One class, two backends today (azure_openai, anthropic). Agent code calls:

    client = get_client()
    response = client.chat(
        model="mado-llm-heavy",   # role-based deployment name
        messages=[...],
        response_format={"type": "json_schema", ...},  # optional structured output
    )

The client reads `settings.llm_provider` to route to the correct SDK.
Switching from GPT to Claude is a one-line `.env` change — no agent code touched.
"""
from __future__ import annotations

import json
import logging
from dataclasses import dataclass, field
from typing import Any, Literal

import structlog

from ..settings import settings
from .cost import LLMUsage, estimate_cost_usd

log: structlog.stdlib.BoundLogger = structlog.get_logger()


@dataclass
class ChatMessage:
    role: Literal["system", "user", "assistant"]
    content: str


@dataclass
class ChatResponse:
    content: str
    usage: LLMUsage
    raw: Any = field(default=None, repr=False)


class LLMClient:
    """Single client that speaks both Azure OpenAI and Anthropic.

    Lazily imports SDKs so the unused dep doesn't fail at import time.
    """

    def __init__(self) -> None:
        self.provider = settings.llm_provider
        self._openai = None
        self._openai_native = None  # api.openai.com direct (C1)
        self._anthropic = None

    # ─── public API ──────────────────────────────────────────────────
    def chat(
        self,
        model: str,
        messages: list[ChatMessage],
        max_tokens: int = 2048,
        temperature: float = 0.2,
        response_format: dict[str, Any] | None = None,
    ) -> ChatResponse:
        """Send a chat completion. Returns content + usage record.

        `model` is the *role-based* deployment name (e.g., "mado-llm-heavy").
        """
        if self.provider == "mock":
            return self._chat_mock(model, response_format)
        if self.provider == "azure_openai":
            return self._chat_azure_openai(model, messages, max_tokens, temperature, response_format)
        if self.provider == "openai":
            return self._chat_openai(model, messages, max_tokens, temperature, response_format)
        if self.provider in ("anthropic_via_foundry", "anthropic_direct"):
            return self._chat_anthropic(model, messages, max_tokens, temperature, response_format)
        raise ValueError(f"Unknown provider: {self.provider}")

    # ─── Mock backend ────────────────────────────────────────────────
    def _chat_mock(
        self,
        model: str,
        response_format: dict[str, Any] | None,
    ) -> ChatResponse:
        from .mock import make_mock_response

        schema_name = (
            (response_format or {}).get("json_schema", {}).get("name") or model
        )
        content, usage = make_mock_response(schema_name, response_format)
        log.info("llm.chat.mock", model=model, schema=schema_name)
        return ChatResponse(content=content, usage=usage, raw=None)

    # ─── Azure OpenAI backend ────────────────────────────────────────
    def _chat_azure_openai(
        self,
        model: str,
        messages: list[ChatMessage],
        max_tokens: int,
        temperature: float,
        response_format: dict[str, Any] | None,
    ) -> ChatResponse:
        if self._openai is None:
            from openai import AzureOpenAI

            self._openai = AzureOpenAI(
                azure_endpoint=settings.azure_openai_endpoint,
                api_key=settings.azure_openai_api_key,
                api_version=settings.azure_openai_api_version,
            )

        # Resolve role aliases (mado-llm-heavy / mado-llm-light) to the
        # actual Azure deployment name on this resource. Without this,
        # every agent passes "mado-llm-heavy" as the deployment name
        # literal and Azure returns DeploymentNotFound.
        resolved_model = _resolve_azure_model(model)

        # GPT-5.x / o1 / o3 reject `max_tokens` and require
        # `max_completion_tokens`. The new param works on every recent
        # Azure OpenAI deployment (gpt-4o, gpt-4.1, gpt-5.x, o1, o3) —
        # older models ignore unknown args. Send the new name first;
        # fall back to `max_tokens` only if the SDK complains.
        kwargs: dict[str, Any] = {
            "model": resolved_model,  # in Azure, this is the deployment name
            "messages": [{"role": m.role, "content": m.content} for m in messages],
            "max_completion_tokens": max_tokens,
            "temperature": temperature,
        }
        if response_format is not None:
            kwargs["response_format"] = response_format

        try:
            resp = self._openai.chat.completions.create(**kwargs)
        except Exception as e:
            msg = str(e).lower()
            if "max_completion_tokens" in msg or (
                "max_tokens" in msg and "unsupported" not in msg
            ):
                kwargs.pop("max_completion_tokens", None)
                kwargs["max_tokens"] = max_tokens
                resp = self._openai.chat.completions.create(**kwargs)
            else:
                raise

        content = resp.choices[0].message.content or ""
        in_tok = resp.usage.prompt_tokens if resp.usage else 0
        out_tok = resp.usage.completion_tokens if resp.usage else 0

        usage = LLMUsage(
            model=resolved_model,
            input_tokens=in_tok,
            output_tokens=out_tok,
            cost_usd=estimate_cost_usd(resolved_model, self.provider, in_tok, out_tok),
        )
        log.info(
            "llm.chat.completed",
            provider=self.provider,
            model=resolved_model,
            alias=model if model != resolved_model else None,
            input_tokens=in_tok,
            output_tokens=out_tok,
            cost_usd=round(usage.cost_usd, 4),
        )
        return ChatResponse(content=content, usage=usage, raw=resp)

    # ─── OpenAI direct backend (api.openai.com) ──────────────────────
    def _chat_openai(
        self,
        model: str,
        messages: list[ChatMessage],
        max_tokens: int,
        temperature: float,
        response_format: dict[str, Any] | None,
    ) -> ChatResponse:
        """Direct OpenAI route — used when ``MADO_LLM_PROVIDER=openai``.

        Role-based aliases (``mado-llm-heavy`` / ``mado-llm-light``)
        resolve to ``settings.openai_model_heavy`` / ``_light`` before
        the SDK call. Concrete model names (``gpt-4o``, ``o3-mini``,
        …) pass through untouched so a caller can pin a specific
        model when it matters.

        Strict-mode structured output works the same as Azure OpenAI
        — pass ``response_format={"type": "json_schema", ...}`` and
        the model returns schema-valid JSON.
        """
        if self._openai_native is None:
            from openai import OpenAI

            if not settings.openai_api_key:
                raise RuntimeError(
                    "MADO_LLM_PROVIDER=openai but OPENAI_API_KEY is empty. "
                    "Set OPENAI_API_KEY in backend/.env or export it."
                )
            self._openai_native = OpenAI(
                api_key=settings.openai_api_key,
                base_url=settings.openai_base_url,
            )

        # Alias resolution — heavy/light aliases map to concrete model
        # ids per settings; everything else passes through.
        resolved_model = _resolve_openai_model(model)

        # Same GPT-5.x / o1 / o3 quirk as the Azure path — try the new
        # `max_completion_tokens` first, fall back to `max_tokens` only
        # if the SDK rejects it.
        kwargs: dict[str, Any] = {
            "model": resolved_model,
            "messages": [{"role": m.role, "content": m.content} for m in messages],
            "max_completion_tokens": max_tokens,
            "temperature": temperature,
        }
        if response_format is not None:
            kwargs["response_format"] = response_format

        try:
            resp = self._openai_native.chat.completions.create(**kwargs)
        except Exception as e:
            msg = str(e).lower()
            if "max_completion_tokens" in msg or (
                "max_tokens" in msg and "unsupported" not in msg
            ):
                kwargs.pop("max_completion_tokens", None)
                kwargs["max_tokens"] = max_tokens
                resp = self._openai_native.chat.completions.create(**kwargs)
            else:
                raise

        content = resp.choices[0].message.content or ""
        in_tok = resp.usage.prompt_tokens if resp.usage else 0
        out_tok = resp.usage.completion_tokens if resp.usage else 0

        usage = LLMUsage(
            model=resolved_model,
            input_tokens=in_tok,
            output_tokens=out_tok,
            cost_usd=estimate_cost_usd(resolved_model, self.provider, in_tok, out_tok),
        )
        log.info(
            "llm.chat.completed",
            provider=self.provider,
            model=resolved_model,
            alias=model if model != resolved_model else None,
            input_tokens=in_tok,
            output_tokens=out_tok,
            cost_usd=round(usage.cost_usd, 4),
        )
        return ChatResponse(content=content, usage=usage, raw=resp)

    # ─── Anthropic backend ───────────────────────────────────────────
    def _chat_anthropic(
        self,
        model: str,
        messages: list[ChatMessage],
        max_tokens: int,
        temperature: float,
        response_format: dict[str, Any] | None,
    ) -> ChatResponse:
        """Anthropic via Foundry or direct.

        Structured output is enforced via Anthropic's **tool-use** mechanism:
        we expose a single synthetic tool (`emit_<SchemaName>`) whose input
        schema is the JSON schema the caller asked for, then pin
        `tool_choice={"type": "tool", "name": ...}` so the model can only
        respond by calling that tool. The tool's input is guaranteed valid
        against the schema by Anthropic's side, the same way OpenAI's
        strict mode works. This is the closest Anthropic gets to a hard
        contract — much stronger than dropping the schema into the prompt
        and hoping the model returns JSON.

        When `response_format` is None we fall through to plain text — used
        only for non-structured calls (currently none in pre-sales, but
        keeps the door open for future "free-form" agents).
        """
        if self._anthropic is None:
            import anthropic

            if self.provider == "anthropic_via_foundry":
                # Foundry exposes the Anthropic protocol at /anthropic
                base_url = settings.azure_openai_endpoint.rstrip("/") + "/anthropic"
                api_key = settings.azure_openai_api_key
            else:
                base_url = settings.anthropic_base_url or None
                api_key = settings.anthropic_api_key

            self._anthropic = anthropic.Anthropic(api_key=api_key, base_url=base_url)

        # Anthropic separates `system` from user/assistant turns.
        system_text = "\n\n".join(m.content for m in messages if m.role == "system")
        chat_messages = [
            {"role": m.role, "content": m.content} for m in messages if m.role != "system"
        ]

        kwargs: dict[str, Any] = {
            "model": model,
            "system": system_text,
            "messages": chat_messages,
            "max_tokens": max_tokens,
            "temperature": temperature,
        }

        # Structured output via forced tool-use — Anthropic's strict-mode analogue.
        if response_format and response_format.get("type") == "json_schema":
            schema_name = response_format["json_schema"].get("name", "Output")
            schema = response_format["json_schema"]["schema"]
            tool_name = f"emit_{schema_name}"
            kwargs["tools"] = [{
                "name": tool_name,
                "description": f"Return the {schema_name} object via this tool.",
                "input_schema": schema,
            }]
            kwargs["tool_choice"] = {"type": "tool", "name": tool_name}

        resp = self._anthropic.messages.create(**kwargs)

        # Extract the structured payload if tool-use was forced; otherwise
        # join text blocks the old way.
        content = _extract_anthropic_content(resp)

        in_tok = resp.usage.input_tokens
        out_tok = resp.usage.output_tokens

        usage = LLMUsage(
            model=model,
            input_tokens=in_tok,
            output_tokens=out_tok,
            cost_usd=estimate_cost_usd(model, self.provider, in_tok, out_tok),
        )
        log.info(
            "llm.chat.completed",
            provider=self.provider,
            model=model,
            input_tokens=in_tok,
            output_tokens=out_tok,
            cost_usd=round(usage.cost_usd, 4),
        )
        return ChatResponse(content=content, usage=usage, raw=resp)


def _resolve_azure_model(model: str) -> str:
    """Map role aliases to actual Azure deployment names.

    ``mado-llm-heavy`` / ``mado-llm-light`` → ``settings.deploy_heavy``
    / ``settings.deploy_light`` (controlled by ``MADO_DEPLOY_HEAVY`` /
    ``MADO_DEPLOY_LIGHT`` env vars). Anything else passes through —
    callers that pin a literal deployment (``"gpt-4.1"``) stay
    untouched. This mirrors the OpenAI direct path so behaviour is
    symmetric across providers."""
    if model == "mado-llm-heavy":
        return settings.deploy_heavy
    if model == "mado-llm-light":
        return settings.deploy_light
    return model


def _resolve_openai_model(model: str) -> str:
    """Map role aliases to concrete OpenAI model ids.

    ``mado-llm-heavy`` / ``mado-llm-light`` → settings.openai_model_*.
    Anything else (``gpt-4o``, ``o3-mini``, …) passes through verbatim
    so callers can pin a specific model when needed."""
    if model == "mado-llm-heavy":
        return settings.openai_model_heavy
    if model == "mado-llm-light":
        return settings.openai_model_light
    return model


def _extract_anthropic_content(resp: Any) -> str:
    """Pull the structured payload from an Anthropic response.

    With forced tool-use the model returns a single `tool_use` block whose
    `input` field IS the schema-valid object — we JSON-serialise it so the
    downstream JSON parser sees the same shape it would from OpenAI.
    Without tool-use, we fall back to concatenating text blocks.
    """
    for block in resp.content:
        if getattr(block, "type", None) == "tool_use":
            return json.dumps(block.input)
    return "".join(b.text for b in resp.content if hasattr(b, "text"))


# Module-level singleton
_client: LLMClient | None = None


def get_client() -> LLMClient:
    """Return the process-wide LLM client (lazy-initialised)."""
    global _client
    if _client is None:
        # Wire up structlog with stdlib so log.info shows up cleanly
        logging.basicConfig(level=logging.INFO, format="%(message)s")
        structlog.configure(
            processors=[
                structlog.contextvars.merge_contextvars,
                structlog.processors.add_log_level,
                structlog.processors.TimeStamper(fmt="iso"),
                structlog.dev.ConsoleRenderer(),
            ]
        )
        _client = LLMClient()
    return _client
