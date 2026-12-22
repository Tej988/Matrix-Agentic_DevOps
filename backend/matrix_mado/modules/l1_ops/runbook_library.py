"""Seeded runbook library — 12 starter runbooks.

The L1 team starts with twelve realistic runbooks loaded so the
console + Runbook Library tab aren't empty on day one. ``boot_seed_runbooks``
is called from the FastAPI lifespan startup (see ``api.py``) and is
idempotent — re-running it bumps any drifted seed runbook back to the
shipped definition. Operator-authored runbooks (anything whose id
isn't in ``SEEDED_RUNBOOK_IDS``) are untouched.

Conventions:
  • ``id`` is kebab-case + cloud-prefix: ``aws-eks-nodegroup-capacity``.
  • ``expected_outcome`` opens with a one-sentence problem statement
    ending in a period; the rest of the field is the success criterion.
    The catalog helper derives ``one_liner`` from the leading sentence.
  • Each step's ``tool_hint`` is the exact ``OPERATIONS`` key in
    ``aws_ops`` / ``azure_ops``. The Runbook Executor agent uses
    ``tool_hint`` as its first guess at ``tool_call_action``.
  • Writes set ``is_write=true``; the orchestrator opens an approval
    gate before firing them.
"""
from __future__ import annotations

from typing import Any

from sqlalchemy.orm import Session as OrmSession

from .schemas import RunbookCatalogEntry
from .storage import upsert_runbook

# ── Step builders ──────────────────────────────────────────────────


def _step(
    order: int,
    action: str,
    why: str,
    expected: str,
    *,
    is_write: bool = False,
    tool_hint: str | None = None,
) -> dict[str, Any]:
    """Compact step constructor. Matches the dict shape ``Runbook.steps_json`` stores."""
    return {
        "order": order,
        "action": action,
        "why": why,
        "expected_result": expected,
        "is_write": is_write,
        "tool_hint": tool_hint,
    }


# ── Seeded runbook definitions ────────────────────────────────────


