// New change-ticket composer. Captures title + target + before/after,
// fires the Change Management Pipeline (Change Planner → Validation →
// Security score → Executor → Ansible → status update), and writes a
// ChangeTicket with the agent-emitted impact analysis attached.
import { useMemo, useState } from "react";
import { Workflow as WorkflowIcon, X, Sparkles, AlertTriangle } from "lucide-react";
import { Button } from "../../components/ui/button";
import { Input } from "../../components/ui/input";
import { AnimatedModal } from "../../components/ui/animated-modal";
import { useToast } from "../../components/ui/toast";
import { useActiveProject } from "../../lib/projects";
import { useWorkflows } from "../agent-control-tower/workflows-store";
import { pushNotification } from "../notifications/notifications-store";
import { AgenticRunnerModal } from "./AgenticRunnerModal";
import {
  createChange, attachImpact, updateChange, analyseImpact,
} from "./changes-store";
import type { RunContext } from "./agentic-runner";

export function NewChangeModal({ open, onClose }: { open: boolean; onClose: () => void }) {
  const toast = useToast();
  const project = useActiveProject();
  const workflows = useWorkflows();
  const changeWf = useMemo(() => workflows.find((w) => w.id === "seed_change-management"), [workflows]);

  const [title, setTitle] = useState("");
  const [target, setTarget] = useState("");
  const [fromState, setFromState] = useState("");
  const [toState, setToState] = useState("");
  const [description, setDescription] = useState("");
  const [running, setRunning] = useState(false);
  const [pendingChangeId, setPendingChangeId] = useState<string | null>(null);

  // Live impact preview so the user can see what the Planner agent
  // will produce before clicking submit. Same analyseImpact() the
  // runner uses, so what's shown = what's recorded.
  const previewImpact = useMemo(() => {
    if (!target.trim()) return null;
    return analyseImpact({ target, description, fromState, toState });
  }, [target, description, fromState, toState]);

  const canStart = !!project && !!changeWf && !!target.trim() && !!title.trim();

  const startRunner = () => {
    if (!canStart || !project) return;
    const c = createChange({
      projectId: project.id,
      title,
      description,
      target,
      fromState: fromState || undefined,
      toState: toState || undefined,
    });
    setPendingChangeId(c.id);
    setRunning(true);
  };

  const onRunComplete = (ctx: RunContext) => {
    if (!pendingChangeId || !previewImpact) return;
    // Persist the impact + advance the change ticket to its final
    // state — done if the executor walked clean, awaiting_approval
    // otherwise (so a human can still gate critical changes).
    attachImpact(pendingChangeId, previewImpact);
    if (ctx.changeApplied) {
      updateChange(pendingChangeId, { status: "done" }, "change-executor");
      pushNotification({
        channel: "deploy",
        title: `Change ${pendingChangeId} executed`,
        body: `${title} — risk ${previewImpact.risk}.`,
      });
      toast.push({
        kind: "success",
        title: `Change executed`,
        body: `${target} — all health checks green.`,
      });
    } else {
      toast.push({
        kind: "info",
        title: `Change awaiting approval`,
        body: `Risk ${previewImpact.risk}. Open Operations to approve the window.`,
      });
    }
    setRunning(false);
    setPendingChangeId(null);
    setTitle(""); setTarget(""); setDescription(""); setFromState(""); setToState("");
    onClose();
  };

  return (
    <>
      <AnimatedModal open={open && !running} onClose={onClose}>
        <div className="bg-card border border-border rounded-xl shadow-2xl overflow-hidden flex flex-col max-h-[85vh] w-[640px] max-w-[calc(100vw-2rem)]">
          <header className="px-5 py-3 border-b border-border flex items-center gap-2 shrink-0">
            <WorkflowIcon className="h-4 w-4 text-status-purple" />
            <div>
              <div className="text-sm font-semibold">New change ticket</div>
              <div className="text-[11px] text-muted-foreground">The Change Management Pipeline analyses impact + risk, then executes during the approved window.</div>
            </div>
            <button onClick={onClose} className="ml-auto p-1 rounded text-muted-foreground hover:bg-secondary hover:text-foreground"><X className="h-3.5 w-3.5" /></button>
          </header>
          <div className="p-5 flex flex-col gap-3 overflow-y-auto">
            <div>
              <label className="text-[10px] uppercase tracking-wider text-muted-foreground">Title</label>
              <Input value={title} onChange={(e) => setTitle(e.target.value)} placeholder="Upgrade EKS cluster 1.28 → 1.30" className="mt-1 text-sm" autoFocus />
            </div>
            <div>
              <label className="text-[10px] uppercase tracking-wider text-muted-foreground">Target (what's changing)</label>
              <Input value={target} onChange={(e) => setTarget(e.target.value)} placeholder="eks-prod control plane" className="mt-1 text-sm" />
              <div className="text-[10px] text-muted-foreground mt-1">Keywords here drive the impact analysis. Use the catalog name where possible (e.g. eks-prod, rds-payments).</div>
            </div>
            <div className="grid sm:grid-cols-2 gap-3">
              <div>
                <label className="text-[10px] uppercase tracking-wider text-muted-foreground">From state</label>
                <Input value={fromState} onChange={(e) => setFromState(e.target.value)} placeholder="K8s 1.28" className="mt-1 text-sm" />
              </div>
              <div>
                <label className="text-[10px] uppercase tracking-wider text-muted-foreground">To state</label>
                <Input value={toState} onChange={(e) => setToState(e.target.value)} placeholder="K8s 1.30" className="mt-1 text-sm" />
              </div>
            </div>
            <div>
              <label className="text-[10px] uppercase tracking-wider text-muted-foreground">Description / runbook</label>
              <textarea
                value={description}
                onChange={(e) => setDescription(e.target.value)}
                rows={4}
                placeholder="Roll out the upgrade with zero downtime — drain nodes one at a time."
                className="mt-1 w-full resize-y rounded-md border border-border bg-background p-2.5 text-sm focus:outline-none focus:ring-2 focus:ring-status-purple/40"
              />
            </div>

            {previewImpact && (
              <div className="rounded-md border border-status-purple/30 bg-status-purple/5 p-3 flex flex-col gap-1.5">
                <div className="text-[10px] uppercase tracking-wider text-status-purple inline-flex items-center gap-1.5">
                  <Sparkles className="h-3 w-3" /> Live impact pre-check
                </div>
                <div className="text-xs">
                  Risk <span className={previewImpact.risk === "critical" || previewImpact.risk === "high" ? "text-status-fail font-semibold" : previewImpact.risk === "medium" ? "text-status-warning font-semibold" : "text-status-pass font-semibold"}>{previewImpact.risk}</span> · {previewImpact.directlyImpacted.length} direct · {previewImpact.downstreamImpacted.length} downstream
                </div>
                <div className="text-[11px] text-muted-foreground italic">{previewImpact.riskRationale}</div>
                {previewImpact.downstreamImpacted.length > 0 && (
                  <div className="text-[10px] text-muted-foreground">Downstream: {previewImpact.downstreamImpacted.slice(0, 3).join(" · ")}{previewImpact.downstreamImpacted.length > 3 ? ` · +${previewImpact.downstreamImpacted.length - 3} more` : ""}</div>
                )}
              </div>
            )}

            {!changeWf && (
              <div className="text-[11px] text-status-warning inline-flex items-center gap-1.5">
                <AlertTriangle className="h-3 w-3" /> Change Management workflow isn't seeded — re-open the IT Management module to register it.
              </div>
            )}
          </div>
          <footer className="px-5 py-3 border-t border-border flex items-center justify-end gap-2 shrink-0">
            <Button size="sm" variant="ghost" onClick={onClose}>Cancel</Button>
            <Button size="sm" onClick={startRunner} disabled={!canStart}>
              <Sparkles className="h-3.5 w-3.5" /> Plan + run agents
            </Button>
          </footer>
        </div>
      </AnimatedModal>

      <AgenticRunnerModal
        open={running}
        onClose={() => { setRunning(false); setPendingChangeId(null); }}
        workflow={changeWf ?? null}
        title="Change Management Pipeline"
        subtitle={title || target}
        initialContext={{
          target,
          changeDescription: description,
          fromState,
          toState,
          impact: previewImpact ? "computed" : undefined,
          projectName: project?.name,
        }}
        onComplete={onRunComplete}
      />
    </>
  );
}
