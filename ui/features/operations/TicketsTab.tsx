// Tickets tab — kanban-style view of incidents-as-tickets for the
// active project. Each ticket carries the AI artefacts (triage / RCA /
// mitigation) the Incident Analyzer produced when it was created;
// clicking a card opens a detail drawer with the full thread.
//
// State machine: open → triaging → in_progress → resolved. Tickets
// move through the columns via drag (board-style) OR via the per-card
// status dropdown for keyboard / mobile users.
import { useMemo, useState } from "react";
import { useParams } from "react-router-dom";
import {
  Plus, Search, X, Sparkles, AlertTriangle, ShieldCheck, MessageSquare,
  Brain, ChevronRight, ArrowRight, FileText, User as UserIcon,
} from "lucide-react";
import { Card, CardContent } from "../../components/ui/card";
import { Button } from "../../components/ui/button";
import { Input } from "../../components/ui/input";
import { Badge } from "../../components/ui/badge";
import { EmptyState } from "../../components/ui/empty-state";
import { AnimatedModal, AnimatedDrawer } from "../../components/ui/animated-modal";
import { useToast } from "../../components/ui/toast";
import {
  useTickets, createTicket, changeStatus, reassign, removeTicket,
  STATUS_META, SEVERITY_META, STATUS_FLOW,
  type Ticket, type TicketStatus, type TicketSeverity,
} from "./tickets-store";
import { analyzeIncident } from "../../lib/api/sre";
import { useActiveArchitecture } from "../../lib/projects";
import { CommentsThread } from "../../components/comments/CommentsThread";
import { TEAM_MEMBERS } from "../../lib/team-mock";
import { RcaView } from "./views/RcaView";
import { MitigationView } from "./views/MitigationView";
import { TriageView } from "./views/TriageView";
import { pushNotification } from "../notifications/notifications-store";

// Wrap the existing CommentsThread to keep the import path tidy.
function ThreadFor({ ticketId }: { ticketId: string }) {
  return <CommentsThread targetRef={`ticket:${ticketId}`} title="Ticket discussion" />;
}

// Re-export the path the comments live at for clarity in the codebase.
export const TICKET_COMMENTS_TARGET = (id: string) => `ticket:${id}`;

