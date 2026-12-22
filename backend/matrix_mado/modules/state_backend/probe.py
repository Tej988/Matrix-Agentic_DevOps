"""Probe an existing SA + container for state-backend usability.

`probe_state_backend` answers four yes/no questions and bundles them
into a `ProbeResult`:

  1. Can the SP read the SA's blob-service properties? (versioning +
     soft-delete check piggy-backs on this.)
  2. Can the SP list / touch the container?
  3. Is blob versioning on?
  4. Is blob soft-delete on, and for how long?

Never raises — any exception lands in `ProbeResult.detail` so the
router can return a clean 200 with the failure shape.
"""
from __future__ import annotations

import structlog

from ..cloud_connect.schemas import AzureSpAuth
from ..cloud_connect.storage import StoredConnection
from .schemas import ProbeResult, StateBackendConfig

log = structlog.get_logger(__name__)


def _credential(auth: AzureSpAuth):
    from azure.identity import ClientSecretCredential
    return ClientSecretCredential(
        tenant_id=auth.tenant_id,
        client_id=auth.client_id,
        client_secret=auth.client_secret,
    )


def probe_state_backend(
    connection: StoredConnection, config: StateBackendConfig,
) -> ProbeResult:
    """Confirm the SP can read the SA blob-service properties and
    touch the named container.

    Reachability is judged via the management plane (it's the lowest-
    privilege check we need anyway — Reader on the SA is sufficient).
    Container reachability is checked via the data-plane Blob SDK when
    available, falling back to the management API otherwise so a
    missing data-plane wheel doesn't poison the probe.
    """
    if not isinstance(connection.auth, AzureSpAuth):
        return ProbeResult(
            ok=False, reachable=False,
            versioning_enabled=False, soft_delete_enabled=False, soft_delete_days=0,
            detail="state-backend probe requires an Azure service-principal connection.",
        )

    auth = connection.auth

    # ── 1. Read SA properties (versioning + soft-delete) ───────────────────
    try:
        from azure.mgmt.storage import StorageManagementClient
    except ImportError as e:
        return ProbeResult(
            ok=False, reachable=False,
            versioning_enabled=False, soft_delete_enabled=False, soft_delete_days=0,
            detail=f"azure-mgmt-storage not installed: {e}",
        )

    try:
        cred = _credential(auth)
        smc = StorageManagementClient(cred, auth.subscription_id)
        props = smc.blob_services.get_service_properties(
            config.resource_group_name, config.storage_account_name,
        )
    except Exception as e:
        log.info("state_backend.probe.props_failed", error=str(e))
        return ProbeResult(
            ok=False, reachable=False,
            versioning_enabled=False, soft_delete_enabled=False, soft_delete_days=0,
            detail=f"Could not read storage-account properties: {e}",
        )

    versioning_enabled = bool(getattr(props, "is_versioning_enabled", False))
    dsp = getattr(props, "delete_retention_policy", None)
    soft_delete_enabled = bool(dsp and getattr(dsp, "enabled", False))
    soft_delete_days = int(getattr(dsp, "days", 0) or 0) if soft_delete_enabled else 0

    # ── 2. Container reachability ──────────────────────────────────────────
    reachable, reach_detail = _check_container_reachable(
        cred=cred,
        smc=smc,
        config=config,
    )

    # `ok` gates whether the deploy can use this backend at all.
    # REACHABILITY is the hard requirement — if we can't see the
    # container, terraform init will fail. Versioning + soft-delete
    # are best-practice hygiene flags that should warn the operator
    # but NOT block the deploy. The detail string still surfaces them
    # so the operator knows what's off.
    ok = reachable
    bits = [
        f"versioning={'on' if versioning_enabled else 'off (warning — state recovery limited)'}",
        f"soft_delete={'on' if soft_delete_enabled else 'off (warning)'}"
        + (f" ({soft_delete_days}d)" if soft_delete_enabled else ""),
        f"container={'reachable' if reachable else 'unreachable'}",
    ]
    detail = " · ".join(bits)
    if not reachable and reach_detail:
        detail += f" — {reach_detail}"

    return ProbeResult(
        ok=ok,
        reachable=reachable,
        versioning_enabled=versioning_enabled,
        soft_delete_enabled=soft_delete_enabled,
        soft_delete_days=soft_delete_days,
        detail=detail,
    )


def _check_container_reachable(
    *, cred, smc, config: StateBackendConfig,
) -> tuple[bool, str]:
    """Try data-plane first (also confirms RBAC), fall back to mgmt API."""
    # Data plane
    try:
        from azure.storage.blob import BlobServiceClient
        try:
            account_url = (
                f"https://{config.storage_account_name}.blob.core.windows.net"
            )
            bsc = BlobServiceClient(account_url=account_url, credential=cred)
            cc = bsc.get_container_client(config.container_name)
            cc.get_container_properties()
            return True, ""
        except Exception as e:
            log.debug("state_backend.probe.dataplane_failed", error=str(e))
            data_err = str(e)
    except ImportError:
        data_err = ""

    # Mgmt fallback
    try:
        smc.blob_containers.get(
            config.resource_group_name,
            config.storage_account_name,
            config.container_name,
        )
        return True, ""
    except Exception as e:
        msg = data_err or str(e)
        return False, msg
