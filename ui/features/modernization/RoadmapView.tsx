// Modernization Discovery — phased roadmap timeline.
import { Rocket, CheckCircle2, AlertTriangle, ArrowDown, Target } from "lucide-react";
import type { ModernizationRoadmap, Effort, Risk } from "./types";

const EFFORT_TONE: Record<Effort, string> = { low: "text-status-pass border-status-pass/40 bg-status-pass/5", medium: "text-status-warning border-status-warning/40 bg-status-warning/5", high: "text-status-fail border-status-fail/40 bg-status-fail/5" };
const RISK_TONE: Record<Risk, string> = EFFORT_TONE;

export function RoadmapView({ roadmap }: { roadmap: ModernizationRoadmap }) {
  return (
    <div className="max-w-4xl">
      <div className="mb-5">
        <h2 className="text-base font-semibold flex items-center gap-2"><Rocket className="h-4 w-4 text-status-purple" /> Modernization roadmap</h2>
        <p className="text-xs text-muted-foreground mt-1">{roadmap.phases.length} phases · sequence the modernisation to maximise gains and minimise blast radius.</p>
      </div>

      <div className="space-y-3">
        {roadmap.phases.map((p, i) => (
          <div key={p.name}>
            <div className="rounded-xl border border-border bg-card p-5">
              <div className="flex items-start gap-3">
                <span className="h-8 w-8 rounded-full bg-status-purple/15 text-status-purple flex items-center justify-center text-xs font-semibold shrink-0">{i + 1}</span>
                <div className="flex-1 min-w-0">
                  <div className="flex items-center gap-2 flex-wrap">
                    <h3 className="font-semibold">{p.name}</h3>
                    <Pill tone={EFFORT_TONE[p.effort]} label={`Effort: ${p.effort}`} />
                    <Pill tone={RISK_TONE[p.risk]} label={`Risk: ${p.risk}`} />
                  </div>
                  <p className="text-sm mt-1.5">{p.goal}</p>
                  <p className="text-xs text-muted-foreground mt-2 leading-relaxed">{p.why}</p>

                  {p.components_targeted.length > 0 && (
                    <div className="mt-3">
                      <div className="text-[10px] uppercase tracking-wider text-muted-foreground mb-1">Components</div>
                      <div className="flex flex-wrap gap-1">
                        {p.components_targeted.map((c) => (
                          <span key={c} className="text-[10px] px-1.5 py-0.5 rounded bg-secondary text-muted-foreground">{c}</span>
                        ))}
                      </div>
                    </div>
                  )}

                  {p.gains.length > 0 && (
                    <div className="mt-3">
                      <div className="text-[10px] uppercase tracking-wider text-muted-foreground mb-1">Gains</div>
                      <ul className="space-y-0.5">
                        {p.gains.map((g) => (
                          <li key={g} className="flex items-start gap-1.5 text-xs"><CheckCircle2 className="h-3 w-3 mt-0.5 text-status-pass shrink-0" /> {g}</li>
                        ))}
                      </ul>
                    </div>
                  )}

                  {p.kpi && (
                    <div className="mt-3 flex items-start gap-1.5 text-xs">
                      <Target className="h-3 w-3 mt-0.5 text-status-purple shrink-0" />
                      <span className="text-muted-foreground"><span className="text-foreground font-medium">KPI:</span> {p.kpi}</span>
                    </div>
                  )}

                  {p.dependencies && p.dependencies.length > 0 && (
                    <div className="mt-3 text-[10px] text-muted-foreground">
                      Depends on: {p.dependencies.join(", ")}
                    </div>
                  )}
                </div>
              </div>
            </div>
            {i < roadmap.phases.length - 1 && (
              <div className="flex justify-center my-1.5">
                <ArrowDown className="h-4 w-4 text-muted-foreground/60" />
              </div>
            )}
          </div>
        ))}
      </div>

      <div className="grid sm:grid-cols-2 gap-5 mt-6">
        <div>
          <h3 className="text-xs font-semibold uppercase tracking-wider text-muted-foreground mb-2 flex items-center gap-1.5"><AlertTriangle className="h-3.5 w-3.5 text-status-warning" /> Assumptions</h3>
          <ul className="space-y-1.5">
            {roadmap.assumptions.map((a, i) => <li key={i} className="text-xs text-muted-foreground leading-relaxed">• {a}</li>)}
          </ul>
        </div>
        <div>
          <h3 className="text-xs font-semibold uppercase tracking-wider text-muted-foreground mb-2 flex items-center gap-1.5"><CheckCircle2 className="h-3.5 w-3.5 text-status-pass" /> Success criteria</h3>
          <ul className="space-y-1.5">
            {roadmap.success_criteria.map((c, i) => <li key={i} className="text-xs leading-relaxed">• {c}</li>)}
          </ul>
        </div>
      </div>
    </div>
  );
}

function Pill({ tone, label }: { tone: string; label: string }) {
  return <span className={`text-[10px] font-semibold uppercase tracking-wider px-1.5 py-0.5 rounded border ${tone}`}>{label}</span>;
}
