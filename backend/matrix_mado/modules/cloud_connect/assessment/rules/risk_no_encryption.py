"""Encryption-at-rest off — any resource where the scanner could
positively determine encryption is disabled. We deliberately don't
fire on `None` (encryption status unknown) so we don't generate
noise where the scanner just couldn't read the attribute."""
from __future__ import annotations

from ...schemas import DiscoveredResource
from ..engine import Rule, make_finding


def _check(r: DiscoveredResource, _all: list[DiscoveredResource]):
    if r.encrypted is not False:
        return None
    return make_finding(
        rule=RULE, resource=r,
        detail=f"'{r.name}' ({r.kind}) reports encryption-at-rest as disabled. Compliance frameworks (PCI / HIPAA / SOC2) require encryption for data at rest.",
        remediation=(
            "Azure: enable encryption at rest in the resource's security blade (key-vault-managed keys preferred). "
            "AWS: enable default encryption (S3 — SSE-KMS; RDS — modify-db-instance --storage-encrypted)."
        ),
    )


RULE = Rule(
    id="risk.no-encryption-at-rest",
    domain="risk",
    severity="high",
    title="Encryption-at-rest disabled",
    check=_check,
)
