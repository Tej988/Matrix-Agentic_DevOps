// Typed client for the Matrix AI Enterprise Platform Engineer.
//
// Three entry points:
//
//   - ``ask({...})`` — one-off synchronous question. No persistence,
//     no SSE. Used by callers that don't want a thread.
//   - ``streamMessage({...})`` — sends a turn against an existing
//     conversation and consumes the SSE response. Persists both turns
//     server-side; resumable across panel open/close + browser tabs.
//   - Conversation CRUD — ``createConversation()``, ``listConversations()``,
//     ``getConversation()``, ``archiveConversation()``.
//
// Mirrors the convention from lib/api/iac-assistant.ts — if the
// backend is unreachable, ``ask()`` returns a polite offline response.
// The streaming + CRUD paths surface real errors so the UI can show
// what's wrong.
import { api } from "./client";

export type ChatRole = "user" | "assistant";

export interface MatrixAiChatMessage {
  role: ChatRole;
  content: string;
}

export type Cloud = "azure" | "aws" | "gcp";

// Layer 1 — portal awareness. Matrix AI sees the workspace's
// projects + the active architecture's tree on every turn so its
// plans target real names + ids rather than guesses.

export interface MatrixAiProjectRef {
  id: string;
  name: string;
  cloud: Cloud;
  status: string;
  arch_count: number;
}

export interface MatrixAiSubnetRef {
  name: string;
  purpose: string;
  service_count: number;
}

export interface MatrixAiVNetRef {
  name: string;
  role: string;
  cidr: string;
  subnets: MatrixAiSubnetRef[];
}

export interface MatrixAiArchitectureDetail {
  vnets: MatrixAiVNetRef[];
  connection_count: number;
}

export type WorkspaceMode = "build" | "operate" | "hybrid";

export interface MatrixAiWorkspaceContext {
  project_id?: string | null;
  project_name?: string | null;
  clouds: Cloud[];
  has_architecture: boolean;
  architecture_summary?: string | null;
  open_tickets: number;
  active_module?: string | null;
  projects?: MatrixAiProjectRef[];
  active_architecture?: MatrixAiArchitectureDetail | null;
  active_env_id?: string | null;
  active_arch_id?: string | null;
  /** Drives backend persona selection — "build" / "hybrid" → Principal
   *  Platform Engineer; "operate" → Autonomous SRE Responder. */
  workspace_mode?: WorkspaceMode;
}

export interface MatrixAiRequest {
  messages: MatrixAiChatMessage[];
  context: MatrixAiWorkspaceContext;
}

export type RiskLikelihood = "low" | "medium" | "high";
export type RiskImpact = "low" | "medium" | "high" | "critical";
export type StepSideEffect = "read" | "write" | "approval";
export type ToolRiskTier = "read" | "write" | "approval";

export type VerifierLens = "" | "security" | "cost" | "reliability";

export interface MatrixAiRisk {
  title: string;
  likelihood: RiskLikelihood;
  impact: RiskImpact;
  mitigation: string;
  /** Set when the risk came from the adversarial verifier panel
   *  (L4) rather than the main agent. Empty string = main agent. */
  flagged_by?: VerifierLens;
}

export interface ToolArg {
  name: string;
  value: string;
}

export interface MatrixAiStep {
  title: string;
  tool: string;
  rationale: string;
  side_effect: StepSideEffect;
  tool_args: ToolArg[];
  tool_label: string | null;
  tool_description: string | null;
  tool_risk_tier: ToolRiskTier | null;
}

export type ApprovalStatus =
  | "pending"
  | "approved"
  | "rejected"
  | "executed"
  | "failed";

export interface ApprovalRow {
  id: string;
  conversation_id: string;
  message_id: string;
  step_index: number;
  tool_id: string;
  tool_args: ToolArg[];
  title: string;
  rationale: string;
  risk_tier: ToolRiskTier;
  status: ApprovalStatus;
  decided_by: string | null;
  decision_note: string | null;
  decided_at: string | null;
  executed_at: string | null;
  execution_result: Record<string, unknown> | null;
  requested_at: string;
}

export interface MatrixAiValidation {
  description: string;
  method: string;
}

