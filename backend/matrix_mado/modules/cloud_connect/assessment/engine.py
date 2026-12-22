"""Assessment rule engine.

A `Rule` is a small dataclass: id + domain + severity + title + the
function that maps a `DiscoveredResource` to either None (rule passes)
or an `AssessmentFinding` (rule fires). The engine walks every rule
across every resource and aggregates results.

Rules live in `rules/` — each file owns one rule for grep-ability and
PR-review clarity. Adding a rule = drop a file + register it in
RULE_REGISTRY below. Removing one = take it out of the registry; no
other code knows about it.
"""
from __future__ import annotations

from collections.abc import Callable
from dataclasses import dataclass

from ..schemas import (
    AssessmentFinding,
    AssessmentReport,
    DiscoveredResource,
    FindingDomain,
    KeyValue,
    Severity,
)

# A rule's check function takes one resource + the full inventory (so
# cross-resource rules can join — e.g. "VM with no Defender plan").
RuleCheck = Callable[[DiscoveredResource, list[DiscoveredResource]], AssessmentFinding | None]


@dataclass(frozen=True)
class Rule:
    id: str
    domain: FindingDomain
    severity: Severity
    title: str
    check: RuleCheck


# ── Rule registry — explicit, one line per rule ──────────────────────────
def _lazy_rules() -> list[Rule]:
    """Imported lazily so introducing a new rule file doesn't force a
    top-level import on every backend boot."""
    from .rules import (
        compliance_caf_naming,
        compliance_pci_encryption,
        cost_idle_dev_cluster,
        cost_oversized_logs_bucket,
        risk_archived_resource_running,
        risk_missing_tags,
        risk_no_encryption,
        risk_no_pci_tag_on_data,
        risk_public_storage,
    )
    return [
        risk_public_storage.RULE,
        risk_no_encryption.RULE,
        risk_missing_tags.RULE,
        risk_no_pci_tag_on_data.RULE,
        risk_archived_resource_running.RULE,
        cost_idle_dev_cluster.RULE,
        cost_oversized_logs_bucket.RULE,
        compliance_caf_naming.RULE,
        compliance_pci_encryption.RULE,
    ]


def run_rules(scan_id: str, inventory: list[DiscoveredResource]) -> AssessmentReport:
    """Run every registered rule across the inventory and return the
    aggregated report. Rules can't raise — any exception is swallowed
    into a synthetic 'rule-error' finding so one buggy rule doesn't
    kill the whole assessment."""
    findings: list[AssessmentFinding] = []
    cost_savings_usd_per_month = 0
    compliance_gaps = 0
    high_severity_count = 0
    for rule in _lazy_rules():
        for r in inventory:
            try:
                f = rule.check(r, inventory)
            except Exception as e:
                # Surface but don't crash.
                findings.append(AssessmentFinding(
                    id=f"rule-error:{rule.id}:{r.id}",
                    rule_id=rule.id,
                    domain=rule.domain,
                    severity="warn",
                    title=f"Rule '{rule.id}' raised on {r.name}",
                    detail=f"Rule engine swallowed an exception: {e}",
                    resource_id=r.id,
                ))
                continue
            if f is None:
                continue
            findings.append(f)
            if f.severity in ("high", "critical"):
                high_severity_count += 1
            if f.domain == "compliance":
                compliance_gaps += 1
            if f.domain == "cost":
                cost_savings_usd_per_month += _impact_usd(f)

    summary = _summarize(scan_id, findings, len(inventory))
    return AssessmentReport(
        scan_id=scan_id,
        findings=findings,
        high_severity_count=high_severity_count,
        cost_saving_usd_per_month=cost_savings_usd_per_month,
        compliance_gaps_count=compliance_gaps,
        executive_summary=summary,
    )


# ── Helpers ────────────────────────────────────────────────────────────────
def _impact_usd(f: AssessmentFinding) -> int:
    """Pull the 'saving_usd_per_month' tag off a cost finding's impact
    list. Rules expose this so the rollup can sum without
    re-implementing per-rule logic. Missing/non-numeric → 0."""
    for kv in f.impact:
        if kv.key == "saving_usd_per_month":
            try:
                return int(float(kv.value))
            except ValueError:
                return 0
    return 0


def _summarize(scan_id: str, findings: list[AssessmentFinding], resource_count: int) -> str:
    """One-paragraph headline for the dashboard cards + the Phase-6
    executive-summary view. Format-conservative (no flashy formatting)
    so it can be re-used in PDF exports."""
    if not findings:
        return f"Scan {scan_id}: {resource_count} resources scanned, no findings flagged. Inventory is clean against the current rule set."
    by_severity: dict[Severity, int] = {}
    by_domain: dict[FindingDomain, int] = {}
    for f in findings:
        by_severity[f.severity] = by_severity.get(f.severity, 0) + 1
        by_domain[f.domain] = by_domain.get(f.domain, 0) + 1
    parts = [
        f"{resource_count} resources scanned.",
        f"{len(findings)} findings:",
        ", ".join(f"{n} {dom}" for dom, n in by_domain.items()) + ".",
        "Severity mix: " + ", ".join(f"{n} {sev}" for sev, n in by_severity.items()) + ".",
    ]
    return " ".join(parts)


# ── Tiny helpers rules can import ─────────────────────────────────────────
def tag_value(r: DiscoveredResource, key: str) -> str | None:
    for t in r.tags:
        if t.key.lower() == key.lower():
            return t.value
    return None


def make_finding(
    *, rule: Rule, resource: DiscoveredResource, detail: str,
    remediation: str = "", impact: list[KeyValue] | None = None,
    severity_override: Severity | None = None,
) -> AssessmentFinding:
    """Tiny constructor every rule reuses so we don't have to repeat
    the same field-set in nine files."""
    return AssessmentFinding(
        id=f"{rule.id}:{resource.id}",
        rule_id=rule.id,
        domain=rule.domain,
        severity=severity_override or rule.severity,
        title=rule.title,
        detail=detail,
        resource_id=resource.id,
        remediation_hint=remediation,
        impact=impact or [],
    )
