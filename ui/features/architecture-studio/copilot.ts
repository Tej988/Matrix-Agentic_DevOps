// AI Copilot rule engine. Observes the architecture and proposes improvements,
// each optionally with a concrete Apply-Fix that returns a new architecture.
// Deterministic now; this is the seam where a real LLM copilot plugs in later.
import type { NetworkArchitecture, Subnet, VNet } from "../../components/arch-editor/types";
import { updateService } from "../../components/arch-editor/mutators";

export type Severity = "high" | "medium" | "low";

export interface Suggestion {
  id: string;
  title: string;
  detail: string;
  severity: Severity;
  /** When present, applying mutates the architecture. */
  fix?: (arch: NetworkArchitecture) => NetworkArchitecture;
  /** A4 — surface the AI's reasoning for trust. Expandable in StudioCopilot
   *  + journaled in the BottomPanel Reasoning tab. All optional for
   *  back-compat; rules added before A4 still render. */
  why?: string;
  evidence?: string[];
  framework?: string;       // e.g. "CAF · security", "WAF · reliability"
  autoFixSafe?: boolean;    // hint that the fix is idempotent + non-destructive
}

const PRIVATE_COMPUTE = /aks|eks|gke|kubernetes/i;

export function getSuggestions(arch: NetworkArchitecture): Suggestion[] {
  const out: Suggestion[] = [];

  // 1) Data/storage without private endpoint.
  arch.vnets.forEach((v) =>
    v.subnets.forEach((s) =>
      s.services.forEach((svc, idx) => {
        if ((svc.kind === "data" || svc.kind === "storage") && !svc.private_endpoint) {
          out.push({
            id: `pe-${v.name}-${s.name}-${idx}`, severity: "high",
            title: `Enable private endpoint for ${svc.name}`,
            detail: `${svc.name} is reachable without a private endpoint. Private Link removes public exposure (CAF · security).`,
            why: "Public-facing data services are the single biggest source of breach in cloud audits. A private endpoint forces traffic onto the customer's private backbone (Private Link / PrivateLink / Private Service Connect) and removes the public IP entirely — DNS resolves to a private IP only resolvable inside the VNet.",
            evidence: [`${svc.name} is a ${svc.kind} service`, `private_endpoint flag is false`, `lives in ${v.name} / ${s.name}`],
            framework: "CAF · security",
            autoFixSafe: true,
            fix: (a) => updateService(a, v.name, s.name, idx, { private_endpoint: true }),
          });
        }
        if (PRIVATE_COMPUTE.test(svc.name) && !svc.private_endpoint) {
          out.push({
            id: `priv-${v.name}-${s.name}-${idx}`, severity: "medium",
            title: `Use private networking for ${svc.name}`,
            detail: `${svc.name} should run as a private cluster (no public API server).`,
            why: "Public Kubernetes API servers are scanned within minutes of provisioning. A private cluster keeps the API endpoint inside the VNet; admin access goes through Bastion / IAP / a jump host. The hardening is one flag in the IaC and the operational cost is near-zero.",
            evidence: [`${svc.name} matches the managed-Kubernetes pattern`, `private_endpoint flag is false`],
            framework: "CAF · security",
            autoFixSafe: true,
            fix: (a) => updateService(a, v.name, s.name, idx, { private_endpoint: true }),
          });
        }
      }),
    ),
  );

  // 2) Edge firewall missing.
  if (!arch.vnets.some((v) => v.subnets.some((s) => s.purpose === "firewall"))) {
    out.push({
      id: "fw", severity: "medium",
      title: "Add an edge firewall",
      detail: "No firewall subnet found. Add egress filtering at the perimeter (CAF · network).",
      why: "Defence-in-depth requires deny-by-default egress, not just inbound NSG rules. A centralised firewall in the hub gives a single chokepoint for compliance review, threat intelligence rules, and FQDN filtering across every workload — instead of duplicating that policy in every VNet.",
      evidence: ["No subnet has purpose = 'firewall'", "No service of kind 'security' with firewall semantics found"],
      framework: "CAF · network",
      autoFixSafe: true,
      fix: (a) => addFirewall(a),
    });
  }

  // 3) Observability missing.
  if (!arch.vnets.some((v) => v.subnets.some((s) => s.services.some((x) => x.kind === "monitoring")))) {
    out.push({
      id: "mon", severity: "low",
      title: "Add centralized observability",
      detail: "No monitoring service detected. Add Log Analytics / CloudWatch / Cloud Monitoring.",
      why: "You can't operate what you can't see. Without a central log + metric + trace sink, every incident triage starts from zero. A monitoring service in the hub also unlocks Defender / GuardDuty / Security Command Center for continuous posture assessment, which most compliance frameworks now require.",
      evidence: ["No service has kind 'monitoring' anywhere in the topology"],
      framework: "WAF · operational excellence",
      autoFixSafe: true,
      fix: (a) => addMonitoring(a),
    });
  }

  // 4) Single region — no DR.
  if (new Set(arch.vnets.map((v) => v.region)).size < 2) {
    out.push({
      id: "dr", severity: "medium",
      title: "This architecture lacks a DR strategy",
      detail: "Everything sits in one region. Add a secondary region for failover (WAF · reliability).",
      why: "Single-region architectures are uninsurable. A regional outage (Azure has had ~1 per quarter historically) takes the entire service down. A passive DR region is cheap (~10–15% of prod cost when traffic-free) and converts a multi-day outage into a 30-min RTO when paired with Front Door / Route 53 / Global LB health probes.",
      evidence: [`All ${arch.vnets.length} VNet(s) live in 1 region`, "No multi-region DNS / global LB observed"],
      framework: "WAF · reliability",
      autoFixSafe: false, // adds a new VNet — non-destructive but materially changes the topology
      fix: (a) => addDrRegion(a),
    });
  }

  // 5) Databricks without Unity Catalog.
  const dbx = findService(arch, (n) => /databricks/i.test(n));
  if (dbx && !serviceExists(arch, (n) => /unity catalog/i.test(n))) {
    out.push({
      id: "uc", severity: "low",
      title: "This Databricks workspace needs Unity Catalog",
      detail: "Add Unity Catalog for centralized data governance across workspaces.",
      why: "Hive metastore was deprecated in Databricks 13+. Unity Catalog is the supported path for cross-workspace data access, fine-grained ACLs, lineage, and audit — all of which auditors now ask for in financial-services + healthcare engagements.",
      evidence: [`Databricks found in ${dbx.vnet} / ${dbx.subnet}`, "No Unity Catalog service in the topology"],
      framework: "Databricks · governance",
      autoFixSafe: true,
      fix: (a) => addServiceTo(a, dbx.vnet, dbx.subnet, { name: "Unity Catalog", kind: "data", private_endpoint: true }),
    });
  }

  const order: Record<Severity, number> = { high: 0, medium: 1, low: 2 };
  return out.sort((a, b) => order[a.severity] - order[b.severity]).slice(0, 8);
}

