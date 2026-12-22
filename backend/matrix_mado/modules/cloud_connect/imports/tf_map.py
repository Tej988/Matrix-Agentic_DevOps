"""Resource-kind → Terraform resource-type mapping + module-grouping.

Each entry knows:
  • tf_type      — the resource block type ("azurerm_storage_account").
  • module       — one of network / compute / data / security so the
                   generator can group emitted files by module.
  • import_id    — function that derives the `id` field of the
                   `import {}` block from a DiscoveredResource. The
                   id format is provider-specific (ARM resource id
                   for Azure, ARN for AWS, name for S3 buckets, …).
  • render_body  — function that emits the resource-block body.
                   Most types just need name + tags; specialised
                   types (storage, AKS, RDS) get a richer body.

Top-30 per cloud is the v1 scope. Anything not in the table goes
through `default_entry()` which emits a generic stub with a TODO
the user can fill in.
"""
from __future__ import annotations

from collections.abc import Callable
from dataclasses import dataclass

from ..schemas import DiscoveredResource

Module = str  # "network" | "compute" | "data" | "security"


@dataclass(frozen=True)
class TfEntry:
    tf_type: str
    module: Module
    import_id: Callable[[DiscoveredResource], str]
    render_body: Callable[[DiscoveredResource], list[str]]


def _safe_name(s: str) -> str:
    """Terraform resource names must match `[a-zA-Z][a-zA-Z0-9_-]*`.
    We lower-case + replace anything non-conforming with underscores."""
    out = "".join(c if c.isalnum() or c in "-_" else "_" for c in s.lower())
    if not out or not out[0].isalpha():
        out = "r_" + out
    return out


# ── Helpers (rendering) ────────────────────────────────────────────────────
def _arm_id(r: DiscoveredResource) -> str:
    """Azure resources carry their full ARM id in id ('azure:kind:/sub/.../name')."""
    _, _, arm = r.id.split(":", 2)
    return arm


def _arn(r: DiscoveredResource) -> str:
    """AWS resources carry their ARN in id ('aws:kind:arn:aws:...')."""
    _, _, arn = r.id.split(":", 2)
    return arn


def _s3_id(r: DiscoveredResource) -> str:
    """S3 buckets use the bare bucket name (not ARN) in `import {}`."""
    return r.name


def _ec2_instance_id(r: DiscoveredResource) -> str:
    """EC2 instances use the `i-...` id, which is the last ARN segment."""
    arn = _arn(r)
    return arn.rsplit("/", 1)[-1]


def _tag_block(r: DiscoveredResource) -> list[str]:
    if not r.tags:
        return []
    out = ["  tags = {"]
    for kv in r.tags:
        out.append(f'    "{kv.key}" = "{kv.value}"')
    out.append("  }")
    return out


# ── Generic + per-kind body renderers ──────────────────────────────────────
def _generic_body(r: DiscoveredResource, *, comment: str = "") -> list[str]:
    body = []
    if comment:
        body.append(f"  # {comment}")
    body.append(f'  name     = "{r.name}"')
    body.append(f'  location = "{r.region}"')
    body.append('  # TODO: populate the remaining required fields from your existing resource.')
    body.append('  # Run `terraform plan` first — it will tell you exactly what\'s missing.')
    body.extend(_tag_block(r))
    return body


def _azure_storage_body(r: DiscoveredResource) -> list[str]:
    return [
        f'  name                     = "{r.name}"',
        f'  location                 = "{r.region}"',
        '  resource_group_name      = var.resource_group_name',
        '  account_tier             = "Standard"',
        '  account_replication_type = "LRS"',
        f'  public_network_access_enabled = {"true" if r.public else "false"}',
        '  # Run `terraform plan` — it surfaces every attribute that needs',
        '  # to match the existing storage account before the import succeeds.',
        *_tag_block(r),
    ]


def _azure_aks_body(r: DiscoveredResource) -> list[str]:
    return [
        f'  name                = "{r.name}"',
        f'  location            = "{r.region}"',
        '  resource_group_name = var.resource_group_name',
        f'  dns_prefix          = "{r.name[:20]}"',
        '  default_node_pool {',
        '    name       = "system"',
        '    node_count = 3',
        '    vm_size    = "Standard_D4s_v5"',
        '  }',
        '  identity { type = "SystemAssigned" }',
        '  # `terraform plan` will tell you about kubernetes_version, network_profile, etc.',
        *_tag_block(r),
    ]


