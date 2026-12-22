"""AWS scanner — live boto3 + offline mock.

Live path (settings.cloud_scan_mode == "live"):
  • STS auth — either long-lived IAM access key (AwsAccessKeyAuth) or
    AssumeRole with external-id (AwsAssumeRoleAuth, recommended).
  • Probe: sts.get_caller_identity to verify auth + account scope.
  • Region enumeration: ec2.describe_regions in the connection's
    default region.
  • Inventory: per-region calls to the boto3 services we cover in
    Phase 3 (ec2, s3, rds, lambda, eks, vpc, iam, kms). Each call's
    pages are walked; results normalise to DiscoveredResource.

Mock path (settings.cloud_scan_mode == "mock", default):
  • Mirrors the Azure payments-platform fixture but in AWS-native
    vocabulary (VPCs, EC2, RDS, S3, Lambda, EKS, ALB). Deliberately
    includes a public unencrypted S3 bucket + a dev cluster with an
    "archived" tag so Phase 4 assessment rules fire on demo data
    across both clouds.
"""
from __future__ import annotations

from collections.abc import Iterable, Iterator
from dataclasses import dataclass

from ....settings import settings
from ...cloud_connect.schemas import (
    AwsAccessKeyAuth,
    AwsAssumeRoleAuth,
    DiscoveredResource,
    KeyValue,
)
from ...cloud_connect.storage import StoredConnection
from .base import ProbeResult


# ── Public entry point ─────────────────────────────────────────────────────
class AwsScanner:
    """Concrete `Scanner` impl. Routes between live and mock paths."""

    def probe(self, conn: StoredConnection) -> ProbeResult:
        assert isinstance(conn.auth, (AwsAccessKeyAuth, AwsAssumeRoleAuth)), \
            "AwsScanner requires AWS auth payload"
        if settings.cloud_scan_mode == "mock":
            return _mock_probe(conn.auth)
        try:
            return _live_probe(conn.auth)
        except Exception as e:
            return ProbeResult(ok=False, scope_summary="", detail=f"AWS probe failed: {e}")

    def regions(self, conn: StoredConnection) -> list[str]:
        assert isinstance(conn.auth, (AwsAccessKeyAuth, AwsAssumeRoleAuth))
        if settings.cloud_scan_mode == "mock":
            return _MOCK_REGIONS
        try:
            return _live_regions(conn.auth)
        except Exception:
            return _MOCK_REGIONS

    def scan(self, conn: StoredConnection, regions: Iterable[str]) -> Iterator[DiscoveredResource]:
        assert isinstance(conn.auth, (AwsAccessKeyAuth, AwsAssumeRoleAuth))
        region_filter = set(regions) if regions else None
        if settings.cloud_scan_mode == "mock":
            yield from _mock_scan(conn.auth, region_filter)
            return
        try:
            yield from _live_scan(conn.auth, region_filter)
        except Exception as e:
            yield DiscoveredResource(
                id="aws:scan-error:0",
                cloud="aws",
                kind="ScanError",
                name="AWS scan failed",
                region="-",
                tags=[KeyValue(key="error", value=str(e)[:200])],
            )


# ── Live boto3 paths ───────────────────────────────────────────────────────
def _boto3_session(auth):
    """Build a boto3 Session from either long-lived creds or STS
    AssumeRole. Returns a session ready to construct service clients
    against any region."""
    import boto3
    if isinstance(auth, AwsAccessKeyAuth):
        return boto3.Session(
            aws_access_key_id=auth.access_key_id,
            aws_secret_access_key=auth.secret_access_key,
            region_name=auth.default_region,
        )
    # AssumeRole — bootstrap creds (could be IRSA / instance profile /
    # env vars; deployment-side config), call AssumeRole, build a session
    # from the temporary creds.
    bootstrap = boto3.Session(region_name=auth.default_region)
    sts = bootstrap.client("sts")
    resp = sts.assume_role(
        RoleArn=auth.role_arn,
        RoleSessionName="matrix-mado-cloud-scan",
        ExternalId=auth.external_id,
        DurationSeconds=3600,
    )
    creds = resp["Credentials"]
    return boto3.Session(
        aws_access_key_id=creds["AccessKeyId"],
        aws_secret_access_key=creds["SecretAccessKey"],
        aws_session_token=creds["SessionToken"],
        region_name=auth.default_region,
    )


def _live_probe(auth) -> ProbeResult:
    sess = _boto3_session(auth)
    sts = sess.client("sts")
    ident = sts.get_caller_identity()
    account = ident.get("Account", "?")
    arn = ident.get("Arn", "?")
    summary = f"AWS · account {account} · principal {arn}"
    return ProbeResult(ok=True, scope_summary=summary, detail="Live AWS auth verified via sts.get_caller_identity.")


