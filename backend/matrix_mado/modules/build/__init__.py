"""Build-journey backend modules — greenfield platform engineering.

Namespace shim — re-exports the canonical modules from their historical
locations so the ownership map is visible at the import level without
physically moving files yet. See ``modules/README.md`` for the
ownership map and the rationale.

Use these paths in:
  • ``tool_registry.wraps`` strings (signals ownership in docs).
  • New code being written today (forward-compat for the physical move).

Keep using the historical ``modules.<name>`` paths in existing imports
until the dedicated physical-move commit lands — every import there is
stable.
"""
from __future__ import annotations

# Re-exports — bring the canonical modules under the ``build`` namespace.
from .. import agents          # noqa: F401  — Build LLM agents
from .. import code_quality    # noqa: F401  — IaC + pipeline quality gates
from .. import iac_assistant   # noqa: F401  — IaC chat assistant
from .. import modernization   # noqa: F401  — discovery + roadmap + landing zone
from .. import gitops          # noqa: F401  — push generated code to git providers

__all__ = [
    "agents",
    "code_quality",
    "iac_assistant",
    "modernization",
    "gitops",
]