export function TicketsTab() {
  const toast = useToast();
  const { projectId = "" } = useParams<{ projectId: string }>();
  const tickets = useTickets(projectId);

  const [query, setQuery] = useState("");
  const [composeOpen, setComposeOpen] = useState(false);
  const [openTicketId, setOpenTicketId] = useState<string | null>(null);
  const openTicket = openTicketId ? tickets.find((t) => t.id === openTicketId) ?? null : null;

  // Filter + group.
  const filtered = useMemo(() => {
    if (!query.trim()) return tickets;
    const q = query.toLowerCase();
    return tickets.filter((t) =>
      t.title.toLowerCase().includes(q)
      || t.description.toLowerCase().includes(q)
      || t.severity.toLowerCase().includes(q)
      || t.assignee.toLowerCase().includes(q),
    );
  }, [tickets, query]);

  const byStatus = useMemo(() => {
    const out: Record<TicketStatus, Ticket[]> = {
      open: [], triaging: [], in_progress: [], resolved: [],
    };
    for (const t of filtered) out[t.status].push(t);
    return out;
  }, [filtered]);

  if (tickets.length === 0 && !composeOpen) {
    return (
      <>
        <div className="flex items-start justify-between gap-3 mb-4">
          <div>
            <h1 className="text-xl font-semibold tracking-tight inline-flex items-center gap-2">
              Tickets
            </h1>
            <p className="text-sm text-muted-foreground mt-1">Incident records — AI-triaged, kanban-board, threaded.</p>
          </div>
          <Button onClick={() => setComposeOpen(true)}>
            <Plus className="h-3.5 w-3.5" /> New ticket
          </Button>
        </div>
        <Card>
          <CardContent>
            <EmptyState
              icon={AlertTriangle}
              title="No tickets yet"
              description="Run an RCA from the Incidents tab and click 'Create ticket', or open a new ticket below to triage an incident from scratch."
              primaryAction={{ label: "New ticket", onClick: () => setComposeOpen(true), leadingIcon: Plus }}
            />
          </CardContent>
        </Card>
        {composeOpen && <ComposeTicketModal projectId={projectId} onClose={() => setComposeOpen(false)} />}
      </>
    );
  }

  return (
    <>
      {/* Header */}
      <div className="flex items-start justify-between gap-3 flex-wrap">
        <div>
          <h1 className="text-xl font-semibold tracking-tight">Tickets</h1>
          <p className="text-sm text-muted-foreground mt-0.5">{tickets.length} ticket{tickets.length === 1 ? "" : "s"} in this project · {byStatus.open.length} open · {byStatus.in_progress.length} in progress</p>
        </div>
        <div className="flex items-center gap-2 flex-wrap">
          <div className="relative max-w-md w-72">
            <Search className="h-3.5 w-3.5 absolute left-2.5 top-1/2 -translate-y-1/2 text-muted-foreground" />
            <Input value={query} onChange={(e) => setQuery(e.target.value)} placeholder="Search title, severity, assignee…" className="pl-8 text-sm" />
            {query && (
              <button onClick={() => setQuery("")} className="absolute right-2 top-1/2 -translate-y-1/2 text-muted-foreground hover:text-foreground">
                <X className="h-3 w-3" />
              </button>
            )}
          </div>
          <Button onClick={() => setComposeOpen(true)}>
            <Plus className="h-3.5 w-3.5" /> New ticket
          </Button>
        </div>
      </div>

      {/* Kanban board */}
      <div className="mt-5 grid grid-cols-1 sm:grid-cols-2 xl:grid-cols-4 gap-3">
        {STATUS_FLOW.map((status) => (
          <Column key={status} status={status} tickets={byStatus[status]} onOpen={(id) => setOpenTicketId(id)} />
        ))}
      </div>

      {composeOpen && <ComposeTicketModal projectId={projectId} onClose={() => setComposeOpen(false)} />}
      <TicketDrawer
        ticket={openTicket}
        onClose={() => setOpenTicketId(null)}
        onDelete={(t) => { if (confirm(`Delete ticket ${t.id}?`)) { removeTicket(t.id); setOpenTicketId(null); toast.push({ kind: "info", title: "Ticket deleted", body: t.title }); } }}
      />
    </>
  );
}

// ── Column ─────────────────────────────────────────────────────────
function Column({ status, tickets, onOpen }: {
  status: TicketStatus; tickets: Ticket[]; onOpen: (id: string) => void;
}) {
  const meta = STATUS_META[status];
  return (
    <div className="flex flex-col gap-2 min-h-[200px]">
      <div className={`text-[10px] uppercase tracking-wider font-semibold inline-flex items-center gap-2 px-2 py-1 rounded ${meta.bg} border`}>
        <span className={meta.tone}>{meta.label}</span>
        <span className="text-muted-foreground tabular-nums">{tickets.length}</span>
      </div>
      <div className="flex flex-col gap-2">
        {tickets.length === 0 ? (
          <div className="text-[10px] text-muted-foreground/70 italic px-2 py-3">Empty</div>
        ) : tickets.map((t) => <TicketCard key={t.id} ticket={t} onOpen={() => onOpen(t.id)} />)}
      </div>
    </div>
  );
}

