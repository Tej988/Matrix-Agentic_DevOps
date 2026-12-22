import type { NetworkArchitecture, ServiceKind } from "../../components/arch-editor/types";
import { priceArchitecture, priceFor } from "./cost";

// Client-side architecture analysis — the "live CAF validation" + cost + DR
// scoring that drives the Architecture Studio right panel. Deterministic and
// reactive: recomputed on every edit. (In production the deterministic checks
// run server-side via the Govern module; this mirrors that contract.)

export type Severity = "high" | "medium" | "low";

export interface Finding {
  id: string;
  severity: Severity;
  message: string;
  framework: string; // CAF / WAF / PCI / best-practice
  where?: string;
}

export interface CostLine {
  label: string;
  kind: ServiceKind;
  monthlyUsd: number;
  /** Human-readable explanation of how monthlyUsd was computed
   *  ("AKS D4s_v5 × 3 nodes · 730h/mo"). Surfaces in the UI tooltip
   *  so users know which SKU drove the number. */
  basis: string;
}

export interface Analysis {
  complianceScore: number; // 0..100
  securityScore: number; // 0..100
  monthlyUsd: number;
  drReadiness: "Low" | "Medium" | "High";
  clouds: string[];
  regions: string[];
  resourceCount: number;
  findings: Finding[];
  costLines: CostLine[];
}

const VNET_BASE = 60;
const SEVERITY_WEIGHT: Record<Severity, number> = { high: 12, medium: 7, low: 3 };

