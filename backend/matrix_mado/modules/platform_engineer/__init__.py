"""Matrix AI — Enterprise Platform Engineer module.

Exposes a single structured-response agent that orchestrates every
other module (network, iac, cicd, policy, sre, cloud_ops, …) via
named tools. The portal renders the agent's 7-section response as a
chat surface with executable step cards.

C2 ships **read-only descriptors** + mock LLM happy path so the UX
shape can be validated end-to-end before flipping providers.
C3/C4 wires execution + approval gates.
"""
from .schemas import (
    ChatMessage,
    ImplementationStep,
    PlatformEngineerRequest,
    PlatformEngineerResponse,
    Risk,
    ValidationCheck,
    WorkspaceContext,
)
from .streaming import Event, format_sse, heartbeat
from .tool_registry import TOOL_REGISTRY, ToolSpec, get_tool, render_tool_block

__all__ = [
    "ChatMessage",
    "Event",
    "ImplementationStep",
    "PlatformEngineerRequest",
    "PlatformEngineerResponse",
    "Risk",
    "TOOL_REGISTRY",
    "ToolSpec",
    "ValidationCheck",
    "WorkspaceContext",
    "format_sse",
    "get_tool",
    "heartbeat",
    "render_tool_block",
]
