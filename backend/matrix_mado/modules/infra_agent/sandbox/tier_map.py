"""Resource → sandbox-tier routing.

`choose_tier(modules)` looks at the resource types an IaC bundle would
create and decides whether the whole job runs locally in Floci (Tier
1) or has to fall back to an ephemeral real-cloud RG (Tier 2).

Routing logic per [ADR-003](../../../../_workspace/adr/003-sandbox-validation-strategy.md)
§"Routing logic": any single Tier-2 resource pushes the whole job to
Tier 2. We never split a job across tiers.

The mapping table starts conservative — anything not explicitly listed
falls through to Tier 2. As we verify Floci coverage empirically we
move resources Tier 2 → Tier 1.

Floci coverage (per floci.io as of 2026-05):
  • AWS — ~59 services. Most common resources covered.
  • Azure — 15 services (Blob, Queue, Table, Functions, App Config,
    Key Vault, Event Hubs, Service Bus, + 8 others).

Big Azure gaps: AKS, App Service, Cognitive Services, VNet/Compute.
"""
from __future__ import annotations

from collections.abc import Iterable
from typing import Literal

from ...agents.schemas import TerraformModule

SandboxTier = Literal[1, 2]

# Floci-covered resources by Terraform provider type.
# Conservative — only include resources we've verified or that map
# clearly to a Floci-supported API.
_TIER1_AWS: set[str] = {
    "aws_s3_bucket", "aws_s3_object",
    "aws_iam_role", "aws_iam_policy", "aws_iam_user", "aws_iam_role_policy_attachment",
    "aws_lambda_function", "aws_lambda_alias", "aws_lambda_permission",
    "aws_sqs_queue", "aws_sns_topic", "aws_sns_topic_subscription",
    "aws_dynamodb_table",
    "aws_rds_cluster", "aws_db_instance",
    "aws_cloudwatch_log_group", "aws_cloudwatch_metric_alarm",
    "aws_route53_zone", "aws_route53_record",
    "aws_vpc", "aws_subnet", "aws_security_group",
    "aws_ecs_cluster", "aws_ecs_task_definition", "aws_ecs_service",
}

_TIER1_AZURE: set[str] = {
    "azurerm_storage_account", "azurerm_storage_blob", "azurerm_storage_container",
    "azurerm_storage_queue", "azurerm_storage_table",
    "azurerm_key_vault", "azurerm_key_vault_secret", "azurerm_key_vault_key",
    "azurerm_function_app", "azurerm_linux_function_app", "azurerm_windows_function_app",
    "azurerm_app_configuration",
    "azurerm_eventhub_namespace", "azurerm_eventhub",
    "azurerm_servicebus_namespace", "azurerm_servicebus_queue", "azurerm_servicebus_topic",
}

TIER1_RESOURCES: set[str] = _TIER1_AWS | _TIER1_AZURE


def choose_tier(modules: Iterable[TerraformModule]) -> SandboxTier:
    """Return the sandbox tier for an IaC bundle.

    Tier 1 only if *every* resource the bundle creates is in
    `TIER1_RESOURCES`. One Tier-2 resource → Tier 2 for the whole job
    (we don't split jobs across tiers).
    """
    for module in modules:
        for resource in _resources_for(module):
            if resource not in TIER1_RESOURCES:
                return 2
    return 1


def _resources_for(module: TerraformModule) -> Iterable[str]:
    """Extract TF resource types from a TerraformModule's `resource_kinds`.

    The schema uses the bare TF type per entry (e.g. `azurerm_virtual_network`).
    We also tolerate `aws_s3_bucket.payments` (resource-name suffix) in
    case the agent ever emits that shape.
    """
    for entry in module.resource_kinds or []:
        head = entry.split(".", 1)[0].strip()
        if head:
            yield head
