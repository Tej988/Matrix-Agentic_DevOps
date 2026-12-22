"""Operate-journey backend modules — brownfield IT4IT / SRE.

Namespace shim — re-exports the canonical modules from their historical
locations so the ownership map is visible at the import level without
physically moving files yet. See ``modules/README.md`` for the
ownership map and the rationale.
"""
from __future__ import annotations

# Re-exports — bring the canonical modules under the ``operate`` namespace.
from .. import cloud_connect   # noqa: F401  — live cloud inventory scan
from .. import l1_ops          # noqa: F401  — L1 ops console (tickets / runbooks / shifts)
from .. import sre             # noqa: F401  — SRE Triage + RCA + Mitigation agents

__all__ = [
    "cloud_connect",
    "l1_ops",
    "sre",
]
