"""Azure operations registry + dispatcher — STUB for BE C2.

Mirror of ``aws_ops.py`` for the Azure Resource Manager surface. Same
shape: registered operations carry ``is_write``/``risk`` metadata, the
dispatcher returns deterministic canned responses in C2, BE C4 swaps
the bodies for real ``azure-mgmt-*`` SDK calls behind the same public
API.

Operations covered: the Azure operations the 12 seeded runbooks
reference (AKS, VM, Storage, SQL DB, Key Vault) plus a couple of
read-only describes for free.
"""
from __future__ import annotations

from dataclasses import dataclass
from typing import Any, Literal

Risk = Literal["low", "medium", "high"]


@dataclass(frozen=True)
class OperationSpec:
    """Metadata for one Azure operation the runbook executor can request."""

    action: str
    is_write: bool
    risk: Risk
    description: str


@dataclass(frozen=True)
class OperationResult:
    """The wire format every executed operation returns. Identical to
    ``aws_ops.OperationResult`` — kept duplicated so the two stubs
    don't share an import path that's still in motion."""

    status: Literal["success", "failure"]
    output_summary: str
    raw_response: dict[str, Any]
    risk: Risk


OPERATIONS: dict[str, OperationSpec] = {
    # ── Read-only (auto_run eligible) ────────────────────────────
    "azure.aks.get_managed_cluster": OperationSpec(
        "azure.aks.get_managed_cluster", is_write=False, risk="low",
        description="Get an AKS cluster's power state, version, and node pools.",
    ),
    "azure.compute.get_virtual_machine": OperationSpec(
        "azure.compute.get_virtual_machine", is_write=False, risk="low",
        description="Get a VM's power state + provisioning status.",
    ),
    "azure.keyvault.list_secrets": OperationSpec(
        "azure.keyvault.list_secrets", is_write=False, risk="low",
        description="List secret names in a Key Vault (no values).",
    ),
    "azure.monitor.query_logs": OperationSpec(
        "azure.monitor.query_logs", is_write=False, risk="low",
        description="Run a KQL query against Azure Monitor logs.",
    ),
    "azure.sql.get_database": OperationSpec(
        "azure.sql.get_database", is_write=False, risk="low",
        description="Get a SQL DB's tier, DTU usage, and connection state.",
    ),
    "azure.storage.get_storage_account": OperationSpec(
        "azure.storage.get_storage_account", is_write=False, risk="low",
        description="Get a storage account's status + network rules.",
    ),
    # ── Writes (gated) ───────────────────────────────────────────
    "azure.aks.scale_agent_pool": OperationSpec(
        "azure.aks.scale_agent_pool", is_write=True, risk="medium",
        description="Set the node count on an AKS agent pool.",
    ),
    "azure.compute.restart_virtual_machine": OperationSpec(
        "azure.compute.restart_virtual_machine", is_write=True, risk="medium",
        description="Restart a VM. Reversible — interrupts running workloads.",
    ),
    "azure.network.update_nsg_rule": OperationSpec(
        "azure.network.update_nsg_rule", is_write=True, risk="high",
        description="Modify an NSG rule. High blast-radius — gate carefully.",
    ),
    "azure.sql.failover_database": OperationSpec(
        "azure.sql.failover_database", is_write=True, risk="high",
        description="Force a failover on an Azure SQL DB. Cross-region.",
    ),
    "azure.keyvault.set_secret_policy": OperationSpec(
        "azure.keyvault.set_secret_policy", is_write=True, risk="medium",
        description="Update access policy for a Key Vault secret.",
    ),
}


def lookup(action: str) -> OperationSpec | None:
    return OPERATIONS.get(action)


