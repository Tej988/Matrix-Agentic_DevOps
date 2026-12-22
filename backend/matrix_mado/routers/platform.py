"""Platform operational-data HTTP surface — mounted under /api/platform.

    GET /api/platform/deployments    → recent deployments
    GET /api/platform/drift          → drift findings
    GET /api/platform/repositories   → onboarded repos + quality
    GET /api/platform/operations     → service health + incidents

Mock-backed for now (no DB, no LLM) — a broken integration here can't affect the
rest of the platform. The frontend GitOps/Operations modules fetch from here and
fall back to local data when the backend is offline.
"""
from __future__ import annotations

from fastapi import APIRouter

from ..modules.platform.schemas import (
    Deployment,
    DriftItem,
    Incident,
    OperationsSummary,
    Repository,
    ServiceHealth,
)

router = APIRouter(prefix="/api/platform", tags=["platform"])


@router.get("/deployments", response_model=list[Deployment])
def deployments() -> list[Deployment]:
    return [
        Deployment(id="d-318", env="PROD", status="success", version="v126", when="2h ago", by="gitops-agent"),
        Deployment(id="d-319", env="STAGING", status="running", version="v127", when="now", by="gitops-agent"),
        Deployment(id="d-317", env="DEV", status="success", version="v127", when="20m ago", by="deploy-agent"),
        Deployment(id="d-316", env="PROD", status="failed", version="v125", when="1d ago", by="deploy-agent"),
    ]


@router.get("/drift", response_model=list[DriftItem])
def drift() -> list[DriftItem]:
    return [
        DriftItem(resource="aks-prod / node-pool", type="Terraform", detail="Scaled to 6 nodes out-of-band (IaC: 3)", severity="medium"),
        DriftItem(resource="payments-rg / NSG rule", type="Security", detail="Inbound 0.0.0.0/0:22 added manually", severity="high"),
        DriftItem(resource="argocd / app-of-apps", type="Kubernetes", detail="Live replicas=5, manifest=3", severity="low"),
    ]


@router.get("/repositories", response_model=list[Repository])
def repositories() -> list[Repository]:
    return [
        Repository(name="payments-platform/infra", provider="GitHub", branch="main", score=86, last_scan="4m ago", status="warning"),
        Repository(name="payments-platform/services", provider="GitHub", branch="main", score=92, last_scan="12m ago", status="passing"),
        Repository(name="data-platform/databricks", provider="Azure Repos", branch="main", score=71, last_scan="1h ago", status="warning"),
        Repository(name="landing-zone/terraform", provider="GitLab", branch="main", score=64, last_scan="3h ago", status="failing"),
    ]


@router.get("/operations", response_model=OperationsSummary)
def operations() -> OperationsSummary:
    return OperationsSummary(
        services=[
            ServiceHealth(name="api-gateway", health="healthy", latency="42ms", error_rate="0.02%", slo=99.98),
            ServiceHealth(name="aks-workload", health="healthy", latency="88ms", error_rate="0.11%", slo=99.95),
            ServiceHealth(name="payments-svc", health="degraded", latency="310ms", error_rate="1.4%", slo=99.40),
            ServiceHealth(name="data-pipeline", health="healthy", latency="—", error_rate="0.00%", slo=99.90),
            ServiceHealth(name="redis-cache", health="healthy", latency="3ms", error_rate="0.00%", slo=99.99),
        ],
        incidents=[
            Incident(id="INC-482", title="Elevated latency on payments-svc", sev="SEV2", status="investigating", rca="AI: connection-pool exhaustion under load spike"),
            Incident(id="INC-479", title="Drift: prod node pool scaled manually", sev="SEV3", status="mitigated", rca="AI: reconcile PR opened (#214)"),
        ],
    )
