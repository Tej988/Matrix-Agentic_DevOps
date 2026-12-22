// Git connectors — push generated code to GitHub / GitLab / Bitbucket / Azure
// DevOps via the matrix_mado backend (tokens live server-side). Used after the
// Code Quality checks pass ("generate → check → push").
export interface ProviderStatus { provider: string; label: string; configured: boolean; target: string }
export interface PushRequest {
  provider: string;
  files: { path: string; content: string }[];
  repo?: string;
  branch?: string;
  base_branch?: string;
  path_prefix?: string;
  commit_message?: string;
  create_pr?: boolean;
  force?: boolean;
}
export interface PushResult {
  ok: boolean; provider: string; configured: boolean;
  branch: string; commit_url: string; pr_url: string; detail: string;
}

export async function getProviders(): Promise<ProviderStatus[]> {
  const res = await fetch("/api/gitops/providers");
  if (!res.ok) throw new Error(`providers → ${res.status}`);
  return res.json();
}

export async function pushToProvider(req: PushRequest): Promise<PushResult> {
  const res = await fetch("/api/gitops/push", {
    method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(req),
  });
  if (!res.ok) throw new Error(`push → ${res.status}`);
  return res.json();
}

// Paste provider creds into the backend's in-memory override layer so
// the operator can push to a repo without restarting uvicorn. Lost
// across process restarts by design; .env stays authoritative for prod.
//
// Returns the refreshed provider_status list so the caller can update
// its "configured?" UI without a second round-trip.
export interface ConfigureProviderRequest {
  provider: "github" | "gitlab" | "bitbucket" | "azure_devops";
  // GitHub
  token?: string;
  owner?: string;
  repo?: string;
  // GitLab additionals
  project?: string;
  url?: string;
  // Bitbucket additionals
  user?: string;
  app_password?: string;
  workspace?: string;
  // ADO additionals
  org_url?: string;
  pat?: string;
}

export async function configureProvider(req: ConfigureProviderRequest): Promise<ProviderStatus[]> {
  const res = await fetch("/api/gitops/configure", {
    method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(req),
  });
  if (!res.ok) {
    const body = await res.text().catch(() => "");
    throw new Error(`configure → ${res.status} ${body}`.trim());
  }
  return res.json();
}

// Fetch existing branches on the configured repo for the given
// provider. Powers Infra Studio's BranchPickerModal — operators
// see a real list (default branch starred) + can switch to "create
// new branch" mode. `ok=false` means the provider isn't configured
// or the live fetch failed; UI falls back to free-text entry then.
export interface BranchList {
  ok: boolean;
  provider: string;
  branches: string[];
  default_branch: string;
  detail: string;
}

export async function listBranches(provider: "github" | "azure_devops"): Promise<BranchList> {
  const res = await fetch(`/api/gitops/branches?provider=${encodeURIComponent(provider)}`);
  if (!res.ok) {
    // Server-side validation error (400) — surface with the same
    // BranchList shape so callers don't need a separate code path.
    const body = await res.text().catch(() => "");
    return {
      ok: false, provider, branches: [], default_branch: "main",
      detail: `${res.status}: ${body || res.statusText}`,
    };
  }
  return res.json();
}
