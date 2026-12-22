"""Public storage buckets — flag any object-storage resource exposed
to the internet (Azure Storage Account with public-blob access; AWS
S3 bucket with public policy)."""
from __future__ import annotations

from ...schemas import DiscoveredResource
from ..engine import Rule, make_finding

_STORAGE_KINDS = {
    "Microsoft.Storage/storageAccounts",
    "aws_s3_bucket",
}


def _check(r: DiscoveredResource, _all: list[DiscoveredResource]):
    if r.kind not in _STORAGE_KINDS or not r.public:
        return None
    return make_finding(
        rule=RULE, resource=r,
        detail=f"Storage resource '{r.name}' ({r.kind}) is reachable from the internet. Public storage is the #1 source of cloud-data exposure incidents.",
        remediation=(
            "Azure: set publicNetworkAccess=Disabled + restrict via Private Endpoint or storage firewall. "
            "AWS: enable Block Public Access at the bucket level + audit existing policy / ACL grants."
        ),
    )


RULE = Rule(
    id="risk.public-storage",
    domain="risk",
    severity="critical",
    title="Public storage exposed to internet",
    check=_check,
)
