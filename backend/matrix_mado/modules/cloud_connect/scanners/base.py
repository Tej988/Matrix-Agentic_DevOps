"""Scanner protocol — the contract every cloud implements.

Each scanner takes a `StoredConnection` (carries the auth payload) +
optional region filter, and yields `DiscoveredResource`s. The runner
collects them, dedupes by id, and persists the scan.

We keep this simple and synchronous for v1. When customer
subscriptions grow large enough that scans take minutes, the runner
moves to a background worker pool; the scanner contract here stays
the same.
"""
from __future__ import annotations

from collections.abc import Iterable, Iterator
from dataclasses import dataclass
from typing import Protocol

from ..schemas import DiscoveredResource
from ..storage import StoredConnection


@dataclass(frozen=True)
class ProbeResult:
    """Outcome of a `test()` call — does the credential authenticate
    against the cloud, and what scope does it grant?"""

    ok: bool
    scope_summary: str
    detail: str


class Scanner(Protocol):
    """Read-only enumeration over a single cloud connection."""

    def probe(self, conn: StoredConnection) -> ProbeResult: ...
    """Quick auth + scope check. Cheap; must complete in < 5s."""

    def regions(self, conn: StoredConnection) -> list[str]: ...
    """List enabled regions for the connection. Used to scope `scan()`."""

    def scan(self, conn: StoredConnection, regions: Iterable[str]) -> Iterator[DiscoveredResource]: ...
    """Enumerate every supported resource type across the given regions.
    Yields incrementally so the runner can stream progress to the UI
    in a future async variant."""
