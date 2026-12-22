// Deterministic stand-in for the AI Review Engine. Derives architecture-aware,
// policy-aware review findings + remediations from the NetworkArchitecture —
// the same shapes a real LLM (Claude via the matrix_mado backend) would return.
// Mirrors the spec's example findings ("AKS lacks workload identity", etc.).
import type { Cloud, NetworkArchitecture } from "../../components/arch-editor/types";
import { lookupStencil } from "../../components/arch-editor/stencil-catalog";
import type { QualitySeverity } from "./rules";

export type ReviewDomain = "security" | "terraform" | "cicd" | "kubernetes" | "databricks" | "maintainability" | "reliability";

export interface AiFinding {
  id: string;
  title: string;
  detail: string;
  domain: ReviewDomain;
  severity: QualitySeverity;
  recommendation: string;
  autoFixable: boolean;
}

const has = (arch: NetworkArchitecture, ...keys: string[]) => {
  const set = new Set(keys);
  return arch.vnets.some((v) => v.subnets.some((s) => s.services.some((svc) => {
    const k = lookupStencil(svc.name)?.key ?? svc.name.toLowerCase();
    return set.has(k) || keys.some((kw) => svc.name.toLowerCase().includes(kw));
  })));
};

export function aiReview(arch: NetworkArchitecture, _cloud: Cloud): AiFinding[] {
  const f: AiFinding[] = [];
  const services = arch.vnets.flatMap((v) => v.subnets.flatMap((s) => s.services));
  const publicSvc = services.find((s) => !s.private_endpoint && s.kind !== "network");
  const regions = new Set(arch.vnets.map((v) => v.region));

  if (has(arch, "aks", "eks", "gke")) {
    f.push({ id: "AI-K8S-1", title: "Kubernetes cluster lacks workload identity", domain: "kubernetes", severity: "high",
      detail: "The managed cluster authenticates with a shared service principal / node IAM role rather than per-workload federated identity.",
      recommendation: "Enable workload identity (Azure WI / IRSA / GKE WI) and bind each workload to a least-privilege identity.", autoFixable: true });
    f.push({ id: "AI-K8S-2", title: "Deployments lack liveness/readiness probes", domain: "kubernetes", severity: "medium",
      detail: "Without probes, the scheduler can route traffic to unhealthy pods and won't restart wedged containers.",
      recommendation: "Add liveness + readiness probes and resource requests/limits to every Deployment.", autoFixable: true });
  }
  if (publicSvc) {
    f.push({ id: "AI-SEC-1", title: `“${publicSvc.name}” is publicly reachable`, domain: "security", severity: "critical",
      detail: "A data/compute service without a private endpoint is exposed to the public internet.",
      recommendation: "Add a private endpoint / private link and restrict ingress to the WAF subnet.", autoFixable: true });
  }
  if (!has(arch, "key_vault", "kms", "cloud_kms")) {
    f.push({ id: "AI-TF-1", title: "Terraform hardcodes secrets / lacks a key store", domain: "terraform", severity: "high",
      detail: "No managed key store is present; secrets risk being committed to state or variables.",
      recommendation: "Provision a Key Vault/KMS module and reference secrets by URI via data sources.", autoFixable: true });
  }
  if (regions.size < 2 && !arch.topology_pattern.includes("multi-region")) {
    f.push({ id: "AI-REL-1", title: "Single-region design — no DR path", domain: "reliability", severity: "medium",
      detail: "A regional outage would take the whole platform down; there is no paired region.",
      recommendation: "Add a DR region with async replication and a documented RTO/RPO.", autoFixable: false });
  }
  f.push({ id: "AI-CICD-1", title: "Deployment pipeline has no rollback stage", domain: "cicd", severity: "medium",
    detail: "The pipeline promotes forward only; a bad prod apply has no automated revert.",
    recommendation: "Add a rollback job that re-applies the last-known-good plan on failed smoke tests.", autoFixable: true });
  if (has(arch, "databricks")) {
    f.push({ id: "AI-DBX-1", title: "Databricks lacks Unity Catalog governance", domain: "databricks", severity: "high",
      detail: "The workspace has no Unity Catalog metastore — no central lineage, access control, or audit.",
      recommendation: "Attach a Unity Catalog metastore and migrate tables to managed catalogs.", autoFixable: false });
  }
  if (has(arch, "data_factory")) {
    f.push({ id: "AI-ADF-1", title: "ADF linked services use inline credentials", domain: "security", severity: "high",
      detail: "Linked services should reference Key Vault secrets, not embed connection strings.",
      recommendation: "Switch linked-service auth to Key Vault references + managed identity.", autoFixable: true });
  }
  f.push({ id: "AI-MNT-1", title: "Network module could be parameterized further", domain: "maintainability", severity: "low",
    detail: "Subnet definitions are partially repeated; a for_each map improves maintainability.",
    recommendation: "Drive subnets from a single map(object) variable in the network module.", autoFixable: true });

  return f;
}
