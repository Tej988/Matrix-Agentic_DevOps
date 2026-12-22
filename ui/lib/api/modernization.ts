// Typed client for Modernization Discovery. Calls
// `POST /api/modernization/discover` against the backend agents in
// `backend/matrix_mado/modules/modernization/`. Falls back to the
// deterministic offline synthesizer when the backend is unreachable —
// same pattern lib/api/architecture.ts uses for the architecture-
// generation agent.
//
// The server returns snake_case (Python convention) with DepMapEdge using
// `source`/`target` (since `from` is reserved in Python). This client
// reshapes that into the frontend's camelCase `dependencyMap`/`landingZone`
// + DepMapEdge `{from, to}` so feature code never sees the wire shape.
import { synthesizeDiscover } from "../../features/modernization/synthesizer";
import type { DiscoverResult, ModernizationIntake } from "../../features/modernization/types";

const API_BASE = "/api/modernization";

interface ServerDepMapEdge { source: string; target: string; kind: string; label?: string | null }
interface ServerDiscoverResponse {
  intake: ModernizationIntake;
  dependency_map: { nodes: DiscoverResult["dependencyMap"]["nodes"]; edges: ServerDepMapEdge[]; assumptions: string[] };
  roadmap: DiscoverResult["roadmap"];
  landing_zone: DiscoverResult["landingZone"];
}

function reshape(server: ServerDiscoverResponse): DiscoverResult {
  return {
    intake: server.intake,
    dependencyMap: {
      nodes: server.dependency_map.nodes,
      edges: server.dependency_map.edges.map((e) => ({
        from: e.source,
        to: e.target,
        kind: e.kind,
        label: e.label ?? undefined,
      })),
      assumptions: server.dependency_map.assumptions,
    },
    roadmap: server.roadmap,
    landingZone: server.landing_zone,
    source: "ai",
  };
}

export async function discover(intake: ModernizationIntake): Promise<DiscoverResult> {
  try {
    const res = await fetch(`${API_BASE}/discover`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(intake),
    });
    if (!res.ok) throw new Error(`discover → ${res.status}`);
    const payload = (await res.json()) as ServerDiscoverResponse;
    return reshape(payload);
  } catch {
    // Network / 5xx / not-yet-deployed — fall back to the offline synthesizer.
    return synthesizeDiscover(intake);
  }
}
