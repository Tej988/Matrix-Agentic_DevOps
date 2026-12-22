"""Cloud Connect & Assess HTTP surface — Phase 1.

Routes shipped in this commit:
  POST   /api/cloud-connect/connections           — create
  GET    /api/cloud-connect/connections           — list (secrets redacted)
  POST   /api/cloud-connect/connections/{id}/test — auth probe stub
  DELETE /api/cloud-connect/connections/{id}      — remove

Routes scaffolded (return 501 until the relevant phase):
  POST /api/cloud-connect/scans                   — Phase 2/3 (azure/aws)
  GET  /api/cloud-connect/scans/{id}              — Phase 2/3
  GET  /api/cloud-connect/scans/{id}/inventory    — Phase 2/3
  GET  /api/cloud-connect/scans/{id}/findings     — Phase 4
  POST /api/cloud-connect/scans/{id}/imports      — Phase 5

Phase 1 tenant scoping: every endpoint resolves the tenant_id through
the identity bounded context's mock principal — same pattern every
other router uses today. When real auth ships (P0 → P1), this layer
flips to `require_user(...)` and the rest of the code stays as-is.
"""
from __future__ import annotations

from datetime import UTC, datetime

import structlog
from fastapi import APIRouter, HTTPException

from ..modules.cloud_connect import scan_runner, scan_storage, storage
from ..modules.cloud_connect.agents.summarize import summarize as summarize_assessment
from ..modules.cloud_connect.assessment.engine import run_rules
from ..modules.cloud_connect.imports.generator import generate as generate_imports
from ..modules.cloud_connect.schemas import (
    AssessmentReport,
    ConnectionDraft,
    ConnectionEditPrefill,
    ConnectionInfo,
    ConnectionList,
    ConnectionTestResult,
    ImportBundle,
    ImportRequest,
    ScanInventory,
    ScanRequest,
    ScanStatusInfo,
)
from ..modules.state_backend import (
    ProbeResult,
    RgInfo,
    SaInfo,
    StateBackendConfig,
    bootstrap_state_backend,
    default_state_backend_for,
    list_containers,
    list_resource_groups,
    list_storage_accounts,
    probe_state_backend,
)

log = structlog.get_logger(__name__)

router = APIRouter(prefix="/api/cloud-connect", tags=["cloud-connect"])


# ── Tenant resolver — mock principal until identity P0 lands ───────────────
def _tenant_id() -> str:
    """Hard-coded tenant for Phase 1. When the identity bounded context's
    `require_user(...)` ships, this becomes a FastAPI Depends that pulls
    `tenant_id` off the resolved principal."""
    return "default-tenant"


def _now() -> str:
    return datetime.now(UTC).isoformat()


# ── Connections ────────────────────────────────────────────────────────────
@router.post("/connections", response_model=ConnectionInfo, status_code=201)
def create_connection(draft: ConnectionDraft) -> ConnectionInfo:
    try:
        stored = storage.create_connection(_tenant_id(), draft)
    except ValueError as e:
        raise HTTPException(status_code=400, detail=str(e)) from e
    return stored.to_info()


@router.get("/connections", response_model=ConnectionList)
def list_connections() -> ConnectionList:
    return ConnectionList(connections=storage.to_infos(storage.list_connections(_tenant_id())))


@router.delete("/connections/{connection_id}", status_code=204)
def delete_connection(connection_id: str) -> None:
    ok = storage.delete_connection(_tenant_id(), connection_id)
    if not ok:
        raise HTTPException(status_code=404, detail="Connection not found.")
    return None


@router.get("/connections/{connection_id}/edit-prefill", response_model=ConnectionEditPrefill)
def edit_prefill(connection_id: str) -> ConnectionEditPrefill:
    """Return the non-secret auth fields for the Edit modal — tenant id,
    client id, subscription id, region, etc. The actual `client_secret`
    / `secret_access_key` is NEVER returned; the user re-pastes those.
    Letting the modal show the rest of the fields means rotating an
    expired secret takes one paste, not four."""
    payload = storage.get_edit_prefill(_tenant_id(), connection_id)
    if payload is None:
        raise HTTPException(status_code=404, detail="Connection not found.")
    return ConnectionEditPrefill(**payload)


