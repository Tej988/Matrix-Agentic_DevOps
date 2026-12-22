// Topology pattern recognizer — the Pattern Engine half of the Cloud Pattern
// Engine spec. Pure detectors over a NetworkArchitecture; each returns a named
// pattern with a 0–1 confidence, the evidence we used to call it, and concrete
// recommendations the user can apply to harden or complete the pattern.
//
// Output drives:
//   • the live "pattern chip" in StudioTopBar
//   • the Intelligence tab in BottomPanel
//   • (later) the "impact" paragraph in the History drawer (Increment A5)
//
// Detectors are deterministic + offline; no LLM round-trip. Add a new pattern
// by appending a Detector to DETECTORS — no other code changes.
import type { NetworkArchitecture, VNet } from "../../components/arch-editor/types";

export interface PatternResult {
  id: string;
  name: string;
  confidence: number;         // 0..1
  evidence: string[];
  recommendations?: string[];
}

type Detector = (arch: NetworkArchitecture) => PatternResult | null;

// ─── helpers ────────────────────────────────────────────────────────────────
const isSpoke = (v: VNet) => v.role.startsWith("spoke-");
const allServices = (arch: NetworkArchitecture) =>
  arch.vnets.flatMap((v) => v.subnets.flatMap((s) => s.services.map((sv) => ({ vnet: v.name, subnet: s.name, ...sv }))));
const hasSubnetPurpose = (arch: NetworkArchitecture, purpose: string) =>
  arch.vnets.some((v) => v.subnets.some((s) => s.purpose === purpose));
const hasServiceByName = (arch: NetworkArchitecture, re: RegExp) =>
  allServices(arch).some((s) => re.test(s.name));
const hasServiceByKind = (arch: NetworkArchitecture, kind: string) =>
  allServices(arch).some((s) => s.kind === kind);

// ─── Detectors ──────────────────────────────────────────────────────────────
const detectHubSpoke: Detector = (arch) => {
  const hub = arch.vnets.find((v) => v.role === "hub");
  const spokes = arch.vnets.filter(isSpoke);
  if (!hub || spokes.length < 1) return null;
  const peered = spokes.filter((s) =>
    arch.connections.some((c) =>
      (c.from_vnet === hub.name && c.to_vnet === s.name) ||
      (c.from_vnet === s.name && c.to_vnet === hub.name),
    ),
  );
  if (peered.length === 0) return null;
  const conf = Math.min(1, peered.length / Math.max(spokes.length, 1));
  const ev: string[] = [
    `Hub VNet "${hub.name}" with ${spokes.length} spoke${spokes.length > 1 ? "s" : ""}`,
    `${peered.length} of ${spokes.length} spokes peered to hub`,
  ];
  const recs: string[] = [];
  if (peered.length < spokes.length) recs.push(`Peer remaining spokes (${spokes.filter((s) => !peered.includes(s)).map((s) => s.name).join(", ")}) to the hub.`);
  if (!hasSubnetPurpose(arch, "firewall")) recs.push("Add an Azure Firewall / AWS Network Firewall in the hub for centralised egress.");
  return { id: "hub-spoke", name: "Hub-Spoke", confidence: conf, evidence: ev, recommendations: recs };
};

const detectSingleVNet: Detector = (arch) => {
  if (arch.vnets.length !== 1) return null;
  return {
    id: "single-vnet", name: "Single-VNet", confidence: 1,
    evidence: [`Topology has 1 network (${arch.vnets[0].name})`],
    recommendations: arch.vnets[0].subnets.length < 2
      ? ["Split workloads into purpose-specific subnets (app / data / management)."]
      : ["Move to hub-spoke once a second VNet is needed (shared services consolidation)."],
  };
};

const detectMultiRegion: Detector = (arch) => {
  const regions = Array.from(new Set(arch.vnets.map((v) => v.region))).filter(Boolean);
  if (regions.length < 2) return null;
  return {
    id: "multi-region-ha", name: "Multi-Region HA",
    confidence: Math.min(1, 0.5 + 0.25 * (regions.length - 1)),
    evidence: [`Architecture spans ${regions.length} region${regions.length > 1 ? "s" : ""}: ${regions.join(", ")}`],
    recommendations: regions.length === 2
      ? ["Consider a third region or a paired-region strategy for stronger DR."]
      : [],
  };
};

const detectZeroTrust: Detector = (arch) => {
  const eligible = allServices(arch).filter((s) => s.kind === "data" || s.kind === "storage" || s.kind === "ai");
  if (eligible.length === 0) return null;
  const closed = eligible.filter((s) => s.private_endpoint);
  const ratio = closed.length / eligible.length;
  if (ratio < 0.5) return null; // not a zero-trust shape yet
  const recs: string[] = [];
  if (ratio < 1) {
    const open = eligible.filter((s) => !s.private_endpoint).map((s) => `${s.name} (${s.vnet}/${s.subnet})`);
    recs.push(`Enable private endpoints on: ${open.slice(0, 4).join(", ")}${open.length > 4 ? "…" : ""}`);
  }
  if (!hasSubnetPurpose(arch, "private-endpoint")) recs.push("Dedicate a private-endpoint subnet for clean DNS + NSG scoping.");
  if (!hasSubnetPurpose(arch, "firewall")) recs.push("Add a firewall subnet to enforce east-west deny by default.");
  return {
    id: "zero-trust", name: "Zero-Trust posture",
    confidence: ratio,
    evidence: [`${closed.length} of ${eligible.length} data/storage/AI services have private endpoints (${Math.round(ratio * 100)}%)`],
    recommendations: recs,
  };
};

