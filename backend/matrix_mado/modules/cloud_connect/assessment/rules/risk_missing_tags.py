"""Missing core tags — every resource should carry at least an `env`
tag for cost attribution + an owner-style tag. Skip pure-infrastructure
plumbing (VNets/VPCs, KMS keys) where tag burden is excessive."""
from __future__ import annotations

from ...schemas import DiscoveredResource
from ..engine import Rule, make_finding, tag_value

_SKIPPED_KINDS = {
    "Microsoft.Network/virtualNetworks", "aws_vpc",
    "Microsoft.ManagedIdentity/userAssignedIdentities",
    "aws_kms_key",
}


def _check(r: DiscoveredResource, _all: list[DiscoveredResource]):
    if r.kind in _SKIPPED_KINDS:
        return None
    if tag_value(r, "env") is not None:
        return None
    return make_finding(
        rule=RULE, resource=r,
        detail=f"'{r.name}' has no `env` tag. Untagged resources break cost attribution + governance reports + automated cleanup.",
        remediation="Apply the standard tag-set on every resource (env, owner, cost-center, workload). Enforce via Azure Policy / AWS Organizations SCP.",
    )


RULE = Rule(
    id="risk.missing-env-tag",
    domain="risk",
    severity="warn",
    title="Missing core tags",
    check=_check,
)
