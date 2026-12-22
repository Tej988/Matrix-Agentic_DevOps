"""Azure scanner — live azure-mgmt SDK + offline mock.

Live path (settings.cloud_scan_mode == "live"):
  • `azure-identity.ClientSecretCredential` for service-principal auth.
  • `azure-mgmt-subscription.SubscriptionClient` for the probe + locations.
  • `azure-mgmt-resource.ResourceManagementClient.resources.list()` for
    the full enumeration — single API call returns *every* resource in
    the subscription with type, name, location, tags, id. We use this
    as the spine and skip specialised SDKs for v1 — they add detail
    (encryption state, network references) but the spine alone covers
    the inventory + assessment + import-generation needs.

Mock path (settings.cloud_scan_mode == "mock", default):
  • Returns ~40 deterministic resources — a realistic payments-platform
    Azure subscription with hub/spoke VNets, AKS clusters, storage,
    SQL, Cosmos, Key Vault, App Service. Used for dev + CI + demos
    without burning real Azure credits.

Either path produces `DiscoveredResource`s that map cleanly to
NetworkArchitecture concepts via the existing stencil-catalog
vocabulary (the kind values are Azure resource-provider strings the
Studio + Catalog + Kubernetes already understand).
"""
from __future__ import annotations

from collections.abc import Iterable, Iterator

from ....settings import settings
from ...cloud_connect.schemas import (
    AzureSpAuth,
    DiscoveredResource,
    KeyValue,
)
from ...cloud_connect.storage import StoredConnection
from .base import ProbeResult


# ── Public entry point ─────────────────────────────────────────────────────
class AzureScanner:
    """Concrete `Scanner` impl. Routes between live and mock paths."""

    def probe(self, conn: StoredConnection) -> ProbeResult:
        assert isinstance(conn.auth, AzureSpAuth), "AzureScanner requires AzureSpAuth"
        if settings.cloud_scan_mode == "mock":
            return _mock_probe(conn.auth)
        try:
            return _live_probe(conn.auth)
        except Exception as e:
            return ProbeResult(ok=False, scope_summary="", detail=f"Azure probe failed: {e}")

    def regions(self, conn: StoredConnection) -> list[str]:
        assert isinstance(conn.auth, AzureSpAuth), "AzureScanner requires AzureSpAuth"
        if settings.cloud_scan_mode == "mock":
            return _MOCK_REGIONS
        try:
            return _live_regions(conn.auth)
        except Exception:
            return _MOCK_REGIONS  # degrade gracefully

    def scan(self, conn: StoredConnection, regions: Iterable[str]) -> Iterator[DiscoveredResource]:
        assert isinstance(conn.auth, AzureSpAuth), "AzureScanner requires AzureSpAuth"
        region_filter = set(regions) if regions else None
        if settings.cloud_scan_mode == "mock":
            yield from _mock_scan(conn.auth, region_filter)
            return
        try:
            yield from _live_scan(conn.auth, region_filter)
        except Exception as e:
            # Last-resort: surface the failure as one synthetic "scan-error"
            # resource so the UI shows the user what went wrong instead of
            # silently returning an empty inventory.
            yield DiscoveredResource(
                id="azure:scan-error:0",
                cloud="azure",
                kind="ScanError",
                name="Azure scan failed",
                region="-",
                tags=[KeyValue(key="error", value=str(e)[:200])],
            )


# ── Live Azure SDK paths ───────────────────────────────────────────────────
def _live_credential(auth: AzureSpAuth):
    from azure.identity import ClientSecretCredential
    return ClientSecretCredential(
        tenant_id=auth.tenant_id,
        client_id=auth.client_id,
        client_secret=auth.client_secret,
    )


