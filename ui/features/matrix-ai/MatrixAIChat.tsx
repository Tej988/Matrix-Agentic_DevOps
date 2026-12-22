// Reusable Matrix AI chat surface — used by both the full-page route
// and the floating launcher panel. C3 wires this to the SSE streaming
// endpoint + persisted conversations.
//
// Flow:
// 1. On mount with no conversationId → load the most recent thread
// for this (project, user) OR create a fresh one on first send.
// 2. Each turn POSTs to /api/matrix-ai/conversations/{id}/messages
// and reads the SSE stream — emits ``started`` then ``thinking``
// then ``final``. The assistant turn renders the moment ``final``
// lands; nothing waits for a full document load.
// 3. ``conversationId`` is lifted via the optional ``conversationId``
// prop so a parent (the launcher) can switch threads from a
// history dropdown without unmounting the chat.
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { Loader2, Send, Wand2 } from "lucide-react";

import {
 createConversation,
 getConversation,
 listConversations,
 streamMessage,
 type ApprovalRow,
 type ConversationSummary,
 type MatrixAiResponse,
 type MatrixAiWorkspaceContext,
} from "../../lib/api/matrix-ai";
import { useActiveProject, useActiveArchitecture, useProjects } from "../../lib/projects";
import { useSession } from "../auth/auth-store";
import { useActive } from "../orgs/org-store";
import { useWorkspaceMode } from "../orgs/workspace-mode";
import { ResponseCards } from "./ResponseCards";

type Turn =
 | { role: "user"; content: string }
 | { role: "assistant"; content: string; response: MatrixAiResponse; approvals: ApprovalRow[] };

const QUICK_PROMPTS: { label: string; text: string }[] = [
 {
 label: "Design 3-tier app",
 text: "Design a 3-tier web application for production: web tier, app tier, and database tier. Target Azure with high availability across two zones. List the recommended services, network layout, and security controls.",
 },
 {
 label: "Audit IAM",
 text: "Audit the IAM posture across our connected cloud accounts. Identify roles with wildcard permissions, unused access keys older than 90 days, and any service principals with admin-equivalent rights.",
 },
 {
 label: "Cost optimisation",
 text: "Identify the top cost-reduction opportunities across our cloud spend over the last 30 days. Focus on idle resources, oversized compute, and unattached storage.",
 },
 {
 label: "Pipeline for new repo",
 text: "Generate a CI/CD pipeline for a new TypeScript service. Include lint, test, security scan (SAST), container build, push to ECR, and a manual-approval gate before production deploy.",
 },
];

export interface MatrixAIChatProps {
 /** "compact" trims padding + drops the page-header; used by the
 * floating launcher panel. "full" keeps everything visible. */
 density?: "compact" | "full";
 /** Active conversation id. Parent (launcher) owns this so it can
 * switch threads from a dropdown. When undefined, the chat
 * auto-loads the most recent thread or creates a fresh one on
 * the first user message. */
 conversationId?: string | null;
 onConversationChange?: (id: string) => void;
}