// ─── fix helpers ────────────────────────────────────────────────────
function addFirewall(a: NetworkArchitecture): NetworkArchitecture {
  const hub = a.vnets.find((v) => v.role === "hub") ?? a.vnets[0];
  if (!hub) return a;
  const base = hub.cidr.split(".").slice(0, 2).join(".");
  const sub: Subnet = { name: "snet-firewall", cidr: `${base}.250.0/26`, purpose: "firewall",
    services: [{ name: a.vnets[0]?.cloud === "aws" ? "AWS WAF" : "Azure Firewall", kind: "security", private_endpoint: false }] };
  return { ...a, vnets: a.vnets.map((v) => v.name === hub.name ? { ...v, subnets: [...v.subnets, sub] } : v) };
}
function addMonitoring(a: NetworkArchitecture): NetworkArchitecture {
  // VNet routing — for hub-spoke topologies the monitoring sink belongs
  // in the HUB (one Log Analytics workspace, every spoke sends
  // diagnostics there). The earlier version of this picked the first
  // VNet with a "shared" subnet, which is the dev spoke — leaving the
  // hub empty and the prod spoke un-monitored.
  //
  // Precedence:
  //   1. role === "hub"        → hub-spoke: drop in hub's shared subnet
  //   2. role === "single"     → single-vnet: drop in its shared subnet
  //   3. any vnet with shared  → fallback for legacy / unlabelled topologies
  const hub = a.vnets.find((v) => v.role === "hub");
  const single = a.vnets.find((v) => v.role === "single");
  const v = hub
    ?? single
    ?? a.vnets.find((x) => x.subnets.some((s) => s.purpose === "shared"))
    ?? a.vnets[0];
  const s = v?.subnets.find((x) => x.purpose === "shared") ?? v?.subnets[0];
  if (!v || !s) return a;
  const name = v.cloud === "aws" ? "Amazon CloudWatch" : v.cloud === "gcp" ? "Cloud Monitoring" : "Log Analytics Workspace";
  return addServiceTo(a, v.name, s.name, { name, kind: "monitoring", private_endpoint: false });
}
function addDrRegion(a: NetworkArchitecture): NetworkArchitecture {
  const app = a.vnets.find((v) => v.role === "spoke-app" || v.role === "single") ?? a.vnets[0];
  if (!app) return a;
  const drRegion = a.vnets[0]?.cloud === "aws" ? "eu-west-1" : a.vnets[0]?.cloud === "gcp" ? "europe-west1" : "North Europe";
  const dr: VNet = { ...app, name: `${app.name}-dr`, region: drRegion, cidr: "10.250.0.0/16",
    subnets: app.subnets.map((s) => ({ ...s, name: `${s.name}-dr` })) };
  return {
    ...a,
    topology_pattern: "multi-region-hub-spoke",
    vnets: [...a.vnets, dr],
    connections: [...a.connections, { from_vnet: app.name, to_vnet: dr.name, kind: "peering", description: "DR region" }],
  };
}
function addServiceTo(a: NetworkArchitecture, vnet: string, subnet: string, svc: { name: string; kind: any; private_endpoint: boolean }): NetworkArchitecture {
  return {
    ...a,
    vnets: a.vnets.map((v) => v.name !== vnet ? v : {
      ...v, subnets: v.subnets.map((s) => s.name !== subnet ? s : { ...s, services: [...s.services, svc] }),
    }),
  };
}
function findService(a: NetworkArchitecture, match: (name: string) => boolean): { vnet: string; subnet: string } | null {
  for (const v of a.vnets) for (const s of v.subnets) for (const svc of s.services) if (match(svc.name)) return { vnet: v.name, subnet: s.name };
  return null;
}
function serviceExists(a: NetworkArchitecture, match: (name: string) => boolean): boolean {
  return !!findService(a, match);
}