export function analyzeArchitecture(arch: NetworkArchitecture, costFactor = 1): Analysis {
  const findings: Finding[] = [];
  const clouds = unique(arch.vnets.map((v) => v.cloud ?? "azure"));
  const regions = unique(arch.vnets.map((v) => v.region));
  let resourceCount = 0;

  // ── Per-SKU pricing (v2) ─────────────────────────────────────
  // The flat per-kind table has been replaced by config-aware
  // pricing rules in cost.ts. Each service reads its own SKU /
  // node-count / tier from the resource form (falling back to the
  // schema's defaults) so the same arch with different SKUs
  // produces different totals. costFactor multiplies the result
  // for environment-scoped pricing (DEV × 0.5, PROD × 1.0, etc.)
  const priced = priceArchitecture(arch, clouds[0] ?? "azure");
  const costLines: CostLine[] = priced.perService.map((p) => ({
    label: p.label,
    kind: p.kind,
    monthlyUsd: Math.round(p.monthlyUsd * costFactor),
    basis: p.basis,
  }));

  for (const vnet of arch.vnets) {
    const hasWaf = vnet.subnets.some((s) => s.services.some((svc) => /waf/i.test(svc.name)));
    const ingress = vnet.subnets.some((s) => s.purpose === "app" || s.purpose === "gateway");
    if (ingress && !hasWaf && vnet.role !== "hub") {
      findings.push({ id: `waf-${vnet.name}`, severity: "medium", framework: "WAF · security",
        message: `No WAF on ingress for ${vnet.name}`, where: vnet.name });
    }
    for (const subnet of vnet.subnets) {
      for (const svc of subnet.services) {
        resourceCount++;
        if ((svc.kind === "data" || svc.kind === "storage") && !svc.private_endpoint) {
          findings.push({ id: `pe-${vnet.name}-${svc.name}`, severity: "high", framework: "CAF · security",
            message: `${svc.name} is exposed — no private endpoint`, where: `${vnet.name}/${subnet.name}` });
        }
      }
    }
  }

  // ── Networking correctness: CIDR validity, containment & overlaps ──
  // Enterprise networks fail in subtle ways — overlapping address space breaks
  // VNet peering, and a subnet outside its VNet range won't route. Flag these.
  const vnetRanges: { name: string; range: IpRange | null }[] = arch.vnets.map((v) => ({ name: v.name, range: parseCidr(v.cidr) }));
  for (const { name, range } of vnetRanges) {
    const v = arch.vnets.find((x) => x.name === name)!;
    if (!range) {
      findings.push({ id: `cidr-bad-${name}`, severity: "high", framework: "CAF · network",
        message: `${name} has an invalid CIDR (${v.cidr})`, where: name });
      continue;
    }
    if (!isRfc1918(range)) {
      findings.push({ id: `cidr-public-${name}`, severity: "low", framework: "best-practice · network",
        message: `${name} (${v.cidr}) is outside the RFC 1918 private ranges`, where: name });
    }
    // Subnets: must be valid and contained in the VNet; must not overlap each other.
    const subRanges: { name: string; range: IpRange | null; cidr: string }[] = v.subnets.map((s) => ({ name: s.name, range: parseCidr(s.cidr), cidr: s.cidr }));
    subRanges.forEach((s, i) => {
      if (!s.range) {
        findings.push({ id: `cidr-bad-${name}-${s.name}`, severity: "high", framework: "CAF · network",
          message: `Subnet ${s.name} has an invalid CIDR (${s.cidr})`, where: `${name}/${s.name}` });
        return;
      }
      if (!contains(range, s.range)) {
        findings.push({ id: `cidr-out-${name}-${s.name}`, severity: "high", framework: "CAF · network",
          message: `Subnet ${s.name} (${s.cidr}) is not inside ${name} (${v.cidr})`, where: `${name}/${s.name}` });
      }
      for (let j = i + 1; j < subRanges.length; j++) {
        const o = subRanges[j];
        if (s.range && o.range && overlaps(s.range, o.range)) {
          findings.push({ id: `cidr-ov-${name}-${s.name}-${o.name}`, severity: "high", framework: "CAF · network",
            message: `Subnets ${s.name} and ${o.name} have overlapping CIDRs in ${name}`, where: name });
        }
      }
    });
  }
  // VNet-to-VNet overlap (overlapping address space can't be peered).
  for (let i = 0; i < vnetRanges.length; i++) {
    for (let j = i + 1; j < vnetRanges.length; j++) {
      const a = vnetRanges[i], b = vnetRanges[j];
      if (a.range && b.range && overlaps(a.range, b.range)) {
        findings.push({ id: `cidr-ov-${a.name}-${b.name}`, severity: "high", framework: "CAF · network",
          message: `${a.name} and ${b.name} have overlapping address space — peering will fail`, where: `${a.name} ↔ ${b.name}` });
      }
    }
  }

  // Edge firewall present anywhere?
  const hasFirewall = arch.vnets.some((v) => v.subnets.some((s) => s.purpose === "firewall"));
  if (!hasFirewall) {
    findings.push({ id: "no-firewall", severity: "medium", framework: "CAF · network",
      message: "No edge firewall subnet in the topology" });
  }
  // Observability present?
  const hasMonitoring = arch.vnets.some((v) => v.subnets.some((s) => s.services.some((x) => x.kind === "monitoring")));
  if (!hasMonitoring) {
    findings.push({ id: "no-mon", severity: "low", framework: "WAF · operational excellence",
      message: "No centralized observability (Log Analytics / monitoring)" });
  }
  // Multi-region DR?
  if (regions.length < 2) {
    findings.push({ id: "no-dr", severity: "medium", framework: "WAF · reliability",
      message: "Single region — no multi-region DR" });
  }

  // Skip the VNet base charge in public mode (no VNet to bill for).
  const vnetBase = arch.public_mode ? 0 : arch.vnets.length * VNET_BASE * costFactor;
  const monthlyUsd = costLines.reduce((sum, l) => sum + l.monthlyUsd, 0) + Math.round(vnetBase);
  const penalty = findings.reduce((sum, f) => sum + SEVERITY_WEIGHT[f.severity], 0);
  const complianceScore = clamp(100 - penalty, 0, 100);
  const securityScore = clamp(100 - findings.filter((f) => /security|CAF/i.test(f.framework)).reduce((s, f) => s + SEVERITY_WEIGHT[f.severity], 0) * 1.4, 0, 100);
  const drReadiness = regions.length >= 2 ? (clouds.length >= 2 ? "High" : "Medium") : "Low";

  return {
    complianceScore: Math.round(complianceScore),
    securityScore: Math.round(securityScore),
    monthlyUsd: Math.round(monthlyUsd),
    drReadiness,
    clouds,
    regions,
    resourceCount,
    findings: findings.sort((a, b) => SEVERITY_WEIGHT[b.severity] - SEVERITY_WEIGHT[a.severity]),
    costLines,
  };
}

