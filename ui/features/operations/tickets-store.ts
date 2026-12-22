// Operations tickets store.
//
// Bridges the gap between the AI-generated RCA flow (which produces a
// rich SREAnalysis) and the durable "thing the on-call engineer
// actually works" — a ticket. Real ITSM integration (ServiceNow /
// Jira / PagerDuty) is Q2 / P1; this store ships the persistence +
// state machine the UI needs today, frontend-only, listener-pattern +
// localStorage.
//
// State machine (mirrors a simplified ITSM lifecycle):
//   open      → ticket created, no one looking yet.
//   triaging  → severity + suspected component classified.
//   in_progress → mitigation underway.
//   resolved  → fix applied + verified; SLO impact closed.
//
// Every ticket can carry the AI artefacts: the triage / RCA / mitigation
// blocks (when created from the Incident Analyzer) plus a free-form
// note thread (later — Operations gets a CommentsThread per ticket
// using the existing primitive).
//
// Scope is per-project: each project workspace gets its own ticket
// queue (founder restriction — no cross-project visibility).
import { useEffect, useState } from "react";
import type { TriageResult, RcaHypotheses, MitigationPlan } from "./sre-types";

export type TicketStatus = "open" | "triaging" | "in_progress" | "resolved";
export type TicketSeverity = "SEV1" | "SEV2" | "SEV3" | "SEV4";

export interface Ticket {
  id: string;                      // tkt_xxx
  projectId: string;
  title: string;
  description: string;             // the incident text the user pasted
  severity: TicketSeverity;
  status: TicketStatus;
  /** Optional - the agent or human currently working it. Defaults to
   *  "unassigned" so the kanban "Open" column is visually distinct. */
  assignee: string;
  /** AI artefacts captured at ticket-creation time. Snapshot — not
   *  re-derived; if the user re-runs RCA they can update via the
   *  matching action ("Update ticket with new RCA"). */
  triage?: TriageResult;
  rca?: RcaHypotheses;
  mitigation?: MitigationPlan;
  /** Architecture node the user identified as the locus, if any. Used
   *  for cross-link back into the canvas. */
  archNode?: string;
  /** Free-form note appended on status changes — a thin audit log. */
  history: TicketEvent[];
  createdAt: string;
  updatedAt: string;
}

export interface TicketEvent {
  ts: string;
  actor: string;
  type: "created" | "assigned" | "status" | "comment" | "rca-attached";
  detail: string;
}

const LKEY = "matrix.tickets.v1";

type Listener = () => void;
const listeners = new Set<Listener>();
const emit = () => listeners.forEach((l) => l());

function rid(): string {
  return "tkt_" + Math.random().toString(36).slice(2, 9) + Date.now().toString(36).slice(-4);
}

function read(): Ticket[] {
  if (typeof localStorage === "undefined") return [];
  try {
    const raw = localStorage.getItem(LKEY);
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed) ? (parsed as Ticket[]) : [];
  } catch { return []; }
}

function write(items: Ticket[]): void {
  try { localStorage.setItem(LKEY, JSON.stringify(items)); }
  catch (err) { console.error("Failed to persist tickets:", err); return; }
  emit();
}

// ── Public API ─────────────────────────────────────────────────────
export interface CreateTicketInput {
  projectId: string;
  title: string;
  description: string;
  severity?: TicketSeverity;
  triage?: TriageResult;
  rca?: RcaHypotheses;
  mitigation?: MitigationPlan;
  archNode?: string;
}

/** Create a ticket. The auto-triage heuristic below mirrors what a
 *  cheap classifier agent would do: look at severity hints + a few
 *  keyword signals to pick an initial status + assignee. */
export function createTicket(input: CreateTicketInput): Ticket {
  const now = new Date().toISOString();
  // TriageResult exposes `severity_assessed` (the agent's verdict). We
  // prefer the explicit input.severity when the caller has one; else
  // honour the AI; else fall back to a keyword classifier.
  const sev: TicketSeverity = input.severity
    ?? (input.triage?.severity_assessed as TicketSeverity | undefined)
    ?? autoSeverity(input.description);
  const initialStatus: TicketStatus = input.rca ? "triaging" : "open";
  const assignee = autoAssign(sev, input.description);
  const t: Ticket = {
    id: rid(),
    projectId: input.projectId,
    title: input.title.trim() || "Untitled incident",
    description: input.description,
    severity: sev,
    status: initialStatus,
    assignee,
    triage: input.triage,
    rca: input.rca,
    mitigation: input.mitigation,
    archNode: input.archNode,
    history: [
      { ts: now, actor: "system", type: "created", detail: `Created at ${sev} · auto-assigned to ${assignee}` },
      ...(input.rca ? [{ ts: now, actor: "rca-agent", type: "rca-attached" as const, detail: `Ranked ${input.rca.ranked.length} hypotheses` }] : []),
    ],
    createdAt: now,
    updatedAt: now,
  };
  const cur = read();
  write([t, ...cur]);
  return t;
}

export function updateTicket(id: string, patch: Partial<Ticket>): Ticket | undefined {
  const cur = read();
  const idx = cur.findIndex((t) => t.id === id);
  if (idx < 0) return undefined;
  const updated: Ticket = { ...cur[idx], ...patch, updatedAt: new Date().toISOString() };
  cur[idx] = updated;
  write(cur);
  return updated;
}