export interface MatrixAiResponse {
  summary: string;
  analysis: string;
  risks: MatrixAiRisk[];
  recommended_action: string;
  implementation_plan: MatrixAiStep[];
  validation_steps: MatrixAiValidation[];
  rollback_plan: string;
  model: string;
  input_tokens: number;
  output_tokens: number;
  cost_usd: number;
  /** Local-only: where the answer came from. Backend never returns
   *  this field; the client tags it after a successful fetch. */
  source?: "ai" | "offline";
}

export interface MatrixAiTool {
  id: string;
  label: string;
  description: string;
  risk_tier: ToolRiskTier;
  wraps: string;
}

const ASK = "/api/matrix-ai/ask";
const TOOLS = "/api/matrix-ai/tools";

export async function ask(req: MatrixAiRequest): Promise<MatrixAiResponse> {
  try {
    const resp = await api.post<MatrixAiResponse>(ASK, req);
    return { ...resp, source: "ai" };
  } catch {
    return offlineResponse(req);
  }
}

export async function listTools(): Promise<MatrixAiTool[]> {
  try {
    return await api.get<MatrixAiTool[]>(TOOLS);
  } catch {
    return [];
  }
}

// ─── Conversation CRUD ──────────────────────────────────────────────

export interface ConversationSummary {
  id: string;
  project_id: string | null;
  user_email: string | null;
  title: string;
  active_module: string | null;
  last_message_at: string;
  created_at: string;
  archived: boolean;
}

export interface PersistedMessage {
  id: string;
  sequence: number;
  role: ChatRole;
  content: string;
  response: MatrixAiResponse | null;
  approvals: ApprovalRow[];
  created_at: string;
}

export interface ConversationDetail {
  conversation: ConversationSummary;
  messages: PersistedMessage[];
}

const CONVERSATIONS = "/api/matrix-ai/conversations";

export async function createConversation(input: {
  project_id?: string | null;
  user_email?: string | null;
  active_module?: string | null;
  title?: string | null;
}): Promise<ConversationSummary> {
  return api.post<ConversationSummary>(CONVERSATIONS, input);
}

export async function listConversations(params: {
  project_id?: string | null;
  user_email?: string | null;
  limit?: number;
} = {}): Promise<ConversationSummary[]> {
  const q = new URLSearchParams();
  if (params.project_id) q.set("project_id", params.project_id);
  if (params.user_email) q.set("user_email", params.user_email);
  if (params.limit) q.set("limit", String(params.limit));
  const path = q.toString() ? `${CONVERSATIONS}?${q}` : CONVERSATIONS;
  try {
    return await api.get<ConversationSummary[]>(path);
  } catch {
    return [];
  }
}

export async function getConversation(id: string): Promise<ConversationDetail | null> {
  try {
    return await api.get<ConversationDetail>(`${CONVERSATIONS}/${id}`);
  } catch {
    return null;
  }
}

export async function archiveConversation(id: string): Promise<ConversationSummary | null> {
  try {
    return await api.delete_<ConversationSummary>(`${CONVERSATIONS}/${id}`);
  } catch {
    return null;
  }
}

// ─── Approval decisions ─────────────────────────────────────────────

const APPROVALS = "/api/matrix-ai/approvals";

export async function decideApproval(
  id: string,
  decision: "approved" | "rejected",
  note?: string,
): Promise<ApprovalRow> {
  return api.post<ApprovalRow>(`${APPROVALS}/${id}/decide`, { decision, note });
}

export async function recordApprovalExecution(
  id: string,
  ok: boolean,
  result: Record<string, unknown>,
): Promise<ApprovalRow> {
  return api.post<ApprovalRow>(`${APPROVALS}/${id}/execution`, { ok, result });
}

// ─── SSE streaming turn ─────────────────────────────────────────────

export type StreamEventType = "started" | "thinking" | "final" | "error";

export interface StreamEvent {
  type: StreamEventType;
  ts: string;
  payload: Record<string, unknown>;
}

export interface StreamHandlers {
  onStarted?: (payload: { conversation_id: string; user_message_id: string; user_sequence: number }) => void;
  onThinking?: (message: string) => void;
  onFinal?: (response: MatrixAiResponse, assistantMessageId: string, approvals: ApprovalRow[]) => void;
  onError?: (message: string) => void;
}