function unique<T>(arr: T[]): T[] { return [...new Set(arr)]; }
function clamp(n: number, lo: number, hi: number): number { return Math.max(lo, Math.min(hi, n)); }

// ─── CIDR math (IPv4) ─────────────────────────────────────────────────
interface IpRange { start: number; end: number; bits: number }

/** Parse "10.0.0.0/16" → inclusive [start,end] as unsigned 32-bit ints. */
function parseCidr(cidr: string): IpRange | null {
  const m = /^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})\/(\d{1,2})$/.exec((cidr ?? "").trim());
  if (!m) return null;
  const octets = [m[1], m[2], m[3], m[4]].map(Number);
  const bits = Number(m[5]);
  if (octets.some((o) => o > 255) || bits > 32) return null;
  const ip = ((octets[0] << 24) | (octets[1] << 16) | (octets[2] << 8) | octets[3]) >>> 0;
  const mask = bits === 0 ? 0 : (0xffffffff << (32 - bits)) >>> 0;
  const start = (ip & mask) >>> 0;
  const size = bits === 0 ? 0x100000000 : 2 ** (32 - bits);
  return { start, end: start + size - 1, bits };
}
function overlaps(a: IpRange, b: IpRange): boolean { return a.start <= b.end && b.start <= a.end; }
function contains(outer: IpRange, inner: IpRange): boolean { return inner.start >= outer.start && inner.end <= outer.end; }
/** True if the whole range falls within an RFC 1918 private block. */
function isRfc1918(r: IpRange): boolean {
  const blocks = ["10.0.0.0/8", "172.16.0.0/12", "192.168.0.0/16"].map(parseCidr).filter(Boolean) as IpRange[];
  return blocks.some((b) => contains(b, r));
}

// ─── Per-node metrics (drives the rich canvas nodes) ──────────────────
/** Security posture for the per-service heatmap ring (A2):
 *  • risk = high-severity finding tied to this node (e.g. public data store)
 *  • warn = medium-severity gap or unconfirmed observability/secrets posture
 *  • ok   = no known issues + at least one positive signal */
export type Posture = "ok" | "warn" | "risk";

export interface ServiceNodeMeta {
  costUsd: number;
  severity: Severity | null;
  secure: boolean;
  health: "ok" | "warn" | "down";
  /** Heatmap ring color signal (A2). */
  posture: Posture;
  /** True iff this service belongs to a sibling monitoring service — used by
   *  the Observability layer ring + future drift signal. */
  observed: boolean;
  /** Count of pinned comments on this node. Populated by the Studio,
   *  not by buildNodeMeta (which can't see the comments store —
   *  it's a UI concern, not a graph-analysis concern). The
   *  ServiceNode renders a 💬 badge when this is > 0. */
  commentCount?: number;
}

const PRIVATE_COMPUTE = /aks|eks|gke|kubernetes/i;

/** Map of `svc::<vnet>::<subnet>::<index>` → metrics for the canvas. */
export function buildNodeMeta(arch: NetworkArchitecture, costFactor = 1): Record<string, ServiceNodeMeta> {
  const out: Record<string, ServiceNodeMeta> = {};
  const archHasMonitoring = arch.vnets.some((v) => v.subnets.some((s) => s.services.some((x) => x.kind === "monitoring")));
  arch.vnets.forEach((v) =>
    v.subnets.forEach((s) =>
      s.services.forEach((svc, k) => {
        let severity: Severity | null = null;
        if ((svc.kind === "data" || svc.kind === "storage") && !svc.private_endpoint) severity = "high";
        else if (PRIVATE_COMPUTE.test(svc.name) && !svc.private_endpoint) severity = "medium";
        const secure = svc.private_endpoint || svc.kind === "security";
        const observed = archHasMonitoring; // best-effort — exact per-subnet correlation is a P1 refinement
        const posture: Posture = severity === "high"
          ? "risk"
          : severity === "medium" || !secure || !observed
            ? "warn"
            : "ok";
        const { monthlyUsd: nodeCost } = priceFor(svc, v.cloud ?? "azure");
        out[`svc::${v.name}::${s.name}::${k}`] = {
          costUsd: Math.round(nodeCost * costFactor),
          severity,
          secure,
          health: severity === "high" ? "warn" : "ok",
          posture,
          observed,
        };
      }),
    ),
  );
  return out;
}
