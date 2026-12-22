"""Azure CAF naming convention — resource names should follow the
Cloud Adoption Framework prefix conventions (rg-, vnet-, snet-, st,
kv-, aks-, sql-, etc.). Helps with audit trails + Terraform module
predictability."""
from __future__ import annotations

from ...schemas import DiscoveredResource
from ..engine import Rule, make_finding

# A minimal subset — enough to catch the most-common drift. The full
# CAF abbreviation list is at https://learn.microsoft.com/azure/cloud-
# adoption-framework/ready/azure-best-practices/resource-abbreviations
_CAF_PREFIXES: dict[str, tuple[str, ...]] = {
    "Microsoft.Network/virtualNetworks":       ("vnet-",),
    "Microsoft.ContainerService/managedClusters": ("aks-",),
    "Microsoft.Sql/servers":                   ("sql-",),
    "Microsoft.KeyVault/vaults":               ("kv-",),
    "Microsoft.Web/sites":                     ("app-", "func-"),
    "Microsoft.Cache/Redis":                   ("redis-", "cache-"),
    "Microsoft.OperationalInsights/workspaces":("log-",),
    "Microsoft.Insights/components":           ("appi-",),
}


def _check(r: DiscoveredResource, _all: list[DiscoveredResource]):
    expected = _CAF_PREFIXES.get(r.kind)
    if not expected:
        return None
    if any(r.name.startswith(p) for p in expected):
        return None
    return make_finding(
        rule=RULE, resource=r,
        detail=f"'{r.name}' doesn't follow Azure CAF naming for {r.kind}. Expected one of: {', '.join(expected)}…",
        remediation="Rename to follow CAF conventions or document the exception. CAF prefixes drive consistent IaC modules, billing tags, and audit reports.",
    )


RULE = Rule(
    id="compliance.azure-caf-naming",
    domain="compliance",
    severity="info",
    title="Azure CAF naming convention",
    check=_check,
)
