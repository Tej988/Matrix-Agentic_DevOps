// Approval Inbox API surface — slice-1 prereq per ADR-002 + ADR-004.
//
// The backend approval queue doesn't exist yet; this module ships with
// an offline mock fallback so the UI is usable today. When the real
// /api/approvals endpoints land, the mock fallback drops out without
// touching the surfaces that consume this file.
import { api, ApiError } from "./client";
import { MOCK_APPROVALS } from "../../features/approvals/mock-data";

export type AgentId =
  | "security" | "infra" | "l1ops" | "cicd"
  | "monitoring" | "quality" | "rca" | "finops"
  | "observability";

export type Severity = "low" | "medium" | "high" | "critical";

export type ApprovalStatus =
  | "pending"      // awaiting approver decision
  | "approved"     // approved, queued for apply
  | "applying"     // apply running against the target
  | "applied"      // apply succeeded
  | "denied"       // approver rejected; task halted
  | "timeout"      // 24h elapsed with no decision (per ADR-004)
  | "failed";      // apply ran and failed

export type SandboxStatus = "pending" | "passed" | "failed" | "skipped";

export interface ExecutionLog {
  startedAt: string;             // ISO-8601
  completedAt?: string;          // ISO-8601 — null while still in-flight
  durationMs?: number;
  lines: string[];               // shell-like stream of what the executor did
}

export interface SecurityVerdict {
  verdict: "allow" | "escalate" | "deny";
  matched_rule?: string | null;
  rationale?: string | null;
}

export type ErrorKind = "terraform" | "security" | "git" | "preflight" | "runtime";

export interface ErrorInfo {
  kind: ErrorKind;
  reason: string;        // short, human-readable
  fix_action: string;    // one-line suggested next step
  retryable: boolean;    // drives the Retry button in the UI
}

export type PrecheckStatus =
  | "passed" | "failed" | "skipped" | "pending" | "escalated"
  | "clean" | "drift_detected";

export interface PrecheckResult {
  status: PrecheckStatus;
  detail?: string | null;
}

export interface GitRefs {
  branch?: string | null;
  commit_url?: string | null;
  pr_url?: string | null;
}

export interface Approval {
  id: string;
  agent: AgentId;
  agentRunId: string;
  actionType: string;            // "terraform apply", "service-principal create", ...
  target: string;                // resource path / RG name / repo
  severity: Severity;
  /** Root-cause summary — populated by L1 Ops + RCA agents. */
  rca?: string;
  /** Human-readable proposed fix (≤2 lines). */
  proposedFix: string;
  /** TF plan diff or args summary; rendered as a code block. */
  diff?: string;
  sandbox: {
    status: SandboxStatus;
    tier?: 1 | 2;
    output?: string;
    durationMs?: number;
  };
  /** Populated after the row hits the executor (simulate_apply today,
   *  real terraform apply in slice 2). Drawer renders this beneath the
   *  sandbox section so the operator sees exactly what changed. */
  execution?: ExecutionLog;
  /** Security Agent verdict snapshotted at create time. Drives the
   *  security chip on the inbox row + the "auto-allowed by rule X"
   *  banner in the drawer. */
  security?: SecurityVerdict;
  /** Three platform-engineering prechecks the spec calls for —
   *  terraform_validate, security_scan, drift_detection. Populated
   *  on Infra-Agent rows; absent on legacy / PR_DEPLOY rows. */
  prechecks?: Record<string, PrecheckResult>;
  /** PR / commit URLs the GitOpsExecutor records on a successful push. */
  git?: GitRefs;
  /** Set when the executor ran and failed. Drives the fix-action chip
   *  + Retry button. */
  error?: ErrorInfo;
  requestedAt: string;            // ISO-8601
  expiresAt: string;              // ISO-8601 — 24h after requestedAt
  status: ApprovalStatus;
  /** Set when status moves out of pending. */
  decidedAt?: string;
  /** Operator email (or sentinel) who clicked Approve/Deny. */
  decidedBy?: string;
  /** Who triggered this approval — for agent-emitted rows it's the
   *  agent id ("agent:infra"); for UI-triggered rows it's the user
   *  email. Surfaces as "Created by" on the inbox row. */
  createdBy?: string;
  /** Approver comment / denial reason. */
  comment?: string;
}

export interface ApprovalFilters {
  status?: ApprovalStatus | "all";
  agent?: AgentId | "all";
  severity?: Severity | "all";
}

