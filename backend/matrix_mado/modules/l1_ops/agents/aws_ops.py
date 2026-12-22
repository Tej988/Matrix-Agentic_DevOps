"""AWS operations registry + dispatcher — STUB for BE C2.

The Runbook Executor agent emits a ``tool_call_action`` like
``aws.eks.describe_cluster`` and a list of ``{key, value}`` arg pairs.
The orchestrator (BE C3) looks the action up in ``OPERATIONS`` to check
``is_write`` + ``risk`` (drives the approval gate), then calls
``execute()`` to actually run it.

In **BE C2** (this commit), ``execute()`` returns deterministic canned
responses so the orchestrator + runbook UI can be wired and demoed
end-to-end without AWS credentials. In **BE C4**, the bodies of each
canned handler are replaced with real ``boto3`` calls — every public
symbol in this module is stable, so C4 is a body-only swap and no
caller has to change.

The registry covers the operations the 12 seeded runbooks reference,
plus the read-only describes a typical L1 ticket needs. Adding a new
operation is a single ``OPERATIONS[...] = OperationSpec(...)`` entry
plus a body in ``_canned()``.
"""
from __future__ import annotations

from dataclasses import dataclass
from typing import Any, Literal

Risk = Literal["low", "medium", "high"]


@dataclass(frozen=True)
class OperationSpec:
    """Metadata for one AWS operation the runbook executor can request."""

    action: str
    is_write: bool
    risk: Risk
    description: str


@dataclass(frozen=True)
class OperationResult:
    """The wire format every executed operation returns.

    ``output_summary`` is the human-readable single-line read the UI
    surfaces; ``raw_response`` is the structured response (canned in
    C2, real SDK response in C4) the agent verifies against
    ``expected_signal``.
    """

    status: Literal["success", "failure"]
    output_summary: str
    raw_response: dict[str, Any]
    risk: Risk


# Operation registry. Keep alphabetical by `action` for grep-ability.
OPERATIONS: dict[str, OperationSpec] = {
    # ── Read-only (auto_run eligible) ────────────────────────────
    "aws.ec2.describe_instances": OperationSpec(
        "aws.ec2.describe_instances", is_write=False, risk="low",
        description="Describe EC2 instances by id or filter.",
    ),
    "aws.eks.describe_cluster": OperationSpec(
        "aws.eks.describe_cluster", is_write=False, risk="low",
        description="Describe an EKS cluster's status, version, and nodegroups.",
    ),
    "aws.eks.describe_nodegroup": OperationSpec(
        "aws.eks.describe_nodegroup", is_write=False, risk="low",
        description="Describe an EKS managed nodegroup's scaling config + health.",
    ),
    "aws.logs.filter_log_events": OperationSpec(
        "aws.logs.filter_log_events", is_write=False, risk="low",
        description="Query CloudWatch Logs by pattern within a time window.",
    ),
    "aws.rds.describe_db_instances": OperationSpec(
        "aws.rds.describe_db_instances", is_write=False, risk="low",
        description="Describe RDS instance state, storage, connections.",
    ),
    "aws.s3.get_bucket_policy": OperationSpec(
        "aws.s3.get_bucket_policy", is_write=False, risk="low",
        description="Read an S3 bucket's policy + public-access block state.",
    ),
    # ── Writes (gated) ───────────────────────────────────────────
    "aws.ec2.reboot_instances": OperationSpec(
        "aws.ec2.reboot_instances", is_write=True, risk="medium",
        description="Reboot one or more EC2 instances. Reversible.",
    ),
    "aws.eks.update_nodegroup_config": OperationSpec(
        "aws.eks.update_nodegroup_config", is_write=True, risk="medium",
        description="Update an EKS nodegroup's min/desired/max size.",
    ),
    "aws.iam.delete_access_key": OperationSpec(
        "aws.iam.delete_access_key", is_write=True, risk="high",
        description="Delete an IAM access key. Irreversible — pair with a rotation.",
    ),
    "aws.s3.put_public_access_block": OperationSpec(
        "aws.s3.put_public_access_block", is_write=True, risk="medium",
        description="Block public ACLs / policies on an S3 bucket.",
    ),
    "aws.cloudfront.create_invalidation": OperationSpec(
        "aws.cloudfront.create_invalidation", is_write=True, risk="low",
        description="Invalidate cache paths on a CloudFront distribution.",
    ),
}


def lookup(action: str) -> OperationSpec | None:
    """Look up an operation's metadata. Returns None on unknown actions."""
    return OPERATIONS.get(action)


