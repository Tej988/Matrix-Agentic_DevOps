"""Scan orchestrator — runs the right scanner per connection, collects
results, persists. Synchronous in v1 (the router blocks until the scan
finishes); the async-worker path with progress events is a Q2 lift.
"""
from __future__ import annotations

from datetime import UTC, datetime

from . import scan_storage, storage
from .scanners.aws_scanner import AwsScanner
from .scanners.azure_scanner import AzureScanner
from .scanners.base import Scanner
from .schemas import DiscoveredResource

_SCANNERS_BY_CLOUD: dict[str, Scanner] = {
    "azure": AzureScanner(),
    "aws":   AwsScanner(),
}


def run_scan(
    tenant_id: str,
    connection_ids: list[str],
    regions: list[str],
) -> scan_storage.ScanRecord:
    """Execute the scan synchronously and return the final record.

    The router caller can poll `GET /scans/{id}` in a future async
    variant; for v1 this returns when every scanner has finished.
    """
    rec = scan_storage.create_scan(tenant_id, connection_ids, regions)
    scan_storage.update_scan(tenant_id, rec.id, status="running")

    all_resources: list[DiscoveredResource] = []
    detail_chunks: list[str] = []

    for cid in connection_ids:
        conn = storage.get_connection(tenant_id, cid)
        if conn is None:
            detail_chunks.append(f"{cid}: connection not found, skipped.")
            continue
        scanner = _SCANNERS_BY_CLOUD.get(conn.cloud)
        if scanner is None:
            detail_chunks.append(f"{cid}: no scanner for cloud='{conn.cloud}' yet (ships in a later phase).")
            continue
        try:
            for r in scanner.scan(conn, regions):
                all_resources.append(r)
            detail_chunks.append(f"{conn.label}: scanned ok.")
            storage.update_status(
                tenant_id, cid,
                last_scanned_at=datetime.now(UTC).isoformat(),
            )
        except Exception as e:
            detail_chunks.append(f"{conn.label}: scan error · {e}")

    final = scan_storage.update_scan(
        tenant_id, rec.id,
        status="done",
        finished_at=datetime.now(UTC).isoformat(),
        detail=" · ".join(detail_chunks),
        resources=_dedupe(all_resources),
    )
    assert final is not None
    return final


def probe_connection(tenant_id: str, connection_id: str):
    """Used by the /connections/{id}/test endpoint to call the real
    cloud-SDK probe (or its mock variant). Returns the ProbeResult so
    the router can mirror it back to the UI."""
    conn = storage.get_connection(tenant_id, connection_id)
    if conn is None:
        from .scanners.base import ProbeResult
        return ProbeResult(ok=False, scope_summary="", detail="Connection not found.")
    scanner = _SCANNERS_BY_CLOUD.get(conn.cloud)
    if scanner is None:
        from .scanners.base import ProbeResult
        return ProbeResult(
            ok=False, scope_summary="",
            detail=f"No scanner for cloud='{conn.cloud}' yet — ships in a later phase.",
        )
    return scanner.probe(conn)


def _dedupe(rs: list[DiscoveredResource]) -> list[DiscoveredResource]:
    """Stable de-dup by .id. Two scanners can theoretically return the
    same id (e.g. dual-region listing) — last write wins, order
    preserved otherwise."""
    seen: dict[str, DiscoveredResource] = {}
    for r in rs:
        seen[r.id] = r
    return list(seen.values())