/** List all approvals visible to the current session, optionally filtered. */
export async function listApprovals(filters?: ApprovalFilters): Promise<Approval[]> {
  try {
    const qs = new URLSearchParams();
    if (filters?.status && filters.status !== "all") qs.set("status", filters.status);
    if (filters?.agent && filters.agent !== "all") qs.set("agent", filters.agent);
    if (filters?.severity && filters.severity !== "all") qs.set("severity", filters.severity);
    const path = `/api/approvals${qs.size ? `?${qs.toString()}` : ""}`;
    return await api.get<Approval[]>(path);
  } catch (err) {
    // Backend not implemented yet (slice 1). Fall through to mock data
    // so the inbox renders. Real 401/403 still propagates.
    if (err instanceof ApiError && (err.status === 401 || err.status === 403)) throw err;
    return filterMock(MOCK_APPROVALS, filters);
  }
}

export async function approve(id: string, comment?: string): Promise<Approval> {
  try {
    return await api.post<Approval>(`/api/approvals/${id}/approve`, { comment });
  } catch (err) {
    if (err instanceof ApiError && (err.status === 401 || err.status === 403)) throw err;
    return mockMutate(id, "approved", comment);
  }
}

export async function deny(id: string, reason: string): Promise<Approval> {
  try {
    return await api.post<Approval>(`/api/approvals/${id}/deny`, { reason });
  } catch (err) {
    if (err instanceof ApiError && (err.status === 401 || err.status === 403)) throw err;
    return mockMutate(id, "denied", reason);
  }
}

/** Re-fire the executor on a failed / timed-out approval. Backend
 *  resets the execution log + clears the error chip, then re-queues
 *  the executor with the same raw_args. UI re-poll picks up the
 *  applying status within 2s. */
export async function retry(id: string, note?: string): Promise<Approval> {
  return api.post<Approval>(`/api/approvals/${id}/retry`, { note });
}

/** Hard-delete a terminal-state approval row. Refuses on in-flight
 *  rows (backend returns 409). Used to clear stale demo data + auto-
 *  allowed rows the operator never wanted to see in the queue. */
export async function deleteApproval(id: string): Promise<void> {
  await api.delete_(`/api/approvals/${id}`);
}


/** Response from `POST /api/approvals/{id}/auto-fix`. The fixer reads
 *  the row's iac_files + execution log, calls the LLM, applies
 *  patches in-place to raw_args.iac_files, and returns this summary
 *  so the UI can render what changed (and what was skipped). */
export interface AutoFixResponse {
  status: "runtime" | "give_up";
  fix_applied: boolean;
  confidence: number;
  edits: { file: string; rationale: string }[];
  skipped: { file: string; reason: string; rationale: string }[];
  structural_hint: { resource_type: string; bug_pattern: string; proposed_fix_summary: string } | null;
  give_up_reason: string | null;
  next_step: string;
}

/** Ask the LLM fixer to read this failed approval's apply log + .tf
 *  files and propose patches. On success the backend persists the
 *  patched files into raw_args.iac_files so the next /retry re-applies
 *  the FIXED bundle, not the broken one. */
export async function autoFixApproval(id: string): Promise<AutoFixResponse> {
  return api.post<AutoFixResponse>(`/api/approvals/${id}/auto-fix`, {});
}


/** Flag an in-flight approval for cancellation. The executor checks
 *  the flag between TF stages (init → plan → apply) and aborts cleanly
 *  at the next boundary — typically within 30s. Mid-subprocess kills
 *  would leak partial Azure resources, so we don't do them. */
export async function cancelApproval(id: string): Promise<Approval> {
  return api.post<Approval>(`/api/approvals/${id}/cancel`, {});
}

/** Spawn a destroy-only approval cloned from a successful or failed
 *  deploy. The new row carries action_type="terraform destroy" and
 *  `raw_args.destroy_only=true`; the operator must Approve in the inbox
 *  before the executor actually runs `terraform destroy`. Returns the
 *  new approval so the UI can navigate to it. */
export async function destroyApproval(id: string): Promise<Approval> {
  return api.post<Approval>(`/api/approvals/${id}/destroy`, {});
}

export async function getApproval(id: string): Promise<Approval | null> {
  try {
    return await api.get<Approval>(`/api/approvals/${id}`);
  } catch (err) {
    if (err instanceof ApiError && err.status === 404) return null;
    if (err instanceof ApiError && (err.status === 401 || err.status === 403)) throw err;
    return MOCK_APPROVALS.find((a) => a.id === id) ?? null;
  }
}

// ── Demo trigger — kicks the Infra Agent and routes the resulting
//    approval back into the same inbox. Useful for end-to-end demos.

export interface InfraAgentRunResult {
  approval_id: string;
  summary: string;
}

export async function runL1AgentDemo(): Promise<InfraAgentRunResult> {
  // Body is empty — the backend synthesises a demo ServiceNow ticket
  // (HTTP 503s on vm-prod-app-03) and runs the triage agent. Slice 2
  // replaces this with a real ServiceNow webhook ingestion path.
  return api.post<InfraAgentRunResult>("/api/l1-agent/run", {});
}

