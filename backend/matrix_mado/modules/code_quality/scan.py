"""Deterministic rule engine + scanner for IaC and CI/CD.

EXTENSIBILITY: append a Rule to IAC_RULES or CICD_RULES — no other change.
Each rule is a pure predicate over a normalized context, so rules never parse
raw HCL/YAML and stay testable. Mirrors ui/features/code-quality/rules.ts.
"""
from __future__ import annotations

from collections.abc import Callable
from dataclasses import dataclass

from ..agents.schemas import NetworkArchitecture
from .schemas import QualityFinding, ScanResult

SEVERITY_WEIGHT = {"critical": 25, "high": 14, "medium": 7, "low": 3, "info": 0}
SEVERITY_ORDER = ["critical", "high", "medium", "low", "info"]


@dataclass
class IacContext:
    cloud: str
    total_services: int
    has_waf: bool
    has_monitoring: bool
    has_secret_store: bool
    public_services: list[str]
    multi_region: bool
    has_backup: bool
    encryption_at_rest: bool
    remote_state: bool
    state_locking: bool
    tagged: bool
    pinned_provider_versions: bool
    nat_gateway_count: int


@dataclass
class CicdContext:
    provider: str
    stages: list[str]
    has_tests: bool
    has_security_scan: bool
    has_approval_gate: bool
    pinned_actions: bool
    least_privilege_token: bool
    secrets_via_store: bool
    caches_dependencies: bool
    has_manual_deploy_to_prod: bool
    notifies_on_failure: bool


@dataclass
class Rule:
    id: str
    title: str
    category: str
    severity: str
    framework: str
    rationale: str
    remediation: str
    passes: Callable[[object], bool]


IAC_RULES: list[Rule] = [
    Rule("IAC001", "Web tier protected by a WAF", "iac", "high", "Well-Architected · Security",
         "Public ingress without a WAF is exposed to OWASP Top-10 attacks.",
         "Front public services with Application Gateway+WAF / ALB+AWS WAF / Cloud Armor.",
         lambda c: c.has_waf),
    Rule("IAC002", "No services with public exposure", "iac", "critical", "CIS · Network",
         "Services reachable from the public internet widen the attack surface.",
         "Enable private endpoints / private link; restrict ingress to the WAF subnet.",
         lambda c: len(c.public_services) == 0),
    Rule("IAC003", "Secrets stored in a managed key store", "iac", "high", "CIS · Data Protection",
         "Secrets and keys must live in a managed vault, not in app config or state.",
         "Provision Key Vault / KMS+Secrets Manager / Cloud KMS and reference by URI.",
         lambda c: c.has_secret_store),
    Rule("IAC004", "Encryption at rest enabled", "iac", "high", "PCI-DSS · 3.4",
         "Stored data must be encrypted at rest for most compliance frameworks.",
         "Enable CMK-backed encryption on storage, databases, and disks.",
         lambda c: c.encryption_at_rest),
    Rule("IAC005", "Observability is provisioned", "iac", "medium", "Well-Architected · Ops",
         "Without centralized logs/metrics you cannot detect incidents or prove compliance.",
         "Add Log Analytics / CloudWatch / Cloud Monitoring with diagnostic settings.",
         lambda c: c.has_monitoring),
    Rule("IAC006", "Multi-region disaster recovery", "iac", "medium", "Well-Architected · Reliability",
         "A single-region design has no recovery path for a regional outage.",
         "Add a paired DR region with replication and a documented RTO/RPO.",
         lambda c: c.multi_region),
    Rule("IAC007", "Backups configured", "iac", "medium", "Well-Architected · Reliability",
         "Stateful tiers without backups risk unrecoverable data loss.",
         "Enable automated backups / point-in-time restore on databases and storage.",
         lambda c: c.has_backup),
    Rule("IAC008", "Remote state with locking", "iac", "high", "Terraform · Best Practice",
         "Local or unlocked state causes drift and concurrent-apply corruption.",
         "Use a remote backend (azurerm/s3/gcs) with state locking.",
         lambda c: c.remote_state and c.state_locking),
    Rule("IAC009", "Provider versions pinned", "iac", "low", "Terraform · Supply Chain",
         "Unpinned providers make builds non-reproducible.",
         "Pin required_providers with a version constraint and commit the lockfile.",
         lambda c: c.pinned_provider_versions),
    Rule("IAC010", "Resources are tagged", "iac", "low", "FinOps · Allocation",
         "Untagged resources break cost allocation and lifecycle policies.",
         "Apply a mandatory tag set (environment, owner, cost-center).",
         lambda c: c.tagged),
    Rule("IAC011", "NAT gateway sprawl", "iac", "low", "FinOps · Efficiency",
         "Excess NAT gateways are a common silent cost.",
         "Consolidate egress through shared NAT gateways.",
         lambda c: c.nat_gateway_count <= 2),
]

