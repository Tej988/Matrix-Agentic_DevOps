// Structural diff between two NetworkArchitectures (A5 — version history).
// Pure function; output drives the HistoryDrawer's compare view + the
// auto-summary that ships in every snapshot.
import { analyzeArchitecture } from "./analyze";
import { detectPatterns } from "./patterns";
import type { NetworkArchitecture } from "../../components/arch-editor/types";

export interface ArchDiff {
  addedVnets: string[];
  removedVnets: string[];
  addedSubnets: { vnet: string; subnet: string }[];
  removedSubnets: { vnet: string; subnet: string }[];
  addedServices: { vnet: string; subnet: string; name: string }[];
  removedServices: { vnet: string; subnet: string; name: string }[];
  addedConnections: { from: string; to: string }[];
  removedConnections: { from: string; to: string }[];
  /** Impact summary — delta in compliance / security / cost + pattern transitions. */
  impact: {
    deltaCompliance: number;
    deltaSecurity: number;
    deltaCost: number;
    patternsAdded: string[];
    patternsRemoved: string[];
  };
}

export function diffArchitectures(prev: NetworkArchitecture, next: NetworkArchitecture): ArchDiff {
  const prevVnets = new Map(prev.vnets.map((v) => [v.name, v]));
  const nextVnets = new Map(next.vnets.map((v) => [v.name, v]));

  const addedVnets = next.vnets.filter((v) => !prevVnets.has(v.name)).map((v) => v.name);
  const removedVnets = prev.vnets.filter((v) => !nextVnets.has(v.name)).map((v) => v.name);

  const addedSubnets: ArchDiff["addedSubnets"] = [];
  const removedSubnets: ArchDiff["removedSubnets"] = [];
  const addedServices: ArchDiff["addedServices"] = [];
  const removedServices: ArchDiff["removedServices"] = [];

  // Subnet + service diffs only for VNets that exist in BOTH versions.
  for (const v of next.vnets) {
    const pv = prevVnets.get(v.name);
    if (!pv) continue;
    const prevSubs = new Map(pv.subnets.map((s) => [s.name, s]));
    const nextSubs = new Map(v.subnets.map((s) => [s.name, s]));
    for (const s of v.subnets) if (!prevSubs.has(s.name)) addedSubnets.push({ vnet: v.name, subnet: s.name });
    for (const s of pv.subnets) if (!nextSubs.has(s.name)) removedSubnets.push({ vnet: v.name, subnet: s.name });
    for (const s of v.subnets) {
      const ps = prevSubs.get(s.name);
      if (!ps) continue;
      const prevNames = new Set(ps.services.map((x) => x.name));
      const nextNames = new Set(s.services.map((x) => x.name));
      for (const svc of s.services) if (!prevNames.has(svc.name)) addedServices.push({ vnet: v.name, subnet: s.name, name: svc.name });
      for (const svc of ps.services) if (!nextNames.has(svc.name)) removedServices.push({ vnet: v.name, subnet: s.name, name: svc.name });
    }
  }

  const cKey = (c: { from_vnet: string; to_vnet: string }) => `${c.from_vnet}→${c.to_vnet}`;
  const prevConns = new Map(prev.connections.map((c) => [cKey(c), c]));
  const nextConns = new Map(next.connections.map((c) => [cKey(c), c]));
  const addedConnections = next.connections.filter((c) => !prevConns.has(cKey(c))).map((c) => ({ from: c.from_vnet, to: c.to_vnet }));
  const removedConnections = prev.connections.filter((c) => !nextConns.has(cKey(c))).map((c) => ({ from: c.from_vnet, to: c.to_vnet }));

  const a1 = analyzeArchitecture(prev);
  const a2 = analyzeArchitecture(next);
  const p1 = new Set(detectPatterns(prev).map((p) => p.name));
  const p2 = new Set(detectPatterns(next).map((p) => p.name));

  return {
    addedVnets, removedVnets,
    addedSubnets, removedSubnets,
    addedServices, removedServices,
    addedConnections, removedConnections,
    impact: {
      deltaCompliance: a2.complianceScore - a1.complianceScore,
      deltaSecurity: a2.securityScore - a1.securityScore,
      deltaCost: a2.monthlyUsd - a1.monthlyUsd,
      patternsAdded: [...p2].filter((n) => !p1.has(n)),
      patternsRemoved: [...p1].filter((n) => !p2.has(n)),
    },
  };
}

/** One-line auto-summary used as a snapshot's title (newest-first list). */
export function summarizeChange(prev: NetworkArchitecture | null, next: NetworkArchitecture): string {
  if (!prev) return "Initial snapshot";
  const d = diffArchitectures(prev, next);
  const parts: string[] = [];
  if (d.addedServices.length) parts.push(`+${d.addedServices.length} service${d.addedServices.length === 1 ? "" : "s"}`);
  if (d.removedServices.length) parts.push(`-${d.removedServices.length} service${d.removedServices.length === 1 ? "" : "s"}`);
  if (d.addedSubnets.length) parts.push(`+${d.addedSubnets.length} subnet${d.addedSubnets.length === 1 ? "" : "s"}`);
  if (d.removedSubnets.length) parts.push(`-${d.removedSubnets.length} subnet${d.removedSubnets.length === 1 ? "" : "s"}`);
  if (d.addedVnets.length) parts.push(`+${d.addedVnets.length} VNet${d.addedVnets.length === 1 ? "" : "s"}`);
  if (d.removedVnets.length) parts.push(`-${d.removedVnets.length} VNet${d.removedVnets.length === 1 ? "" : "s"}`);
  if (d.addedConnections.length) parts.push(`+${d.addedConnections.length} connection${d.addedConnections.length === 1 ? "" : "s"}`);
  if (parts.length === 0) return "Edited";
  return parts.join(" · ");
}