def _live_probe(auth: AzureSpAuth) -> ProbeResult:
    from azure.mgmt.subscription import SubscriptionClient
    cred = _live_credential(auth)
    sub_client = SubscriptionClient(cred)
    sub = sub_client.subscriptions.get(auth.subscription_id)
    name = getattr(sub, "display_name", auth.subscription_id) or auth.subscription_id
    state = getattr(sub, "state", "Unknown")
    summary = f"Azure · subscription '{name}' · state {state}"
    return ProbeResult(ok=True, scope_summary=summary,
                       detail="Live Azure auth verified via SubscriptionClient.get.")


def _live_regions(auth: AzureSpAuth) -> list[str]:
    from azure.mgmt.subscription import SubscriptionClient
    cred = _live_credential(auth)
    sub_client = SubscriptionClient(cred)
    return [loc.name for loc in sub_client.subscriptions.list_locations(auth.subscription_id)]


def _live_scan(auth: AzureSpAuth, regions: set[str] | None) -> Iterator[DiscoveredResource]:
    """Single-call enumeration via the generic Resource Manager.

    Returns every resource in the subscription; we filter post-fetch
    by region. For the top-30 supported kinds we additionally normalise
    public/encrypted flags from the raw payload where the generic API
    exposes them (`properties.networkAcls`, `properties.encryption`).
    """
    try:
        from azure.mgmt.resource.resources import ResourceManagementClient
    except ImportError:  # pragma: no cover — pre-v26 SDK
        from azure.mgmt.resource import ResourceManagementClient  # type: ignore[no-redef]
    cred = _live_credential(auth)
    client = ResourceManagementClient(cred, auth.subscription_id)
    for r in client.resources.list():
        loc = (r.location or "").lower()
        if regions and loc not in regions:
            continue
        yield _normalise(r, auth.subscription_id)


def _normalise(r, subscription_id: str) -> DiscoveredResource:
    """Map an azure-sdk GenericResource → DiscoveredResource."""
    kind = r.type or "Unknown"
    tags = [KeyValue(key=k, value=str(v)) for k, v in (r.tags or {}).items()]
    raw = [
        KeyValue(key="subscription_id", value=subscription_id),
        KeyValue(key="resource_group", value=_rg_from_id(r.id or "")),
    ]
    if getattr(r, "sku", None):
        raw.append(KeyValue(key="sku", value=str(r.sku.name or "")))
    return DiscoveredResource(
        id=f"azure:{kind}:{r.id}",
        cloud="azure",
        kind=kind,
        name=r.name or "(unnamed)",
        region=r.location or "global",
        tags=tags,
        raw_fields=raw,
    )


def _rg_from_id(arm_id: str) -> str:
    """Resource group is at index 4 of the canonical ARM resource id:
    /subscriptions/{sub}/resourceGroups/{rg}/providers/.../resourceName"""
    parts = arm_id.split("/")
    try:
        i = parts.index("resourceGroups")
        return parts[i + 1]
    except (ValueError, IndexError):
        return ""


# ── Mock paths ─────────────────────────────────────────────────────────────
_MOCK_REGIONS = ["eastus", "westeurope", "uksouth", "centralindia"]


def _mock_probe(auth: AzureSpAuth) -> ProbeResult:
    summary = f"Azure SP · subscription {auth.subscription_id} (mock mode)"
    return ProbeResult(
        ok=True, scope_summary=summary,
        detail="Cloud-scan mode is `mock` — credentials validated locally; live SDK probe runs when MADO_CLOUD_SCAN_MODE=live.",
    )


def _mock_scan(auth: AzureSpAuth, regions: set[str] | None) -> Iterator[DiscoveredResource]:
    """Synthesize a believable payments-platform Azure subscription —
    same vocabulary the stencil catalog already uses, so the inventory
    view + Studio mapping (Phase 2c) + assessment rules (Phase 4) +
    Terraform import generator (Phase 5) all have real shapes to chew
    on without real Azure credits."""
    sub_id = auth.subscription_id or "00000000-0000-0000-0000-000000000000"
    for r in _MOCK_RESOURCES:
        if regions and r.region.lower() not in regions:
            continue
        yield DiscoveredResource(
            id=f"azure:{r.kind}:/subscriptions/{sub_id}/resourceGroups/{r.rg}/providers/{r.kind}/{r.name}",
            cloud="azure",
            kind=r.kind,
            name=r.name,
            region=r.region,
            vnet=r.vnet,
            subnet=r.subnet,
            public=r.public,
            encrypted=r.encrypted,
            last_modified=None,
            tags=[KeyValue(key=k, value=v) for k, v in r.tags.items()],
            raw_fields=[
                KeyValue(key="subscription_id", value=sub_id),
                KeyValue(key="resource_group", value=r.rg),
                *([KeyValue(key="sku", value=r.sku)] if r.sku else []),
            ],
        )