@router.patch("/connections/{connection_id}", response_model=ConnectionInfo)
def update_connection(connection_id: str, draft: ConnectionDraft) -> ConnectionInfo:
    """Rotate credentials on an existing connection. Status resets to
    `draft`; user must re-run Test to mark `connected` again."""
    try:
        stored = storage.update_connection(_tenant_id(), connection_id, draft)
    except ValueError as e:
        raise HTTPException(status_code=400, detail=str(e)) from e
    if stored is None:
        raise HTTPException(status_code=404, detail="Connection not found.")
    return stored.to_info()


@router.post("/connections/{connection_id}/test", response_model=ConnectionTestResult)
def test_connection(connection_id: str) -> ConnectionTestResult:
    """Auth probe — Phase 2 wires the real cloud-SDK call for Azure;
    AWS still falls through the "no scanner yet" branch until Phase 3.

    Honours `settings.cloud_scan_mode`:
      • `mock` (default) — validates payload shape, returns a
        synthetic scope summary without any SDK call. Lets devs +
        CI exercise the UX without real cloud credentials.
      • `live` — uses azure-identity ClientSecretCredential against
        SubscriptionClient.subscriptions.get to verify auth + scope.
    """
    stored = storage.get_connection(_tenant_id(), connection_id)
    if stored is None:
        raise HTTPException(status_code=404, detail="Connection not found.")

    result = scan_runner.probe_connection(_tenant_id(), connection_id)
    status = "connected" if result.ok else "auth_failed"
    storage.update_status(
        _tenant_id(), connection_id,
        status=status,
        scope_summary=result.scope_summary,
        last_tested_at=_now(),
        detail=result.detail,
    )
    return ConnectionTestResult(
        ok=result.ok,
        status=status,                  # type: ignore[arg-type]
        scope_summary=result.scope_summary,
        detail=result.detail,
    )


# ── Scans (live Phase 2) ───────────────────────────────────────────────────
@router.post("/scans", response_model=ScanStatusInfo)
def create_scan(req: ScanRequest) -> ScanStatusInfo:
    """Synchronously execute a scan across the requested connections.

    For v1 the request blocks until every scanner finishes (small/mock
    subscriptions complete in milliseconds; real Azure in seconds).
    The router returns the final `ScanStatusInfo`; the UI can also
    `GET /scans/{id}` to re-read.
    """
    if not req.connection_ids:
        raise HTTPException(status_code=400, detail="connection_ids must include at least one connection.")
    rec = scan_runner.run_scan(_tenant_id(), req.connection_ids, req.regions or [])
    return _to_status_info(rec)


@router.get("/scans", response_model=list[ScanStatusInfo])
def list_scans() -> list[ScanStatusInfo]:
    """List every scan for the current tenant — newest first."""
    rs = scan_storage.list_scans(_tenant_id())
    return [_to_status_info(r) for r in sorted(rs, key=lambda x: x.started_at, reverse=True)]


@router.get("/scans/{scan_id}", response_model=ScanStatusInfo)
def get_scan(scan_id: str) -> ScanStatusInfo:
    rec = scan_storage.get_scan(_tenant_id(), scan_id)
    if rec is None:
        raise HTTPException(status_code=404, detail="Scan not found.")
    return _to_status_info(rec)


@router.get("/scans/{scan_id}/inventory", response_model=ScanInventory)
def get_inventory(scan_id: str) -> ScanInventory:
    rec = scan_storage.get_scan(_tenant_id(), scan_id)
    if rec is None:
        raise HTTPException(status_code=404, detail="Scan not found.")
    return ScanInventory(scan_id=rec.id, resources=rec.resources)


