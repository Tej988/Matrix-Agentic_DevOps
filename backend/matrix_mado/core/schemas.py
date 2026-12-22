"""HTTP-facing Pydantic models shared by every router.

These are deliberately separate from the per-module domain schemas (e.g.
`StructuredSpec`, `Proposal`, `NetworkArchitecture`) — domain schemas describe
the data, `UsageInfo` describes the *call* that produced it.
"""
from __future__ import annotations

from pydantic import BaseModel

from ..llm import LLMUsage


class UsageInfo(BaseModel):
    """Token + USD telemetry returned alongside every agent response."""

    model: str
    input_tokens: int
    output_tokens: int
    cost_usd: float


def usage_info_from(usage: LLMUsage) -> UsageInfo:
    """Convert the internal `LLMUsage` dataclass into the HTTP wire model."""
    return UsageInfo(
        model=usage.model,
        input_tokens=usage.input_tokens,
        output_tokens=usage.output_tokens,
        cost_usd=usage.cost_usd,
    )
