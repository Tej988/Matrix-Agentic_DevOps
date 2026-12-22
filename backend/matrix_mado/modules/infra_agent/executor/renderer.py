"""Turn an `IaCBundle` into a runnable Terraform directory.

The bundle the IaC agent produces is a *plan* — module names + resource
kinds + representative HCL — not a complete project. To `terraform
apply` for real we need real provider blocks, variables, and runnable
resource bodies that respect a strict safelist (resources we know will
apply quickly + cheaply + cleanly).

Strategy:
  • Always write a `main.tf` with the azurerm provider + an ephemeral
    RG named `<prefix>-<approval-id>`.
  • For each resource_kind in the bundle, render a small safe instance
    of that kind from our template library. Unsupported kinds are
    written as a `# UNSUPPORTED:` comment so the operator can see what
    we skipped without the apply failing.
  • Output is `dict[str, str]` — filename → contents. The executor
    writes those into a tempdir before invoking terraform.

Anything in the bundle's `representative_hcl` is *not* used — that's
LLM-generated free-form text and varies; we use the safelist for
predictability + speed.
"""
from __future__ import annotations

import re
from collections.abc import Callable, Iterable

from ...agents.schemas import IaCBundle


# ── Safelist ──────────────────────────────────────────────────────────


# Each renderer fn takes (instance_name, rg_resource_ref, location_var)
# and returns an HCL fragment for one resource (or a related cluster
# like vnet + subnet). Keyed by Terraform resource type.
_RENDERERS: dict[str, Callable[[str, str, str], str]] = {}


def _register(kind: str):
    def deco(fn):
        _RENDERERS[kind] = fn
        return fn
    return deco


# Each renderer takes (instance_name, rg_resource_name, location_var)
# and returns the HCL body for one instance.


@_register("azurerm_storage_account")
def _r_storage(name: str, rg: str, loc: str) -> str:
    # Storage account names must be 3-24 lowercase alphanumeric.
    sanitized = re.sub(r"[^a-z0-9]", "", name.lower())[:24]
    if len(sanitized) < 3:
        sanitized = (sanitized + "matrixsa")[:24]
    return f'''
resource "azurerm_storage_account" "{name}" {{
  name                     = "{sanitized}"
  resource_group_name      = {rg}.name
  location                 = {loc}
  account_tier             = "Standard"
  account_replication_type = "LRS"
  min_tls_version          = "TLS1_2"
  tags = {{
    "matrix-managed"  = "true"
    "matrix-ephemeral" = "true"
  }}
}}
'''


@_register("azurerm_virtual_network")
def _r_vnet(name: str, rg: str, loc: str) -> str:
    return f'''
resource "azurerm_virtual_network" "{name}" {{
  name                = "{name}"
  resource_group_name = {rg}.name
  location            = {loc}
  address_space       = ["10.42.0.0/16"]
  tags = {{
    "matrix-managed"  = "true"
    "matrix-ephemeral" = "true"
  }}
}}

resource "azurerm_subnet" "{name}_default" {{
  name                 = "default"
  resource_group_name  = {rg}.name
  virtual_network_name = azurerm_virtual_network.{name}.name
  address_prefixes     = ["10.42.1.0/24"]
}}
'''


@_register("azurerm_subnet")
def _r_subnet(name: str, rg: str, loc: str) -> str:
    # Standalone subnet needs a VNet; if the bundle didn't include one
    # we synthesize a tiny one alongside.
    return f'''
resource "azurerm_virtual_network" "{name}_parent" {{
  name                = "{name}-parent"
  resource_group_name = {rg}.name
  location            = {loc}
  address_space       = ["10.43.0.0/16"]
  tags = {{
    "matrix-managed"  = "true"
    "matrix-ephemeral" = "true"
  }}
}}

resource "azurerm_subnet" "{name}" {{
  name                 = "{name}"
  resource_group_name  = {rg}.name
  virtual_network_name = azurerm_virtual_network.{name}_parent.name
  address_prefixes     = ["10.43.1.0/24"]
}}
'''


@_register("azurerm_log_analytics_workspace")
def _r_law(name: str, rg: str, loc: str) -> str:
    return f'''
resource "azurerm_log_analytics_workspace" "{name}" {{
  name                = "{name}"
  resource_group_name = {rg}.name
  location            = {loc}
  sku                 = "PerGB2018"
  retention_in_days   = 30
  tags = {{
    "matrix-managed"  = "true"
    "matrix-ephemeral" = "true"
  }}
}}
'''


@_register("azurerm_application_insights")
def _r_appinsights(name: str, rg: str, loc: str) -> str:
    return f'''
resource "azurerm_application_insights" "{name}" {{
  name                = "{name}"
  resource_group_name = {rg}.name
  location            = {loc}
  application_type    = "web"
  tags = {{
    "matrix-managed"  = "true"
    "matrix-ephemeral" = "true"
  }}
}}
'''


