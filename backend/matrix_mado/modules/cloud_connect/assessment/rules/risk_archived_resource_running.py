"""Resources tagged `status=archived` but still consuming capacity —
operational hygiene issue + cost waste. Pairs with the idle-dev-cluster
cost rule, which catches dev-tagged-but-running compute."""
from __future__ import annotations

from ...schemas import DiscoveredResource, KeyValue
from ..engine import Rule, make_finding, tag_value


def _check(r: DiscoveredResource, _all: list[DiscoveredResource]):
    if tag_value(r, "status") != "archived":
        return None
    return make_finding(
        rule=RULE, resource=r,
        detail=f"'{r.name}' is tagged `status=archived` but still provisioned. Archived resources should be deleted (after one final snapshot/export) to remove the bill + the attack surface.",
        remediation="Confirm with the workload owner, snapshot if any state remains, then `terraform destroy` or delete in the cloud console.",
        impact=[KeyValue(key="saving_usd_per_month", value="280")],
    )


RULE = Rule(
    id="risk.archived-resource-still-running",
    domain="risk",
    severity="high",
    title="Archived resource still running",
    check=_check,
)
