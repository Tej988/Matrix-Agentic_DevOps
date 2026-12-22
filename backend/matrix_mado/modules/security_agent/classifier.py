"""Classify an agent action against the active policy.

`classify_action()` is the single sync hook every cloud-mutating agent
calls before it tries to act. Returns a verdict + the matched rule's
rationale + a unique decision id (for cross-referencing in the
Approval Inbox + audit log).

Implementation is deliberately tiny and stateless on the call-site
side. The only side-effect is appending to an in-memory ring buffer
(`_RECENT`) so the Security Agent UI can render the last N decisions
without hitting the DB. Slice 2 swaps that for an audit-table writer.
"""
from __future__ import annotations

import threading
import time
import uuid
from collections import deque
from datetime import UTC, datetime
from typing import Literal

from pydantic import BaseModel

from .policy import DEFAULT_POLICY, Policy, PolicyRule, Severity, Verdict

# Buffer size — last N decisions retained in-memory. Bumping above
# ~10k starts to eat RAM; the long tail lives in the audit table.
_RING_SIZE = 500
_RECENT: deque["ClassificationResult"] = deque(maxlen=_RING_SIZE)
_LOCK = threading.Lock()

# The active policy. In slice 1 it's the constant; slice 2 swaps a
# loader that reads YAML at startup + reloads on file change.
_ACTIVE_POLICY: Policy = DEFAULT_POLICY


class ClassificationResult(BaseModel):
    """One Security-Agent decision."""

    id: str
    ts: datetime
    agent: str
    action_type: str
    target: str
    severity: Severity
    env: Literal["dev", "staging", "prod"] | None
    verdict: Verdict
    matched_rule: str | None
    rationale: str


def classify_action(
    *,
    agent: str,
    action_type: str,
    target: str,
    severity: Severity,
    env: Literal["dev", "staging", "prod"] | None = None,
) -> ClassificationResult:
    """Run the active policy against one proposed action.

    Returns the verdict + which rule fired (or `None` if the default
    verdict applied). Always records to the in-memory ring buffer.
    """
    policy = _ACTIVE_POLICY

    matched: PolicyRule | None = None
    for rule in policy.rules:
        if rule.matches(
            agent=agent,
            action_type=action_type,
            target=target,
            severity=severity,
            env=env,
        ):
            matched = rule
            break

    verdict: Verdict = matched.verdict if matched else policy.default_verdict
    rationale = (
        matched.rationale if matched
        else f"No rule matched; default verdict is `{policy.default_verdict}`."
    )

    result = ClassificationResult(
        id=uuid.uuid4().hex,
        ts=datetime.now(UTC),
        agent=agent,
        action_type=action_type,
        target=target,
        severity=severity,
        env=env,
        verdict=verdict,
        matched_rule=matched.name if matched else None,
        rationale=rationale,
    )

    with _LOCK:
        _RECENT.append(result)

    return result


def recent_decisions(limit: int = 50) -> list[ClassificationResult]:
    """Return the last `limit` decisions, newest first."""
    with _LOCK:
        snapshot = list(_RECENT)
    return list(reversed(snapshot))[:limit]


def get_active_policy() -> Policy:
    """Return the currently-active policy (for the UI policy viewer)."""
    return _ACTIVE_POLICY


def set_active_policy(policy: Policy) -> None:
    """Replace the active policy at runtime.

    Slice 1 only uses this from tests; slice 2 wires it to the YAML
    loader's file-change watcher.
    """
    global _ACTIVE_POLICY
    _ACTIVE_POLICY = policy


# ── Helpers callers find useful ─────────────────────────────────────


_PROD_HINTS = ("prod", "-prod-", "/prod/", "production")
_STAGING_HINTS = ("staging", "stage", "-stg-", "-stage-")
_DEV_HINTS = ("dev", "sandbox", "-dev-", "/dev/", "qa", "test")


def env_hint_from_target(target: str) -> Literal["dev", "staging", "prod"] | None:
    """Guess the environment from a target string.

    Heuristic — looks for substrings like `-prod-`, `staging`, etc.
    Used by callers that don't have an explicit env field. Returns
    `None` if the target is ambiguous.
    """
    lower = target.lower()
    for hint in _PROD_HINTS:
        if hint in lower:
            return "prod"
    for hint in _STAGING_HINTS:
        if hint in lower:
            return "staging"
    for hint in _DEV_HINTS:
        if hint in lower:
            return "dev"
    return None


# Avoid `unused import warnings` from re-exports in __init__.py
_ = time  # kept reachable; future: timestamp via monotonic for tests