/** Send a Studio-generated NetworkArchitecture to the Infra Agent.
 *  Replaces "TF generation goes nowhere" — now the architecture
 *  flows through the agent loop: sandbox-validated → approval row
 *  in the Inbox → human approves → simulated apply runs.
 *
 *  `architecture` matches the backend's NetworkArchitecture shape
 *  (the contract is defined in
 *  backend/matrix_mado/modules/agents/schemas.py). We send the JSON
 *  as-is; the backend's Pydantic validator handles the rest. */
export async function publishArchitectureToInfraAgent(
  architecture: unknown,
  /** When set, the backend uses these SP credentials for the
   *  `terraform apply` instead of the (sandbox) env-var default.
   *  Required for real customer-tenant deploys. */
  cloudConnectionId?: string | null,
  opts?: {
    architectureId?: string;
    projectId?: string;
    triggeredBy?: string;
    /** Pre-rendered TF files from the Studio's deterministic
     *  renderer. Passing these makes the backend deploy *exactly*
     *  what the user designed — incl. public-mode no-VNet
     *  architectures the LLM path would otherwise default away
     *  from. Omit only for spec-driven flows that have no Studio
     *  session. */
    iacFiles?: Array<{ path: string; content: string }>;
  },
): Promise<InfraAgentRunResult> {
  return api.post<InfraAgentRunResult>("/api/infra-agent/run", {
    architecture,
    skip_sandbox: false,
    cloud_connection_id: cloudConnectionId ?? null,
    architecture_id: opts?.architectureId ?? null,
    project_id: opts?.projectId ?? null,
    triggered_by: opts?.triggeredBy ?? null,
    iac_files: opts?.iacFiles ?? null,
  });
}

/** PR_DEPLOY flow — render an architecture's TF and queue an approval
 *  whose executor will push the result to the configured Git provider.
 *  Returns the approval id so the UI can navigate the operator to the
 *  inbox to approve the push.
 *
 *  No git mutation happens server-side until the operator approves the
 *  resulting row in the Inbox. */
export interface PushToGitResult {
  approval_id: string;
  provider: string;
  branch: string;
  summary: string;
}

export async function publishArchitectureToGit(
  architecture: unknown,
  opts: {
    provider?: "github" | "gitlab" | "bitbucket" | "azure_devops";
    repo?: string;
    baseBranch?: string;
    branch?: string;
    commitMessage?: string;
    createPr?: boolean;
    architectureId?: string;
    projectId?: string;
    triggeredBy?: string;
    /** Pre-rendered TF files — same semantics as
     *  publishArchitectureToInfraAgent.iacFiles. The GitOps executor
     *  pushes these verbatim instead of re-rendering from the bundle. */
    iacFiles?: Array<{ path: string; content: string }>;
  } = {},
): Promise<PushToGitResult> {
  return api.post<PushToGitResult>("/api/infra-agent/push-to-git", {
    architecture,
    provider: opts.provider ?? "github",
    repo: opts.repo ?? "",
    base_branch: opts.baseBranch ?? "main",
    branch: opts.branch ?? "",
    commit_message: opts.commitMessage ?? "chore(matrix): generated infrastructure",
    create_pr: opts.createPr ?? true,
    architecture_id: opts.architectureId ?? null,
    project_id: opts.projectId ?? null,
    triggered_by: opts.triggeredBy ?? null,
    iac_files: opts.iacFiles ?? null,
  });
}

export async function runInfraAgentDemo(): Promise<InfraAgentRunResult> {
  const body = {
    spec: {
      client_name: "Demo Customer",
      industry: "SaaS",
      primary_regions: ["East US"],
      secondary_regions: [],
      compliance_regimes: ["SOC2"],
      workload_kinds: ["web-app"],
      scale_tier: "medium",
      target_go_live: null,
      budget_band: null,
      environments: ["dev", "staging", "prod"],
      must_haves: [
        "3-tier web app on Azure",
        "Public load balancer",
        "App servers in private subnet",
        "Managed PostgreSQL",
      ],
      assumptions: ["Demo trigger from the Approval Inbox header."],
    },
    skip_sandbox: false,
  };
  return api.post<InfraAgentRunResult>("/api/infra-agent/run", body);
}

// ── Offline-mode helpers ─────────────────────────────────────────────

function filterMock(all: Approval[], f?: ApprovalFilters): Approval[] {
  return all.filter((a) => {
    if (f?.status && f.status !== "all" && a.status !== f.status) return false;
    if (f?.agent && f.agent !== "all" && a.agent !== f.agent) return false;
    if (f?.severity && f.severity !== "all" && a.severity !== f.severity) return false;
    return true;
  });
}

function mockMutate(id: string, status: ApprovalStatus, comment?: string): Approval {
  const row = MOCK_APPROVALS.find((a) => a.id === id);
  if (!row) throw new Error(`approval not found: ${id}`);
  row.status = status;
  row.decidedAt = new Date().toISOString();
  if (comment) row.comment = comment;
  return { ...row };
}