# ── Findings (Phase 4 — live) ──────────────────────────────────────────────
@router.get("/scans/{scan_id}/findings", response_model=AssessmentReport)
def get_findings(scan_id: str) -> AssessmentReport:
    """Run the assessment rule engine over the scan's inventory.

    Stateless: re-runs the rules on every call so a new rule (added
    in `assessment/rules/`) takes effect without needing a re-scan.

    Best-effort agent enrichment: when there are findings AND the
    LLM endpoint is reachable, the deterministic executive_summary
    is replaced with the gpt-4.1 agent's polished headline. When the
    agent fails (offline, schema error, etc.) the deterministic
    summary already on the report ships through unchanged.
    """
    rec = scan_storage.get_scan(_tenant_id(), scan_id)
    if rec is None:
        raise HTTPException(status_code=404, detail="Scan not found.")
    report = run_rules(rec.id, rec.resources)
    if report.findings:
        # Best-effort polish — swallow LLM failures so the deterministic
        # summary on the report still ships through if Foundry is down.
        try:
            result, _ = summarize_assessment(report)
            report = report.model_copy(update={"executive_summary": result.headline})
        except Exception:
            pass
    return report


# ── Imports (Phase 5 — live) ───────────────────────────────────────────────
@router.post("/scans/{scan_id}/imports", response_model=ImportBundle)
def post_imports(scan_id: str, body: ImportRequest | None = None) -> ImportBundle:
    """Generate the Terraform import bundle for a scan's resources.

    No body → every mapped resource. Body with `resource_ids` → only
    that subset. Skipped resources (kinds not yet in tf_map.py) surface
    in the returned `notes` field so the user knows what wasn't
    codified."""
    rec = scan_storage.get_scan(_tenant_id(), scan_id)
    if rec is None:
        raise HTTPException(status_code=404, detail="Scan not found.")
    pick: list = rec.resources
    if body is not None and body.resource_ids:
        wanted = set(body.resource_ids)
        pick = [r for r in rec.resources if r.id in wanted]
        if not pick:
            raise HTTPException(status_code=400, detail="None of the requested resource_ids exist in this scan.")
    return generate_imports(scan_id, pick)


# ── State backend (per-connection, customer-owned Terraform state) ─────────
#
# These endpoints back the "Pick a state backend" step of the deploy
# flow. Every call needs a live ``StoredConnection`` (decrypted SP /
# AWS payload) — we 404 when the connection id doesn't resolve.
#
# Any failure inside the state_backend SDK calls (Azure permission
# error, network blip, name collision before bootstrap retried) is
# surfaced as a 500 with the exception message so the UI can show the
# operator something actionable. The state_backend module logs the
# detail; we keep the wire-shape error string short.


def _connection_or_404(connection_id: str) -> object:
    """Resolve a connection or 404. Returns the typed ``StoredConnection``
    (typed ``object`` here so the import graph stays light)."""
    stored = storage.get_connection(_tenant_id(), connection_id)
    if stored is None:
        raise HTTPException(status_code=404, detail="Connection not found.")
    return stored


@router.get(
    "/connections/{connection_id}/state-backend/resource-groups",
    response_model=list[RgInfo],
)
def state_backend_list_rgs(connection_id: str) -> list[RgInfo]:
    """Enumerate resource groups in the connection's subscription.

    Returns ``[]`` when the SP has no RG read permission anywhere —
    the UI then prompts the operator to either widen the SP scope or
    skip ahead to bootstrap mode (which creates a fresh RG)."""
    conn = _connection_or_404(connection_id)
    try:
        return list_resource_groups(conn)
    except Exception as e:  # pragma: no cover — defensive
        log.warning("state_backend.list_rgs_failed", connection_id=connection_id, error=str(e))
        raise HTTPException(status_code=500, detail=str(e)) from e


@router.get(
    "/connections/{connection_id}/state-backend/storage-accounts",
    response_model=list[SaInfo],
)
def state_backend_list_sas(
    connection_id: str, rg: str | None = None,
) -> list[SaInfo]:
    """Enumerate storage accounts. Optional ``rg`` query param scopes
    to a single resource group — used by the "Pick existing" picker
    after the operator has narrowed down an RG."""
    conn = _connection_or_404(connection_id)
    try:
        return list_storage_accounts(conn, rg=rg)
    except Exception as e:  # pragma: no cover — defensive
        log.warning(
            "state_backend.list_sas_failed",
            connection_id=connection_id, rg=rg, error=str(e),
        )
        raise HTTPException(status_code=500, detail=str(e)) from e


