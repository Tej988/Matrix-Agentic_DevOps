"""PCI compliance — any resource tagged `compliance=pci` must have
encryption-at-rest demonstrably ON. (Tagging without encryption is
worse than no tag; auditors see the claim then catch the gap.)"""
from __future__ import annotations

from ...schemas import DiscoveredResource
from ..engine import Rule, make_finding, tag_value


def _check(r: DiscoveredResource, _all: list[DiscoveredResource]):
    if (tag_value(r, "compliance") or "").lower() != "pci":
        return None
    if r.encrypted is True:
        return None
    return make_finding(
        rule=RULE, resource=r,
        detail=f"'{r.name}' is tagged PCI but encryption-at-rest is {('off' if r.encrypted is False else 'unverified')}. PCI-DSS 3.4 requires encryption of stored cardholder data.",
        remediation="Enable encryption at rest with a customer-managed key (Azure Key Vault / AWS KMS). Document the key-rotation policy in the PCI evidence pack.",
    )


RULE = Rule(
    id="compliance.pci-encryption-at-rest",
    domain="compliance",
    severity="critical",
    title="PCI-tagged resource missing encryption",
    check=_check,
)
