// Deterministic offline SRE synthesizer — produces credible analyses
// without an LLM call. Used as the fallback when /api/sre/analyze is
// unreachable and as the initial demo path while the real gpt-4.1-backed
// SRE agents are wired up. Same return shape as the real endpoint.
import type { NetworkArchitecture, NetworkService } from "../../components/arch-editor/types";
import type {
  SREIncident, SREAnalysis, TriageResult, RcaHypotheses, MitigationPlan,
  Severity, ImpactedComponent, RcaHypothesis, MitigationStep, SLOImpact,
} from "./sre-types";

// ─── Heuristics ──────────────────────────────────────────────────────────
const SEV1_CUES = /\b(outage|down|p1|payments down|customer impact|revenue|data loss|breach|locked out|whole region|all users)\b/i;
const SEV2_CUES = /\b(degrad|elevated|503|502|5xx|p99|latency|backlog|queue full|critical|slow|errors|spike)\b/i;
const SEV3_CUES = /\b(intermittent|warning|threshold|spike|hot|partial|specific tenant)\b/i;

interface ServiceLocator { name: string; vnet: string; subnet: string; kind: NetworkService["kind"] }

function flattenServices(arch: NetworkArchitecture): ServiceLocator[] {
  const out: ServiceLocator[] = [];
  for (const v of arch.vnets) for (const s of v.subnets) for (const svc of s.services) {
    out.push({ name: svc.name, vnet: v.name, subnet: s.name, kind: svc.kind });
  }
  return out;
}

function inferSeverity(incident: SREIncident, impacted: ImpactedComponent[]): Severity {
  if (incident.severity) return incident.severity;
  if (SEV1_CUES.test(incident.description)) return "SEV1";
  if (SEV2_CUES.test(incident.description)) return "SEV2";
  if (impacted.some((c) => c.confidence > 0.7)) return "SEV2";
  if (SEV3_CUES.test(incident.description)) return "SEV3";
  return "SEV4";
}

function triageFromIncident(incident: SREIncident, arch: NetworkArchitecture): TriageResult {
  const services = flattenServices(arch);
  const text = (incident.description + " " + (incident.recent_events ?? []).join(" ")).toLowerCase();
  const impacted: ImpactedComponent[] = [];

  // First pass — explicit name matches from the architecture (highest confidence).
  for (const svc of services) {
    const nameLc = svc.name.toLowerCase();
    if (text.includes(nameLc)) {
      impacted.push({ name: svc.name, where: `${svc.vnet}/${svc.subnet}`, confidence: 0.95, why: "Named in the incident description." });
    }
  }
  // Second pass — kind-based heuristics if no explicit matches.
  if (impacted.length === 0) {
    if (/\b(db|database|sql|postgres|redis|cosmos)\b/.test(text)) {
      for (const svc of services.filter((s) => s.kind === "data" || s.kind === "storage").slice(0, 3)) {
        impacted.push({ name: svc.name, where: `${svc.vnet}/${svc.subnet}`, confidence: 0.6, why: "Inferred from data-tier keyword cues in the incident text." });
      }
    }
    if (/\b(k8s|kubernetes|aks|eks|gke|pod|container)\b/.test(text)) {
      for (const svc of services.filter((s) => s.kind === "compute" && /aks|eks|gke|kubernetes/i.test(s.name)).slice(0, 2)) {
        impacted.push({ name: svc.name, where: `${svc.vnet}/${svc.subnet}`, confidence: 0.7, why: "Inferred from Kubernetes keyword cues." });
      }
    }
    if (/\b(api|gateway|ingress|503|502|5xx|gateway timeout)\b/.test(text)) {
      for (const svc of services.filter((s) => /gateway|api|load balancer/i.test(s.name)).slice(0, 2)) {
        impacted.push({ name: svc.name, where: `${svc.vnet}/${svc.subnet}`, confidence: 0.65, why: "Inferred from edge / gateway keyword cues." });
      }
    }
  }
  // Hinted components — caller-provided.
  for (const hint of incident.affected_components_hint ?? []) {
    const m = services.find((s) => s.name.toLowerCase() === hint.toLowerCase());
    if (m && !impacted.some((i) => i.name === m.name)) {
      impacted.push({ name: m.name, where: `${m.vnet}/${m.subnet}`, confidence: 0.85, why: "Caller-provided hint." });
    }
  }

  const severity = inferSeverity(incident, impacted);
  const blast = impacted.length
    ? `Blast radius: ${impacted.length} service${impacted.length > 1 ? "s" : ""} across ${new Set(impacted.map((c) => c.where.split("/")[0])).size} network(s). Downstream traffic + dependent workloads likely affected.`
    : "No components matched the incident text directly. Treat the whole top-level workload as suspect and probe systematically.";
  return {
    severity_assessed: severity,
    impacted,
    blast_radius_summary: blast,
    assumptions: ["Synthesized offline from incident text + architecture; the real AI agent will refine when MADO_LLM_PROVIDER is wired."],
  };
}