// ── Ticket card ────────────────────────────────────────────────────
function TicketCard({ ticket, onOpen }: { ticket: Ticket; onOpen: () => void }) {
  const sev = SEVERITY_META[ticket.severity];
  const member = TEAM_MEMBERS.find((m) => m.handle === ticket.assignee);
  const hasRca = !!ticket.rca && ticket.rca.ranked.length > 0;
  return (
    <button
      type="button"
      onClick={onOpen}
      className="text-left rounded-md border border-border bg-card p-3 flex flex-col gap-1.5 cursor-pointer transition-[transform,border-color,box-shadow] duration-150 ease-out hover:border-status-purple/40 hover:shadow-md active:scale-[0.99]"
    >
      <div className="flex items-center gap-1.5 text-[10px]">
        <span className={`uppercase tracking-wider font-semibold ${sev.tone}`}>{sev.label}</span>
        <span className="text-muted-foreground font-mono">· {ticket.id}</span>
      </div>
      <div className="text-sm font-medium leading-snug line-clamp-2">{ticket.title}</div>
      <div className="flex items-center justify-between gap-2 text-[11px] text-muted-foreground">
        <span className="inline-flex items-center gap-1 min-w-0">
          <UserIcon className="h-2.5 w-2.5 shrink-0" />
          <span className="truncate">@{ticket.assignee}{member ? ` · ${member.role}` : ""}</span>
        </span>
        {hasRca && (
          <span className="inline-flex items-center gap-0.5 text-status-purple shrink-0">
            <Brain className="h-2.5 w-2.5" /> RCA
          </span>
        )}
      </div>
    </button>
  );
}

// ── Drawer (ticket detail) ─────────────────────────────────────────
function TicketDrawer({ ticket, onClose, onDelete }: {
  ticket: Ticket | null;
  onClose: () => void;
  onDelete: (t: Ticket) => void;
}) {
  const [tab, setTab] = useState<"summary" | "triage" | "rca" | "mitigation" | "discussion" | "history">("summary");
  const sev = ticket ? SEVERITY_META[ticket.severity] : null;
  return (
    <AnimatedDrawer open={!!ticket} onClose={onClose} width="540px">
      {ticket && sev && (
        <div className="flex flex-col h-full">
          {/* Header */}
          <header className="px-5 py-4 border-b border-border shrink-0">
            <div className="flex items-center gap-2 mb-2">
              <span className={`text-[10px] uppercase tracking-wider font-semibold ${sev.tone}`}>{sev.label}</span>
              <span className="text-[10px] text-muted-foreground font-mono">{ticket.id}</span>
              <Badge variant="outline" className={`text-[10px] capitalize ${STATUS_META[ticket.status].tone}`}>
                {STATUS_META[ticket.status].label}
              </Badge>
              <button onClick={onClose} className="ml-auto p-1 rounded text-muted-foreground hover:bg-secondary hover:text-foreground">
                <X className="h-3.5 w-3.5" />
              </button>
            </div>
            <h2 className="text-base font-semibold leading-tight">{ticket.title}</h2>
            <div className="flex items-center gap-2 mt-2 flex-wrap">
              {/* Inline status changer — covers keyboard / mobile users
                  who don't drag. Calls changeStatus directly so the
                  parent re-renders. */}
              <label className="text-[10px] uppercase tracking-wider text-muted-foreground">Status</label>
              <select
                value={ticket.status}
                onChange={(e) => changeStatus(ticket.id, e.target.value as TicketStatus)}
                className="text-xs rounded-md border border-border bg-background px-2 py-1 focus:outline-none focus:ring-2 focus:ring-status-purple/40"
              >
                {STATUS_FLOW.map((s) => <option key={s} value={s}>{STATUS_META[s].label}</option>)}
              </select>
              <label className="text-[10px] uppercase tracking-wider text-muted-foreground ml-2">Assignee</label>
              <select
                value={ticket.assignee}
                onChange={(e) => reassign(ticket.id, e.target.value)}
                className="text-xs rounded-md border border-border bg-background px-2 py-1 focus:outline-none focus:ring-2 focus:ring-status-purple/40"
              >
                {TEAM_MEMBERS.map((m) => <option key={m.handle} value={m.handle}>@{m.handle} — {m.role}</option>)}
              </select>
              <button onClick={() => onDelete(ticket)} className="ml-auto text-[11px] text-muted-foreground hover:text-status-fail">Delete</button>
            </div>
          </header>

          {/* Sub-tabs — only the AI tabs are shown when artefacts exist
              (so a manually-created ticket without RCA stays simple). */}
          <nav className="flex border-b border-border shrink-0 overflow-x-auto">
            <DrawerTab id="summary" current={tab} onPick={setTab} icon={FileText}>Summary</DrawerTab>
            {ticket.triage && <DrawerTab id="triage" current={tab} onPick={setTab} icon={AlertTriangle}>Triage</DrawerTab>}
            {ticket.rca && <DrawerTab id="rca" current={tab} onPick={setTab} icon={Brain}>RCA</DrawerTab>}
            {ticket.mitigation && <DrawerTab id="mitigation" current={tab} onPick={setTab} icon={ShieldCheck}>Mitigation</DrawerTab>}
            <DrawerTab id="discussion" current={tab} onPick={setTab} icon={MessageSquare}>Discussion</DrawerTab>
            <DrawerTab id="history" current={tab} onPick={setTab} icon={ChevronRight}>History</DrawerTab>
          </nav>

          <div className="flex-1 overflow-y-auto p-5">
            {tab === "summary" && (
              <div className="flex flex-col gap-4">
                <div>
                  <div className="text-[10px] uppercase tracking-wider text-muted-foreground mb-1">Description</div>
                  <div className="text-sm leading-relaxed whitespace-pre-wrap">{ticket.description}</div>
                </div>
                {ticket.archNode && (
                  <div>
                    <div className="text-[10px] uppercase tracking-wider text-muted-foreground mb-1">Architecture node</div>
                    <Badge variant="outline" className="text-xs font-mono">{ticket.archNode}</Badge>
                  </div>
                )}
                <div>
                  <div className="text-[10px] uppercase tracking-wider text-muted-foreground mb-1">Timeline</div>
                  <div className="text-xs text-muted-foreground">Created {new Date(ticket.createdAt).toLocaleString()}{ticket.createdAt !== ticket.updatedAt ? ` · last updated ${new Date(ticket.updatedAt).toLocaleString()}` : ""}</div>
                </div>
              </div>
            )}
            {tab === "triage" && ticket.triage && <TriageView triage={ticket.triage} />}
            {tab === "rca" && ticket.rca && <RcaView rca={ticket.rca} />}
            {tab === "mitigation" && ticket.mitigation && <MitigationView mitigation={ticket.mitigation} triage={ticket.triage} />}
            {tab === "discussion" && <ThreadFor ticketId={ticket.id} />}
            {tab === "history" && (
              <ul className="flex flex-col gap-2">
                {ticket.history.slice().reverse().map((ev, i) => (
                  <li key={i} className="text-xs flex items-start gap-2">
                    <span className="h-1.5 w-1.5 rounded-full bg-status-purple mt-1.5 shrink-0" />
                    <div className="flex-1 min-w-0">
                      <div className="font-medium">{ev.actor} · <span className="text-muted-foreground font-normal">{ev.type}</span></div>
                      <div className="text-muted-foreground">{ev.detail}</div>
                      <div className="text-[10px] text-muted-foreground/70 mt-0.5">{new Date(ev.ts).toLocaleString()}</div>
                    </div>
                  </li>
                ))}
              </ul>
            )}
          </div>
        </div>
      )}
    </AnimatedDrawer>
  );
}

