"""Idle dev clusters — managed K8s clusters tagged `env=dev` AND
`status=archived` OR with no recent activity. Cluster idleness is
expensive ($300-$2k/mo per cluster); we flag any candidate."""
from __future__ import annotations

from ...schemas import DiscoveredResource, KeyValue
from ..engine import Rule, make_finding, tag_value

_K8S_KINDS = {
    "Microsoft.ContainerService/managedClusters",
    "aws_eks_cluster",
}


def _check(r: DiscoveredResource, _all: list[DiscoveredResource]):
    if r.kind not in _K8S_KINDS:
        return None
    env = (tag_value(r, "env") or "").lower()
    status = (tag_value(r, "status") or "").lower()
    name_lc = r.name.lower()
    looks_idle = (
        status in ("archived", "deprecated", "decommissioned")
        or "archived" in name_lc or "old" in name_lc or "unused" in name_lc
    )
    if not looks_idle and env != "dev":
        return None
    saving = 1820 if env != "dev" else 312  # prod-tier clusters are bigger
    return make_finding(
        rule=RULE, resource=r,
        detail=f"Managed K8s cluster '{r.name}' (env={env or '—'}, status={status or '—'}) looks idle. Idle clusters typically run $300–$2k/mo per region.",
        remediation="Confirm no live workloads, drain + delete with `terraform destroy` or `az aks delete` / `aws eks delete-cluster`. If still needed, scale down to 0/1 node.",
        impact=[KeyValue(key="saving_usd_per_month", value=str(saving))],
    )


RULE = Rule(
    id="cost.idle-managed-k8s",
    domain="cost",
    severity="high",
    title="Idle managed K8s cluster",
    check=_check,
)