export function MatrixAIChat({
 density = "full",
 conversationId: parentConversationId,
 onConversationChange,
}: MatrixAIChatProps) {
 const compact = density === "compact";
 const project = useActiveProject();
 const activeArch = useActiveArchitecture();
 const projects = useProjects();
 const session = useSession();
 const { workspace } = useActive();
 const workspaceMode = useWorkspaceMode(workspace?.id);
 const [draft, setDraft] = useState("");
 const [turns, setTurns] = useState<Turn[]>([]);
 const [pending, setPending] = useState(false);
 const [thinking, setThinking] = useState<string | null>(null);
 const [error, setError] = useState<string | null>(null);
 const [internalConvoId, setInternalConvoId] = useState<string | null>(null);
 const scrollerRef = useRef<HTMLDivElement>(null);
 const conversationId = parentConversationId ?? internalConvoId;

 // ── Workspace context snapshot — sent with every turn ───────────
 const workspaceContext = useMemo<MatrixAiWorkspaceContext>(() => {
 const arch = activeArch?.architecture.arch ?? null;
 // Layer 1 — surface the workspace + active arch tree so the
 // agent reasons against real names instead of guessing.
 const archCountForProject = (id: string) => {
 const p = projects.find((x) => x.id === id);
 if (!p) return 0;
 return p.environments.reduce((acc, e) => acc + e.architectures.length, 0);
 };
 return {
 project_id: project?.id ?? null,
 project_name: project?.name ?? null,
 clouds: project ? [project.cloud] : [],
 has_architecture: !!arch,
 architecture_summary: arch
 ? `${arch.vnets.length} VNet(s), ${arch.connections.length} connection(s)`
 : null,
 open_tickets: 0,
 active_module: "matrix-ai",
 workspace_mode: workspaceMode,
 projects: projects.map((p) => ({
 id: p.id,
 name: p.name,
 cloud: p.cloud,
 status: p.status,
 arch_count: archCountForProject(p.id),
 })),
 active_env_id: activeArch?.environment.id ?? null,
 active_arch_id: activeArch?.architecture.id ?? null,
 active_architecture: arch
 ? {
 connection_count: arch.connections.length,
 vnets: arch.vnets.map((v) => ({
 name: v.name,
 role: v.role,
 cidr: v.cidr,
 subnets: v.subnets.map((s) => ({
 name: s.name,
 purpose: s.purpose,
 service_count: s.services.length,
 })),
 })),
 }
 : null,
 };
 }, [project, activeArch, projects, workspaceMode]);

 // ── Resume the latest thread on mount (when parent doesn't pin) ─
 useEffect(() => {
 if (parentConversationId !== undefined) return; // parent owns the id
 if (internalConvoId) return;
 let cancelled = false;
 (async () => {
 const list = await listConversations({
 project_id: project?.id ?? undefined,
 user_email: session?.email ?? undefined,
 limit: 1,
 });
 if (cancelled) return;
 if (list[0]) {
 setInternalConvoId(list[0].id);
 }
 })();
 return () => { cancelled = true; };
 }, [parentConversationId, internalConvoId, project?.id, session?.email]);

 // ── Hydrate turns from the persisted thread when the id changes ──
 useEffect(() => {
 if (!conversationId) {
 setTurns([]);
 return;
 }
 let cancelled = false;
 (async () => {
 const detail = await getConversation(conversationId);
 if (cancelled || !detail) return;
 const hydrated: Turn[] = detail.messages.map((m) =>
 m.role === "user"
 ? { role: "user", content: m.content }
 : {
 role: "assistant",
 content: m.content,
 response: m.response ?? offlineResponseFallback(m.content),
 approvals: m.approvals ?? [],
 },
 );
 setTurns(hydrated);
 // Scroll to bottom after the thread renders.
 requestAnimationFrame(() => {
 scrollerRef.current?.scrollTo({ top: scrollerRef.current.scrollHeight });
 });
 })();
 return () => { cancelled = true; };
 }, [conversationId]);

 const ensureConversation = useCallback(async (): Promise<string> => {
 if (conversationId) return conversationId;
 const fresh = await createConversation({
 project_id: project?.id ?? null,
 user_email: session?.email ?? null,
 active_module: "matrix-ai",
 });
 if (parentConversationId === undefined) setInternalConvoId(fresh.id);
 onConversationChange?.(fresh.id);
 return fresh.id;
 }, [conversationId, project?.id, session?.email, parentConversationId, onConversationChange]);

 async function submit(text: string) {
 const content = text.trim();
 if (!content || pending) return;
 setError(null);
 setThinking(null);
 const userTurn: Turn = { role: "user", content };
 setTurns((prev) => [...prev, userTurn]);
 setDraft("");
 setPending(true);
 try {
 const cid = await ensureConversation();
 await streamMessage(
 cid,
 { content, context: workspaceContext },
 {
 onStarted: () => {
 // Already optimistically rendered the user turn; nothing
 // to do beyond clearing transient state.
 },
 onThinking: (m) => setThinking(m || "Matrix AI is reasoning…"),
 onFinal: (response, _aid, approvals) => {
 setTurns((prev) => [
 ...prev,
 { role: "assistant", content: response.summary, response, approvals },
 ]);
 setThinking(null);
 requestAnimationFrame(() => {
 scrollerRef.current?.scrollTo({
 top: scrollerRef.current.scrollHeight,
 behavior: "smooth",
 });
 });
 },
 onError: (m) => setError(m),
 },
 );
 } catch (e) {
 setError(e instanceof Error ? e.message : String(e));
 } finally {
 setPending(false);
 setThinking(null);
 }
 }

 return (
 <div className="flex h-full min-h-0 flex-col">
 {/* ── Conversation ─────────────────────────────────────── */}
 <div
 ref={scrollerRef}
 className={`min-h-0 flex-1 overflow-y-auto ${compact ? "px-4 py-4" : "px-6 py-6"}`}
 >
 <div className={`mx-auto ${compact ? "max-w-full" : "max-w-3xl"}`}>
 {turns.length === 0 && !pending && (
 <EmptyState onPick={submit} disabled={pending} compact={compact} />
 )}
 <div className="flex flex-col gap-5">
 {turns.map((turn, i) =>
 turn.role === "user" ? (
 <UserBubble key={i} text={turn.content} />
 ) : (
 <AssistantBubble
 key={i}
 response={turn.response}
 approvals={turn.approvals}
 onApprovalChange={(next) =>
 setTurns((prev) =>
 prev.map((t, j) => {
 if (j !== i || t.role !== "assistant") return t;
 return {
 ...t,
 approvals: t.approvals.map((a) => (a.id === next.id ? next : a)),
 };
 }),
 )
 }
 />
 ),
 )}
 {pending && <ThinkingIndicator message={thinking} />}
 {error && (
 <div className="rounded border border-status-fail/40 bg-status-fail p-3 text-[12px] text-status-fail ">
 {error}
 </div>
 )}
 </div>
 </div>
 </div>

 {/* ── Composer ─────────────────────────────────────────── */}
 <footer
 className={`border-t border-border bg-card ${compact ? "px-4 py-3" : "px-6 py-4"}`}
 >
 <div className={`mx-auto ${compact ? "max-w-full" : "max-w-3xl"}`}>
 <form
 onSubmit={(e) => {
 e.preventDefault();
 submit(draft);
 }}
 className="flex items-end gap-2"
 >
 <textarea
 value={draft}
 onChange={(e) => setDraft(e.target.value)}
 onKeyDown={(e) => {
 if (e.key === "Enter" && (e.metaKey || e.ctrlKey)) {
 e.preventDefault();
 submit(draft);
 }
 }}
 rows={2}
 disabled={pending}
 placeholder={
 compact
 ? "Ask Matrix AI anything… ⌘+Enter to send"
 : "Ask anything platform engineering — architecture, IaC, pipelines, incidents, cost, security…"
 }
 className="flex-1 resize-none rounded-lg border border-border bg-card px-3 py-2 text-sm text-foreground shadow-sm placeholder:text-muted-foreground focus:border-status-purple/40 focus:outline-none focus:ring-2 focus:ring-status-purple/30 disabled:opacity-60 dark:placeholder:text-muted-foreground"
 />
 <button
 type="submit"
 disabled={pending || !draft.trim()}
 className="inline-flex h-10 items-center gap-1.5 rounded-lg bg-status-purple px-4 text-sm font-semibold text-white shadow-sm transition-colors hover:bg-status-purple disabled:cursor-not-allowed disabled:opacity-50"
 aria-label="Send"
 >
 {pending ? <Loader2 className="h-4 w-4 animate-spin" /> : <Send className="h-4 w-4" />}
 {!compact && (pending ? "Thinking…" : "Ask")}
 </button>
 </form>
 {!compact && (
 <div className="mt-1.5 flex items-center justify-between text-[10.5px] text-muted-foreground">
 <span>
 ⌘+Enter to submit · responses are structured (Summary / Analysis / Risks / Plan / Validation / Rollback)
 </span>
 <span className="font-mono">
 {conversationId ? `thread ${conversationId.slice(0, 8)}` : "/api/matrix-ai/ask"}
 </span>
 </div>
 )}
 </div>
 </footer>
 </div>
 );
}

