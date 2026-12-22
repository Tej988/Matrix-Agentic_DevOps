"""The Supervisor agent: decompose a prompt into a delegated plan, and (when
Foundry is up) coordinate the worker agents into an explainable workflow.

The workers are the existing agents agents — called directly here and wrapped
per-step so one failing agent degrades to a 'partial' workflow rather than taking
the whole run down (matches the platform's graceful-degradation principle)."""
from __future__ import annotations

import structlog

from .schemas import ExecutionPlan, TaskContract, WorkflowResult, WorkflowStep

log: structlog.stdlib.BoundLogger = structlog.get_logger()


def _has(s: str, *kw: str) -> bool:
    return any(k in s for k in kw)


def plan(prompt: str, cloud: str) -> ExecutionPlan:
    """Deterministic decomposition — always works (no LLM)."""
    s = prompt.lower()
    constraints = {
        "pci": _has(s, "pci", "payment", "bank", "card"),
        "private_networking": _has(s, "private", "no public", "internal only"),
        "multi_region_dr": _has(s, "dr", "disaster", "multi-region", "multi region", "ha", "resilient"),
        "kubernetes": _has(s, "k8s", "kubernetes", "aks", "eks", "gke", "container"),
        "databricks": _has(s, "databricks", "lakehouse", "unity catalog"),
        "data_factory": _has(s, "adf", "data factory"),
    }
    tasks = [
        TaskContract(task_type="requirement_extraction", agent="requirement_agent",
                     description="Extract a structured engineering spec from the brief.", constraints=constraints),
        TaskContract(task_type="architecture_generation", agent="architecture_agent",
                     description="Design the cloud topology, networking, and HA/DR posture.",
                     depends_on=["requirement_extraction"], constraints=constraints),
        TaskContract(task_type="governance_validation", agent="governance_agent",
                     description="Inject CAF + security controls + tagging + policy-as-code.",
                     depends_on=["architecture_generation"], constraints=constraints),
        TaskContract(task_type="terraform_generation", agent="terraform_agent",
                     description="Generate modular Terraform with providers + remote state.",
                     depends_on=["architecture_generation"], constraints=constraints),
        TaskContract(task_type="pipeline_generation", agent="pipeline_agent",
                     description="Generate CI/CD with security scanning, approvals, and rollback.",
                     depends_on=["terraform_generation"], constraints=constraints),
        TaskContract(task_type="gitops_setup", agent="gitops_agent",
                     description="Define the branching strategy and PR-based environment promotion.",
                     depends_on=["pipeline_generation"], constraints=constraints),
    ]
    rationale = ["Supervisor decomposed the objective into an engineering-org workflow."]
    if constraints["pci"]:
        rationale.append("PCI detected → private networking, encryption, and segmentation enforced by the governance agent.")
    if constraints["multi_region_dr"]:
        rationale.append("DR/HA detected → architecture agent will produce a multi-region hub-spoke topology.")
    if constraints["kubernetes"]:
        rationale.append("Kubernetes detected → workload identity + private API server recommended.")
    if constraints["databricks"]:
        rationale.append("Databricks detected → Unity Catalog governance added to the plan.")
    return ExecutionPlan(objective=prompt.strip(), cloud=cloud, constraints=constraints, tasks=tasks, rationale=rationale)


def run(prompt: str, cloud: str) -> WorkflowResult:
    """Execute the worker agents in dependency order (needs Foundry)."""
    # Local imports keep this module importable even if an agent module is
    # mid-refactor, and avoid any router import cycle.
    from ..agents.agents.branching import generate_branching_strategy
    from ..agents.agents.cicd import generate_cicd_bundle
    from ..agents.agents.iac import generate_iac_bundle
    from ..agents.agents.intent import extract_intent
    from ..agents.agents.network import generate_network_architecture
    from ..agents.agents.policy import generate_policy_bundle

    steps: list[WorkflowStep] = []
    trace: list[str] = ["supervisor: decomposing prompt into engineering tasks"]
    total = 0.0
    brief = f"Target cloud: {cloud}. {prompt.strip()}"

    try:
        spec, usage = extract_intent(brief)
        total += float(getattr(usage, "cost_usd", 0.0))
        steps.append(WorkflowStep(agent="requirement_agent", task_type="requirement_extraction",
                                  status="completed", summary="Structured spec extracted from the brief.",
                                  cost_usd=round(float(getattr(usage, "cost_usd", 0.0)), 4)))
        trace.append("requirement_agent: spec ready")
    except Exception as e:
        log.warning("orchestration.intent.failed", error=str(e)[:200])
        return WorkflowResult(
            objective=prompt.strip(), cloud=cloud,
            steps=[WorkflowStep(agent="requirement_agent", task_type="requirement_extraction", status="failed", summary=str(e)[:160])],
            trace=[*trace, "requirement_agent: failed — is Foundry configured (MADO_LLM_PROVIDER)?"],
            total_cost_usd=round(total, 4), status="failed",
        )

    workers = [
        ("architecture_agent", "architecture_generation", generate_network_architecture, "Cloud topology + networking designed."),
        ("governance_agent", "governance_validation", generate_policy_bundle, "Policy-as-code + governance controls generated."),
        ("terraform_agent", "terraform_generation", generate_iac_bundle, "Modular Terraform generated."),
        ("pipeline_agent", "pipeline_generation", generate_cicd_bundle, "CI/CD pipeline (scan + approvals + rollback) generated."),
        ("gitops_agent", "gitops_setup", generate_branching_strategy, "Branching + GitOps promotion strategy generated."),
    ]
    status = "ready"
    for agent, task_type, func, ok_summary in workers:
        try:
            _, usage = func(spec)
            cost = float(getattr(usage, "cost_usd", 0.0))
            total += cost
            steps.append(WorkflowStep(agent=agent, task_type=task_type, status="completed", summary=ok_summary, cost_usd=round(cost, 4)))
            trace.append(f"{agent}: {task_type} completed")
        except Exception as e:
            log.warning("orchestration.worker.failed", agent=agent, error=str(e)[:200])
            steps.append(WorkflowStep(agent=agent, task_type=task_type, status="failed", summary=str(e)[:160]))
            trace.append(f"{agent}: {task_type} failed")
            status = "partial"

    return WorkflowResult(objective=prompt.strip(), cloud=cloud, steps=steps, trace=trace, total_cost_usd=round(total, 4), status=status)