/** Stream a new user turn into an existing conversation.
 *
 *  POSTs ``content`` + ``context`` to
 *  ``/api/matrix-ai/conversations/{id}/messages`` and reads the
 *  SSE stream from the response body. Calls the per-event handler
 *  as each named event lands. Returns when the stream closes or
 *  ``signal`` aborts.
 *
 *  We use ``fetch`` + a manual reader (not EventSource) because
 *  EventSource is GET-only and we need a POST body.
 */
export async function streamMessage(
  conversationId: string,
  body: { content: string; context: MatrixAiWorkspaceContext },
  handlers: StreamHandlers,
  signal?: AbortSignal,
): Promise<void> {
  const res = await fetch(
    `${CONVERSATIONS}/${conversationId}/messages`,
    {
      method: "POST",
      headers: { "Content-Type": "application/json", Accept: "text/event-stream" },
      body: JSON.stringify(body),
      signal,
    },
  );
  if (!res.ok || !res.body) {
    const text = await res.text().catch(() => "");
    handlers.onError?.(`stream ${res.status}: ${text.slice(0, 200) || res.statusText}`);
    return;
  }

  const reader = res.body.getReader();
  const decoder = new TextDecoder();
  let buffer = "";
  try {
    while (true) {
      const { value, done } = await reader.read();
      if (done) break;
      buffer += decoder.decode(value, { stream: true });
      // SSE framing: blank line separates events.
      const events = buffer.split("\n\n");
      buffer = events.pop() ?? "";
      for (const block of events) dispatchEvent(block, handlers);
    }
  } finally {
    reader.releaseLock();
  }
}

function dispatchEvent(block: string, h: StreamHandlers): void {
  let eventType: string | null = null;
  let data: string | null = null;
  for (const line of block.split("\n")) {
    if (line.startsWith("event:")) eventType = line.slice(6).trim();
    else if (line.startsWith("data:")) data = (data ? data + "\n" : "") + line.slice(5).trim();
  }
  if (!eventType || !data) return;
  let parsed: StreamEvent;
  try {
    parsed = JSON.parse(data) as StreamEvent;
  } catch {
    return;
  }
  const payload = parsed.payload ?? {};
  switch (eventType) {
    case "started":
      h.onStarted?.(payload as never);
      break;
    case "thinking":
      h.onThinking?.((payload.message as string) ?? "");
      break;
    case "final": {
      const response = payload.response as MatrixAiResponse | undefined;
      const aid = (payload.assistant_message_id as string) ?? "";
      const approvals = (payload.approvals as ApprovalRow[] | undefined) ?? [];
      if (response) h.onFinal?.(response, aid, approvals);
      break;
    }
    case "error":
      h.onError?.((payload.message as string) ?? "Unknown error");
      break;
  }
}

/** Deterministic stand-in when the backend is unreachable. Returns
 *  the same 7-section shape so the UI doesn't branch — the user just
 *  sees an "offline" badge on the response. */
function offlineResponse(req: MatrixAiRequest): MatrixAiResponse {
  const question = req.messages[req.messages.length - 1]?.content?.trim() ?? "";
  return {
    summary: question
      ? `I received your question — but the Matrix AI backend is unreachable. Here is a deterministic stand-in answer.`
      : "Matrix AI is offline.",
    analysis:
      "The backend at `/api/matrix-ai/ask` did not respond. " +
      "Either the FastAPI process is down or the network proxy is misconfigured. " +
      "Once the backend is reachable I'll re-run this with full reasoning, tool selection, and risk analysis.",
    risks: [
      {
        title: "Operating without live analysis",
        likelihood: "high",
        impact: "medium",
        mitigation:
          "Do not act on this response. Restart the backend (`uvicorn matrix_mado.api:app --host 0.0.0.0 --port 8000`) and re-ask.",
      },
    ],
    recommended_action:
      "Restart the Matrix AI backend and re-submit the question.",
    implementation_plan: [
      {
        title: "Restart the backend process",
        tool: "advisory",
        rationale:
          "Once the FastAPI process is back up, /api/matrix-ai/ask will return live analysis.",
        side_effect: "read",
        tool_args: [],
        tool_label: "Advisory note",
        tool_description: null,
        tool_risk_tier: "read",
      },
    ],
    validation_steps: [
      {
        description: "Backend health endpoint responds",
        method: "curl -fsS http://localhost:8000/api/health",
      },
    ],
    rollback_plan: "",
    model: "offline",
    input_tokens: 0,
    output_tokens: 0,
    cost_usd: 0,
    source: "offline",
  };
}
