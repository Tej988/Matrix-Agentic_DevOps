// New-incident composer for the IT Management module. Captures the
// incident, fires the Incident Resolution workflow, and on completion
// writes a ticket to the operations tickets-store with the agent-
// authored RCA + resolution attached.
//
// Two-step: composer → live agent trace. The trace modal is the
// shared AgenticRunnerModal so it looks the same wherever a workflow
// runs from.
import { useMemo, useState } from "react";
import { AlertTriangle, X, Sparkles } from "lucide-react";
import { Button } from "../../components/ui/button";
import { Input } from "../../components/ui/input";
import { AnimatedModal } from "../../components/ui/animated-modal";
import { useToast } from "../../components/ui/toast";
import { useActiveProject } from "../../lib/projects";
import { useWorkflows } from "../agent-control-tower/workflows-store";
import { createTicket } from "../operations/tickets-store";
import { pushNotification } from "../notifications/notifications-store";
import { AgenticRunnerModal } from "./AgenticRunnerModal";
import type { RunContext } from "./agentic-runner";

export function NewIncidentModal({ open, onClose }: { open: boolean; onClose: () => void }) {
  const toast = useToast();
  const project = useActiveProject();
  const workflows = useWorkflows();
  // The Incident Resolution Pipeline is seeded under a stable id by
  // the IT Management module on mount.
  const incidentWf = useMemo(() => workflows.find((w) => w.id === "seed_incident-resolution"), [workflows]);

  const [title, setTitle] = useState("");
  const [description, setDescription] = useState("");
  const [running, setRunning] = useState(false);

  const canStart = !!project && !!incidentWf && !!description.trim();

  const startRunner = () => {
    if (!canStart) return;
    setRunning(true);
  };

  const onRunComplete = (ctx: RunContext) => {
    if (!project) return;
    const ticket = createTicket({
      projectId: project.id,
      title: title.trim() || (typeof ctx.service === "string" ? `Incident on ${ctx.service}` : "Incident"),
      description,
      severity: (ctx.severity as "SEV1" | "SEV2" | "SEV3" | "SEV4" | undefined) ?? "SEV2",
    });
    pushNotification({
      channel: "ai",
      title: `Ticket ${ticket.id} ${ctx.ticketAutoResolved ? "auto-resolved" : "opened"}`,
      body: typeof ctx.ticketUpdate === "string" ? (ctx.ticketUpdate as string) : ticket.title,
      link: "/",
    });
    toast.push({
      kind: "success",
      title: ctx.ticketAutoResolved ? `Ticket ${ticket.id} auto-resolved` : `Ticket ${ticket.id} opened`,
      body: typeof ctx.ticketUpdate === "string" ? (ctx.ticketUpdate as string) : `Severity ${ticket.severity}, assigned @${ticket.assignee}.`,
    });
    // Close both modals; reset state for next time.
    setRunning(false);
    setTitle(""); setDescription("");
    onClose();
  };

  return (
    <>
      <AnimatedModal open={open && !running} onClose={onClose}>
        <div className="bg-card border border-border rounded-xl shadow-2xl overflow-hidden flex flex-col max-h-[80vh] w-[560px] max-w-[calc(100vw-2rem)]">
          <header className="px-5 py-3 border-b border-border flex items-center gap-2 shrink-0">
            <AlertTriangle className="h-4 w-4 text-status-purple" />
            <div>
              <div className="text-sm font-semibold">New incident</div>
              <div className="text-[11px] text-muted-foreground">Filing this fires the Incident Resolution Pipeline — six agents will diagnose + remediate live.</div>
            </div>
            <button onClick={onClose} className="ml-auto p-1 rounded text-muted-foreground hover:bg-secondary hover:text-foreground"><X className="h-3.5 w-3.5" /></button>
          </header>
          <div className="p-5 flex flex-col gap-3 overflow-y-auto">
            <div>
              <label className="text-[10px] uppercase tracking-wider text-muted-foreground">Title (optional)</label>
              <Input value={title} onChange={(e) => setTitle(e.target.value)} placeholder="payments-api intermittent 503s" className="mt-1 text-sm" />
            </div>
            <div>
              <label className="text-[10px] uppercase tracking-wider text-muted-foreground">Describe the incident</label>
              <textarea
                value={description}
                onChange={(e) => setDescription(e.target.value)}
                rows={6}
                placeholder="payments-api on aks-prod throwing 503s; p99 latency 8s for the last 10 min on the /checkout endpoint after the 14:02 deploy."
                className="mt-1 w-full resize-y rounded-md border border-border bg-background p-2.5 text-sm focus:outline-none focus:ring-2 focus:ring-status-purple/40"
                autoFocus
              />
              <div className="mt-1 text-[10px] text-muted-foreground">Tip — keep it specific. The Incident Resolver agent extracts the affected service from this text.</div>
            </div>
            {!incidentWf && (
              <div className="text-[11px] text-status-warning inline-flex items-center gap-1.5">
                <AlertTriangle className="h-3 w-3" /> Incident Resolution workflow isn't seeded — re-open the IT Management module to register it.
              </div>
            )}
          </div>
          <footer className="px-5 py-3 border-t border-border flex items-center justify-end gap-2 shrink-0">
            <Button size="sm" variant="ghost" onClick={onClose}>Cancel</Button>
            <Button size="sm" onClick={startRunner} disabled={!canStart}>
              <Sparkles className="h-3.5 w-3.5" /> Start agents
            </Button>
          </footer>
        </div>
      </AnimatedModal>

      <AgenticRunnerModal
        open={running}
        onClose={() => { setRunning(false); }}
        workflow={incidentWf ?? null}
        title="Incident Resolution Pipeline"
        subtitle={title || description.split(/[.!?\n]/)[0].slice(0, 80)}
        initialContext={{
          incidentTitle: title,
          incidentDescription: description,
          projectName: project?.name,
        }}
        onComplete={onRunComplete}
      />
    </>
  );
}
