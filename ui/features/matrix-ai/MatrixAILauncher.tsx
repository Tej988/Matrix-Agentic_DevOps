// Matrix AI — global bottom-right floating launcher.
//
// Always-on entry to the Platform Engineer agent. Renders a stylish
// round FAB pinned to the bottom-right of every authenticated route;
// clicking it slides up a 480×640 chat panel anchored above the
// button. Hidden on the unauthenticated /login + /share routes (the
// caller — main.tsx — only mounts the launcher inside the AuthGate
// route group).
//
// C3 additions:
// • Thread history dropdown in the panel header lists the user's
// recent conversations (project-scoped); click switches threads
// without unmounting the chat.
// • "+" button starts a fresh thread.
//
// Keyboard:
// ⌘ K / Ctrl K toggle the panel
// Esc close it (or dismiss the history dropdown)
import { useCallback, useEffect, useRef, useState } from "react";
import { AnimatePresence, motion, useReducedMotion } from "framer-motion";
import { Link, useNavigate } from "react-router-dom";
import { GripVertical, History, Maximize2, Plus, X } from "lucide-react";

import {
 archiveConversation,
 createConversation,
 listConversations,
 type ConversationSummary,
} from "../../lib/api/matrix-ai";
import { useActiveProject } from "../../lib/projects";
import { useSession } from "../auth/auth-store";
import { useActive } from "../orgs/org-store";
import { useWorkspaceMode } from "../orgs/workspace-mode";
import { MatrixAIChat } from "./MatrixAIChat";
import { MatrixAILogo } from "./MatrixAILogo";

// localStorage key for the drag-positioned launcher offset. Values
// are pixels from the bottom-right corner (positive = inset from
// the edge); persists across reloads so the user only repositions
// once per device.
const LAUNCHER_POS_KEY = "matrix.launcher.pos.v1";

interface LauncherPos { right: number; bottom: number }

function loadLauncherPos(): LauncherPos {
 try {
 const raw = localStorage.getItem(LAUNCHER_POS_KEY);
 if (!raw) return { right: 24, bottom: 24 };
 const p = JSON.parse(raw) as LauncherPos;
 if (typeof p.right === "number" && typeof p.bottom === "number") return p;
 } catch { /* ignore */ }
 return { right: 24, bottom: 24 };
}


