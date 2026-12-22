// SRE Root-Cause Analysis — ranked hypotheses, each expandable to evidence
// and a next-probe diagnostic.
import { useState } from "react";
import { Brain, ChevronDown, ChevronUp, Search, CheckCircle2, AlertTriangle } from "lucide-react";
import type { RcaHypotheses, Likelihood } from "../sre-types";

const TONE: Record<Likelihood, string> = {
  high:   "text-status-fail border-status-fail/40 bg-status-fail/5",
  medium: "text-status-warning border-status-warning/40 bg-status-warning/5",
  low:    "text-status-info border-status-info/40 bg-status-info/5",
};

export function RcaView({ rca }: { rca: RcaHypotheses }) {
  const [expanded, setExpanded] = useState<Set<number>>(new Set([0])); // expand top hypothesis by default
  const toggle = (i: number) => setExpanded((c) => { const n = new Set(c); n.has(i) ? n.delete(i) : n.add(i); return n; });

  return (
    <div className="max-w-4xl space-y-4">
      <div className="flex items-center gap-2">
        <Brain className="h-4 w-4 text-status-purple" />
        <h2 className="text-sm font-semibold">Root-cause hypotheses · {rca.ranked.length} ranked</h2>
      </div>

      <ol className="space-y-2">
        {rca.ranked.map((h, i) => {
          const isExpanded = expanded.has(i);
          return (
            <li key={i} className="rounded-md border border-border bg-card">
              <button
                onClick={() => toggle(i)}
                className="w-full px-3 py-2.5 flex items-center gap-3 text-left hover:bg-secondary/40 transition-colors"
              >
                <span className="h-6 w-6 rounded-full bg-status-purple/15 text-status-purple flex items-center justify-center text-[11px] font-semibold tabular-nums shrink-0">{i + 1}</span>
                <span className="font-medium text-sm flex-1">{h.title}</span>
                <span className={`text-[10px] font-semibold uppercase tracking-wider px-1.5 py-0.5 rounded border ${TONE[h.likelihood]}`}>{h.likelihood}</span>
                {isExpanded ? <ChevronUp className="h-3.5 w-3.5 text-muted-foreground" /> : <ChevronDown className="h-3.5 w-3.5 text-muted-foreground" />}
              </button>
              {isExpanded && (
                <div className="px-3 pb-3 pt-1 space-y-2.5 border-t border-border/60">
                  {h.evidence.length > 0 && (
                    <div>
                      <div className="text-[10px] uppercase tracking-wider text-muted-foreground mb-1">Evidence</div>
                      <ul className="space-y-0.5">
                        {h.evidence.map((e, idx) => (
                          <li key={idx} className="flex items-start gap-1.5 text-xs">
                            <CheckCircle2 className="h-3 w-3 mt-0.5 shrink-0 text-status-pass" /> {e}
                          </li>
                        ))}
                      </ul>
                    </div>
                  )}
                  <div className="rounded-md border border-status-purple/30 bg-status-purple/5 p-2.5">
                    <div className="text-[10px] uppercase tracking-wider text-status-purple mb-1 flex items-center gap-1.5">
                      <Search className="h-3 w-3" /> Next probe
                    </div>
                    <div className="text-xs leading-relaxed">{h.probe_next}</div>
                  </div>
                </div>
              )}
            </li>
          );
        })}
      </ol>

      {rca.assumptions.length > 0 && (
        <div>
          <h3 className="text-xs font-semibold uppercase tracking-wider text-muted-foreground mb-2 flex items-center gap-1.5"><AlertTriangle className="h-3.5 w-3.5 text-status-warning" /> Assumptions</h3>
          <ul className="space-y-1">
            {rca.assumptions.map((a, i) => <li key={i} className="text-xs text-muted-foreground leading-relaxed">• {a}</li>)}
          </ul>
        </div>
      )}
    </div>
  );
}
