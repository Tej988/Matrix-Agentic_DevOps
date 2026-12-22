// Platform operational data from matrix_mado (/api/platform). The GitOps and
// Operations modules fetch from here and fall back to local mock when offline.
export interface OpsService { name: string; health: "healthy" | "degraded" | "down"; latency: string; errorRate: string; slo: number }
export interface OpsIncident { id: string; title: string; sev: string; status: string; rca: string }
export interface DriftItem { resource: string; type: string; detail: string; severity: string }

async function get<T>(path: string): Promise<T> {
  const res = await fetch(path);
  if (!res.ok) throw new Error(`${path} → ${res.status}`);
  return res.json() as Promise<T>;
}

export async function getOperations(): Promise<{ services: OpsService[]; incidents: OpsIncident[] }> {
  const d = await get<{ services: { name: string; health: string; latency: string; error_rate: string; slo: number }[]; incidents: OpsIncident[] }>("/api/platform/operations");
  return {
    services: d.services.map((s) => ({ name: s.name, health: s.health as OpsService["health"], latency: s.latency, errorRate: s.error_rate, slo: s.slo })),
    incidents: d.incidents,
  };
}

export const getDrift = () => get<DriftItem[]>("/api/platform/drift");