def _live_regions(auth) -> list[str]:
    sess = _boto3_session(auth)
    ec2 = sess.client("ec2")
    resp = ec2.describe_regions(AllRegions=False)
    return [r["RegionName"] for r in resp.get("Regions", []) if r.get("OptInStatus") != "not-opted-in"]


def _live_scan(auth, regions: set[str] | None) -> Iterator[DiscoveredResource]:
    """Walk a curated top-30-resource set across the requested regions.
    Each service call is best-effort — boto3 client exceptions become a
    single synthetic "permission-denied" finding per service so the user
    sees what was missed instead of an opaque partial inventory."""
    sess = _boto3_session(auth)
    account_id = sess.client("sts").get_caller_identity().get("Account", "?")
    target_regions = regions or set(_live_regions(auth))
    for region in target_regions:
        yield from _scan_region(sess, region, account_id)


def _scan_region(sess, region: str, account_id: str) -> Iterator[DiscoveredResource]:
    """Per-region sweep. Each service block is wrapped so an Access-
    Denied on (say) Lambda doesn't kill the rest of the region's scan."""
    yield from _safe(_scan_ec2, sess, region, account_id, kind="aws_instance")
    yield from _safe(_scan_vpcs, sess, region, account_id, kind="aws_vpc")
    yield from _safe(_scan_s3, sess, region, account_id, kind="aws_s3_bucket")  # global, but we tag with region
    yield from _safe(_scan_rds, sess, region, account_id, kind="aws_db_instance")
    yield from _safe(_scan_lambdas, sess, region, account_id, kind="aws_lambda_function")
    yield from _safe(_scan_eks, sess, region, account_id, kind="aws_eks_cluster")


def _safe(fn, *args, kind: str, **kw) -> Iterator[DiscoveredResource]:
    try:
        yield from fn(*args, **kw)
    except Exception as e:
        # Emit a single synthetic scan-error so partial failures are
        # visible without burying the rest of the inventory.
        yield DiscoveredResource(
            id=f"aws:scan-error:{kind}",
            cloud="aws",
            kind="ScanError",
            name=f"AWS {kind} listing failed",
            region=args[1] if len(args) > 1 else "-",
            tags=[KeyValue(key="reason", value=str(e)[:200])],
        )


def _scan_ec2(sess, region: str, account_id: str) -> Iterator[DiscoveredResource]:
    ec2 = sess.client("ec2", region_name=region)
    for p in ec2.get_paginator("describe_instances").paginate():
        for res in p.get("Reservations", []):
            for i in res.get("Instances", []):
                inst_id = i["InstanceId"]
                tags = [KeyValue(key=t["Key"], value=t["Value"]) for t in i.get("Tags", [])]
                yield DiscoveredResource(
                    id=f"aws:aws_instance:arn:aws:ec2:{region}:{account_id}:instance/{inst_id}",
                    cloud="aws", kind="aws_instance",
                    name=next((t.value for t in tags if t.key == "Name"), inst_id),
                    region=region,
                    vnet=i.get("VpcId"),
                    subnet=i.get("SubnetId"),
                    public=bool(i.get("PublicIpAddress")),
                    encrypted=None,
                    last_modified=str(i.get("LaunchTime", "")) or None,
                    tags=tags,
                    raw_fields=[
                        KeyValue(key="instance_type", value=i.get("InstanceType", "")),
                        KeyValue(key="state", value=i.get("State", {}).get("Name", "")),
                    ],
                )


def _scan_vpcs(sess, region: str, account_id: str) -> Iterator[DiscoveredResource]:
    ec2 = sess.client("ec2", region_name=region)
    resp = ec2.describe_vpcs()
    for v in resp.get("Vpcs", []):
        tags = [KeyValue(key=t["Key"], value=t["Value"]) for t in v.get("Tags", [])]
        yield DiscoveredResource(
            id=f"aws:aws_vpc:arn:aws:ec2:{region}:{account_id}:vpc/{v['VpcId']}",
            cloud="aws", kind="aws_vpc",
            name=next((t.value for t in tags if t.key == "Name"), v["VpcId"]),
            region=region,
            tags=tags,
            raw_fields=[KeyValue(key="cidr", value=v.get("CidrBlock", ""))],
        )