// ── Subcomponents ───────────────────────────────────────────────────

function EmptyState({
 onPick, disabled, compact,
}: { onPick: (text: string) => void; disabled: boolean; compact: boolean }) {
 return (
 <div
 className={`${compact ? "mb-4 p-4" : "mb-6 p-6"} rounded-xl border border-dashed border-border bg-secondary/30 text-center`}
 >
 <div
 className={`mx-auto mb-2 inline-flex items-center justify-center rounded-full bg-linear-to-br from-indigo-500 to-fuchsia-500 text-white ${compact ? "h-8 w-8" : "h-10 w-10"}`}
 >
 <Wand2 className={compact ? "h-4 w-4" : "h-5 w-5"} />
 </div>
 <h2
 className={`font-semibold text-foreground ${compact ? "text-[13px]" : "text-sm"}`}
 >
 Ask Matrix AI a platform engineering question
 </h2>
 <p className={`mt-1 text-muted-foreground ${compact ? "text-[11px]" : "text-[12px]"}`}>
 Every response: Summary · Analysis · Risks · Recommended · Plan · Validation · Rollback.
 </p>
 <div className="mt-3 flex flex-wrap justify-center gap-1.5">
 {QUICK_PROMPTS.map((p) => (
 <button
 key={p.label}
 onClick={() => onPick(p.text)}
 disabled={disabled}
 className="rounded-full border border-border bg-card px-3 py-1 text-[11px] font-medium text-foreground/85 shadow-sm transition-colors hover:border-status-purple/40 hover:text-status-purple disabled:opacity-50 "
 >
 {p.label}
 </button>
 ))}
 </div>
 </div>
 );
}