export function MatrixAILauncher() {
 const [open, setOpen] = useState(false);
 const [conversationId, setConversationId] = useState<string | null>(null);
 const [recent, setRecent] = useState<ConversationSummary[]>([]);
 const [historyOpen, setHistoryOpen] = useState(false);
 // Drag-to-reposition state. The launcher remembers its position
 // across reloads so the user only nudges it out of the way once.
 // We track in {right, bottom} offset (not absolute coords) so it
 // stays anchored to the corner the user moved it toward — feels
 // more natural than free-floating coordinates.
 const [pos, setPos] = useState<LauncherPos>(loadLauncherPos);
 const [dragging, setDragging] = useState(false);
 const dragStart = useRef<{ x: number; y: number; right: number; bottom: number; moved: boolean } | null>(null);
 const reduced = useReducedMotion();
 const project = useActiveProject();
 const session = useSession();
 const navigate = useNavigate();

 // ⌘K / Ctrl-K toggles. Esc closes panel or history dropdown.
 useEffect(() => {
 function onKey(e: KeyboardEvent) {
 if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === "k") {
 e.preventDefault();
 setOpen((v) => !v);
 } else if (e.key === "Escape") {
 if (historyOpen) setHistoryOpen(false);
 else if (open) setOpen(false);
 }
 }
 window.addEventListener("keydown", onKey);
 return () => window.removeEventListener("keydown", onKey);
 }, [open, historyOpen]);

 // Layer 1 — listen for ``portal.navigate`` tool-executor events.
 // The tool-executor dispatches a CustomEvent rather than calling
 // useNavigate directly so it stays decoupled from react-router.
 useEffect(() => {
 function onNavigate(e: Event) {
 const detail = (e as CustomEvent<{ path: string }>).detail;
 if (detail?.path) navigate(detail.path);
 }
 window.addEventListener("matrix-ai:navigate", onNavigate as EventListener);
 return () => window.removeEventListener("matrix-ai:navigate", onNavigate as EventListener);
 }, [navigate]);

 // Refresh the recent-threads list whenever the panel opens or the
 // active conversation changes — cheap call, keeps the dropdown live.
 const reloadHistory = useCallback(async () => {
 const list = await listConversations({
 project_id: project?.id ?? undefined,
 user_email: session?.email ?? undefined,
 limit: 20,
 });
 setRecent(list);
 }, [project?.id, session?.email]);

 useEffect(() => {
 if (open) void reloadHistory();
 }, [open, conversationId, reloadHistory]);

 async function startNewThread() {
 const fresh = await createConversation({
 project_id: project?.id ?? null,
 user_email: session?.email ?? null,
 active_module: "matrix-ai",
 });
 setConversationId(fresh.id);
 setHistoryOpen(false);
 void reloadHistory();
 }

 async function pickThread(id: string) {
 setConversationId(id);
 setHistoryOpen(false);
 }

 async function archiveThread(id: string) {
 await archiveConversation(id);
 if (conversationId === id) setConversationId(null);
 void reloadHistory();
 }

 // ── Drag-to-reposition handlers ─────────────────────────────────
 // Pointer-based so it works on touch + mouse + pen. Distinguish
 // click (<6px total drift) from drag — on click we toggle the
 // panel, on drag we move the FAB and skip the toggle.
 const handlePointerDown = (e: React.PointerEvent<HTMLButtonElement>) => {
 e.currentTarget.setPointerCapture(e.pointerId);
 dragStart.current = {
 x: e.clientX,
 y: e.clientY,
 right: pos.right,
 bottom: pos.bottom,
 moved: false,
 };
 };
 const handlePointerMove = (e: React.PointerEvent<HTMLButtonElement>) => {
 const start = dragStart.current;
 if (!start) return;
 const dx = e.clientX - start.x;
 const dy = e.clientY - start.y;
 // Crossed the dead zone — this is a drag, not a click. Switch
 // to drag mode and start updating position.
 if (!start.moved && Math.hypot(dx, dy) > 6) {
 start.moved = true;
 setDragging(true);
 }
 if (!start.moved) return;
 // Clamp to viewport so the launcher can't be dragged off-screen.
 const FAB_SIZE = 56;
 const maxRight = window.innerWidth - FAB_SIZE - 8;
 const maxBottom = window.innerHeight - FAB_SIZE - 8;
 const nextRight = Math.max(8, Math.min(maxRight, start.right - dx));
 const nextBottom = Math.max(8, Math.min(maxBottom, start.bottom - dy));
 setPos({ right: nextRight, bottom: nextBottom });
 };
 const handlePointerUp = (e: React.PointerEvent<HTMLButtonElement>) => {
 e.currentTarget.releasePointerCapture(e.pointerId);
 const start = dragStart.current;
 dragStart.current = null;
 if (start?.moved) {
 // Was a drag — persist the new position, don't toggle.
 try { localStorage.setItem(LAUNCHER_POS_KEY, JSON.stringify(pos)); } catch { /* ignore */ }
 setDragging(false);
 return;
 }
 // Was a click — toggle the panel.
 setOpen((v) => !v);
 };

 return (
 <>
 {/* ── Floating Action Button ────────────────────────────────── */}
 <div
 className="pointer-events-none fixed z-50 flex h-14 w-14 items-center justify-center"
 style={{ right: `${pos.right}px`, bottom: `${pos.bottom}px` }}
 >
 {!open && !dragging && (
 <span
 aria-hidden
 className="absolute inset-0 rounded-full bg-linear-to-br from-indigo-500 via-purple-500 to-fuchsia-500 opacity-60 blur-md animate-pulse"
 />
 )}
 {/* Drag grip — appears on hover. Long-press anywhere on the
 button also drags, but the explicit grip telegraphs that
 the launcher is movable when the user wonders why it's
 on top of their content. */}
 <span
 aria-hidden
 className={`pointer-events-none absolute -top-1 -right-1 z-10 inline-flex h-5 w-5 items-center justify-center rounded-full bg-card text-white/70 ring-1 ring-white/20 shadow-md transition-opacity ${
 dragging ? "opacity-100" : "opacity-0 group-hover:opacity-100"
 }`}
 title="Drag anywhere to reposition"
 >
 <GripVertical className="h-3 w-3" />
 </span>
 <button
 onPointerDown={handlePointerDown}
 onPointerMove={handlePointerMove}
 onPointerUp={handlePointerUp}
 aria-label={open ? "Close Matrix AI" : "Open Matrix AI"}
 aria-expanded={open}
 title={open ? "Close Matrix AI" : "Click to open · Drag to reposition"}
 className={`group pointer-events-auto relative flex h-14 w-14 items-center justify-center rounded-full bg-background text-white shadow-lg ring-1 ring-white/20 transition-transform hover:scale-105 hover:shadow-2xl focus:outline-none focus-visible:ring-2 focus-visible:ring-indigo-400 ${
 dragging ? "scale-105 cursor-grabbing" : "cursor-grab"
 }`}
 >
 {open ? <X className="h-5 w-5" /> : <MatrixAILogo size={44} animate />}
 </button>
 </div>

 {/* ── Slide-up Panel ────────────────────────────────────────── */}
 <AnimatePresence>
 {open && (
 <motion.aside
 key="matrix-ai-panel"
 initial={reduced ? { opacity: 0 } : { opacity: 0, y: 20, scale: 0.98 }}
 animate={reduced ? { opacity: 1 } : { opacity: 1, y: 0, scale: 1 }}
 exit={reduced ? { opacity: 0 } : { opacity: 0, y: 20, scale: 0.98 }}
 transition={{ duration: 0.18, ease: [0.4, 0, 0.2, 1] }}
 role="dialog"
 aria-label="Matrix AI"
 // Anchor the panel to the same corner the launcher's on,
 // offset 72px above so the FAB still peeks out below.
 style={{ right: `${pos.right}px`, bottom: `${pos.bottom + 72}px` }}
 className="fixed z-50 flex h-[min(80vh,640px)] w-[min(92vw,480px)] flex-col overflow-hidden rounded-2xl border border-border bg-card shadow-2xl "
 >
 <PanelHeader
 onClose={() => setOpen(false)}
 onNewThread={startNewThread}
 onToggleHistory={() => setHistoryOpen((v) => !v)}
 historyOpen={historyOpen}
 recent={recent}
 activeId={conversationId}
 onPickThread={pickThread}
 onArchive={archiveThread}
 />
 <div className="min-h-0 flex-1">
 <MatrixAIChat
 density="compact"
 conversationId={conversationId}
 onConversationChange={setConversationId}
 />
 </div>
 </motion.aside>
 )}
 </AnimatePresence>
 </>
 );
}

