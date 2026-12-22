"""Data resources holding PII / PCI / PHI scope should be tagged so
downstream tooling (FinOps allocation, audit reports, the SRE agent)
can scope its analysis correctly."""
from __future__ import annotations

from ...schemas import DiscoveredResource
from ..engine import Rule, make_finding, tag_value

_DATA_KINDS = {
    "Microsoft.Sql/servers",
    "Microsoft.Sql/servers/databases",
    "Microsoft.DocumentDB/databaseAccounts",
    "Microsoft.Storage/storageAccounts",
    "aws_db_instance",
    "aws_s3_bucket",
    "aws_dynamodb_table",
    "aws_rds_cluster",
}


def _check(r: DiscoveredResource, _all: list[DiscoveredResource]):
    if r.kind not in _DATA_KINDS:
        return None
    # Compliance-tagged or production-tagged → fine.
    if tag_value(r, "compliance") or tag_value(r, "data-class"):
        return None
    return make_finding(
        rule=RULE, resource=r,
        detail=f"Data resource '{r.name}' has no compliance/data-class tag. PCI/PHI/PII boundaries get fuzzy without explicit labelling.",
        remediation="Tag data resources with `compliance=pci|hipaa|gdpr` or `data-class=confidential|restricted`. Enforce via policy on data-tier resource groups.",
    )


RULE = Rule(
    id="risk.no-compliance-tag-on-data",
    domain="risk",
    severity="warn",
    title="Untagged data resource",
    check=_check,
)
