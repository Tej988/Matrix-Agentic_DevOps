// Frontend client for the backend's /api/cloud-connect connections.
// Mirrors the schema in backend/matrix_mado/modules/cloud_connect/
// schemas.py — keep them aligned manually (no codegen yet).
//
// Used by the Cloud Connection modal that captures Azure Service
// Principal credentials before a real `terraform apply` can run.

export type CloudKind = "azure" | "aws";
export type ConnectionStatus =
  | "draft"
  | "connected"
  | "auth_failed"
  | "test_pending"
  | "scanning"
  | "ready";

export interface AzureSpAuth {
  kind: "azure_sp";
  tenant_id: string;
  client_id: string;
  client_secret: string;
  subscription_id: string;
}

export interface AwsAccessKeyAuth {
  kind: "aws_access_key";
  access_key_id: string;
  secret_access_key: string;
  default_region?: string;
}

export type AuthPayload = AzureSpAuth | AwsAccessKeyAuth;

export interface ConnectionDraft {
  label: string;
  cloud: CloudKind;
  auth: AuthPayload;
}

export interface ConnectionInfo {
  id: string;
  label: string;
  cloud: CloudKind;
  auth_kind: "azure_sp" | "aws_access_key" | "aws_assume_role";
  status: ConnectionStatus;
  scope_summary: string;
  last_tested_at: string | null;
  last_scanned_at: string | null;
  detail: string;
}

export interface ConnectionTestResult {
  ok: boolean;
  status: ConnectionStatus;
  scope_summary: string;
  detail: string;
}


const PREFIX = "/api/cloud-connect/connections";


async function jsonOrThrow<T>(res: Response): Promise<T> {
  if (!res.ok) {
    const text = await res.text().catch(() => "");
    throw new Error(`${res.status} ${res.statusText}${text ? `: ${text.slice(0, 200)}` : ""}`);
  }
  return res.json() as Promise<T>;
}


export async function listConnections(): Promise<ConnectionInfo[]> {
  const res = await fetch(PREFIX);
  const data = await jsonOrThrow<{ connections: ConnectionInfo[] }>(res);
  return data.connections;
}


export async function createConnection(draft: ConnectionDraft): Promise<ConnectionInfo> {
  const res = await fetch(PREFIX, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(draft),
  });
  return jsonOrThrow<ConnectionInfo>(res);
}


export async function testConnection(id: string): Promise<ConnectionTestResult> {
  const res = await fetch(`${PREFIX}/${id}/test`, { method: "POST" });
  return jsonOrThrow<ConnectionTestResult>(res);
}


export async function deleteConnection(id: string): Promise<void> {
  const res = await fetch(`${PREFIX}/${id}`, { method: "DELETE" });
  if (!res.ok && res.status !== 204) {
    throw new Error(`${res.status} ${res.statusText}`);
  }
}


export async function updateConnection(id: string, draft: ConnectionDraft): Promise<ConnectionInfo> {
  const res = await fetch(`${PREFIX}/${id}`, {
    method: "PATCH",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(draft),
  });
  return jsonOrThrow<ConnectionInfo>(res);
}


// Non-secret auth fields the Edit modal pre-fills (tenant/client/sub
// for Azure SP, access_key_id/region for AWS). Secrets never round-trip
// — the user always re-pastes those.
export interface ConnectionEditPrefill {
  id: string;
  label: string;
  cloud: CloudKind;
  auth_kind: "azure_sp" | "aws_access_key" | "aws_assume_role";
  tenant_id?: string | null;
  client_id?: string | null;
  subscription_id?: string | null;
  access_key_id?: string | null;
  default_region?: string | null;
  role_arn?: string | null;
}


export async function getConnectionPrefill(id: string): Promise<ConnectionEditPrefill> {
  const res = await fetch(`${PREFIX}/${id}/edit-prefill`);
  return jsonOrThrow<ConnectionEditPrefill>(res);
}
