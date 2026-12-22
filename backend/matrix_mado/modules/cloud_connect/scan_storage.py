"""Per-tenant scan storage — Phase 2 in-process implementation.

Holds the full scan record (status + connection_ids + inventory). The
runner writes here; routers read here. Same in-process pattern as
`storage.py` for connections — moves to a real persistence layer
alongside the identity bounded context when that lands in Q2.

Scans are append-only: re-scanning produces a new scan id so old
inventories can be diffed against the new one (Q2 drift detection).
"""
from __future__ import annotations

import secrets
import threading
from dataclasses import dataclass, field
from datetime import UTC, datetime

from .schemas import DiscoveredResource, ScanStatus


def _now() -> str:
    return datetime.now(UTC).isoformat()


@dataclass
class ScanRecord:
    id: str
    tenant_id: str
    connection_ids: list[str]
    regions: list[str]
    status: ScanStatus = "queued"
    started_at: str = field(default_factory=_now)
    finished_at: str | None = None
    detail: str = ""
    resources: list[DiscoveredResource] = field(default_factory=list)


@dataclass
class _ScanStore:
    by_tenant: dict[str, list[ScanRecord]] = field(default_factory=dict)
    lock: threading.RLock = field(default_factory=threading.RLock)


_STORE = _ScanStore()


def _new_id() -> str:
    return "scan_" + secrets.token_urlsafe(10)


def create_scan(tenant_id: str, connection_ids: list[str], regions: list[str]) -> ScanRecord:
    rec = ScanRecord(
        id=_new_id(), tenant_id=tenant_id,
        connection_ids=list(connection_ids), regions=list(regions),
    )
    with _STORE.lock:
        _STORE.by_tenant.setdefault(tenant_id, []).append(rec)
    return rec


def list_scans(tenant_id: str) -> list[ScanRecord]:
    with _STORE.lock:
        return list(_STORE.by_tenant.get(tenant_id, []))


def get_scan(tenant_id: str, scan_id: str) -> ScanRecord | None:
    with _STORE.lock:
        for s in _STORE.by_tenant.get(tenant_id, []):
            if s.id == scan_id:
                return s
        return None


def update_scan(
    tenant_id: str,
    scan_id: str,
    *,
    status: ScanStatus | None = None,
    finished_at: str | None = None,
    detail: str | None = None,
    resources: list[DiscoveredResource] | None = None,
) -> ScanRecord | None:
    with _STORE.lock:
        rec = get_scan(tenant_id, scan_id)
        if rec is None:
            return None
        if status is not None: rec.status = status
        if finished_at is not None: rec.finished_at = finished_at
        if detail is not None: rec.detail = detail
        if resources is not None: rec.resources = resources
        return rec