const detectDefenceInDepth: Detector = (arch) => {
  const layers: { name: string; ok: boolean }[] = [
    { name: "Edge firewall", ok: hasSubnetPurpose(arch, "firewall") },
    { name: "WAF / Application Gateway", ok: hasServiceByName(arch, /\b(waf|application gateway|app gateway|cloudfront|front door)\b/i) },
    { name: "Centralised monitoring", ok: hasServiceByKind(arch, "monitoring") },
    { name: "Identity / Key Vault", ok: hasServiceByName(arch, /\b(key vault|kms|secrets manager|cloud kms)\b/i) },
  ];
  const present = layers.filter((l) => l.ok);
  if (present.length < 2) return null;
  const conf = present.length / layers.length;
  return {
    id: "defence-in-depth", name: "Defence-in-Depth",
    confidence: conf,
    evidence: [`${present.length} of ${layers.length} security layers present`, present.map((l) => l.name).join(", ")],
    recommendations: layers.filter((l) => !l.ok).map((l) => `Add ${l.name}.`),
  };
};

const detectMedallion: Detector = (arch) => {
  const tiers = new Set<string>();
  for (const s of allServices(arch)) {
    if (/\b(bronze|raw|landing)\b/i.test(s.name)) tiers.add("bronze");
    if (/\b(silver|curated|cleansed)\b/i.test(s.name)) tiers.add("silver");
    if (/\b(gold|enriched|serving)\b/i.test(s.name)) tiers.add("gold");
  }
  if (tiers.size < 2) return null;
  const conf = tiers.size / 3;
  const missing = ["bronze", "silver", "gold"].filter((t) => !tiers.has(t));
  return {
    id: "medallion", name: "Medallion (data lakehouse)",
    confidence: conf,
    evidence: [`Detected ${tiers.size} tier${tiers.size > 1 ? "s" : ""}: ${[...tiers].join(", ")}`],
    recommendations: missing.length ? [`Add a ${missing.join(" / ")} tier to complete the medallion.`] : [],
  };
};

const detectK8sNative: Detector = (arch) => {
  const k8s = allServices(arch).filter((s) => /\b(aks|eks|gke|kubernetes)\b/i.test(s.name));
  if (k8s.length === 0) return null;
  const recs: string[] = [];
  if (!hasServiceByKind(arch, "monitoring")) recs.push("Add Log Analytics / CloudWatch / Cloud Monitoring for cluster observability.");
  if (!hasServiceByName(arch, /\b(key vault|secrets manager|cloud kms)\b/i)) recs.push("Wire workload identity to a Key Vault / Secrets Manager.");
  if (!hasServiceByName(arch, /\b(application gateway|alb|cloudfront|front door)\b/i)) recs.push("Front the cluster with a managed ingress (App Gateway / ALB / Front Door).");
  return {
    id: "k8s-native", name: "Kubernetes-native",
    confidence: Math.min(1, 0.6 + 0.15 * k8s.length),
    evidence: [`Kubernetes services: ${k8s.map((s) => s.name).join(", ")}`],
    recommendations: recs,
  };
};

const detectLandingZone: Detector = (arch) => {
  const hub = arch.vnets.find((v) => v.role === "hub");
  if (!hub) return null;
  const checks: { name: string; ok: boolean }[] = [
    { name: "Hub + ≥2 spokes peered", ok: arch.vnets.filter(isSpoke).length >= 2 },
    { name: "Firewall subnet", ok: hasSubnetPurpose(arch, "firewall") },
    { name: "Management subnet (Bastion)", ok: hasSubnetPurpose(arch, "management") },
    { name: "Key Vault / KMS", ok: hasServiceByName(arch, /\b(key vault|kms|secrets manager|cloud kms)\b/i) },
    { name: "Centralised logging", ok: hasServiceByKind(arch, "monitoring") },
    { name: "Identity / DNS shared services", ok: hasSubnetPurpose(arch, "shared") || hasSubnetPurpose(arch, "gateway") },
  ];
  const passed = checks.filter((c) => c.ok).length;
  if (passed < 3) return null;
  return {
    id: "landing-zone", name: "Enterprise Landing Zone",
    confidence: passed / checks.length,
    evidence: [`${passed} of ${checks.length} landing-zone components present`, checks.filter((c) => c.ok).map((c) => c.name).join(", ")],
    recommendations: checks.filter((c) => !c.ok).map((c) => `Add ${c.name}.`),
  };
};

// ─── Registry ──────────────────────────────────────────────────────────────
const DETECTORS: Detector[] = [
  detectHubSpoke, detectSingleVNet, detectMultiRegion, detectZeroTrust,
  detectDefenceInDepth, detectMedallion, detectK8sNative, detectLandingZone,
];

const THRESHOLD = 0.25; // hide low-signal noise

/** Recognised patterns, highest-confidence first. Empty when the canvas is empty. */
export function detectPatterns(arch: NetworkArchitecture): PatternResult[] {
  return DETECTORS
    .map((d) => d(arch))
    .filter((p): p is PatternResult => !!p && p.confidence >= THRESHOLD)
    .sort((a, b) => b.confidence - a.confidence);
}