const COMMON_PATTERNS: { keys: RegExp; title: string; likelihood: RcaHypothesis["likelihood"]; evidence: string[]; probe: string }[] = [
  { keys: /\b(latency|p99|slow|degrad)/i, title: "Connection-pool exhaustion under load", likelihood: "high",
    evidence: ["Symptom is latency, not error rate", "Architecture has data-tier services that can saturate"], probe: "Check connection pool metrics + DB active connections vs configured max." },
  { keys: /\b(503|502|5xx|gateway)/i, title: "Upstream dependency timing out", likelihood: "high",
    evidence: ["5xx errors at the edge", "Likely upstream unhealthy"], probe: "Trace one failing request end-to-end + check the immediate upstream's health endpoint." },
  { keys: /\b(deploy|rollout|release|version)/i, title: "Recent deploy regression", likelihood: "high",
    evidence: ["Incident text references a deploy / release"], probe: "Diff the live image tag vs the last known good; consider an immediate rollback." },
  { keys: /\b(disk|storage|out of space|enospc)/i, title: "Disk / storage exhaustion", likelihood: "medium",
    evidence: ["Storage cues in the incident"], probe: "Check filesystem usage + container ephemeral-storage limits." },
  { keys: /\b(cert|tls|ssl|expired|expiry)/i, title: "Certificate expiry", likelihood: "medium",
    evidence: ["TLS / cert cues"], probe: "List certificates + their expiry; renew if within 24h." },
  { keys: /\b(dns|resolve|nslookup|nx)/i, title: "DNS resolution failure", likelihood: "medium",
    evidence: ["DNS cues"], probe: "Run `dig`/`nslookup` from inside one impacted pod against the failing hostname." },
  { keys: /\b(autoscale|scale|throttl|cpu|memory)/i, title: "Autoscale stall — saturated nodepool", likelihood: "medium",
    evidence: ["Resource-saturation cues"], probe: "Check nodepool size vs requested capacity; look for pending pods." },
];

function rcaFromIncident(incident: SREIncident, triage: TriageResult): RcaHypotheses {
  const text = incident.description + " " + (incident.recent_events ?? []).join(" ");
  const matches = COMMON_PATTERNS.filter((p) => p.keys.test(text));
  let ranked: RcaHypothesis[] = matches.slice(0, 5).map((p) => ({
    title: p.title, likelihood: p.likelihood, evidence: p.evidence, probe_next: p.probe,
  }));
  // Always finish with a generic fallback so we never return zero hypotheses.
  if (ranked.length < 3) {
    ranked.push({
      title: "Unexpected dependency degradation (probe widely)",
      likelihood: "low",
      evidence: ["No specific pattern matched", "Possible noisy neighbour / shared-tenant capacity"],
      probe_next: "Run a synthetic transaction end-to-end and follow the slowest hop.",
    });
  }
  return {
    ranked,
    assumptions: ["Synthesized offline from keyword matches; the AI agent will rank with full architectural context."],
  };
}

