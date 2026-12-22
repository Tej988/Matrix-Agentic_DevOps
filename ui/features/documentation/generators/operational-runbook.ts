// Operational Runbook. The day-2 playbook for the architecture —
// daily checks, deploy + rollback procedures, common issues that have
// actually bitten this codebase, and an escalation placeholder.
//
// The "Common issues" section deliberately lists real things from
// Matrix's recent history (storage account name collision, RBAC
// propagation lag, Databricks subnet delegation, ADLS Gen2 data-plane
// RBAC). They are the bugs that today only surface on `terraform
// apply` or first-run smoke testing — explicit here so an operator
// sees them before hitting them.

import type { Cloud, NetworkArchitecture } from "../../../components/arch-editor/types";
import { CLOUD_TERMS, listRegions } from "./cloud-terms";

export function generateOperationalRunbook(
  arch: NetworkArchitecture,
  cloud: Cloud,
  projectName: string,
  archName: string,
): string {
  const terms = CLOUD_TERMS[cloud];
  const regions = listRegions(arch.vnets);
  const out: string[] = [];

  out.push(`# Operational Runbook — ${projectName} / ${archName}`);
  out.push("");
  out.push(`**Cloud:** ${terms.displayName} · **Regions:** ${regions.join(", ") || "(none)"} · **${terms.network}s:** ${arch.vnets.length}`);
  out.push("");
  out.push(`This runbook covers day-2 operations for ${projectName}. All cloud-mutating steps execute via the Matrix Approval Inbox per ADR-002; nothing in this document bypasses that gate.`);
  out.push("");

  // 1. Daily checks.
  out.push("## 1. Daily checks");
  out.push("");
  out.push(`Each item is a five-minute check; run them at the start of shift.`);
  out.push("");
  out.push(`- **Compute health.** ${terms.monitoring} → service health view. Look for unhealthy nodes, restart loops, autoscale events outside expected band.`);
  out.push(`- **Storage capacity.** Storage account / S3 bucket free-space alarms. Flag anything above 80% utilisation.`);
  out.push(`- **Log ingestion rate.** ${terms.monitoring} ingestion volume per workspace; sudden 2x spikes usually mean a chatty new emitter or a malformed log retry storm.`);
  out.push(`- **Cost anomaly.** Cost & FinOps module — daily-spend vs 7-day rolling mean. Investigate anything >25% above the trend.`);
  out.push(`- **Approval Inbox.** Pending approvals older than 1 business hour. Escalate stale items to the owning agent's team.`);
  out.push(`- **Drift.** GitOps & Deployment → Drift panel. Any drift row → open a reconcile PR via the panel's "Reconcile" action.`);
  out.push("");

  // 2. Deploy procedure.
  out.push("## 2. Deploy procedure");
  out.push("");
  out.push(`Matrix deploys via the Infra Agent or the Push-to-Git flow; either path lands in Approvals before any cloud write happens.`);
  out.push("");
  out.push(`1. **Stage the change.** Edit the architecture in Architecture Studio. Re-run Code Quality (left rail → Code Quality). All high-severity findings must clear.`);
  out.push(`2. **Lock the architecture.** Studio header → "Lock Architecture". This freezes the canvas + opens the deployment tile.`);
  out.push(`3. **Pick a deploy mode.** Push to Git (PR-based) for production. Infra Agent direct for sandbox / POC.`);
  out.push(`4. **Approval Inbox.** The deploy request appears in \`/approvals\`. Reviewer clicks Approve; the Infra Agent executes the apply.`);
  out.push(`5. **Watch the run.** Deployments page → expand the row to see the live apply log + plan diff + auto-generated Deploy Report.`);
  out.push(`6. **Verify.** Smoke-test the new resources via the verification script attached to the change (or run an ad-hoc \`curl\` against the new endpoint).`);
  out.push("");

  // 3. Common issues.
  out.push("## 3. Common issues");
  out.push("");

  if (cloud === "azure") {
    out.push(`- **Storage account name collision.** Azure storage account names share a global namespace and must be 3–24 lowercase alphanumeric chars. Run the Terraform Scan in Code Quality before applying; the storage-account-naming rule fires on bad casing/length.`);
    out.push(`- **RBAC propagation.** Role assignments via the control plane take 30–90 seconds to propagate. If an immediate downstream step (e.g. a deployment reading from Key Vault) fails with 403, retry after 60s before declaring a real failure.`);
    out.push(`- **Subnet delegation for Databricks.** A Databricks workspace requires two delegated subnets (public + private), each with the \`Microsoft.Databricks/workspaces\` delegation. Missing delegation surfaces only on workspace creation. The Studio's resource schema enforces this, but third-party-imported architectures may not.`);
    out.push(`- **ADLS Gen2 data-plane RBAC.** Storage Blob Data Contributor on the storage account does NOT cover ABFS filesystem reads. Operators need both control-plane RBAC (Storage Account Contributor) AND data-plane RBAC (Storage Blob Data Contributor) for the same identity on the container.`);
    out.push(`- **Resource Group region drift.** A Resource Group can hold resources from multiple regions, but operations that resolve "the RG's region" (e.g. policy assignment scope) pin to the RG's own region. Don't mix regions inside one RG unless you have to.`);
  } else if (cloud === "aws") {
    out.push(`- **S3 bucket name collision.** S3 bucket names share a global namespace and are immutable. The Code Quality Terraform scan catches dotted/uppercased names.`);
    out.push(`- **IAM propagation.** Policy attachments are eventually consistent. A new role used immediately can fail with AccessDenied; retry after 30–60s before treating as fatal.`);
    out.push(`- **VPC endpoint route table coverage.** Gateway endpoints (S3, DynamoDB) require route-table entries on EVERY subnet that should use them. Missing entries silently fall back to the NAT gateway path — and you pay for egress.`);
    out.push(`- **KMS grants vs key policies.** A grant overrides the key policy for the specific action+grantee; key-policy denies still trump everything except the root account. When debugging a KMS access issue, check both layers.`);
    out.push(`- **Security Group circular references.** SG A → SG B → SG A is permitted but creates a "stuck" delete state — you must remove one of the rules before either SG can be destroyed.`);
  } else {
    out.push(`- **Global resource naming.** Cloud-native global namespaces (storage, DNS, project ids) collide silently — re-check naming before deploys.`);
    out.push(`- **IAM propagation lag.** Role bindings take seconds to propagate; retry transient AccessDenied responses before treating as fatal.`);
    out.push(`- **Subnet-bound service requirements.** Managed services often require dedicated subnets with specific delegations or service-attached configurations.`);
  }
  out.push("");

  // 4. Rollback procedure.
  out.push("## 4. Rollback procedure");
  out.push("");
  out.push(`Rollback in Matrix = a destroy-or-revert action that ALSO goes through the Approval Inbox. There is no "undo" button outside that flow.`);
  out.push("");
  out.push(`1. **Identify the failed change.** Deployments page → the FAILED row. Note its \`approvalId\`.`);
  out.push(`2. **Open the deploy report.** Expanded row → "Deploy Report". Confirm the apply log shows the partial-apply boundary (which resources committed before the failure).`);
  out.push(`3. **Fire a destroy.** \`POST /api/approvals/{id}/destroy\` (or the "Destroy" button on the Deploy Report). This creates a NEW approval for the destroy plan and posts it to the inbox.`);
  out.push(`4. **Approve the destroy.** A reviewer (must NOT be the originator for PROD) clicks Approve.`);
  out.push(`5. **Verify clean state.** Re-open the Deploy Report — the destroy run's apply log must end in \`Destroy complete!\` and the affected resources must be absent from the cloud console.`);
  out.push(`6. **Open a fix PR.** Use the architecture diff from the failed plan as the starting point. Re-deploy via the standard procedure.`);
  out.push("");

  // 5. Escalation.
  out.push("## 5. Escalation");
  out.push("");
  out.push(`| Tier | Role | Trigger | Contact |`);
  out.push(`|---|---|---|---|`);
  out.push(`| L1 | On-call SRE | Any pager alert, daily-check anomaly | _(populate per-team)_ |`);
  out.push(`| L2 | Platform owner | L1 cannot resolve in 30 min | _(populate per-team)_ |`);
  out.push(`| L3 | Cloud architect | Capacity / topology change required | _(populate per-team)_ |`);
  out.push(`| Vendor | ${terms.displayName} support | Provider-side outage suspected | _(populate per-team)_ |`);
  out.push("");
  out.push(`> Contacts intentionally left as placeholders — each project should fill them in at onboarding.`);
  out.push("");

  return out.join("\n");
}
