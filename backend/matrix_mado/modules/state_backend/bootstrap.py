"""Idempotent SDK bootstrap of an Azure state backend (RG + SA + container).

Why SDK and not `terraform apply`? Two reasons:
  1. Predictable, fast — direct Azure REST calls, no provider download,
     no `init`, no plan/apply round-trip.
  2. No chicken-and-egg — Terraform's azurerm backend itself needs an
     SA to exist before `init` can run, so we can't use Terraform to
     create the backend.

All operations are idempotent. The function may rename the SA (bumping
the trailing seq) when there's a global-name collision; the resolved
config is returned so the caller persists the actual name.
"""
from __future__ import annotations

import structlog

from ..cloud_connect.schemas import AzureSpAuth
from ..cloud_connect.storage import StoredConnection
from .naming import suggest_storage_account_name
from .schemas import StateBackendConfig

log = structlog.get_logger(__name__)

_DEFAULT_TAGS: dict[str, str] = {"managed_by": "matrix", "purpose": "tfstate"}
_SOFT_DELETE_DAYS = 7
_MAX_SA_RENAME_ATTEMPTS = 5


# ── Credential helper (mirrors list_storage._credential) ───────────────────
def _credential(auth: AzureSpAuth):
    try:
        from azure.identity import ClientSecretCredential
    except ImportError as e:  # pragma: no cover - dep gate
        raise RuntimeError(
            "azure-identity is required. Install azure-identity + azure-mgmt-resource + "
            "azure-mgmt-storage.",
        ) from e
    return ClientSecretCredential(
        tenant_id=auth.tenant_id,
        client_id=auth.client_id,
        client_secret=auth.client_secret,
    )


def _require_azure_sp(connection: StoredConnection) -> AzureSpAuth:
    if not isinstance(connection.auth, AzureSpAuth):
        raise ValueError("Bootstrap requires an Azure service-principal connection.")
    return connection.auth


# ── Public entry point ─────────────────────────────────────────────────────
def bootstrap_state_backend(
    connection: StoredConnection,
    config: StateBackendConfig,
    *,
    region: str,
) -> StateBackendConfig:
    """Ensure RG + SA + container exist. Returns the resolved config.

    Steps (each idempotent):
      1. Ensure RG `config.resource_group_name` exists in `region`.
      2. Ensure SA `config.storage_account_name` exists. On global-name
         collision, retry with `suggest_storage_account_name(seq=N)` up
         to 5 attempts. Configured with:
           - kind=StorageV2, sku=Standard_GRS
           - blob versioning on
           - blob soft-delete 7d, container soft-delete 7d
           - allow_blob_public_access=False
           - minimum_tls_version=TLS1_2
           - public_network_access=Enabled (RBAC-locked, no firewall)
      3. Ensure container `config.container_name` exists (private).

    Tags everything with managed_by=matrix.
    """
    auth = _require_azure_sp(connection)

    try:
        # v26+ split the SDK into versioned subpackages. Prefer the new
        # path; fall back to the flat one for pinned pre-v26 installs.
        try:
            from azure.mgmt.resource.resources import ResourceManagementClient
        except ImportError:  # pragma: no cover — legacy SDK
            from azure.mgmt.resource import ResourceManagementClient  # type: ignore[no-redef]
        from azure.mgmt.storage import StorageManagementClient
    except ImportError as e:  # pragma: no cover - dep gate
        raise RuntimeError(
            "azure-mgmt-resource + azure-mgmt-storage required for bootstrap.",
        ) from e

    cred = _credential(auth)
    rmc = ResourceManagementClient(cred, auth.subscription_id)
    smc = StorageManagementClient(cred, auth.subscription_id)

    # ── Step 1: RG ─────────────────────────────────────────────────────────
    _ensure_resource_group(rmc, name=config.resource_group_name, region=region)

    # ── Step 2: SA (with collision retries) ────────────────────────────────
    resolved_sa = _ensure_storage_account(
        smc,
        rg=config.resource_group_name,
        desired_name=config.storage_account_name,
        region=region,
        # Used to regenerate names on collision — pull workload+env hints
        # from the desired name; we know its layout via `default_state_backend_for`.
        rename_seed_workload=_guess_workload(config.storage_account_name),
        rename_seed_env=_guess_env(config.key),
    )

    # ── Step 3: Container ──────────────────────────────────────────────────
    _ensure_container(
        smc,
        rg=config.resource_group_name,
        sa=resolved_sa,
        container=config.container_name,
    )

    log.info(
        "state_backend.bootstrap.done",
        rg=config.resource_group_name,
        sa=resolved_sa,
        container=config.container_name,
        region=region,
    )
    return config.model_copy(update={"storage_account_name": resolved_sa})


# ── Step impls ─────────────────────────────────────────────────────────────
def _ensure_resource_group(rmc, *, name: str, region: str) -> None:
    """Create RG if missing. `create_or_update` is itself idempotent
    but we check-first so logging is honest."""
    exists = False
    try:
        rmc.resource_groups.get(name)
        exists = True
    except Exception:
        exists = False
    if exists:
        log.info("state_backend.rg.exists", rg=name)
        return
    log.info("state_backend.rg.create", rg=name, region=region)
    rmc.resource_groups.create_or_update(
        name,
        {"location": region, "tags": dict(_DEFAULT_TAGS)},
    )