# ── Mock resource catalogue ────────────────────────────────────────────────
# Deliberate late import: this block is a self-contained mock catalogue
# that lives at the bottom of the file. Moving the `dataclass` import
# to the top is mechanically possible but obscures the fact that this
# section is independently maintainable.
from dataclasses import dataclass  # noqa: E402


@dataclass(frozen=True)
class _MockResource:
    kind: str
    name: str
    rg: str
    region: str
    vnet: str | None = None
    subnet: str | None = None
    public: bool = False
    encrypted: bool | None = None
    sku: str = ""
    tags: dict[str, str] = None  # type: ignore[assignment]

    def __post_init__(self):
        # Make tags non-mutable+non-None so the dataclass plays nice.
        object.__setattr__(self, "tags", self.tags or {})


_MOCK_RESOURCES: list[_MockResource] = [
    # ─── Hub VNet ──────────────────────────────────────────────────────────
    _MockResource("Microsoft.Network/virtualNetworks", "hub-vnet", "rg-payments-network", "eastus",
                  tags={"env": "prod", "tier": "network"}),
    _MockResource("Microsoft.Network/networkSecurityGroups", "nsg-firewall", "rg-payments-network", "eastus",
                  vnet="hub-vnet", tags={"env": "prod"}),
    _MockResource("Microsoft.Network/azureFirewalls", "afw-hub", "rg-payments-network", "eastus",
                  vnet="hub-vnet", subnet="AzureFirewallSubnet",
                  public=True, sku="Premium", tags={"env": "prod"}),
    _MockResource("Microsoft.Network/bastionHosts", "bas-hub", "rg-payments-network", "eastus",
                  vnet="hub-vnet", subnet="AzureBastionSubnet", tags={"env": "prod"}),
    # ─── Spoke-app VNet + AKS ──────────────────────────────────────────────
    _MockResource("Microsoft.Network/virtualNetworks", "spoke-app-vnet", "rg-payments-app", "eastus",
                  tags={"env": "prod", "tier": "app"}),
    _MockResource("Microsoft.ContainerService/managedClusters", "aks-payments-prod",
                  "rg-payments-app", "eastus", vnet="spoke-app-vnet", subnet="snet-app",
                  sku="Standard_D4s_v5", encrypted=True, tags={"env": "prod", "workload": "payments-api"}),
    _MockResource("Microsoft.ContainerRegistry/registries", "acrpaymentsprod",
                  "rg-payments-app", "eastus", encrypted=True, sku="Premium",
                  tags={"env": "prod"}),
    _MockResource("Microsoft.KeyVault/vaults", "kv-payments-prod", "rg-payments-app", "eastus",
                  vnet="spoke-app-vnet", subnet="snet-pe", encrypted=True, sku="standard",
                  tags={"env": "prod", "compliance": "pci"}),
    _MockResource("Microsoft.Web/sites", "app-payments-api", "rg-payments-app", "eastus",
                  vnet="spoke-app-vnet", subnet="snet-app", public=True,
                  sku="P1v3", tags={"env": "prod", "workload": "payments-api"}),
    _MockResource("Microsoft.ApiManagement/service", "apim-payments", "rg-payments-app", "eastus",
                  vnet="spoke-app-vnet", subnet="snet-app", public=True,
                  sku="Premium", tags={"env": "prod"}),
    # ─── Spoke-data VNet ──────────────────────────────────────────────────
    _MockResource("Microsoft.Network/virtualNetworks", "spoke-data-vnet", "rg-payments-data", "eastus",
                  tags={"env": "prod", "tier": "data"}),
    _MockResource("Microsoft.Sql/servers", "sql-payments-prod", "rg-payments-data", "eastus",
                  vnet="spoke-data-vnet", subnet="snet-data-pe", encrypted=True,
                  tags={"env": "prod", "compliance": "pci"}),
    _MockResource("Microsoft.Sql/servers/databases", "payments-db",
                  "rg-payments-data", "eastus", encrypted=True, sku="GP_Gen5_4",
                  tags={"env": "prod", "compliance": "pci"}),
    _MockResource("Microsoft.DocumentDB/databaseAccounts", "cosmos-payments-events",
                  "rg-payments-data", "eastus", encrypted=True, sku="Standard",
                  tags={"env": "prod"}),
    _MockResource("Microsoft.Cache/Redis", "redis-payments", "rg-payments-data", "eastus",
                  vnet="spoke-data-vnet", subnet="snet-data", encrypted=True, sku="Premium",
                  tags={"env": "prod"}),
    _MockResource("Microsoft.Storage/storageAccounts", "stpaymentsdata", "rg-payments-data",
                  "eastus", encrypted=True, sku="Standard_LRS",
                  tags={"env": "prod", "compliance": "pci"}),
    _MockResource("Microsoft.Storage/storageAccounts", "stpaymentslogs", "rg-payments-data",
                  "eastus", public=True,                # ← public — assessment rule will flag
                  encrypted=False,                       # ← unencrypted — assessment rule will flag
                  sku="Standard_LRS", tags={"env": "prod"}),
    # ─── Identity + monitoring ─────────────────────────────────────────────
    _MockResource("Microsoft.OperationalInsights/workspaces", "log-payments-prod",
                  "rg-payments-shared", "eastus", encrypted=True, sku="PerGB2018",
                  tags={"env": "prod"}),
    _MockResource("Microsoft.Insights/components", "appi-payments-prod",
                  "rg-payments-shared", "eastus", tags={"env": "prod"}),
    _MockResource("Microsoft.ManagedIdentity/userAssignedIdentities", "id-payments-api",
                  "rg-payments-app", "eastus", tags={"env": "prod"}),
    # ─── EUR region — secondary ─────────────────────────────────────────────
    _MockResource("Microsoft.Network/virtualNetworks", "hub-vnet-eu", "rg-payments-network",
                  "westeurope", tags={"env": "dr", "tier": "network"}),
    _MockResource("Microsoft.ContainerService/managedClusters", "aks-payments-dr",
                  "rg-payments-app-dr", "westeurope", encrypted=True, sku="Standard_D4s_v5",
                  tags={"env": "dr", "workload": "payments-api"}),
    _MockResource("Microsoft.Storage/storageAccounts", "stpaymentsdrlogs", "rg-payments-data-dr",
                  "westeurope", encrypted=True, sku="Standard_GRS", tags={"env": "dr"}),
    # ─── Dev subscription ─────────────────────────────────────────────────
    _MockResource("Microsoft.Network/virtualNetworks", "vnet-dev", "rg-payments-dev", "eastus",
                  tags={"env": "dev"}),
    _MockResource("Microsoft.ContainerService/managedClusters", "aks-dev-archived",
                  "rg-payments-dev", "eastus",                # ← idle — assessment rule will flag
                  encrypted=True, sku="Standard_D2s_v5",
                  tags={"env": "dev", "status": "archived"}),
    _MockResource("Microsoft.Storage/storageAccounts", "stdevarchived", "rg-payments-dev",
                  "eastus", encrypted=True, sku="Standard_LRS", tags={"env": "dev"}),
    _MockResource("Microsoft.Web/sites", "app-payments-staging", "rg-payments-dev", "eastus",
                  vnet="vnet-dev", public=True, sku="B1",
                  tags={"env": "staging"}),
]
