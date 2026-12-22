"""AI Security Agent — central policy/governance layer.

Per [ADR-002](../../../_workspace/adr/002-ai-security-agent-hybrid-gate.md)
this is the slice-1 hybrid gate: every cloud-mutating action runs
through `classify_action()` synchronously (inline branch); the
classification is also emitted to the async audit observer so we
have a tamper-resistant log of who tried what.

Slice 1 ships:
  • Hardcoded default policy (no YAML loader yet)
  • Verdict ladder: allow | escalate | deny
  • In-memory recent-decisions ring buffer so the UI can show the
    last N classifications without hitting the audit table

Slice 2 / 2.x:
  • YAML policy loader (per-tenant overridable)
  • Real audit-table persistence for every verdict
  • Anomaly detection in the async branch
"""
from .classifier import (
    Verdict,
    ClassificationResult,
    classify_action,
    recent_decisions,
)
from .policy import DEFAULT_POLICY, Policy, PolicyRule

__all__ = [
    "Verdict",
    "ClassificationResult",
    "classify_action",
    "recent_decisions",
    "DEFAULT_POLICY",
    "Policy",
    "PolicyRule",
]