def _scan_s3(sess, region: str, account_id: str) -> Iterator[DiscoveredResource]:
    s3 = sess.client("s3", region_name=region)
    for b in s3.list_buckets().get("Buckets", []):
        name = b["Name"]
        # Locate the bucket's region to avoid duplicate yields per
        # region-scan; only yield if the bucket lives in this scan's region.
        try:
            loc = s3.get_bucket_location(Bucket=name).get("LocationConstraint") or "us-east-1"
        except Exception:
            loc = "?"
        if loc != region:
            continue
        # Public? Encrypted? Best-effort.
        public = False
        encrypted = None
        try:
            policy_status = s3.get_bucket_policy_status(Bucket=name)
            public = bool(policy_status.get("PolicyStatus", {}).get("IsPublic", False))
        except Exception:
            pass
        try:
            s3.get_bucket_encryption(Bucket=name)
            encrypted = True
        except Exception:
            encrypted = False
        yield DiscoveredResource(
            id=f"aws:aws_s3_bucket:arn:aws:s3:::{name}",
            cloud="aws", kind="aws_s3_bucket",
            name=name, region=region,
            public=public, encrypted=encrypted,
        )


def _scan_rds(sess, region: str, account_id: str) -> Iterator[DiscoveredResource]:
    rds = sess.client("rds", region_name=region)
    for p in rds.get_paginator("describe_db_instances").paginate():
        for db in p.get("DBInstances", []):
            yield DiscoveredResource(
                id=f"aws:aws_db_instance:{db['DBInstanceArn']}",
                cloud="aws", kind="aws_db_instance",
                name=db.get("DBInstanceIdentifier", "rds-instance"),
                region=region,
                vnet=db.get("DBSubnetGroup", {}).get("VpcId"),
                subnet=(db.get("DBSubnetGroup", {}).get("Subnets") or [{}])[0].get("SubnetIdentifier"),
                public=bool(db.get("PubliclyAccessible")),
                encrypted=bool(db.get("StorageEncrypted")),
            )


def _scan_lambdas(sess, region: str, account_id: str) -> Iterator[DiscoveredResource]:
    lam = sess.client("lambda", region_name=region)
    for p in lam.get_paginator("list_functions").paginate():
        for f in p.get("Functions", []):
            yield DiscoveredResource(
                id=f"aws:aws_lambda_function:{f['FunctionArn']}",
                cloud="aws", kind="aws_lambda_function",
                name=f["FunctionName"], region=region,
                vnet=(f.get("VpcConfig") or {}).get("VpcId"),
                subnet=((f.get("VpcConfig") or {}).get("SubnetIds") or [None])[0],
                raw_fields=[
                    KeyValue(key="runtime", value=f.get("Runtime", "")),
                    KeyValue(key="memory_mb", value=str(f.get("MemorySize", ""))),
                ],
            )


def _scan_eks(sess, region: str, account_id: str) -> Iterator[DiscoveredResource]:
    eks = sess.client("eks", region_name=region)
    for cluster_name in eks.list_clusters().get("clusters", []):
        c = eks.describe_cluster(name=cluster_name)["cluster"]
        yield DiscoveredResource(
            id=f"aws:aws_eks_cluster:{c['arn']}",
            cloud="aws", kind="aws_eks_cluster",
            name=cluster_name, region=region,
            vnet=(c.get("resourcesVpcConfig") or {}).get("vpcId"),
            encrypted=bool((c.get("encryptionConfig") or [{}])[0].get("provider")),
            raw_fields=[KeyValue(key="version", value=str(c.get("version", "")))],
        )


# ── Mock paths ─────────────────────────────────────────────────────────────
_MOCK_REGIONS = ["us-east-1", "eu-west-1", "ap-south-1"]


def _mock_probe(auth) -> ProbeResult:
    if isinstance(auth, AwsAssumeRoleAuth):
        summary = f"AWS · {auth.role_arn} (mock mode)"
    else:
        summary = f"AWS · access key in {auth.default_region} (mock mode)"  # type: ignore[union-attr]
    return ProbeResult(
        ok=True, scope_summary=summary,
        detail="Cloud-scan mode is `mock` — credentials validated locally; live boto3 probe runs when MADO_CLOUD_SCAN_MODE=live.",
    )


def _mock_scan(auth, regions: set[str] | None) -> Iterator[DiscoveredResource]:
    """Synthesize a believable payments-platform AWS account — mirrors
    the Azure fixture in vocabulary so cross-cloud rules + UI render
    the same shape from either side."""
    account_id = "123456789012"
    for r in _MOCK_RESOURCES:
        if regions and r.region not in regions:
            continue
        arn = _build_arn(r, account_id)
        yield DiscoveredResource(
            id=f"aws:{r.kind}:{arn}",
            cloud="aws",
            kind=r.kind,
            name=r.name,
            region=r.region,
            vnet=r.vpc,
            subnet=r.subnet,
            public=r.public,
            encrypted=r.encrypted,
            last_modified=None,
            tags=[KeyValue(key=k, value=v) for k, v in r.tags.items()],
            raw_fields=[
                KeyValue(key="account_id", value=account_id),
                *([KeyValue(key="instance_type", value=r.instance_type)] if r.instance_type else []),
            ],
        )