@router.get(
    "/connections/{connection_id}/state-backend/containers",
    response_model=list[str],
)
def state_backend_list_containers(
    connection_id: str, storage_account: str,
) -> list[str]:
    """Enumerate blob containers in the named storage account. The
    state-backend picker shows these as a dropdown — most customers
    want ``tfstate`` but some standardise on ``terraform-state`` or
    a per-project name."""
    conn = _connection_or_404(connection_id)
    try:
        return list_containers(conn, storage_account_name=storage_account)
    except Exception as e:  # pragma: no cover — defensive
        log.warning(
            "state_backend.list_containers_failed",
            connection_id=connection_id, storage_account=storage_account, error=str(e),
        )
        raise HTTPException(status_code=500, detail=str(e)) from e


@router.post(
    "/connections/{connection_id}/state-backend/probe",
    response_model=ProbeResult,
)
def state_backend_probe(
    connection_id: str, config: StateBackendConfig,
) -> ProbeResult:
    """Test whether an existing SA + container is reachable and properly
    configured (versioning + soft-delete on, blob-lease locking
    available). Drives the green/red verdict on the "Use existing"
    step of the picker."""
    conn = _connection_or_404(connection_id)
    try:
        return probe_state_backend(conn, config)
    except Exception as e:  # pragma: no cover — defensive
        log.warning(
            "state_backend.probe_failed",
            connection_id=connection_id, error=str(e),
        )
        raise HTTPException(status_code=500, detail=str(e)) from e


@router.post(
    "/connections/{connection_id}/state-backend/suggest",
    response_model=StateBackendConfig,
)
def state_backend_suggest(connection_id: str, body: dict) -> StateBackendConfig:
    """AI-suggest mode. Body shape::

        {
          "workload":     "payments-api",
          "env":          "prod",
          "region":       "eastus",
          "project_slug": "payments-api",
        }

    Returns a fully-populated ``StateBackendConfig`` with a CAF-compliant
    storage-account name. The result is a *suggestion* — the operator
    can edit it before clicking Bootstrap."""
    conn = _connection_or_404(connection_id)
    # Pull the subscription off the decrypted auth payload. The SDK
    # adapter on `conn` exposes `.auth` (typed `AuthPayload`); Azure SP
    # auth carries `subscription_id` directly.
    auth = getattr(conn, "auth", None)
    subscription_id = getattr(auth, "subscription_id", None)
    if not subscription_id:
        raise HTTPException(
            status_code=400,
            detail="Connection has no subscription_id (only Azure connections support state backends today).",
        )
    try:
        return default_state_backend_for(
            workload=str(body.get("workload", "")),
            env=str(body.get("env", "")),
            region=str(body.get("region", "")),
            subscription_id=subscription_id,
            project_slug=str(body.get("project_slug", "")),
        )
    except Exception as e:  # pragma: no cover — defensive
        log.warning(
            "state_backend.suggest_failed",
            connection_id=connection_id, error=str(e),
        )
        raise HTTPException(status_code=500, detail=str(e)) from e


@router.post(
    "/connections/{connection_id}/state-backend/bootstrap",
    response_model=StateBackendConfig,
)
def state_backend_bootstrap(
    connection_id: str,
    config: StateBackendConfig,
    region: str = "eastus",
) -> StateBackendConfig:
    """Idempotently provision RG + SA + container in the customer's
    subscription. Returns the final config — ``storage_account_name``
    may have been bumped on global-name collision (Azure SAs share a
    worldwide namespace, so the SDK retries with a numeric suffix)."""
    conn = _connection_or_404(connection_id)
    try:
        return bootstrap_state_backend(conn, config, region=region)
    except Exception as e:  # pragma: no cover — defensive
        log.warning(
            "state_backend.bootstrap_failed",
            connection_id=connection_id, error=str(e),
        )
        raise HTTPException(status_code=500, detail=str(e)) from e


# ── Helpers ────────────────────────────────────────────────────────────────
def _to_status_info(rec: scan_storage.ScanRecord) -> ScanStatusInfo:
    return ScanStatusInfo(
        id=rec.id,
        status=rec.status,
        connection_ids=list(rec.connection_ids),
        started_at=rec.started_at,
        finished_at=rec.finished_at,
        resource_count=len(rec.resources),
        finding_count=0,  # Phase 4 fills this in.
        detail=rec.detail,
    )