function UserBubble({ text }: { text: string }) {
 return (
 <div className="flex justify-end">
 <div className="max-w-[80%] rounded-2xl rounded-br-md bg-status-purple px-4 py-2.5 text-sm text-white shadow-sm">
 {text}
 </div>
 </div>
 );
}

function AssistantBubble({
 response, approvals, onApprovalChange,
}: {
 response: MatrixAiResponse;
 approvals: ApprovalRow[];
 onApprovalChange?: (next: ApprovalRow) => void;
}) {
 return (
 <div className="flex flex-col gap-3">
 <ResponseCards response={response} approvals={approvals} onApprovalChange={onApprovalChange} />
 </div>
 );
}

function ThinkingIndicator({ message }: { message: string | null }) {
 return (
 <div className="flex items-center gap-2 text-[12px] text-muted-foreground ">
 <Loader2 className="h-3.5 w-3.5 animate-spin" />
 {message || "Matrix AI is reasoning through your question…"}
 </div>
 );
}

/** Fallback when an older persisted assistant message lacks the full
 * response_json blob (e.g. very early rows). Renders a minimal shape
 * so the bubble doesn't crash. */
function offlineResponseFallback(summary: string): MatrixAiResponse {
 return {
 summary,
 analysis: "(Older message — full structured response not stored.)",
 risks: [],
 recommended_action: "",
 implementation_plan: [],
 validation_steps: [],
 rollback_plan: "",
 model: "—",
 input_tokens: 0,
 output_tokens: 0,
 cost_usd: 0,
 };
}

// Suppress unused-warnings for types only consumed via prop hop-through.
void ({} as ConversationSummary);