interface PanelHeaderProps {
 onClose: () => void;
 onNewThread: () => void;
 onToggleHistory: () => void;
 historyOpen: boolean;
 recent: ConversationSummary[];
 activeId: string | null;
 onPickThread: (id: string) => void;
 onArchive: (id: string) => void;
}

function PanelHeader({
 onClose, onNewThread, onToggleHistory, historyOpen,
 recent, activeId, onPickThread, onArchive,
}: PanelHeaderProps) {
 // Show the current workspace mode + persona so the user knows
 // which side of Matrix AI is answering (Build = Principal
 // Engineer, Operate = SRE Responder, Hybrid = unified).
 const { workspace } = useActive();
 const mode = useWorkspaceMode(workspace?.id);
 const personaLabel =
 mode === "operate" ? "SRE responder" :
 mode === "build" ? "Principal engineer" :
 "Principal engineer · responder";
 const modeChip =
 mode === "build" ? { label: "BUILD", cls: "bg-status-purple/10 text-status-purple ring-indigo-400/30 " } :
 mode === "operate" ? { label: "OPERATE", cls: "bg-status-pass/10 text-status-pass ring-emerald-400/30 " } :
 { label: "HYBRID", cls: "bg-secondary text-muted-foreground ring-border" };
 return (
 <header className="relative flex shrink-0 items-center gap-2 border-b border-border px-3 py-3 ">
 <MatrixAILogo size={28} />
 <div className="min-w-0 flex-1">
 <div className="flex items-center gap-1.5">
 <h2 className="truncate text-[13px] font-semibold text-foreground ">
 Matrix AI
 </h2>
 <span
 className={`shrink-0 rounded px-1 py-0.5 text-[9px] font-bold uppercase tracking-[0.14em] ring-1 ${modeChip.cls}`}
 title={`Workspace mode: ${mode}`}
 >
 {modeChip.label}
 </span>
 </div>
 <p className="truncate text-[10.5px] text-muted-foreground ">
 {personaLabel} · query, design, investigate, invoke
 </p>
 </div>
 <button
 onClick={onToggleHistory}
 title="Recent threads"
 aria-expanded={historyOpen}
 className={`inline-flex h-7 w-7 items-center justify-center rounded transition-colors ${
 historyOpen
 ? "bg-status-purple text-status-purple "
 : "text-muted-foreground hover:bg-secondary/50 hover:text-foreground "
 }`}
 >
 <History className="h-3.5 w-3.5" />
 </button>
 <button
 onClick={onNewThread}
 title="New thread"
 className="inline-flex h-7 w-7 items-center justify-center rounded text-muted-foreground transition-colors hover:bg-secondary/50 hover:text-foreground "
 >
 <Plus className="h-3.5 w-3.5" />
 </button>
 <Link
 to="/matrix-ai"
 onClick={onClose}
 title="Open in full screen"
 className="inline-flex h-7 w-7 items-center justify-center rounded text-muted-foreground transition-colors hover:bg-secondary/50 hover:text-foreground "
 >
 <Maximize2 className="h-3.5 w-3.5" />
 </Link>
 <button
 onClick={onClose}
 title="Close (Esc)"
 className="inline-flex h-7 w-7 items-center justify-center rounded text-muted-foreground transition-colors hover:bg-secondary/50 hover:text-foreground "
 >
 <X className="h-3.5 w-3.5" />
 </button>

 {/* ── History dropdown ─────────────────────────────────────── */}
 {historyOpen && (
 <div
 role="menu"
 className="absolute left-3 right-3 top-[calc(100%+4px)] z-10 max-h-72 overflow-y-auto rounded-lg border border-border bg-card py-1 shadow-xl "
 >
 {recent.length === 0 ? (
 <p className="px-3 py-4 text-center text-[11px] text-muted-foreground">
 No prior threads in this workspace yet.
 </p>
 ) : (
 recent.map((c) => (
 <div
 key={c.id}
 className={`group flex items-start gap-2 px-3 py-1.5 text-[12px] transition-colors hover:bg-secondary/50 ${
 c.id === activeId ? "bg-status-purple " : ""
 }`}
 >
 <button
 type="button"
 onClick={() => onPickThread(c.id)}
 className="min-w-0 flex-1 text-left"
 >
 <div className="truncate font-medium text-foreground ">
 {c.title}
 </div>
 <div className="truncate text-[10px] text-muted-foreground">
 {formatRelative(c.last_message_at)}
 {c.active_module ? ` · ${c.active_module}` : ""}
 </div>
 </button>
 <button
 type="button"
 onClick={(e) => {
 e.stopPropagation();
 onArchive(c.id);
 }}
 title="Archive thread"
 className="invisible h-5 w-5 shrink-0 items-center justify-center rounded text-muted-foreground transition-colors hover:bg-status-fail hover:text-status-fail group-hover:visible group-hover:inline-flex "
 >
 <X className="h-3 w-3" />
 </button>
 </div>
 ))
 )}
 </div>
 )}
 </header>
 );
}

function formatRelative(iso: string): string {
 const then = new Date(iso).getTime();
 const now = Date.now();
 const diffSec = Math.max(0, Math.round((now - then) / 1000));
 if (diffSec < 60) return "just now";
 if (diffSec < 3600) return `${Math.round(diffSec / 60)}m ago`;
 if (diffSec < 86400) return `${Math.round(diffSec / 3600)}h ago`;
 return `${Math.round(diffSec / 86400)}d ago`;
}
