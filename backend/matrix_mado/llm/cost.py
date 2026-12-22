"""Token + cost tracking.

Vendor pricing as of late 2024. Update when prices change.
Per-model entries are keyed by *role-based deployment name* — so when we swap
GPT for Claude later, only this table changes.
"""
from __future__ import annotations

from dataclasses import dataclass


@dataclass
class LLMUsage:
    """Token + cost record for a single chat call."""

    model: str  # role-based name: "mado-llm-heavy", "mado-llm-light", "mado-embed"
    input_tokens: int
    output_tokens: int
    cost_usd: float
    cached_input_tokens: int = 0  # for prompt-caching support later


# USD per million tokens — keyed by deployment role name + provider.
# Provider distinction matters because the same role name resolves to different
# vendor models depending on MADO_LLM_PROVIDER.
#
# IMPORTANT: prices vary by Azure region + commitment tier. The values below
# are the published pay-as-you-go GlobalStandard rates as a sane default.
# Update from your Azure Cost Management view for production accuracy.
_PRICE_TABLE: dict[tuple[str, str], tuple[float, float]] = {
    # (deployment-or-role,   provider)               : (input $/MTok, output $/MTok)
    # ─── Literal Azure deployment names (today) ────────────────────
    ("gpt-4o-mini",            "azure_openai"):        (0.15,   0.60),
    ("gpt-4o",                 "azure_openai"):        (2.50,  10.00),
    ("gpt-4.1",                "azure_openai"):        (2.00,   8.00),
    ("text-embedding-ada-002", "azure_openai"):        (0.10,   0.00),
    ("text-embedding-3-large", "azure_openai"):        (0.13,   0.00),
    # ─── Role-based aliases ─────────────────────────────────────────
    # `mado-llm-heavy` is now an actual gpt-4o deployment on Foundry.
    # `mado-llm-light` does NOT have its own deployment yet — points at
    # heavy, so branching runs on gpt-4o until a mini deployment is added.
    ("mado-llm-heavy",  "azure_openai"):           (2.50,  10.00),  # gpt-4o (2024-11-20)
    ("mado-llm-light",  "azure_openai"):           (2.50,  10.00),  # gpt-4o (no light deployment yet)
    ("MADO_DEPLOY_EMBED", "azure_openai"):         (0.10,   0.00),  # text-embedding-ada-002 (literal name used)
    ("mado-embed",      "azure_openai"):           (0.13,   0.00),  # legacy alias kept for back-compat
    # ─── Anthropic via Foundry (post-Claude swap) ──────────────────
    ("mado-llm-heavy",  "anthropic_via_foundry"):  (3.00,  15.00),  # claude-sonnet-4-6
    ("mado-llm-light",  "anthropic_via_foundry"):  (1.00,   5.00),  # claude-haiku-4-5
    ("mado-llm-heavy",  "anthropic_direct"):       (3.00,  15.00),
    ("mado-llm-light",  "anthropic_direct"):       (1.00,   5.00),
    # ─── OpenAI (api.openai.com direct, C1) ────────────────────────
    # Role aliases resolve to the concrete model name in
    # ``llm/client.py`` before the cost lookup happens, so we keep
    # entries under BOTH the alias and the literal model name to
    # cover the early-call (pre-resolution) + post-resolution cases.
    ("mado-llm-heavy",  "openai"):                 (2.50,  10.00),  # gpt-4o
    ("mado-llm-light",  "openai"):                 (0.15,   0.60),  # gpt-4o-mini
    ("gpt-4o",          "openai"):                 (2.50,  10.00),
    ("gpt-4o-mini",     "openai"):                 (0.15,   0.60),
    ("gpt-4-turbo",     "openai"):                 (10.00, 30.00),
    ("gpt-4.1",         "openai"):                 (2.00,   8.00),
    ("o3-mini",         "openai"):                 (1.10,   4.40),
}


def estimate_cost_usd(
    model: str,
    provider: str,
    input_tokens: int,
    output_tokens: int,
) -> float:
    """Compute USD cost for a chat call. Returns 0 if model+provider unknown."""
    prices = _PRICE_TABLE.get((model, provider))
    if prices is None:
        return 0.0
    in_per_mtok, out_per_mtok = prices
    return (input_tokens / 1_000_000) * in_per_mtok + (output_tokens / 1_000_000) * out_per_mtok