SEEDED_RUNBOOKS: list[dict[str, Any]] = [
    # 1. AWS · EKS nodegroup at capacity
    dict(
        id="aws-eks-nodegroup-capacity",
        title="EKS nodegroup at capacity — pods Pending",
        category="kubernetes",
        cloud="aws",
        severity_hint="SEV2",
        prerequisites=["AWS console read access", "kubectl context for the cluster"],
        expected_outcome=(
            "Restores EKS nodegroup capacity after pods are stuck Pending due to insufficient nodes. "
            "Success: pending pods reach Running within 5 minutes of the scale-up."
        ),
        steps=[
            _step(1, "Describe the affected EKS cluster",
                  "Confirms cluster is healthy + reads the nodegroup list.",
                  "cluster.status == 'ACTIVE'",
                  tool_hint="aws.eks.describe_cluster"),
            _step(2, "Describe the suspected nodegroup",
                  "Reads current min/desired/max + scaling activity.",
                  "nodegroup.status == 'ACTIVE' AND scalingConfig.desiredSize observed",
                  tool_hint="aws.eks.describe_nodegroup"),
            _step(3, "Increase nodegroup desired size by 2",
                  "Adds capacity to drain Pending pods. Reversible.",
                  "update.status == 'InProgress' AND newDesired == previous+2",
                  is_write=True, tool_hint="aws.eks.update_nodegroup_config"),
            _step(4, "Filter CloudWatch logs for pod scheduling events",
                  "Verifies pods are scheduling onto the new node.",
                  "Recent 'Successfully assigned' events in cluster-autoscaler log",
                  tool_hint="aws.logs.filter_log_events"),
        ],
    ),
    # 2. AWS · EC2 instance unresponsive
    dict(
        id="aws-ec2-unresponsive",
        title="EC2 instance unresponsive — health check failing",
        category="compute",
        cloud="aws",
        severity_hint="SEV3",
        prerequisites=["AWS console read access"],
        expected_outcome=(
            "Recovers an EC2 instance that's failing health checks via a controlled reboot. "
            "Success: instance state returns to running and health checks pass within 3 minutes."
        ),
        steps=[
            _step(1, "Describe the affected instance",
                  "Reads current state, health, and AMI.",
                  "instance.State.Name in ('running', 'stopping')",
                  tool_hint="aws.ec2.describe_instances"),
            _step(2, "Pull recent system log lines",
                  "Looks for kernel panics or OOM signals before rebooting.",
                  "Log query returns ≤10 ERROR lines",
                  tool_hint="aws.logs.filter_log_events"),
            _step(3, "Reboot the instance",
                  "Cheapest reversible action for a hung VM. Stateful workloads should be drained first.",
                  "InstanceIds reflects the requested reboot",
                  is_write=True, tool_hint="aws.ec2.reboot_instances"),
            _step(4, "Re-describe the instance after 60 seconds",
                  "Confirms recovery; if still failing, escalate to L2.",
                  "instance.State.Name == 'running'",
                  tool_hint="aws.ec2.describe_instances"),
        ],
    ),
    # 3. AWS · S3 bucket public-access misconfiguration
    dict(
        id="aws-s3-public-access",
        title="S3 bucket exposes public access — close the gap",
        category="storage",
        cloud="aws",
        severity_hint="SEV1",
        prerequisites=["AWS console read access", "Security team notified"],
        expected_outcome=(
            "Closes a publicly readable S3 bucket flagged by AWS Config / scan findings. "
            "Success: BlockPublicAcls + IgnorePublicAcls + BlockPublicPolicy + RestrictPublicBuckets all true."
        ),
        steps=[
            _step(1, "Read the bucket's current policy + public-access block",
                  "Confirms scope of exposure before changing config.",
                  "Bucket Policy + BlockPublic state read successfully",
                  tool_hint="aws.s3.get_bucket_policy"),
            _step(2, "Apply public-access block on the bucket",
                  "Single API call closes the four public-access vectors. Reversible.",
                  "BlockPublicAcls + IgnorePublicAcls + BlockPublicPolicy + RestrictPublicBuckets all true",
                  is_write=True, tool_hint="aws.s3.put_public_access_block"),
            _step(3, "Re-read the bucket policy + block state",
                  "Verifies the change applied.",
                  "All four BlockPublic flags == true",
                  tool_hint="aws.s3.get_bucket_policy"),
        ],
    ),
    # 4. AWS · RDS connection pool exhausted
    dict(
        id="aws-rds-pool-exhausted",
        title="RDS connection pool exhausted — payments-api 5xx burst",
        category="database",
        cloud="aws",
        severity_hint="SEV2",
        prerequisites=["AWS console read access", "App-tier metrics dashboard open"],
        expected_outcome=(
            "Restores RDS availability when application connections saturate max_connections. "
            "Success: connection-count drops below 80% of limit; 5xx rate returns to baseline."
        ),
        steps=[
            _step(1, "Describe the affected RDS instance",
                  "Reads current connection count + instance class.",
                  "DBInstanceStatus == 'available'",
                  tool_hint="aws.rds.describe_db_instances"),
            _step(2, "Filter app-tier logs for connection-related errors",
                  "Confirms pool exhaustion is the actual symptom.",
                  "Recent log lines mention 'too many connections' or pool timeouts",
                  tool_hint="aws.logs.filter_log_events"),
            _step(3, "Reboot a single replica to flush stuck sessions",
                  "Last resort before parameter group changes. Replica only — primary stays up.",
                  "InstanceIds reflects the requested reboot on the replica",
                  is_write=True, tool_hint="aws.ec2.reboot_instances"),
            _step(4, "Re-read connection count after 90 seconds",
                  "Confirms the burst has drained.",
                  "Active connections < 80% of max_connections",
                  tool_hint="aws.rds.describe_db_instances"),
        ],
    ),
    # 5. AWS · CloudFront origin failover
    dict(
        id="aws-cloudfront-origin-failover",
        title="CloudFront serving stale content — invalidate + verify",
        category="network",
        cloud="aws",
        severity_hint="SEV3",
        prerequisites=["AWS console read access"],
        expected_outcome=(
            "Invalidates a CloudFront cache path serving stale content after an origin update. "
            "Success: invalidation reaches Completed and origin reads pass at the edge."
        ),
        steps=[
            _step(1, "Create an invalidation for the affected paths",
                  "Forces CloudFront to fetch fresh content from the origin.",
                  "InvalidationId returned, Status == 'InProgress'",
                  is_write=True, tool_hint="aws.cloudfront.create_invalidation"),
            _step(2, "Wait ~3 minutes, then read the same paths from a test client",
                  "Confirms edge caches have refreshed.",
                  "Response body matches the new origin content",
                  tool_hint=None),
        ],
    ),
    # 6. Azure · AKS pod stuck Terminating
    dict(
        id="azure-aks-pod-stuck-terminating",
        title="AKS pods stuck Terminating after deploy",
        category="kubernetes",
        cloud="azure",
        severity_hint="SEV3",
        prerequisites=["Azure portal read access", "kubectl context for the cluster"],
        expected_outcome=(
            "Recovers AKS pods stuck in Terminating state by scaling the agent pool. "
            "Success: stuck pods clear and new pods reach Ready within 4 minutes."
        ),
        steps=[
            _step(1, "Get the managed AKS cluster",
                  "Confirms cluster health + reads agent pool layout.",
                  "provisioningState == 'Succeeded' AND powerState == 'Running'",
                  tool_hint="azure.aks.get_managed_cluster"),
            _step(2, "Increase agent pool count by 1 to provide headroom",
                  "Allows new pods to schedule while old pods finish terminating.",
                  "agent pool count increased, provisioningState == 'Updating'",
                  is_write=True, tool_hint="azure.aks.scale_agent_pool"),
            _step(3, "Query Azure Monitor for pod-state transitions",
                  "Verifies Terminating pods reach final state.",
                  "Recent rows show pods transitioning Terminating → (removed)",
                  tool_hint="azure.monitor.query_logs"),
        ],
    ),
    # 7. Azure · VM CPU saturation
    dict(
        id="azure-vm-cpu-saturation",
        title="Azure VM CPU saturation — process hung",
        category="compute",
        cloud="azure",
        severity_hint="SEV3",
        prerequisites=["Azure portal read access"],
        expected_outcome=(
            "Recovers a VM whose CPU has been pinned at 100% for >5 minutes. "
            "Success: power state returns to running and CPU returns below 80% within 3 minutes."
        ),
        steps=[
            _step(1, "Get the VM's current state",
                  "Reads power state + provisioning status.",
                  "powerState == 'running'",
                  tool_hint="azure.compute.get_virtual_machine"),
            _step(2, "Query metrics for CPU history",
                  "Confirms saturation vs a transient spike.",
                  "CPU >90% for >5 minutes",
                  tool_hint="azure.monitor.query_logs"),
            _step(3, "Restart the VM",
                  "Reversible action; clears a hung process tree.",
                  "VM status == 'Restarting'",
                  is_write=True, tool_hint="azure.compute.restart_virtual_machine"),
            _step(4, "Re-read VM state after 60 seconds",
                  "Confirms recovery.",
                  "powerState == 'running' AND provisioningState == 'Succeeded'",
                  tool_hint="azure.compute.get_virtual_machine"),
        ],
    ),
    # 8. Azure · Storage account throttling
    dict(
        id="azure-storage-throttling",
        title="Storage account throttling — request rate exceeded",
        category="storage",
        cloud="azure",
        severity_hint="SEV2",
        prerequisites=["Azure portal read access"],
        expected_outcome=(
            "Diagnoses storage-account throttling and routes traffic to an alternate account. "
            "Success: throttled response rate drops below 1% and consuming apps recover."
        ),
        steps=[
            _step(1, "Get the storage account",
                  "Reads current status, throttle indicators, and network rules.",
                  "status == 'Available'",
                  tool_hint="azure.storage.get_storage_account"),
            _step(2, "Query Azure Monitor for throttled-request count",
                  "Quantifies the throttling rate to size the response.",
                  "ThrottledRequests rate trend visible in last 15 minutes",
                  tool_hint="azure.monitor.query_logs"),
            _step(3, "(Escalate)",
                  "No safe L1-level mitigation for storage throttling; route to L2 with the throttle metrics.",
                  "Escalation drafted with metric snapshot",
                  tool_hint=None),
        ],
    ),
    # 9. Azure · SQL DB DTU saturation
    dict(
        id="azure-sql-dtu-saturation",
        title="Azure SQL DB DTU saturation — query queue building",
        category="database",
        cloud="azure",
        severity_hint="SEV2",
        prerequisites=["Azure portal read access"],
        expected_outcome=(
            "Recovers from sustained DTU saturation on an Azure SQL DB. "
            "Success: DTU drops below 70% and the query queue drains within 5 minutes."
        ),
        steps=[
            _step(1, "Get the SQL DB",
                  "Reads DTU usage + service objective.",
                  "currentServiceObjectiveName known, dtu_usage_percent observed",
                  tool_hint="azure.sql.get_database"),
            _step(2, "Query Azure Monitor for top wait stats",
                  "Identifies which query types are dominating.",
                  "Top 5 wait types listed in the last 10 minutes",
                  tool_hint="azure.monitor.query_logs"),
            _step(3, "Failover to the secondary",
                  "High-risk last resort; clears the primary's wait queue. Approval required.",
                  "Failover status == 'FailingOver' → 'Online'",
                  is_write=True, tool_hint="azure.sql.failover_database"),
        ],
    ),
    # 10. Azure · Key Vault access denied
    dict(
        id="azure-keyvault-access-denied",
        title="Key Vault access denied — app can't read its secret",
        category="identity",
        cloud="azure",
        severity_hint="SEV2",
        prerequisites=["Azure portal read access", "App identity / managed identity name known"],
        expected_outcome=(
            "Restores app access to a Key Vault secret after a 403 from the vault. "
            "Success: app reads the secret on next retry; no rotation needed."
        ),
        steps=[
            _step(1, "List secret names in the vault",
                  "Confirms the secret exists and is enabled.",
                  "Target secret name present, enabled == true",
                  tool_hint="azure.keyvault.list_secrets"),
            _step(2, "Query Azure Monitor for vault audit logs",
                  "Reads the actual identity that was denied + the operation.",
                  "Recent 'Forbidden' entry with the app's principal id",
                  tool_hint="azure.monitor.query_logs"),
            _step(3, "Update access policy to include the app identity",
                  "Grants the minimum scope the app needs.",
                  "Policy contains the principal id with get + list permissions",
                  is_write=True, tool_hint="azure.keyvault.set_secret_policy"),
        ],
    ),
    # 11. Cross · DNS resolution failure
    dict(
        id="cross-dns-resolution-failure",
        title="DNS resolution failing for a public service",
        category="network",
        cloud="cross",
        severity_hint="SEV2",
        prerequisites=["DNS provider console read access"],
        expected_outcome=(
            "Recovers from a DNS resolution failure on a public-facing service. "
            "Success: A / AAAA records resolve from multiple resolvers; HTTP probes reach 200."
        ),
        steps=[
            _step(1, "Read the current public-IP / endpoint of the service",
                  "Confirms the underlying compute is healthy before chasing DNS.",
                  "Origin host returns 200 on direct IP probe",
                  tool_hint=None),
            _step(2, "Query monitoring for resolution success rate",
                  "Distinguishes a partial vs total DNS failure.",
                  "Resolution success rate trend visible per resolver",
                  tool_hint="aws.logs.filter_log_events"),
            _step(3, "(Escalate)",
                  "DNS-provider-side fixes are out of L1 scope; escalate to the provider with the per-resolver trend.",
                  "Escalation drafted with the resolver-by-resolver data",
                  tool_hint=None),
        ],
    ),
    # 12. Cross · Certificate expiry
    dict(
        id="cross-cert-expiry",
        title="TLS certificate near expiry — rotate before customer impact",
        category="identity",
        cloud="cross",
        severity_hint="SEV2",
        prerequisites=["Cert authority console access", "App restart window"],
        expected_outcome=(
            "Rotates a TLS certificate within 24 hours of expiry to avoid customer-visible outage. "
            "Success: new cert is live; expiry probe shows >30 days; clients negotiate the new cert."
        ),
        steps=[
            _step(1, "Read the current cert's expiry from the vault",
                  "Confirms time-to-expiry + which workload uses it.",
                  "Expiry < 30 days; consumer app identified",
                  tool_hint="azure.keyvault.list_secrets"),
            _step(2, "Query monitoring for cert-usage by client",
                  "Identifies who will need to roll the trust store.",
                  "Top consuming clients listed",
                  tool_hint="azure.monitor.query_logs"),
            _step(3, "(Manual) Re-issue + import the new cert into the vault",
                  "CA-side action — out of automated scope. Document the new thumbprint in the ticket.",
                  "New cert imported with the standard name + a v2 alias",
                  tool_hint=None),
            _step(4, "Update Key Vault access policy if the consuming identity changed",
                  "Optional; usually no-op.",
                  "Policy contains the consuming identity at expected scope",
                  is_write=True, tool_hint="azure.keyvault.set_secret_policy"),
        ],
    ),
]