def execute(action: str, args: dict[str, Any]) -> OperationResult:
    """Dispatch + run an operation.

    **STUB body**: returns deterministic canned responses so the
    orchestrator + UI can run end-to-end without AWS credentials. The
    real ``boto3`` implementation lands in BE C4; the public signature
    is stable.
    """
    spec = OPERATIONS.get(action)
    if spec is None:
        return OperationResult(
            status="failure",
            output_summary=f"Unknown AWS operation: {action}",
            raw_response={"error": "operation_not_registered", "action": action},
            risk="low",
        )
    return _canned(spec, args)


def _canned(spec: OperationSpec, args: dict[str, Any]) -> OperationResult:
    """Produce a deterministic stub response per operation."""
    # Dispatch on action; the bodies are intentionally simple — the
    # shape only has to be plausible enough for the runbook executor's
    # `expected_signal` checks to pass in mock mode.
    action = spec.action

    if action == "aws.ec2.describe_instances":
        ids = args.get("instance_ids") or ["i-0abcdef1234567890"]
        return _ok(spec, f"{len(ids)} instances, all running.", {
            "Reservations": [{"Instances": [{"InstanceId": iid, "State": {"Name": "running"}} for iid in ids]}],
        })

    if action == "aws.eks.describe_cluster":
        name = args.get("name") or "prod-eks"
        return _ok(spec, f"Cluster {name} status=ACTIVE, version=1.30, 3 nodegroups.", {
            "cluster": {"name": name, "status": "ACTIVE", "version": "1.30", "nodegroup_count": 3},
        })

    if action == "aws.eks.describe_nodegroup":
        name = args.get("nodegroupName") or "default-ng"
        return _ok(spec, f"Nodegroup {name} status=ACTIVE, min=2 desired=3 max=10.", {
            "nodegroup": {"nodegroupName": name, "status": "ACTIVE", "scalingConfig": {"minSize": 2, "desiredSize": 3, "maxSize": 10}},
        })

    if action == "aws.logs.filter_log_events":
        pattern = args.get("filterPattern") or "ERROR"
        return _ok(spec, f"3 events match '{pattern}'.", {
            "events": [{"timestamp": 1717009200000, "message": f"sample {pattern} line"} for _ in range(3)],
        })

    if action == "aws.rds.describe_db_instances":
        ident = args.get("DBInstanceIdentifier") or "payments-prod"
        return _ok(spec, f"RDS {ident} status=available, connections=147/200.", {
            "DBInstances": [{"DBInstanceIdentifier": ident, "DBInstanceStatus": "available", "Endpoint": {"Address": f"{ident}.rds.aws.local", "Port": 5432}}],
        })

    if action == "aws.s3.get_bucket_policy":
        bucket = args.get("Bucket") or "example-bucket"
        return _ok(spec, f"Bucket {bucket} has a policy; public-access is blocked.", {
            "Bucket": bucket, "PolicyText": "{\"Version\":\"2012-10-17\",\"Statement\":[]}", "BlockPublicAcls": True,
        })

    if action == "aws.ec2.reboot_instances":
        ids = args.get("InstanceIds") or ["i-0abcdef1234567890"]
        return _ok(spec, f"Reboot requested for {len(ids)} instance(s).", {"InstanceIds": ids})

    if action == "aws.eks.update_nodegroup_config":
        ng = args.get("nodegroupName") or "default-ng"
        desired = args.get("desiredSize") or 5
        return _ok(spec, f"Nodegroup {ng} scaled to desired={desired}.", {
            "update": {"nodegroupName": ng, "type": "ConfigUpdate", "status": "InProgress", "newDesired": desired},
        })

    if action == "aws.iam.delete_access_key":
        key = args.get("AccessKeyId") or "AKIA__STUB__"
        return _ok(spec, f"Access key {key} deleted.", {"AccessKeyId": key, "Status": "Deleted"})

    if action == "aws.s3.put_public_access_block":
        bucket = args.get("Bucket") or "example-bucket"
        return _ok(spec, f"Public access blocked on {bucket}.", {"Bucket": bucket, "BlockPublicAcls": True, "IgnorePublicAcls": True, "BlockPublicPolicy": True, "RestrictPublicBuckets": True})

    if action == "aws.cloudfront.create_invalidation":
        paths = args.get("Paths") or ["/*"]
        return _ok(spec, f"Invalidation requested for {len(paths)} path(s).", {"InvalidationId": "I__STUB__", "Status": "InProgress", "Paths": paths})

    # Should not reach here — every registered action handled above.
    return OperationResult(
        status="failure",
        output_summary=f"Stub body missing for {action}",
        raw_response={"error": "stub_unhandled", "action": action},
        risk=spec.risk,
    )


def _ok(spec: OperationSpec, summary: str, raw: dict[str, Any]) -> OperationResult:
    """Shorthand for a successful canned result."""
    return OperationResult(status="success", output_summary=summary, raw_response=raw, risk=spec.risk)