function DrawerTab({ id, current, onPick, icon: Icon, children }: {
  id: "summary" | "triage" | "rca" | "mitigation" | "discussion" | "history";
  current: typeof id;
  onPick: (id: typeof current) => void;
  icon: React.ComponentType<{ className?: string }>;
  children: React.ReactNode;
}) {
  const active = current === id;
  return (
    <button
      onClick={() => onPick(id)}
      className={`px-4 py-2 text-xs inline-flex items-center gap-1.5 border-b-2 transition-colors whitespace-nowrap ${active ? "border-status-purple text-foreground font-medium" : "border-transparent text-muted-foreground hover:text-foreground"}`}
    >
      <Icon className="h-3 w-3" /> {children}
    </button>
  );
}

// ── Compose modal — new ticket from scratch ───────────────────────
function ComposeTicketModal({ projectId, onClose }: { projectId: string; onClose: () => void }) {
  const toast = useToast();
  const active = useActiveArchitecture();
  const [description, setDescription] = useState("");
  const [severity, setSeverity] = useState<TicketSeverity | "">("");
  const [running, setRunning] = useState(false);

  const onCreate = async (withRca: boolean) => {
    if (!description.trim() || !projectId) return;
    setRunning(true);
    try {
      let triage, rca, mitigation;
      if (withRca && active?.architecture.arch) {
        const analysis = await analyzeIncident(
          { description: description.trim(), severity: severity || undefined },
          active.architecture.arch,
        );
        triage = analysis.triage; rca = analysis.rca; mitigation = analysis.mitigation;
      }
      const title = description.split(/[.!?\n]/)[0].slice(0, 80) || "Incident";
      const t = createTicket({
        projectId, title, description: description.trim(),
        severity: severity || undefined, triage, rca, mitigation,
      });
      toast.push({
        kind: "success",
        title: `Ticket ${t.id} created`,
        body: withRca ? `RCA agent ran · ${t.severity} · @${t.assignee}` : `${t.severity} · @${t.assignee}`,
      });
      pushNotification({
        channel: withRca ? "ai" : "system",
        title: `Ticket ${t.id} opened`,
        body: `${t.severity} · ${title}`,
      });
      onClose();
    } catch (err) {
      toast.push({ kind: "error", title: "Couldn't create ticket", body: err instanceof Error ? err.message : "Unknown error." });
    } finally {
      setRunning(false);
    }
  };

  return (
    <AnimatedModal open onClose={onClose}>
      <div className="bg-card border border-border rounded-xl shadow-2xl overflow-hidden flex flex-col max-h-[80vh]">
        <header className="px-5 py-3 border-b border-border flex items-center gap-2 shrink-0">
          <Sparkles className="h-4 w-4 text-status-purple" />
          <div>
            <div className="text-sm font-semibold">New ticket</div>
            <div className="text-[11px] text-muted-foreground">Auto-triage classifies severity + assigns to an on-call agent. Optionally run the RCA agent on submit.</div>
          </div>
          <button onClick={onClose} className="ml-auto p-1 rounded text-muted-foreground hover:bg-secondary hover:text-foreground"><X className="h-3.5 w-3.5" /></button>
        </header>
        <div className="p-5 flex flex-col gap-3 overflow-y-auto">
          <label className="text-[10px] uppercase tracking-wider text-muted-foreground">Describe the incident</label>
          <textarea
            value={description}
            onChange={(e) => setDescription(e.target.value)}
            rows={5}
            placeholder="payments-api on aks-prod throwing 503s; p99 latency 8s for the last 10 min on the /checkout endpoint after the 14:02 deploy."
            className="w-full resize-y rounded-md border border-border bg-background p-2.5 text-sm focus:outline-none focus:ring-2 focus:ring-status-purple/40"
          />
          <div>
            <label className="text-[10px] uppercase tracking-wider text-muted-foreground">Severity hint (optional)</label>
            <select
              value={severity}
              onChange={(e) => setSeverity(e.target.value as TicketSeverity | "")}
              className="mt-1 w-full text-sm rounded-md border border-border bg-background px-2.5 py-2 focus:outline-none focus:ring-2 focus:ring-status-purple/40"
            >
              <option value="">Let auto-triage infer</option>
              <option value="SEV1">SEV1 · outage</option>
              <option value="SEV2">SEV2 · degraded</option>
              <option value="SEV3">SEV3 · partial</option>
              <option value="SEV4">SEV4 · informational</option>
            </select>
          </div>
        </div>
        <footer className="px-5 py-3 border-t border-border flex items-center justify-end gap-2 shrink-0">
          <Button size="sm" variant="ghost" onClick={onClose}>Cancel</Button>
          <Button size="sm" variant="outline" disabled={!description.trim() || running} onClick={() => onCreate(false)}>
            Create only
          </Button>
          <Button size="sm" disabled={!description.trim() || running || !active?.architecture.arch} onClick={() => onCreate(true)} title={!active?.architecture.arch ? "Open an architecture first — RCA needs the graph as context." : undefined}>
            <Brain className="h-3.5 w-3.5" /> {running ? "Running RCA…" : "Create + run RCA"}
            <ArrowRight className="h-3 w-3" />
          </Button>
        </footer>
      </div>
    </AnimatedModal>
  );
}

