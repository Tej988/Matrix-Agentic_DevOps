// Disaster Recovery Runbook. Targets are derived from the
// architecture's structural signal:
//
//   • multi-region   → multi-region active/active or active/passive
//                       RTO/RPO are tighter; failover steps assume
//                       paired regions and cross-region replication.
//   • single region  → lead the document with a WARNING. No automated
//                       failover possible; failover means "rebuild the
//                       same stack in a paired region from IaC". Add
//                       a paired DR region to fix.
//
// We do NOT invent specific RTO numbers; we present realistic ranges
// per posture and let the operator dial them in.

import type { Cloud, NetworkArchitecture } from "../../../components/arch-editor/types";
import { CLOUD_TERMS, listRegions } from "./cloud-terms";

export function generateDrRunbook(
  arch: NetworkArchitecture,
  cloud: Cloud,
  projectName: string,
  archName: string,
): string {
  const terms = CLOUD_TERMS[cloud];
  const regions = listRegions(arch.vnets);
  const multiRegion = regions.length >= 2;
  const out: string[] = [];

  out.push(`# Disaster Recovery Runbook — ${projectName} / ${archName}`);
  out.push("");
  out.push(`**Cloud:** ${terms.displayName} · **Regions:** ${regions.join(", ") || "(none)"} · **Posture:** ${multiRegion ? "multi-region" : "single-region"}`);
  out.push("");

  if (!multiRegion) {
    out.push(`> **WARNING — single-region architecture.** This architecture has no paired DR region. Region-level outages cannot be failed over automatically. The recovery path is rebuild-from-IaC in a paired region, which has a multi-hour RTO. Add a paired region to bring RTO into the minutes range.`);
    out.push("");
  }

  // 1. RTO / RPO.
  out.push("## 1. RTO / RPO targets");
  out.push("");
  if (multiRegion) {
    out.push(`Multi-region architecture detected — targets below assume active/passive with cross-region replication for stateful services.`);
    out.push("");
    out.push(`| Tier | RTO | RPO | Service examples |`);
    out.push(`|---|---|---|---|`);
    out.push(`| Critical (Tier 0) | 15 min | 5 min | Public API gateways, identity, payment writers |`);
    out.push(`| Important (Tier 1) | 1 hour | 15 min | Workload compute, primary databases |`);
    out.push(`| Standard (Tier 2) | 4 hours | 1 hour | Analytics, batch jobs, internal tooling |`);
    out.push(`| Archive (Tier 3) | 24 hours | 24 hours | Cold storage, audit archives |`);
  } else {
    out.push(`Single-region architecture — RTO/RPO assume rebuild-from-IaC in a paired region.`);
    out.push("");
    out.push(`| Tier | RTO | RPO | Notes |`);
    out.push(`|---|---|---|---|`);
    out.push(`| Critical | 4–8 hours | depends on backup cadence | IaC re-apply + data restore from cross-region backups |`);
    out.push(`| Standard | 8–24 hours | depends on backup cadence | Same path, lower priority queue |`);
    out.push("");
    out.push(`> Targets in the minutes range are not achievable until a paired region is added.`);
  }
  out.push("");

  // 2. Failure scenarios.
  out.push("## 2. Failure scenarios");
  out.push("");
  out.push(`The runbook covers three scenarios. Each lists the detection signal + the response branch to use in section 3.`);
  out.push("");
  out.push(`- **Region outage** — ${terms.displayName} status page shows a regional incident OR ${terms.monitoring} reports total loss of platform metrics for the region. Response: §3.1.`);
  out.push(`- **Availability zone outage** — a single AZ in the active region is impaired; multi-AZ services continue, single-AZ services degrade. Response: §3.2.`);
  out.push(`- **Single resource failure** — one workload or stateful service is unhealthy (data corruption, config drift, expired cert, exhausted quota). Response: §3.3.`);
  out.push("");

  // 3. Failover steps.
  out.push("## 3. Failover steps");
  out.push("");

  out.push(`### 3.1 Region outage`);
  out.push("");
  if (multiRegion) {
    out.push(`1. **Confirm.** ${terms.displayName} status page + ${terms.monitoring} — ensure the failure is regional, not workload.`);
    out.push(`2. **Declare incident.** Operations module → "Declare incident" with severity SEV-1.`);
    out.push(`3. **Promote replicas.** Stateful services in the standby region: promote DB replicas to primary. Recordkeep the promotion timestamp for the post-mortem.`);
    out.push(`4. **Flip DNS / load balancer.** Traffic Manager (Azure) / Route 53 (AWS) — update the active endpoint to the standby region.`);
    out.push(`5. **Validate.** Run the smoke-test suite against the standby endpoint. ALL must pass before declaring the failover complete.`);
    out.push(`6. **Communicate.** Status page + customer comms with the new region's expected behaviour (e.g. modest latency increase).`);
  } else {
    out.push(`1. **Confirm.** Same as multi-region, but recognise that no warm standby exists.`);
    out.push(`2. **Declare incident.** Operations module → SEV-1.`);
    out.push(`3. **Provision a new region.** Architecture Studio → duplicate the architecture → set region to the paired region. Lock + deploy via Approval Inbox.`);
    out.push(`4. **Restore data.** Restore stateful services from the latest cross-region backups. Document the RPO actually achieved.`);
    out.push(`5. **Flip DNS.** Same step as multi-region but with the new region's endpoints.`);
    out.push(`6. **Validate + communicate.** Same as multi-region.`);
  }
  out.push("");

  out.push(`### 3.2 Availability zone outage`);
  out.push("");
  out.push(`1. **Verify multi-AZ coverage.** Confirm the affected service was deployed across multiple AZs. The Studio's resource form surfaces AZ count.`);
  out.push(`2. **Auto-recovery.** ${terms.displayName}'s managed services drain unhealthy AZs automatically; no operator action needed for compute behind a load balancer.`);
  out.push(`3. **Single-AZ services.** Stateful services pinned to one AZ (e.g. self-managed databases) require failover to the read replica in another AZ. Follow the service's failover doc.`);
  out.push(`4. **Validate** + monitor recovery via ${terms.monitoring} health checks.`);
  out.push("");

  out.push(`### 3.3 Single-resource failure`);
  out.push("");
  out.push(`1. **Triage.** Operations module → the incident card. Confirm the affected resource + the symptom (5xx rate, RTT spike, data integrity error).`);
  out.push(`2. **Apply runbook.** If the resource type has a dedicated runbook, execute it. Otherwise: restart → restore from snapshot → rebuild from IaC, in that order.`);
  out.push(`3. **Verify** the resource is healthy + the upstream traffic recovers.`);
  out.push(`4. **Post-incident.** Write up the RCA in the Deploy Report or Operations incident page.`);
  out.push("");

  // 4. Failback.
  out.push("## 4. Failback procedure");
  out.push("");
  if (multiRegion) {
    out.push(`Failback after a region outage is intentionally manual — automated failback can cause split-brain when the original region recovers mid-cutover.`);
    out.push("");
    out.push(`1. **Confirm the original region is healthy.** ${terms.displayName} status page + 24h soak of platform metrics.`);
    out.push(`2. **Re-establish replication.** Configure the original region's stateful services as new replicas of the (now-promoted) standby primaries.`);
    out.push(`3. **Wait for replication lag = 0.** Do not proceed until lag is exactly zero AND has been zero for at least 15 minutes.`);
    out.push(`4. **Quiet hours.** Schedule the failback for a low-traffic window. Customer comms 24h ahead.`);
    out.push(`5. **Cutover.** Promote the original region's replicas back to primary; flip DNS back; demote the failover region to replica.`);
    out.push(`6. **Soak.** Watch for 4 hours before closing the incident.`);
  } else {
    out.push(`Failback in a single-region architecture means destroying the temporary standby once the original region is healthy. Steps:`);
    out.push("");
    out.push(`1. **Verify** the original region is healthy.`);
    out.push(`2. **Re-deploy** in the original region via the standard deploy procedure.`);
    out.push(`3. **Restore data** to the original region from the new region's databases.`);
    out.push(`4. **Flip DNS** back to the original region.`);
    out.push(`5. **Destroy** the standby region's resources via the Approval Inbox destroy flow.`);
  }
  out.push("");

  // 5. Test cadence.
  out.push("## 5. Test cadence");
  out.push("");
  out.push(`- **Quarterly DR drill.** Full failover + failback in a dedicated DR-test window. Document the achieved RTO/RPO vs targets.`);
  out.push(`- **Monthly tabletop.** Walk through this runbook against a simulated incident. Identify steps that have drifted from reality.`);
  out.push(`- **Annual chaos exercise.** ${terms.displayName}-supported fault injection (Azure Chaos Studio / AWS Fault Injection Service) against a non-prod environment.`);
  out.push("");
  return out.join("\n");
}
