"""Enumeration of RGs / SAs / containers in the customer's subscription.

All Azure SDK imports are lazy inside the functions so a missing wheel
surfaces as a clean RuntimeError on first call, not as an import-time
failure that breaks router registration.

Auth: every call expects a `StoredConnection` from
`modules.cloud_connect.storage` whose `auth` is an `AzureSpAuth` (the
customer's service principal). The SP needs Reader on the subscription
plus Storage Blob Data Reader on the SA for the container listing fast
path; we fall back to the management API if the blob SDK isn't
installed or the SP lacks data-plane RBAC.
"""
from __future__ import annotations

import structlog

from ..cloud_connect.schemas import AzureSpAuth
from ..cloud_connect.storage import StoredConnection
from .schemas import RgInfo, SaInfo

log = structlog.get_logger(__name__)


# ── Credential helper ──────────────────────────────────────────────────────
def _credential(auth: AzureSpAuth):
    """Build an `azure-identity` ClientSecretCredential. Lazy import so
    callers without the SDK get a clean error on first use."""
    try:
        from azure.identity import ClientSecretCredential
    except ImportError as e:  # pragma: no cover - dep gate
        raise RuntimeError(
            "azure-identity is required for state-backend operations. "
            "Install azure-identity, azure-mgmt-resource, azure-mgmt-storage.",
        ) from e
    return ClientSecretCredential(
        tenant_id=auth.tenant_id,
        client_id=auth.client_id,
        client_secret=auth.client_secret,
    )


def _require_azure_sp(connection: StoredConnection) -> AzureSpAuth:
    if not isinstance(connection.auth, AzureSpAuth):
        raise ValueError("state-backend operations require an Azure service-principal connection.")
    return connection.auth


# ── Public API ─────────────────────────────────────────────────────────────
def list_resource_groups(connection: StoredConnection) -> list[RgInfo]:
    """Return every RG visible to the SP in the connected subscription."""
    auth = _require_azure_sp(connection)
    try:
        # v26+ split path; keep the flat one as a fallback for older pins.
        try:
            from azure.mgmt.resource.resources import ResourceManagementClient
        except ImportError:  # pragma: no cover
            from azure.mgmt.resource import ResourceManagementClient  # type: ignore[no-redef]
    except ImportError as e:  # pragma: no cover - dep gate
        raise RuntimeError("azure-mgmt-resource is required.") from e

    cred = _credential(auth)
    client = ResourceManagementClient(cred, auth.subscription_id)
    out: list[RgInfo] = []
    for rg in client.resource_groups.list():
        out.append(RgInfo(name=rg.name or "", location=rg.location or ""))
    log.debug("state_backend.list_rgs", count=len(out), subscription=auth.subscription_id)
    return out


def list_storage_accounts(
    connection: StoredConnection, *, rg: str | None = None,
) -> list[SaInfo]:
    """List storage accounts. If `rg` is None, scans the whole sub.

    `has_versioning` / `has_soft_delete` are read from the blob-service
    properties of each SA — one extra mgmt call per account. Worth it
    so the UI can pre-flag state-ready SAs.
    """
    auth = _require_azure_sp(connection)
    try:
        from azure.mgmt.storage import StorageManagementClient
    except ImportError as e:  # pragma: no cover - dep gate
        raise RuntimeError("azure-mgmt-storage is required.") from e

    cred = _credential(auth)
    client = StorageManagementClient(cred, auth.subscription_id)

    if rg:
        accounts = list(client.storage_accounts.list_by_resource_group(rg))
    else:
        accounts = list(client.storage_accounts.list())

    out: list[SaInfo] = []
    for sa in accounts:
        sa_rg = _rg_from_id(sa.id or "")
        versioning, soft_delete = _read_blob_protection(client, sa_rg, sa.name or "")
        out.append(SaInfo(
            name=sa.name or "",
            resource_group_name=sa_rg,
            location=sa.location or "",
            has_versioning=versioning,
            has_soft_delete=soft_delete,
        ))
    log.debug("state_backend.list_sas", count=len(out), rg=rg)
    return out


def list_containers(
    connection: StoredConnection, *, storage_account_name: str,
) -> list[str]:
    """Return container names on a storage account.

    Fast path uses the data-plane `BlobServiceClient` — this also
    confirms the SP has the Storage Blob Data RBAC role we need at
    runtime. If the blob SDK isn't installed (or the call fails), we
    fall back to the management API.
    """
    auth = _require_azure_sp(connection)

    # ── Fast path: data-plane SDK ──
    try:
        from azure.storage.blob import BlobServiceClient
        cred = _credential(auth)
        account_url = f"https://{storage_account_name}.blob.core.windows.net"
        bsc = BlobServiceClient(account_url=account_url, credential=cred)
        names = [c.name for c in bsc.list_containers()]
        log.debug("state_backend.list_containers.blob_path",
                  sa=storage_account_name, count=len(names))
        return names
    except ImportError:
        log.debug("state_backend.list_containers.blob_sdk_missing", sa=storage_account_name)
    except Exception as e:
        log.debug("state_backend.list_containers.blob_path_failed",
                  sa=storage_account_name, error=str(e))

    # ── Fallback: management API ──
    try:
        from azure.mgmt.storage import StorageManagementClient
    except ImportError as e:  # pragma: no cover - dep gate
        raise RuntimeError("azure-mgmt-storage is required.") from e

    cred = _credential(auth)
    client = StorageManagementClient(cred, auth.subscription_id)
    sa_rg = _find_sa_rg(client, storage_account_name)
    if not sa_rg:
        return []
    names = [c.name or "" for c in client.blob_containers.list(sa_rg, storage_account_name)]
    log.debug("state_backend.list_containers.mgmt_path",
              sa=storage_account_name, rg=sa_rg, count=len(names))
    return names


# ── Helpers ────────────────────────────────────────────────────────────────
def _read_blob_protection(client, rg: str, sa_name: str) -> tuple[bool, bool]:
    """Best-effort read of blob versioning + soft-delete state. Returns
    (False, False) on any error — UI surfaces "not ready" rather than
    blowing up the whole listing."""
    if not rg or not sa_name:
        return False, False
    try:
        props = client.blob_services.get_service_properties(rg, sa_name)
    except Exception:
        return False, False
    versioning = bool(getattr(props, "is_versioning_enabled", False))
    dsp = getattr(props, "delete_retention_policy", None)
    soft_delete = bool(dsp and getattr(dsp, "enabled", False))
    return versioning, soft_delete


def _rg_from_id(arm_id: str) -> str:
    """ARM id layout: /subscriptions/{sub}/resourceGroups/{rg}/providers/..."""
    parts = arm_id.split("/")
    try:
        i = parts.index("resourceGroups")
        return parts[i + 1]
    except (ValueError, IndexError):
        return ""


def _find_sa_rg(client, sa_name: str) -> str:
    """Scan the subscription's storage accounts to find which RG owns `sa_name`."""
    for sa in client.storage_accounts.list():
        if (sa.name or "") == sa_name:
            return _rg_from_id(sa.id or "")
    return ""