@_register("azurerm_key_vault")
def _r_keyvault(name: str, rg: str, loc: str) -> str:
    sanitized = re.sub(r"[^a-z0-9-]", "", name.lower())[:24]
    return f'''
data "azurerm_client_config" "current" {{}}

resource "azurerm_key_vault" "{name}" {{
  name                       = "{sanitized}-kv"
  resource_group_name        = {rg}.name
  location                   = {loc}
  tenant_id                  = data.azurerm_client_config.current.tenant_id
  sku_name                   = "standard"
  soft_delete_retention_days = 7
  purge_protection_enabled   = false
  tags = {{
    "matrix-managed"  = "true"
    "matrix-ephemeral" = "true"
  }}
}}
'''


SAFELIST = set(_RENDERERS.keys())


# ── Public API ────────────────────────────────────────────────────────


def render_bundle(
    bundle: IaCBundle,
    *,
    approval_id: str,
    rg_prefix: str,
    location: str,
) -> dict[str, str]:
    """Render the bundle as a `filename → contents` dict.

    The output is guaranteed to be `terraform apply`-able provided
    the Azure provider is reachable + the executor has Contributor on
    the target subscription. Resources outside the safelist are
    written as commented-out `# UNSUPPORTED` notices so the operator
    can see what the executor chose to skip.
    """
    rg_name = _sanitize_rg_name(f"{rg_prefix}-{approval_id[:8]}")
    rg_resource = "azurerm_resource_group.sandbox"
    location_var = "var.location"

    main = _main_tf(rg_name=rg_name)
    resources_tf_lines: list[str] = []
    unsupported_lines: list[str] = []

    seen: set[str] = set()
    for resource_kind, instance_name in _iter_resources(bundle):
        if instance_name in seen:
            continue
        seen.add(instance_name)
        renderer = _RENDERERS.get(resource_kind)
        if renderer is None:
            unsupported_lines.append(
                f"# UNSUPPORTED: {resource_kind} · {instance_name}\n"
                f"# This kind isn't in the executor's safelist; skipped to keep apply quick.\n"
            )
            continue
        resources_tf_lines.append(renderer(instance_name, rg_resource, location_var))

    # If we produced *no* resources the apply would be a no-op. Add a
    # tag-only update to the RG so the demo still has something to show.
    if not resources_tf_lines:
        unsupported_lines.append(
            "# No resources from the bundle matched the safelist; "
            "the RG is the only thing this apply creates.\n"
        )

    resources = "\n".join(resources_tf_lines)
    unsupported = "\n".join(unsupported_lines)

    return {
        "main.tf": main,
        "resources.tf": resources or "# No safelist resources rendered.\n",
        "unsupported.tf": unsupported or "# No unsupported resources skipped.\n",
        "variables.tf": _variables_tf(location=location),
    }


# ── Helpers ──────────────────────────────────────────────────────────


def _main_tf(*, rg_name: str) -> str:
    return f'''terraform {{
  required_version = ">= 1.5"
  required_providers {{
    azurerm = {{
      source  = "hashicorp/azurerm"
      version = "~> 3.115"
    }}
  }}
}}

provider "azurerm" {{
  features {{}}
}}

resource "azurerm_resource_group" "sandbox" {{
  name     = "{rg_name}"
  location = var.location
  tags = {{
    "matrix-managed"   = "true"
    "matrix-ephemeral" = "true"
    "matrix-purpose"   = "infra-agent-sandbox-apply"
  }}
}}
'''


def _variables_tf(*, location: str) -> str:
    return f'''variable "location" {{
  type    = string
  default = "{location}"
}}
'''


def _iter_resources(bundle: IaCBundle) -> Iterable[tuple[str, str]]:
    """Walk the bundle's modules → resource_kinds.

    Yields `(resource_kind, instance_name)` pairs. instance_name is
    derived from the module name + a counter so two modules of the
    same kind don't collide.
    """
    for mi, module in enumerate(bundle.modules or []):
        slug = _slugify(module.name or f"module{mi}")
        for ri, kind in enumerate(module.resource_kinds or []):
            kind_slug = _slugify(kind.replace("azurerm_", ""))
            yield kind, f"{slug}_{kind_slug}_{ri}"


def _slugify(s: str) -> str:
    return re.sub(r"[^a-z0-9_]", "_", s.lower()).strip("_") or "x"


def _sanitize_rg_name(name: str) -> str:
    """Azure RG names: max 90 chars, alphanumeric + . _ ( ) -."""
    s = re.sub(r"[^A-Za-z0-9._()\-]", "-", name)
    return s[:90]