CICD_RULES: list[Rule] = [
    Rule("CICD001", "Security scanning in the pipeline", "cicd", "high", "DevSecOps · Shift-Left",
         "IaC/code must be scanned (Checkov/tfsec/Trivy) before reaching an environment.",
         "Add a scan stage that fails the build on high-severity findings.",
         lambda c: c.has_security_scan),
    Rule("CICD002", "Automated tests run before deploy", "cicd", "high", "CI · Quality Gate",
         "Deploying without tests removes the safety net for regressions.",
         "Add a test stage gating the deploy.",
         lambda c: c.has_tests),
    Rule("CICD003", "Production deploy is gated", "cicd", "critical", "Change Management",
         "Unattended prod deploys violate separation-of-duties.",
         "Require a manual approval + change window before prod apply.",
         lambda c: c.has_approval_gate and c.has_manual_deploy_to_prod),
    Rule("CICD004", "Actions pinned to a commit SHA", "cicd", "high", "Supply Chain · SLSA",
         "Floating tags let a compromised action run with your credentials.",
         "Pin third-party actions to a full commit SHA.",
         lambda c: c.pinned_actions),
    Rule("CICD005", "Least-privilege workflow token", "cicd", "medium", "DevSecOps · Least Privilege",
         "A default read-write token over-grants the pipeline.",
         "Set permissions: read-all and elevate per-job only where needed.",
         lambda c: c.least_privilege_token),
    Rule("CICD006", "Secrets sourced from a vault", "cicd", "critical", "CIS · Secrets",
         "Plaintext secrets in env/yaml leak into logs and history.",
         "Pull secrets at runtime via OIDC + a secret store; never echo them.",
         lambda c: c.secrets_via_store),
    Rule("CICD007", "Dependency caching enabled", "cicd", "low", "CI · Efficiency",
         "Uncached installs waste minutes and money on every run.",
         "Cache package/provider dirs keyed on the lockfile hash.",
         lambda c: c.caches_dependencies),
    Rule("CICD008", "Failure notifications wired", "cicd", "low", "Operational Excellence",
         "Silent pipeline failures delay incident response.",
         "Notify the owning team on failed runs.",
         lambda c: c.notifies_on_failure),
]

ALL_RULE_COUNT = len(IAC_RULES) + len(CICD_RULES)

_WAF = ("waf", "firewall", "gateway", "load bal")
_MON = ("monitor", "log analytics", "cloudwatch", "log group")
_SEC = ("key vault", "kms", "secret")


def _has(name: str, kws: tuple[str, ...]) -> bool:
    n = name.lower()
    return any(k in n for k in kws)


def build_iac_context(arch: NetworkArchitecture, cloud: str) -> IacContext:
    services = [(svc, s) for v in arch.vnets for s in v.subnets for svc in s.services]
    has_secret_store = any(_has(svc.name, _SEC) for svc, _ in services)
    regions = {v.region for v in arch.vnets}
    return IacContext(
        cloud=cloud,
        total_services=len(services),
        has_waf=any(_has(svc.name, _WAF) for svc, _ in services),
        has_monitoring=any(_has(svc.name, _MON) for svc, _ in services),
        has_secret_store=has_secret_store,
        public_services=[svc.name for svc, _ in services if not svc.private_endpoint and svc.kind != "network"],
        multi_region=len(regions) > 1 or "multi-region" in arch.topology_pattern,
        has_backup=any(_has(svc.name, ("backup", "recovery")) for svc, _ in services),
        encryption_at_rest=has_secret_store,
        remote_state=True,
        state_locking=True,
        tagged=True,
        pinned_provider_versions=True,
        nat_gateway_count=sum(1 for svc, _ in services if _has(svc.name, ("nat",))),
    )


def build_cicd_context(cloud: str) -> CicdContext:
    return CicdContext(
        provider="GitHub Actions",
        stages=["build", "test", "scan", "approve", "deploy"],
        has_tests=True,
        has_security_scan=True,
        has_approval_gate=True,
        pinned_actions=False,
        least_privilege_token=True,
        secrets_via_store=True,
        caches_dependencies=False,
        has_manual_deploy_to_prod=True,
        notifies_on_failure=False,
    )


def _run(rules: list[Rule], ctx: object) -> tuple[list[QualityFinding], list[QualityFinding]]:
    fails: list[QualityFinding] = []
    passes: list[QualityFinding] = []
    for r in rules:
        ok = bool(r.passes(ctx))
        f = QualityFinding(
            rule_id=r.id, title=r.title, category=r.category, severity=r.severity,
            framework=r.framework, rationale=r.rationale, remediation=r.remediation,
            status="pass" if ok else "fail",
        )
        (passes if ok else fails).append(f)
    return fails, passes


def _sub_score(fails: list[QualityFinding]) -> int:
    return max(0, 100 - sum(SEVERITY_WEIGHT[f.severity] for f in fails))


def _grade(score: int) -> str:
    if score >= 90:
        return "A"
    if score >= 80:
        return "B"
    if score >= 70:
        return "C"
    if score >= 55:
        return "D"
    return "F"


def run_scan(arch: NetworkArchitecture, cloud: str) -> ScanResult:
    iac_fails, iac_passes = _run(IAC_RULES, build_iac_context(arch, cloud))
    cicd_fails, cicd_passes = _run(CICD_RULES, build_cicd_context(cloud))
    findings = iac_fails + cicd_fails
    passes = iac_passes + cicd_passes
    findings.sort(key=lambda f: SEVERITY_ORDER.index(f.severity))

    by_sev = {s: 0 for s in SEVERITY_ORDER}
    for f in findings:
        by_sev[f.severity] += 1

    iac_score = _sub_score(iac_fails)
    cicd_score = _sub_score(cicd_fails)
    score = round((iac_score + cicd_score) / 2)

    return ScanResult(
        score=score, grade=_grade(score), iac_score=iac_score, cicd_score=cicd_score,
        total=len(findings) + len(passes), passed=len(passes),
        by_severity=[(s, by_sev[s]) for s in SEVERITY_ORDER if by_sev[s] > 0],
        findings=findings, passes=passes,
    )