def _ensure_storage_account(
    smc,
    *,
    rg: str,
    desired_name: str,
    region: str,
    rename_seed_workload: str,
    rename_seed_env: str,
) -> str:
    """Create SA if missing — retry with a new name on global collision.

    Returns the SA name that was actually used (may differ from desired
    after a collision retry).
    """
    candidate = desired_name
    for attempt in range(_MAX_SA_RENAME_ATTEMPTS):
        if _sa_already_in_rg(smc, rg, candidate):
            log.info("state_backend.sa.exists", sa=candidate, rg=rg)
            _enforce_sa_policies(smc, rg=rg, sa=candidate)
            return candidate

        available = _name_available(smc, candidate)
        if not available:
            new_candidate = suggest_storage_account_name(
                workload=rename_seed_workload,
                env=rename_seed_env,
                seq=attempt + 2,
            )
            log.info(
                "state_backend.sa.collision",
                attempted=candidate,
                next=new_candidate,
                attempt=attempt + 1,
            )
            candidate = new_candidate
            continue

        log.info("state_backend.sa.create", sa=candidate, rg=rg, region=region)
        poller = smc.storage_accounts.begin_create(
            rg,
            candidate,
            _sa_create_params(region=region),
        )
        poller.result()  # block until done
        _enforce_sa_policies(smc, rg=rg, sa=candidate)
        return candidate

    raise RuntimeError(
        f"state-backend SA could not be created after {_MAX_SA_RENAME_ATTEMPTS} attempts "
        f"(last tried name: {candidate!r}).",
    )


def _ensure_container(smc, *, rg: str, sa: str, container: str) -> None:
    """Create container if missing. Private access only."""
    try:
        existing = smc.blob_containers.get(rg, sa, container)
        if existing is not None:
            log.info("state_backend.container.exists", container=container, sa=sa)
            return
    except Exception:
        pass
    log.info("state_backend.container.create", container=container, sa=sa)
    smc.blob_containers.create(
        rg,
        sa,
        container,
        {"public_access": "None"},
    )


# ── SDK plumbing ───────────────────────────────────────────────────────────
def _sa_create_params(*, region: str) -> dict:
    """The body for `storage_accounts.begin_create`. Returned as a dict
    so we don't have to import the SDK model classes — the SDK accepts
    a dict that matches the REST schema."""
    return {
        "location": region,
        "sku": {"name": "Standard_GRS"},
        "kind": "StorageV2",
        "tags": dict(_DEFAULT_TAGS),
        "properties": {
            "access_tier": "Hot",
            "minimum_tls_version": "TLS1_2",
            "allow_blob_public_access": False,
            "public_network_access": "Enabled",
            "supports_https_traffic_only": True,
            "encryption": {
                "key_source": "Microsoft.Storage",
                "services": {
                    "blob": {"enabled": True},
                    "file": {"enabled": True},
                },
            },
        },
    }


def _enforce_sa_policies(smc, *, rg: str, sa: str) -> None:
    """Idempotently set blob-service properties to the policy we require:
    versioning on, blob soft-delete + container soft-delete with
    `_SOFT_DELETE_DAYS` retention.

    Safe to call against a brand-new SA OR an existing SA the customer
    pre-provisioned — either way we converge."""
    body = {
        "is_versioning_enabled": True,
        "delete_retention_policy": {
            "enabled": True,
            "days": _SOFT_DELETE_DAYS,
        },
        "container_delete_retention_policy": {
            "enabled": True,
            "days": _SOFT_DELETE_DAYS,
        },
    }
    try:
        smc.blob_services.set_service_properties(rg, sa, body)
        log.info(
            "state_backend.sa.policies_applied",
            sa=sa,
            versioning=True,
            soft_delete_days=_SOFT_DELETE_DAYS,
        )
    except Exception as e:
        log.warning("state_backend.sa.policies_failed", sa=sa, error=str(e))


def _sa_already_in_rg(smc, rg: str, sa: str) -> bool:
    try:
        smc.storage_accounts.get_properties(rg, sa)
        return True
    except Exception:
        return False


def _name_available(smc, sa: str) -> bool:
    """Globally checks SA-name availability via the mgmt API."""
    try:
        result = smc.storage_accounts.check_name_availability({"name": sa, "type": "Microsoft.Storage/storageAccounts"})
        return bool(getattr(result, "name_available", False))
    except Exception as e:
        log.debug("state_backend.sa.check_name_failed", sa=sa, error=str(e))
        # Be optimistic — let `begin_create` surface the real error.
        return True


# ── Best-effort name parsing (only used for collision retries) ────────────
def _guess_workload(sa_name: str) -> str:
    """Pull the workload-ish substring out of a CAF SA name like
    `stmatrix<workload><env>001`. Used only to seed `suggest_storage_account_name`
    on a collision retry — the returned value never has to be perfect."""
    s = sa_name.lower()
    if s.startswith("stmatrix"):
        s = s[len("stmatrix"):]
    elif s.startswith("st"):
        s = s[2:]
    # Strip trailing 001-style sequence.
    while s and s[-1].isdigit():
        s = s[:-1]
    return s or "matrix"


def _guess_env(key: str) -> str:
    """The blob key is `{project}/{env}.terraform.tfstate`; parse `env`."""
    try:
        tail = key.split("/", 1)[1]
        return tail.split(".", 1)[0] or "prod"
    except IndexError:
        return "prod"