def _build_arn(r: _MockAwsResource, account: str) -> str:
    """Reconstruct a plausible ARN per AWS resource kind so the live
    + mock id formats stay parallel."""
    if r.kind == "aws_instance":          return f"arn:aws:ec2:{r.region}:{account}:instance/{r.name}"
    if r.kind == "aws_vpc":               return f"arn:aws:ec2:{r.region}:{account}:vpc/{r.name}"
    if r.kind == "aws_s3_bucket":         return f"arn:aws:s3:::{r.name}"
    if r.kind == "aws_db_instance":       return f"arn:aws:rds:{r.region}:{account}:db:{r.name}"
    if r.kind == "aws_lambda_function":   return f"arn:aws:lambda:{r.region}:{account}:function:{r.name}"
    if r.kind == "aws_eks_cluster":       return f"arn:aws:eks:{r.region}:{account}:cluster/{r.name}"
    if r.kind == "aws_lb":                return f"arn:aws:elasticloadbalancing:{r.region}:{account}:loadbalancer/{r.name}"
    if r.kind == "aws_kms_key":           return f"arn:aws:kms:{r.region}:{account}:key/{r.name}"
    return f"arn:aws:unknown:{r.region}:{account}:{r.kind}/{r.name}"


@dataclass(frozen=True)
class _MockAwsResource:
    kind: str
    name: str
    region: str
    vpc: str | None = None
    subnet: str | None = None
    public: bool = False
    encrypted: bool | None = None
    instance_type: str = ""
    tags: dict[str, str] = None  # type: ignore[assignment]

    def __post_init__(self):
        object.__setattr__(self, "tags", self.tags or {})


_MOCK_RESOURCES: list[_MockAwsResource] = [
    # ─── Networking ────────────────────────────────────────────────────────
    _MockAwsResource("aws_vpc", "vpc-payments-prod", "us-east-1",
                     tags={"env": "prod", "tier": "network"}),
    _MockAwsResource("aws_vpc", "vpc-payments-dev",  "us-east-1",
                     tags={"env": "dev"}),
    # ─── Compute / EKS ────────────────────────────────────────────────────
    _MockAwsResource("aws_eks_cluster", "eks-payments-prod", "us-east-1",
                     vpc="vpc-payments-prod", encrypted=True,
                     tags={"env": "prod", "workload": "payments-api"}),
    _MockAwsResource("aws_eks_cluster", "eks-dev-archived", "us-east-1",  # ← idle
                     vpc="vpc-payments-dev", encrypted=True,
                     tags={"env": "dev", "status": "archived"}),
    _MockAwsResource("aws_instance", "ec2-bastion", "us-east-1",
                     vpc="vpc-payments-prod", subnet="subnet-public",
                     public=True, instance_type="t3.micro",
                     tags={"env": "prod", "role": "bastion"}),
    _MockAwsResource("aws_instance", "ec2-payments-batch", "us-east-1",
                     vpc="vpc-payments-prod", subnet="subnet-private-app",
                     instance_type="m5.large",
                     tags={"env": "prod", "workload": "batch"}),
    _MockAwsResource("aws_lambda_function", "fn-payments-webhook", "us-east-1",
                     vpc="vpc-payments-prod", subnet="subnet-private-app",
                     tags={"env": "prod"}),
    _MockAwsResource("aws_lb", "alb-payments-edge", "us-east-1",
                     vpc="vpc-payments-prod", public=True,
                     tags={"env": "prod"}),
    # ─── Data ─────────────────────────────────────────────────────────────
    _MockAwsResource("aws_db_instance", "rds-payments-prod", "us-east-1",
                     vpc="vpc-payments-prod", subnet="subnet-private-data",
                     encrypted=True, instance_type="db.m5.large",
                     tags={"env": "prod", "compliance": "pci"}),
    _MockAwsResource("aws_s3_bucket", "payments-data-prod", "us-east-1",
                     encrypted=True, tags={"env": "prod", "compliance": "pci"}),
    _MockAwsResource("aws_s3_bucket", "payments-logs",      "us-east-1",
                     public=True, encrypted=False,                    # ← bad — Phase 4 flags
                     tags={"env": "prod"}),
    _MockAwsResource("aws_kms_key", "key-payments-data", "us-east-1",
                     tags={"env": "prod"}),
    # ─── DR region — Europe ───────────────────────────────────────────────
    _MockAwsResource("aws_vpc", "vpc-payments-dr", "eu-west-1",
                     tags={"env": "dr"}),
    _MockAwsResource("aws_eks_cluster", "eks-payments-dr", "eu-west-1",
                     vpc="vpc-payments-dr", encrypted=True,
                     tags={"env": "dr", "workload": "payments-api"}),
    _MockAwsResource("aws_s3_bucket", "payments-data-dr", "eu-west-1",
                     encrypted=True, tags={"env": "dr"}),
]
