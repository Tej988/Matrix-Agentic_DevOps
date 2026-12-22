// Typed client for the SRE agent. Calls POST /api/sre/analyze against the
// backend; falls back to the deterministic offline synthesizer when the
// backend is unreachable. Mirrors lib/api/modernization.ts.
import type { NetworkArchitecture } from "../../components/arch-editor/types";
import type { SREAnalysis, SREIncident } from "../../features/operations/sre-types";
import { synthesizeAnalysis } from "../../features/operations/synthesizer";

const API_BASE = "/api/sre";

export async function analyzeIncident(incident: SREIncident, arch: NetworkArchitecture): Promise<SREAnalysis> {
  try {
    const res = await fetch(`${API_BASE}/analyze`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ incident, arch }),
    });
    if (!res.ok) throw new Error(`sre/analyze → ${res.status}`);
    const payload = await res.json();
    return { ...payload, source: "ai" } as SREAnalysis;
  } catch {
    return synthesizeAnalysis(incident, arch);
  }
}
