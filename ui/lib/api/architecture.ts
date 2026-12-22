// Real AI architecture generation via the matrix_mado backend (Azure AI Foundry).
// Reuses the existing, tested chain — no new backend code:
//   POST /api/agents/intent   (brief → StructuredSpec)
//   POST /api/agents/network  (spec  → NetworkArchitecture + validation)
// The Vite dev server proxies /api → http://localhost:8000. Callers should
// catch errors and fall back to the deterministic generator (sample-arch) so
// the app still works when Foundry is down or MADO_LLM_PROVIDER=mock.
import type { Cloud, NetworkArchitecture } from "../../components/arch-editor/types";
import { CLOUD_META } from "../projects";

async function post<T>(path: string, body: unknown, signal?: AbortSignal): Promise<T> {
  const res = await fetch(path, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
    signal,
  });
  if (!res.ok) {
    const detail = await res.text().catch(() => "");
    throw new Error(`${path} → ${res.status}${detail ? `: ${detail.slice(0, 200)}` : ""}`);
  }
  return res.json() as Promise<T>;
}

/** Generate a NetworkArchitecture from a project-plan brief using Foundry.
 *  Throws on any failure (backend down, mock provider returning a stub, etc.)
 *  so the caller can fall back to the offline generator. */
export async function generateArchitectureFromPlan(
  brief: string,
  cloud: Cloud,
  opts?: { signal?: AbortSignal },
): Promise<NetworkArchitecture> {
  // Make the cloud explicit so the agents scope services correctly, and pad to
  // satisfy the backend's 20-char minimum brief.
  const fullBrief = `Target cloud: ${CLOUD_META[cloud].label}. ${brief}`.trim();
  const intent = await post<{ spec: unknown }>("/api/agents/intent", { brief: fullBrief }, opts?.signal);
  const net = await post<{ architecture: NetworkArchitecture }>("/api/agents/network", { spec: intent.spec }, opts?.signal);
  if (!net.architecture || !Array.isArray(net.architecture.vnets)) {
    throw new Error("Backend returned an invalid architecture");
  }
  return net.architecture;
}
