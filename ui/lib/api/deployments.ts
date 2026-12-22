// Deployments API surface — the user-facing noun for "I asked Matrix
// to put this architecture into Azure". A deployment maps 1:1 to an
// Infra-Agent approval today, just projected through a lifecycle
// vocabulary (PENDING_APPROVAL → APPROVED → RUNNING → SUCCESS/FAILED)
// that's easier to scan than the fine-grained approval state machine.

import { api } from "./client";
import type { Severity, ErrorInfo } from "./approvals";

export type DeploymentStatus =
  | "PENDING_APPROVAL"
  | "APPROVED"
  | "RUNNING"
  | "SUCCESS"
  | "FAILED"
  | "DENIED"
  | "TIMEOUT";

export interface Deployment {
  id: string;
  approvalId: string;
  architectureId?: string | null;
  projectId?: string | null;
  target: string;
  severity: Severity;
  status: DeploymentStatus;
  createdAt: string;
  createdBy?: string | null;
  approvedAt?: string | null;
  approvedBy?: string | null;
  completedAt?: string | null;
  durationMs?: number | null;
  cloudConnectionId?: string | null;
  actionType: string;
  error?: ErrorInfo;
}

export interface DeploymentFilters {
  status?: DeploymentStatus | "all";
  projectId?: string;
}

export async function listDeployments(filters?: DeploymentFilters): Promise<Deployment[]> {
  const qs = new URLSearchParams();
  if (filters?.status && filters.status !== "all") qs.set("status", filters.status);
  if (filters?.projectId) qs.set("project_id", filters.projectId);
  const path = `/api/deployments${qs.size ? `?${qs.toString()}` : ""}`;
  return api.get<Deployment[]>(path);
}

export async function getDeployment(id: string): Promise<Deployment> {
  return api.get<Deployment>(`/api/deployments/${id}`);
}