def execute(action: str, args: dict[str, Any]) -> OperationResult:
    """Dispatch + run an operation.

    **STUB body** (BE C2): deterministic canned responses. **BE C4**
    replaces each body with the real ``azure-mgmt-*`` SDK call; public
    API is stable.
    """
    spec = OPERATIONS.get(action)
    if spec is None:
        return OperationResult(
            status="failure",
            output_summary=f"Unknown Azure operation: {action}",
            raw_response={"error": "operation_not_registered", "action": action},
            risk="low",
        )
    return _canned(spec, args)


def _canned(spec: OperationSpec, args: dict[str, Any]) -> OperationResult:
    action = spec.action

    if action == "azure.aks.get_managed_cluster":
        name = args.get("resource_name") or "prod-aks"
        return _ok(spec, f"AKS {name} provisioningState=Succeeded, powerState=Running, 2 node pools.", {
            "name": name, "provisioningState": "Succeeded", "powerState": "Running",
            "agentPoolProfiles": [{"name": "system", "count": 3}, {"name": "user", "count": 5}],
        })

    if action == "azure.compute.get_virtual_machine":
        name = args.get("vm_name") or "vm-app-1"
        return _ok(spec, f"VM {name} provisioningState=Succeeded, powerState=running.", {
            "name": name, "provisioningState": "Succeeded", "powerState": "running",
        })

    if action == "azure.keyvault.list_secrets":
        vault = args.get("vault_name") or "kv-prod"
        return _ok(spec, f"Listed 4 secrets in vault {vault}.", {
            "vault": vault, "secrets": [{"name": s, "enabled": True} for s in ["db-conn", "api-key", "cert-pwd", "smtp"]],
        })

    if action == "azure.monitor.query_logs":
        kql = args.get("query") or "AzureDiagnostics | take 10"
        return _ok(spec, "Query returned 5 rows.", {
            "query": kql, "rows": [{"TimeGenerated": "2026-05-30T09:00:00Z", "Message": "sample row"} for _ in range(5)],
        })

    if action == "azure.sql.get_database":
        db = args.get("database_name") or "sqldb-payments"
        return _ok(spec, f"SQL DB {db} status=Online, dtu=45/100.", {
            "name": db, "status": "Online", "currentServiceObjectiveName": "S2", "dtu_usage_percent": 45,
        })

    if action == "azure.storage.get_storage_account":
        sa = args.get("account_name") or "stprodapp"
        return _ok(spec, f"Storage {sa} status=Available, throttled=false.", {
            "name": sa, "status": "Available", "throttled": False,
        })

    if action == "azure.aks.scale_agent_pool":
        pool = args.get("agent_pool_name") or "user"
        count = args.get("count") or 5
        return _ok(spec, f"Agent pool {pool} scaled to count={count}.", {
            "agentPoolName": pool, "newCount": count, "provisioningState": "Updating",
        })

    if action == "azure.compute.restart_virtual_machine":
        name = args.get("vm_name") or "vm-app-1"
        return _ok(spec, f"Restart requested for VM {name}.", {"name": name, "status": "Restarting"})

    if action == "azure.network.update_nsg_rule":
        rule = args.get("rule_name") or "AllowHttpsInbound"
        return _ok(spec, f"NSG rule {rule} updated.", {"rule": rule, "status": "Updated"})

    if action == "azure.sql.failover_database":
        db = args.get("database_name") or "sqldb-payments"
        return _ok(spec, f"Failover initiated on {db}.", {"name": db, "status": "FailingOver"})

    if action == "azure.keyvault.set_secret_policy":
        vault = args.get("vault_name") or "kv-prod"
        return _ok(spec, f"Access policy updated on {vault}.", {"vault": vault, "status": "Updated"})

    return OperationResult(
        status="failure",
        output_summary=f"Stub body missing for {action}",
        raw_response={"error": "stub_unhandled", "action": action},
        risk=spec.risk,
    )


def _ok(spec: OperationSpec, summary: str, raw: dict[str, Any]) -> OperationResult:
    return OperationResult(status="success", output_summary=summary, raw_response=raw, risk=spec.risk)