SEEDED_RUNBOOK_IDS: frozenset[str] = frozenset(rb["id"] for rb in SEEDED_RUNBOOKS)


# ── Boot-time seeding ─────────────────────────────────────────────


def boot_seed_runbooks(db: OrmSession) -> int:
    """Idempotently upsert every seed runbook into the runbooks table.

    Returns the number of runbooks upserted. Re-running this is safe —
    operator-authored runbooks (ids not in ``SEEDED_RUNBOOK_IDS``) are
    NEVER touched; seed runbooks the operator edited will be reset to
    the shipped definition.
    """
    for rb in SEEDED_RUNBOOKS:
        upsert_runbook(
            db,
            id=rb["id"],
            title=rb["title"],
            category=rb["category"],
            cloud=rb["cloud"],
            severity_hint=rb["severity_hint"],
            prerequisites=rb["prerequisites"],
            steps=rb["steps"],
            expected_outcome=rb["expected_outcome"],
        )
    db.commit()
    return len(SEEDED_RUNBOOKS)


# ── Catalog projection helper ─────────────────────────────────────


def runbook_to_catalog_entry(runbook: Any) -> RunbookCatalogEntry:
    """Project an ORM ``Runbook`` (or dict) to the compact catalog entry the
    L1 Triage agent matches against.

    ``one_liner`` is the leading sentence of ``expected_outcome``. The
    seeded runbooks all open with a problem-statement sentence by
    convention; operator-authored ones that don't will still produce a
    sensible (if not as crisp) one-liner."""
    eo = getattr(runbook, "expected_outcome", "") or (runbook.get("expected_outcome", "") if isinstance(runbook, dict) else "")
    one_liner = eo.split(".", 1)[0].strip() or "(no description)"
    if not one_liner.endswith("."):
        one_liner += "."
    return RunbookCatalogEntry(
        id=getattr(runbook, "id", runbook["id"] if isinstance(runbook, dict) else ""),
        title=getattr(runbook, "title", runbook.get("title", "") if isinstance(runbook, dict) else ""),
        category=getattr(runbook, "category", runbook.get("category", "unknown") if isinstance(runbook, dict) else "unknown"),
        cloud=getattr(runbook, "cloud", runbook.get("cloud", "cross") if isinstance(runbook, dict) else "cross"),
        severity_hint=getattr(runbook, "severity_hint", runbook.get("severity_hint", "SEV3") if isinstance(runbook, dict) else "SEV3"),
        one_liner=one_liner,
    )
