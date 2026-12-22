// Self-hosted runner provisioning client — calls /api/runners/* on
// the Matrix backend, which uses the customer's Azure SP to provision
// a real VM in their subscription. See ADR 007 Slice 12.D.
//
// Flow:
//   1. provisionRunner() → POST /api/runners/provision → 202 + runner row
//      with status="provisioning"
//   2. UI polls getRunner(id) every 2s and updates the progress chip
//      with `last_step` until status flips to "online" or "failed".
//   3. On "online", the runner_id is what the deploy modal carries
//      forward as the chosen runner.

export type RunnerStatus = "provisioning" | "online" | "failed";

export interface ProvisionStatus {
  runner_id: string;
  status: RunnerStatus;
  label: string;
  vm_size: string;
  region: string;
  public_ip: string | null;
  resource_group: string | null;
  vm_resource_id: string | null;
  last_step: string;
  error: string | null;
}

export interface ProvisionRequest {
  cloud_connection_id: string;
  project_id?: string;
  label?: string;
  vm_size: string;
  region: string;
  resource_group?: string;
}

export interface ResourceGroupInfo {
  name: string;
  location: string;
  tags?: Record<string, string> | null;
}

export interface RgSuggestion {
  name: string;
  rationale: string;
}

async function jsonOrThrow<T>(res: Response): Promise<T> {
  if (!res.ok) {
    const text = await res.text().catch(() => "");
    throw new Error(`${res.status} ${res.statusText}${text ? `: ${text.slice(0, 240)}` : ""}`);
  }
  return res.json() as Promise<T>;
}

export async function provisionRunner(req: ProvisionRequest): Promise<ProvisionStatus> {
  const res = await fetch(`/api/runners/provision`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(req),
  });
  return jsonOrThrow<ProvisionStatus>(res);
}

export async function getRunner(runnerId: string): Promise<ProvisionStatus> {
  const res = await fetch(`/api/runners/${encodeURIComponent(runnerId)}`);
  return jsonOrThrow<ProvisionStatus>(res);
}

export async function listResourceGroups(
  cloudConnectionId: string,
  region?: string,
): Promise<ResourceGroupInfo[]> {
  const params = new URLSearchParams({ cloud_connection_id: cloudConnectionId });
  if (region) params.set("region", region);
  const res = await fetch(`/api/runners/resource-groups?${params.toString()}`);
  return jsonOrThrow<ResourceGroupInfo[]>(res);
}

export async function suggestRg(region: string): Promise<RgSuggestion> {
  const res = await fetch(`/api/runners/suggest-rg?region=${encodeURIComponent(region)}`);
  return jsonOrThrow<RgSuggestion>(res);
}

export async function listRunners(projectId?: string): Promise<ProvisionStatus[]> {
  const qs = projectId ? `?project_id=${encodeURIComponent(projectId)}` : "";
  const res = await fetch(`/api/runners${qs}`);
  return jsonOrThrow<ProvisionStatus[]>(res);
}

/** Convenience: provision + poll until terminal status (online/failed)
 *  or `timeoutMs` is reached. Calls onStep with each new `last_step`
 *  so the UI can keep its progress label in sync. */
export async function provisionAndWait(
  req: ProvisionRequest,
  onStep: (status: ProvisionStatus) => void,
  opts: { pollMs?: number; timeoutMs?: number } = {},
): Promise<ProvisionStatus> {
  const pollMs = opts.pollMs ?? 2000;
  const deadline = Date.now() + (opts.timeoutMs ?? 8 * 60_000);
  let status = await provisionRunner(req);
  onStep(status);
  while (status.status === "provisioning") {
    if (Date.now() > deadline) {
      throw new Error(`Provision timed out after ${(opts.timeoutMs ?? 480_000) / 1000}s · last step: ${status.last_step}`);
    }
    await new Promise((r) => setTimeout(r, pollMs));
    status = await getRunner(status.runner_id);
    onStep(status);
  }
  return status;
}