function mitigationFromRca(incident: SREIncident, triage: TriageResult, rca: RcaHypotheses): MitigationPlan {
  const top = rca.ranked[0]?.title ?? "the leading hypothesis";
  const sev = triage.severity_assessed;
  const immediate: MitigationStep[] = [
    { order: 1, action: "Page the workload on-call + post a status update to the incident channel.", why: "Time pressure compounds blast radius — get more eyes on it now.", rollback: "If false positive, post 'all clear' and close the incident channel." },
    { order: 2, action: "Capture a snapshot of the affected service's metrics + recent logs (last 30 min).", why: "Evidence preservation — these tend to roll off before postmortem.", rollback: "n/a — read-only." },
    { order: 3, action: `Run the probe for the top RCA hypothesis: "${rca.ranked[0]?.probe_next ?? "follow the slowest hop"}".`, why: `Confirm or rule out: ${top}.`, rollback: "n/a — read-only probe." },
    { order: 4, action: triage.impacted.some((c) => /aks|eks|gke|kubernetes/i.test(c.name)) ? "Scale the impacted Kubernetes nodepool up 50% to absorb headroom." : "Shed traffic / enable the load-shed feature flag for non-critical paths.", why: "Buy time without committing to a specific root-cause.", rollback: "Scale back / disable shed once the leading hypothesis is confirmed or refuted." },
  ];

  const runbook = `# Runbook — ${incident.description.slice(0, 80)}\n\n` +
    `**Severity:** ${sev}\n\n` +
    `## Symptoms\n` +
    `${incident.description}\n\n` +
    `## Detection\n` +
    `- ${triage.blast_radius_summary}\n\n` +
    `## Actions\n` +
    immediate.map((s) => `${s.order}. **${s.action}** — ${s.why} _(rollback: ${s.rollback})_`).join("\n") +
    `\n\n## Verification\n` +
    `- Confirm the leading hypothesis (${top}) is ruled in or out before destructive changes.\n` +
    `- Once mitigated, watch SLO burn rate for 15 minutes.\n\n` +
    `## Success criteria\n` +
    `- Customer-visible error rate back below baseline (typically <0.5%).\n` +
    `- p99 latency within SLO.\n` +
    `- Affected components healthy in the monitoring view.\n\n` +
    `## Postmortem checklist\n` +
    `- File a postmortem within 24h.\n` +
    `- Capture root cause, contributing factors, action items, owners, due dates.\n`;

  const sloImpact: SLOImpact[] = triage.impacted.length > 0
    ? [{
        slo: `${triage.impacted[0].name} availability`,
        impact: sev === "SEV1" ? "Burning error budget ~30× normal; <2h to breach quarterly SLO." : sev === "SEV2" ? "Burning error budget ~5× normal; <12h to breach." : "Below threshold but worth watching.",
        recommended_action: `Mitigate within ${sev === "SEV1" ? "30 minutes" : sev === "SEV2" ? "2 hours" : "the working day"}.`,
      }]
    : [];

  return {
    immediate,
    runbook_markdown: runbook,
    escalation: sev === "SEV1"
      ? "Page the engineering director within 10 minutes if not mitigated. Cc the incident commander rota."
      : sev === "SEV2"
      ? "Page the on-call manager within 30 minutes if not mitigated."
      : "Escalate to the workload's tech lead during business hours if not mitigated within 4 hours.",
    slo_impact: sloImpact,
    confidence: rca.ranked.length > 0 && rca.ranked[0].likelihood === "high" ? "high" : "medium",
  };
}

/** Synthesize a full SREAnalysis offline. Deterministic, no LLM call. */
export function synthesizeAnalysis(incident: SREIncident, arch: NetworkArchitecture): SREAnalysis {
  const triage = triageFromIncident(incident, arch);
  const rca = rcaFromIncident(incident, triage);
  const mitigation = mitigationFromRca(incident, triage, rca);
  return { incident, triage, rca, mitigation, source: "offline" };
}