def _azure_vnet_body(r: DiscoveredResource) -> list[str]:
    return [
        f'  name                = "{r.name}"',
        f'  location            = "{r.region}"',
        '  resource_group_name = var.resource_group_name',
        '  address_space       = ["10.0.0.0/16"]    # TODO: match the existing CIDR',
        *_tag_block(r),
    ]


def _aws_s3_body(r: DiscoveredResource) -> list[str]:
    return [
        f'  bucket = "{r.name}"',
        f'  # region: {r.region}',
        '  # NOTE: AWS S3 imports the bucket attributes; lifecycle, encryption,',
        '  # public access block are separate resources. `terraform plan` will',
        '  # show you which sub-resources still need importing.',
        *_tag_block(r),
    ]


def _aws_eks_body(r: DiscoveredResource) -> list[str]:
    return [
        f'  name     = "{r.name}"',
        '  role_arn = var.cluster_role_arn',
        '  vpc_config {',
        '    subnet_ids = var.cluster_subnet_ids',
        '  }',
        '  # `terraform plan` will surface version, encryption_config, logging.',
        *_tag_block(r),
    ]


def _aws_db_instance_body(r: DiscoveredResource) -> list[str]:
    return [
        f'  identifier = "{r.name}"',
        '  # TODO: engine + engine_version + instance_class must match the live',
        '  # instance. `terraform plan` after import will tell you the exact',
        '  # values to lock in. Read-replicas are imported as separate resources.',
        *_tag_block(r),
    ]


def _aws_lambda_body(r: DiscoveredResource) -> list[str]:
    return [
        f'  function_name = "{r.name}"',
        '  # TODO: runtime, role, handler, filename come from the existing fn.',
        '  # `terraform plan` will surface them.',
        *_tag_block(r),
    ]


def _aws_vpc_body(r: DiscoveredResource) -> list[str]:
    return [
        '  cidr_block = "10.0.0.0/16"    # TODO: match the existing CIDR',
        f'  # region: {r.region}',
        *_tag_block(r),
    ]


# ── Mapping table ──────────────────────────────────────────────────────────
_AZURE: dict[str, TfEntry] = {
    "Microsoft.Network/virtualNetworks": TfEntry(
        tf_type="azurerm_virtual_network", module="network",
        import_id=_arm_id, render_body=_azure_vnet_body),
    "Microsoft.Network/networkSecurityGroups": TfEntry(
        tf_type="azurerm_network_security_group", module="security",
        import_id=_arm_id, render_body=lambda r: _generic_body(r)),
    "Microsoft.Network/azureFirewalls": TfEntry(
        tf_type="azurerm_firewall", module="security",
        import_id=_arm_id, render_body=lambda r: _generic_body(r)),
    "Microsoft.Network/bastionHosts": TfEntry(
        tf_type="azurerm_bastion_host", module="security",
        import_id=_arm_id, render_body=lambda r: _generic_body(r)),
    "Microsoft.ContainerService/managedClusters": TfEntry(
        tf_type="azurerm_kubernetes_cluster", module="compute",
        import_id=_arm_id, render_body=_azure_aks_body),
    "Microsoft.ContainerRegistry/registries": TfEntry(
        tf_type="azurerm_container_registry", module="compute",
        import_id=_arm_id, render_body=lambda r: _generic_body(r)),
    "Microsoft.Web/sites": TfEntry(
        tf_type="azurerm_linux_web_app", module="compute",
        import_id=_arm_id, render_body=lambda r: _generic_body(r)),
    "Microsoft.ApiManagement/service": TfEntry(
        tf_type="azurerm_api_management", module="compute",
        import_id=_arm_id, render_body=lambda r: _generic_body(r)),
    "Microsoft.Sql/servers": TfEntry(
        tf_type="azurerm_mssql_server", module="data",
        import_id=_arm_id, render_body=lambda r: _generic_body(r)),
    "Microsoft.Sql/servers/databases": TfEntry(
        tf_type="azurerm_mssql_database", module="data",
        import_id=_arm_id, render_body=lambda r: _generic_body(r)),
    "Microsoft.DocumentDB/databaseAccounts": TfEntry(
        tf_type="azurerm_cosmosdb_account", module="data",
        import_id=_arm_id, render_body=lambda r: _generic_body(r)),
    "Microsoft.Cache/Redis": TfEntry(
        tf_type="azurerm_redis_cache", module="data",
        import_id=_arm_id, render_body=lambda r: _generic_body(r)),
    "Microsoft.Storage/storageAccounts": TfEntry(
        tf_type="azurerm_storage_account", module="data",
        import_id=_arm_id, render_body=_azure_storage_body),
    "Microsoft.KeyVault/vaults": TfEntry(
        tf_type="azurerm_key_vault", module="security",
        import_id=_arm_id, render_body=lambda r: _generic_body(r)),
    "Microsoft.ManagedIdentity/userAssignedIdentities": TfEntry(
        tf_type="azurerm_user_assigned_identity", module="security",
        import_id=_arm_id, render_body=lambda r: _generic_body(r)),
    "Microsoft.OperationalInsights/workspaces": TfEntry(
        tf_type="azurerm_log_analytics_workspace", module="security",
        import_id=_arm_id, render_body=lambda r: _generic_body(r)),
    "Microsoft.Insights/components": TfEntry(
        tf_type="azurerm_application_insights", module="security",
        import_id=_arm_id, render_body=lambda r: _generic_body(r)),
}