export function changeStatus(id: string, status: TicketStatus, actor = "you"): void {
  const cur = read();
  const idx = cur.findIndex((t) => t.id === id);
  if (idx < 0) return;
  const prev = cur[idx].status;
  if (prev === status) return;
  cur[idx] = {
    ...cur[idx],
    status,
    updatedAt: new Date().toISOString(),
    history: [
      ...cur[idx].history,
      { ts: new Date().toISOString(), actor, type: "status", detail: `${prev} → ${status}` },
    ],
  };
  write(cur);
}

export function reassign(id: string, assignee: string, actor = "you"): void {
  const cur = read();
  const idx = cur.findIndex((t) => t.id === id);
  if (idx < 0) return;
  if (cur[idx].assignee === assignee) return;
  cur[idx] = {
    ...cur[idx],
    assignee,
    updatedAt: new Date().toISOString(),
    history: [
      ...cur[idx].history,
      { ts: new Date().toISOString(), actor, type: "assigned", detail: `→ ${assignee}` },
    ],
  };
  write(cur);
}

/** Attach an RCA result to an existing ticket (e.g. after a re-run). */
export function attachRca(id: string, rca: RcaHypotheses, mitigation?: MitigationPlan, triage?: TriageResult): void {
  const cur = read();
  const idx = cur.findIndex((t) => t.id === id);
  if (idx < 0) return;
  cur[idx] = {
    ...cur[idx],
    rca,
    mitigation: mitigation ?? cur[idx].mitigation,
    triage: triage ?? cur[idx].triage,
    updatedAt: new Date().toISOString(),
    history: [
      ...cur[idx].history,
      { ts: new Date().toISOString(), actor: "rca-agent", type: "rca-attached", detail: `Re-ranked ${rca.ranked.length} hypotheses` },
    ],
  };
  write(cur);
}

export function removeTicket(id: string): void {
  write(read().filter((t) => t.id !== id));
}

export function listTickets(projectId: string): Ticket[] {
  return read()
    .filter((t) => t.projectId === projectId)
    .sort((a, b) => b.createdAt.localeCompare(a.createdAt));
}

export function getTicket(id: string): Ticket | undefined {
  return read().find((t) => t.id === id);
}

// ── React hooks ────────────────────────────────────────────────────
export function useTickets(projectId: string | undefined): Ticket[] {
  const [v, setV] = useState<Ticket[]>(() => projectId ? listTickets(projectId) : []);
  useEffect(() => {
    if (!projectId) { setV([]); return; }
    const l = () => setV(listTickets(projectId));
    l();
    listeners.add(l);
    return () => { listeners.delete(l); };
  }, [projectId]);
  return v;
}

// ── Auto-triage helpers (mocked agent behaviour) ───────────────────
/** Pick an initial severity from the free-form description using a
 *  tiny keyword bag. A real classifier would beat this; for the demo
 *  it's enough to feel agentic. */
function autoSeverity(desc: string): TicketSeverity {
  const t = desc.toLowerCase();
  if (/outage|down|p0|sev[\s-]?1|production.*broken/.test(t)) return "SEV1";
  if (/critical|spike|elevated|paging|sev[\s-]?2/.test(t)) return "SEV2";
  if (/warning|noisy|degrad|slow|sev[\s-]?3/.test(t)) return "SEV3";
  return "SEV4";
}

/** Pick an assignee from the team-mock roster based on signals in
 *  the description. Maps domain hints → handle, falls back to the
 *  generic on-call alias. */
function autoAssign(severity: TicketSeverity, desc: string): string {
  const t = desc.toLowerCase();
  if (/security|pii|breach|vulnerab|cve/.test(t)) return "raj";
  if (/data|pipeline|ingest|etl|warehouse|lake/.test(t)) return "noah";
  if (/payment|api|aks|eks|deploy|infra/.test(t)) return "priya";
  if (severity === "SEV1" || severity === "SEV2") return "amelia"; // SRE lead picks up the pages
  return "amelia";
}

// ── Visual metadata ────────────────────────────────────────────────
export const STATUS_META: Record<TicketStatus, { label: string; tone: string; bg: string }> = {
  open:        { label: "Open",        tone: "text-status-info",    bg: "bg-status-info/10 border-status-info/40" },
  triaging:    { label: "Triaging",    tone: "text-status-purple",  bg: "bg-status-purple/10 border-status-purple/40" },
  in_progress: { label: "In progress", tone: "text-status-warning", bg: "bg-status-warning/10 border-status-warning/40" },
  resolved:    { label: "Resolved",    tone: "text-status-pass",    bg: "bg-status-pass/10 border-status-pass/40" },
};

export const SEVERITY_META: Record<TicketSeverity, { label: string; tone: string }> = {
  SEV1: { label: "SEV1", tone: "text-status-fail" },
  SEV2: { label: "SEV2", tone: "text-status-warning" },
  SEV3: { label: "SEV3", tone: "text-status-info" },
  SEV4: { label: "SEV4", tone: "text-muted-foreground" },
};

export const STATUS_FLOW: TicketStatus[] = ["open", "triaging", "in_progress", "resolved"];
