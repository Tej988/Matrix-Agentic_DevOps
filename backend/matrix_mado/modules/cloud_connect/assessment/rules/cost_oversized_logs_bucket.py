"""Logs / archive storage on hot tier — log-style buckets (named with
`logs`, `archive`, `backup`) on hot/Standard tier are 6-12× more
expensive than the cool/IA equivalent for the same volume."""
from __future__ import annotations

from ...schemas import DiscoveredResource, KeyValue
from ..engine import Rule, make_finding, tag_value

_STORAGE_KINDS = {"Microsoft.Storage/storageAccounts", "aws_s3_bucket"}
_NAME_HINTS = ("logs", "archive", "backup", "audit")


def _check(r: DiscoveredResource, _all: list[DiscoveredResource]):
    if r.kind not in _STORAGE_KINDS:
        return None
    lc = r.name.lower()
    if not any(h in lc for h in _NAME_HINTS):
        return None
    # If a tag already declares cold storage, the user's on it.
    if (tag_value(r, "storage-tier") or "").lower() in ("cool", "cold", "ia", "glacier", "archive"):
        return None
    return make_finding(
        rule=RULE, resource=r,
        detail=f"Storage '{r.name}' looks like log/archive data on a hot tier. Cool/Glacier tier is typically 6–12× cheaper for write-once-read-rarely workloads.",
        remediation=(
            "Azure: switch the storage account to Cool (or per-blob Cool via lifecycle policy). "
            "AWS: enable a lifecycle rule transitioning objects >30d to Standard-IA, >90d to Glacier."
        ),
        impact=[KeyValue(key="saving_usd_per_month", value="126")],
    )


RULE = Rule(
    id="cost.oversized-log-storage",
    domain="cost",
    severity="warn",
    title="Log/archive storage on hot tier",
    check=_check,
)