_AWS: dict[str, TfEntry] = {
    "aws_vpc": TfEntry(
        tf_type="aws_vpc", module="network",
        import_id=lambda r: _arn(r).rsplit("/", 1)[-1],   # vpc-xxx
        render_body=_aws_vpc_body),
    "aws_subnet": TfEntry(
        tf_type="aws_subnet", module="network",
        import_id=lambda r: _arn(r).rsplit("/", 1)[-1],
        render_body=lambda r: ["  # TODO: cidr + vpc_id"]),
    "aws_security_group": TfEntry(
        tf_type="aws_security_group", module="security",
        import_id=lambda r: _arn(r).rsplit("/", 1)[-1],
        render_body=lambda r: ["  # TODO: ingress/egress rules"]),
    "aws_lb": TfEntry(
        tf_type="aws_lb", module="network",
        import_id=_arn, render_body=lambda r: ["  # TODO: name, subnets, security_groups"]),
    "aws_instance": TfEntry(
        tf_type="aws_instance", module="compute",
        import_id=_ec2_instance_id, render_body=lambda r: [
            "  # TODO: ami + instance_type from the existing instance.",
            "  # `terraform plan` will surface required attrs.",
            *_tag_block(r),
        ]),
    "aws_eks_cluster": TfEntry(
        tf_type="aws_eks_cluster", module="compute",
        import_id=lambda r: r.name, render_body=_aws_eks_body),
    "aws_lambda_function": TfEntry(
        tf_type="aws_lambda_function", module="compute",
        import_id=lambda r: r.name, render_body=_aws_lambda_body),
    "aws_db_instance": TfEntry(
        tf_type="aws_db_instance", module="data",
        import_id=lambda r: r.name, render_body=_aws_db_instance_body),
    "aws_rds_cluster": TfEntry(
        tf_type="aws_rds_cluster", module="data",
        import_id=lambda r: r.name, render_body=lambda r: _generic_body(r)),
    "aws_dynamodb_table": TfEntry(
        tf_type="aws_dynamodb_table", module="data",
        import_id=lambda r: r.name, render_body=lambda r: ["  # TODO: hash_key + attribute"]),
    "aws_s3_bucket": TfEntry(
        tf_type="aws_s3_bucket", module="data",
        import_id=_s3_id, render_body=_aws_s3_body),
    "aws_kms_key": TfEntry(
        tf_type="aws_kms_key", module="security",
        import_id=lambda r: _arn(r).rsplit("/", 1)[-1],
        render_body=lambda r: ["  # TODO: description + policy"]),
    "aws_iam_role": TfEntry(
        tf_type="aws_iam_role", module="security",
        import_id=lambda r: r.name, render_body=lambda r: ["  # TODO: assume_role_policy"]),
    "aws_cloudwatch_log_group": TfEntry(
        tf_type="aws_cloudwatch_log_group", module="security",
        import_id=lambda r: r.name, render_body=lambda r: ["  # TODO: retention_in_days"]),
}


def lookup(r: DiscoveredResource) -> TfEntry | None:
    """Find the mapping for a resource's kind. None when the kind is
    not in the v1 catalog — the generator falls back to a generic stub
    with a TODO so the user can hand-complete it."""
    if r.cloud == "azure":
        return _AZURE.get(r.kind)
    if r.cloud == "aws":
        return _AWS.get(r.kind)
    return None


def safe_name(s: str) -> str:
    return _safe_name(s)
