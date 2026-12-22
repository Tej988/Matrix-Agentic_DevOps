import * as React from "react";
import { CheckCircle2, AlertTriangle, Circle, Database, Cog, BarChart3, Bell, ArrowRight } from "lucide-react";
import { cn } from "../../lib/utils";

export interface IntegrationSource {
  id: string;
  name: string;
  detail?: string;
  /** API/integration type label, e.g. "Azure Cost Management API". */
  apiLabel?: string;
  /** Cadence: "every 6h", "real-time", "daily 02:00 UTC". */
  cadence?: string;
  status: "connected" | "warning" | "disabled";
}

interface IntegrationFlowProps {
  sources: IntegrationSource[];
  /** Pipeline stage labels in order. */
  pipeline: { id: string; label: string; subLabel?: string; icon?: "process" | "store" | "score" | "act" }[];
  /** Outputs the pipeline produces. */
  outputs: { id: string; label: string; subLabel?: string }[];
  className?: string;
}

const STATUS_DOT: Record<IntegrationSource["status"], string> = {
  connected: "bg-status-pass",
  warning: "bg-status-warning",
  disabled: "bg-muted-foreground",
};

const STAGE_ICON = {
  process: Cog,
  store: Database,
  score: BarChart3,
  act: Bell,
};

/**
 * Three-column data-flow diagram: sources → pipeline stages → outputs.
 * Each column has cards; arrow connectors indicate flow direction. Used to
 * answer "where does this module's data actually come from".
 */
export function IntegrationFlow({ sources, pipeline, outputs, className }: IntegrationFlowProps) {
  return (
    <div className={cn("grid lg:grid-cols-[1fr,auto,1fr,auto,1fr] gap-3 items-stretch", className)}>
      {/* sources */}
      <div className="space-y-2">
        <div className="text-[10px] uppercase tracking-wider text-muted-foreground mb-1">Data sources</div>
        {sources.map((s) => (
          <div key={s.id} className="rounded-md border border-border bg-card p-2.5 hover:bg-accent/30 transition-colors">
            <div className="flex items-center gap-2 mb-1">
              <span className={cn("h-2 w-2 rounded-full shrink-0", STATUS_DOT[s.status])} />
              <span className="font-medium text-xs leading-tight flex-1">{s.name}</span>
              {s.status === "connected" ? <CheckCircle2 className="h-3 w-3 text-status-pass" /> :
               s.status === "warning" ? <AlertTriangle className="h-3 w-3 text-status-warning" /> :
               <Circle className="h-3 w-3 text-muted-foreground" />}
            </div>
            {s.apiLabel && <div className="text-[10px] font-mono text-muted-foreground">{s.apiLabel}</div>}
            {s.cadence && <div className="text-[10px] text-muted-foreground mt-0.5">{s.cadence}</div>}
            {s.detail && <div className="text-[10px] text-foreground/85 mt-1 leading-snug">{s.detail}</div>}
          </div>
        ))}
      </div>

      {/* arrow */}
      <div className="hidden lg:flex items-center justify-center">
        <ArrowRight className="h-5 w-5 text-muted-foreground" />
      </div>

      {/* pipeline */}
      <div className="space-y-2">
        <div className="text-[10px] uppercase tracking-wider text-muted-foreground mb-1">Pipeline</div>
        {pipeline.map((p, i) => {
          const Icon = STAGE_ICON[p.icon ?? "process"];
          return (
            <div key={p.id} className="rounded-md border border-status-purple/30 bg-status-purple/5 p-2.5 flex items-start gap-2">
              <div className="h-7 w-7 rounded bg-card border border-border flex items-center justify-center text-status-purple shrink-0">
                <Icon className="h-3.5 w-3.5" />
              </div>
              <div className="flex-1 min-w-0">
                <div className="flex items-center gap-2 flex-wrap">
                  <span className="text-[10px] text-muted-foreground tabular-nums">{i + 1}.</span>
                  <span className="font-medium text-xs leading-tight">{p.label}</span>
                </div>
                {p.subLabel && <div className="text-[10px] text-muted-foreground mt-0.5 leading-tight">{p.subLabel}</div>}
              </div>
            </div>
          );
        })}
      </div>

      {/* arrow */}
      <div className="hidden lg:flex items-center justify-center">
        <ArrowRight className="h-5 w-5 text-muted-foreground" />
      </div>

      {/* outputs */}
      <div className="space-y-2">
        <div className="text-[10px] uppercase tracking-wider text-muted-foreground mb-1">Outputs</div>
        {outputs.map((o) => (
          <div key={o.id} className="rounded-md border border-status-pass/40 bg-status-pass/5 p-2.5">
            <div className="font-medium text-xs leading-tight text-foreground">{o.label}</div>
            {o.subLabel && <div className="text-[10px] text-muted-foreground mt-0.5 leading-tight">{o.subLabel}</div>}
          </div>
        ))}
      </div>
    </div>
  );
}
