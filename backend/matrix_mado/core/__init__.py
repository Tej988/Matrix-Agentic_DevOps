"""Cross-module utilities shared by every agent + router.

Anything that would otherwise be copy-pasted between agents lives here:
- `run_structured_agent` — single entrypoint for "LLM call → JSON → Pydantic"
- `UsageInfo` — the wire format for token/cost telemetry returned by every API
- `load_prompt` — read a prompt file once at module load
"""
from __future__ import annotations

from .agent_runner import load_prompt, run_structured_agent
from .schemas import UsageInfo, usage_info_from

__all__ = [
    "UsageInfo",
    "load_prompt",
    "run_structured_agent",
    "usage_info_from",
]
