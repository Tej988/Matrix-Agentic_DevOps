// Frontend client for the backend's state-backend endpoints. The
// backend wires Terraform's azurerm remote backend per-project: a
// storage account + container hold the `*.tfstate` blob, and this
// module either lets the user pick an existing one, create one, or
// have the platform AI suggest CAF-compliant naming.
//
// Sibling backend modules implement these routes — keep types in
// sync manually until codegen is wired up.

export interface StateBackendConfig {
  subscription_id: string;
  resource_group_name: string;
  storage_account_name: string;
  container_name: string;
  key: string;
}

export interface ProbeResult {
  ok: boolean;
  reachable: boolean;
  versioning_enabled: boolean;
  soft_delete_enabled: boolean;
  soft_delete_days: number;
  detail: string;
}

export interface RgInfo {
  name: string;
  location: string;
}

export interface SaInfo {
  name: string;
  resource_group_name: string;
  location: string;
  has_versioning: boolean;
  has_soft_delete: boolean;
}

export interface SuggestRequest {
  workload: string;
  env: string;
  region: string;
  project_slug: string;
}


const CONN_PREFIX = "/api/cloud-connect/connections";


async function jsonOrThrow<T>(res: Response): Promise<T> {
  if (!res.ok) {
    const text = await res.text().catch(() => "");
    throw new Error(`${res.status} ${res.statusText}${text ? `: ${text.slice(0, 200)}` : ""}`);
  }
  return res.json() as Promise<T>;
}


export async function listResourceGroups(connectionId: string): Promise<RgInfo[]> {
  const res = await fetch(`${CONN_PREFIX}/${connectionId}/state-backend/resource-groups`);
  return jsonOrThrow<RgInfo[]>(res);
}


export async function listStorageAccounts(connectionId: string, rg?: string): Promise<SaInfo[]> {
  const qs = rg ? `?rg=${encodeURIComponent(rg)}` : "";
  const res = await fetch(`${CONN_PREFIX}/${connectionId}/state-backend/storage-accounts${qs}`);
  return jsonOrThrow<SaInfo[]>(res);
}


export async function listContainers(connectionId: string, storageAccount: string): Promise<string[]> {
  const qs = `?storage_account=${encodeURIComponent(storageAccount)}`;
  const res = await fetch(`${CONN_PREFIX}/${connectionId}/state-backend/containers${qs}`);
  return jsonOrThrow<string[]>(res);
}


export async function probeStateBackend(connectionId: string, cfg: StateBackendConfig): Promise<ProbeResult> {
  const res = await fetch(`${CONN_PREFIX}/${connectionId}/state-backend/probe`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(cfg),
  });
  return jsonOrThrow<ProbeResult>(res);
}


export async function suggestStateBackend(connectionId: string, body: SuggestRequest): Promise<StateBackendConfig> {
  const res = await fetch(`${CONN_PREFIX}/${connectionId}/state-backend/suggest`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
  });
  return jsonOrThrow<StateBackendConfig>(res);
}


export async function bootstrapStateBackend(
  connectionId: string,
  cfg: StateBackendConfig,
  region: string,
): Promise<StateBackendConfig> {
  const qs = `?region=${encodeURIComponent(region)}`;
  const res = await fetch(`${CONN_PREFIX}/${connectionId}/state-backend/bootstrap${qs}`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(cfg),
  });
  return jsonOrThrow<StateBackendConfig>(res);
}


export async function saveProjectStateBackend(
  projectId: string,
  cfg: StateBackendConfig,
  opts?: { name?: string; cloud?: string },
): Promise<void> {
  // Pass project name + cloud as query params so the backend can
  // lazy-create the projects row if this is the first time it's
  // hearing about this id (UI projects live in localStorage until
  // their first state-backend save).
  const params = new URLSearchParams();
  if (opts?.name) params.set("name", opts.name);
  if (opts?.cloud) params.set("cloud", opts.cloud);
  const qs = params.toString();
  const url = `/api/projects/${projectId}/state-backend${qs ? `?${qs}` : ""}`;
  const res = await fetch(url, {
    method: "PUT",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(cfg),
  });
  if (!res.ok) {
    const text = await res.text().catch(() => "");
    throw new Error(`${res.status} ${res.statusText}${text ? `: ${text.slice(0, 200)}` : ""}`);
  }
}


// Load the project's previously-saved state backend config, or `null`
// if the user hasn't picked one yet. Used by the Deploy modal to
// pre-fill the State Backend section on re-open so the user doesn't
// re-pick on every deploy.
export async function getProjectStateBackend(projectId: string): Promise<StateBackendConfig | null> {
  const res = await fetch(`/api/projects/${projectId}/state-backend`);
  if (!res.ok) {
    const text = await res.text().catch(() => "");
    throw new Error(`${res.status} ${res.statusText}${text ? `: ${text.slice(0, 200)}` : ""}`);
  }
  // FastAPI returns the raw `null` (not wrapped) when there's no saved config.
  const data = (await res.json()) as StateBackendConfig | null;
  return data;
}

// Forget the project's saved state backend. Used after the operator
// has manually deleted the SA in Azure — the next deploy then
// auto-bootstraps a fresh one instead of pre-filling the stale row.
export async function clearProjectStateBackend(projectId: string): Promise<void> {
  const res = await fetch(`/api/projects/${projectId}/state-backend`, {
    method: "DELETE",
  });
  if (!res.ok) {
    const text = await res.text().catch(() => "");
    throw new Error(`${res.status} ${res.statusText}${text ? `: ${text.slice(0, 200)}` : ""}`);
  }
}
