// Agentic runner modal — visualises a workflow execution live.
//
// Each step transitions queued → thinking → running → completed. The
// thinking + tool-call + output phases stream in as the runner emits
// them, so the user watches the agent org reason its way to the
// outcome. Mirrors a Claude-style trace: chain-of-thought (`Brain`
// glyph), tool calls (`Terminal` glyph), final output
// (`CheckCircle2`).
//
// Persistence + downstream effects are the caller's job — the modal's
// only output is the final context via `onComplete`.
import { useEffect, useMemo, useRef, useState } from "react";
import {
  Brain, Terminal, CheckCircle2, Loader2, X, Sparkles, AlertTriangle,
} from "lucide-react";
import { Button } from "../../components/ui/button";
import { Badge } from "../../components/ui/badge";
import { AnimatedModal } from "../../components/ui/animated-modal";
import type { Workflow } from "../agent-control-tower/workflows-store";
import { useAgents } from "../agent-control-tower/agents-store";
import { startRun, type RunHandle, type RunSnapshot, type RunContext } from "./agentic-runner";

export function AgenticRunnerModal({
  open, onClose, workflow, initialContext, onComplete, title, subtitle,
}: {
  open: boolean;
  onClose: () => void;
  workflow: Workflow | null;
  initialContext: RunContext;
  onComplete?: (ctx: RunContext) => void;
  title?: string;
  subtitle?: string;
}) {
  const agents = useAgents();
  const agentNameById = useMemo(() => {
    const m = new Map<string, string>();
    for (const a of agents) m.set(a.id, a.name);
    return m;
  }, [agents]);
  const [snap, setSnap] = useState<RunSnapshot | null>(null);
  const runRef = useRef<RunHandle | null>(null);
  const onCompleteRef = useRef(onComplete);
  onCompleteRef.current = onComplete;

  // Auto-scroll the trace as new phases land.
  const traceRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!open || !workflow) { setSnap(null); return; }
    const run = startRun(workflow, initialContext);
    runRef.current = run;
    const unsubscribe = run.subscribe((s) => setSnap(s));
    run.done.then(({ context }) => onCompleteRef.current?.(context));
    return () => {
      unsubscribe();
      run.cancel();
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open, workflow?.id]);

  // Smooth auto-scroll on every snap update.
  useEffect(() => {
    if (!traceRef.current) return;
    traceRef.current.scrollTop = traceRef.current.scrollHeight;
  }, [snap]);

  if (!workflow) return null;
  const done = snap?.status === "completed";
  const failed = snap?.status === "failed";

  return (
    <AnimatedModal open={open} onClose={onClose} dismissOnBackdrop={false}>
      <div className="bg-card border border-border rounded-xl shadow-2xl overflow-hidden flex flex-col max-h-[85vh] w-[720px] max-w-[calc(100vw-2rem)]">
        {/* Header */}
        <header className="px-5 py-3 border-b border-border flex items-center gap-2 shrink-0">
          <div className="h-8 w-8 rounded-md bg-status-purple/15 text-status-purple flex items-center justify-center">
            <Sparkles className="h-4 w-4" />
          </div>
          <div className="flex-1 min-w-0">
            <div className="text-sm font-semibold inline-flex items-center gap-2">
              {title ?? workflow.name}
              {!done && !failed && <Loader2 className="h-3 w-3 animate-spin text-status-info" />}
              {done && <Badge variant="pass" className="text-[10px]">Completed</Badge>}
              {failed && <Badge variant="fail" className="text-[10px]">Cancelled</Badge>}
            </div>
            {subtitle && <div className="text-[11px] text-muted-foreground">{subtitle}</div>}
          </div>
          <button
            onClick={() => { runRef.current?.cancel(); onClose(); }}
            className="p-1 rounded text-muted-foreground hover:bg-secondary hover:text-foreground"
            title={done ? "Close" : "Cancel + close"}
          >
            <X className="h-3.5 w-3.5" />
          </button>
        </header>

        {/* Trace */}
        <div ref={traceRef} className="flex-1 min-h-[300px] overflow-y-auto p-5 flex flex-col gap-3">
          {snap?.steps.map((s, i) => {
            const agentName = agentNameById.get(s.step.agentId) ?? s.step.agentId;
            const Icon = stepStatusIcon(s.status);
            const tone = stepStatusTone(s.status);
            return (
              <div key={s.step.id} className="rounded-md border border-border bg-secondary/30">
                <div className="px-3 py-2 flex items-center gap-2 border-b border-border/60">
                  <span className="text-[10px] text-muted-foreground tabular-nums w-4 shrink-0">{i + 1}</span>
                  <Icon className={`h-3.5 w-3.5 shrink-0 ${tone}`} />
                  <span className="text-sm font-medium">{agentName}</span>
                  <span className="text-[11px] text-muted-foreground truncate flex-1">— {s.step.description}</span>
                  {s.costUsd > 0 && <span className="text-[10px] text-muted-foreground tabular-nums shrink-0">${s.costUsd.toFixed(2)}</span>}
                </div>
                {s.phases.length > 0 && (
                  <ul className="px-3 py-2 flex flex-col gap-1.5 text-[12px]">
                    {s.phases.map((p, j) => (
                      <li key={j} className="flex items-start gap-2">
                        <PhaseGlyph kind={p.kind} />
                        <div className="flex-1 min-w-0 leading-relaxed">
                          <span className={p.kind === "thinking" ? "italic text-muted-foreground" : p.kind === "tool" ? "text-foreground/90" : "text-foreground"}>
                            {p.text}
                          </span>
                          {p.tool && (
                            <div className="mt-1 text-[10px] font-mono leading-relaxed bg-background border border-border/60 rounded px-2 py-1">
                              <span className="text-status-info">{p.tool.name}</span>(<span className="text-muted-foreground">{p.tool.args}</span>)
                              <div className="text-[10px] text-status-pass mt-0.5">→ {p.tool.result}</div>
                            </div>
                          )}
                        </div>
                      </li>
                    ))}
                  </ul>
                )}
              </div>
            );
          })}
          {!snap?.steps?.length && (
            <div className="text-xs text-muted-foreground italic">Spinning up the agent org…</div>
          )}
        </div>

        {/* Footer */}
        <footer className="px-5 py-3 border-t border-border flex items-center gap-2 shrink-0 text-[11px] text-muted-foreground">
          {snap && (
            <>
              <span>{snap.steps.filter((s) => s.status === "completed").length} / {snap.steps.length} steps</span>
              <span>·</span>
              <span>${snap.totalCostUsd.toFixed(2)} spent</span>
              {snap.startedAt && snap.finishedAt && (
                <>
                  <span>·</span>
                  <span>{Math.max(1, Math.round((new Date(snap.finishedAt).getTime() - new Date(snap.startedAt).getTime()) / 100) / 10)}s elapsed</span>
                </>
              )}
            </>
          )}
          <div className="ml-auto flex items-center gap-2">
            {!done && !failed && (
              <Button size="sm" variant="ghost" onClick={() => { runRef.current?.cancel(); }}>
                Cancel
              </Button>
            )}
            {(done || failed) && (
              <Button size="sm" onClick={onClose}>Close</Button>
            )}
          </div>
        </footer>
      </div>
    </AnimatedModal>
  );
}

function PhaseGlyph({ kind }: { kind: "thinking" | "tool" | "output" }) {
  if (kind === "thinking") return <Brain className="h-3 w-3 text-status-purple mt-0.5 shrink-0" />;
  if (kind === "tool") return <Terminal className="h-3 w-3 text-status-info mt-0.5 shrink-0" />;
  return <CheckCircle2 className="h-3 w-3 text-status-pass mt-0.5 shrink-0" />;
}

function stepStatusIcon(status: string) {
  if (status === "queued") return AlertTriangle;
  if (status === "thinking" || status === "running") return Loader2;
  if (status === "completed") return CheckCircle2;
  return X;
}
function stepStatusTone(status: string): string {
  if (status === "queued") return "text-muted-foreground/60";
  if (status === "thinking" || status === "running") return "text-status-info animate-spin";
  if (status === "completed") return "text-status-pass";
  return "text-status-fail";
}
