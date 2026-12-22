import * as React from "react";
import { CheckCircle2, AlertTriangle, AlertCircle, Wrench, Eye, ArrowRight, Bot, User } from "lucide-react";
import { cn } from "../../lib/utils";
import { Sparkline } from "../charts/sparkline";

export type LiveStatus = "healthy" | "degraded" | "incident" | "paused";

export interface LiveResource {
  id: string;
  /** Type label e.g. "ADF Pipeline", "AKS Cluster". */
  kind: string;
  /** Resource name. */
  name: string;
  /** Region or environment hint. */
  scope?: string;
  status: LiveStatus;
  /** A primary stat shown prominently (e.g. "3 / 8 nodes", "12 jobs/h"). */
  stat?: { label: string; value: string };
  /** Mini trend (last N points). */
  trend?: number[];
  /** Active issue, if any. */
  issue?: { headline: string; aiCanFix: boolean; confidence?: number };
}

const STATUS_META: Record<LiveStatus, { color: string; icon: React.ComponentType<{ className?: string }>; label: string }> = {
  healthy: { color: "text-status-pass", icon: CheckCircle2, label: "Healthy" },
  degraded: { color: "text-status-warning", icon: AlertTriangle, label: "Degraded" },
  incident: { color: "text-status-fail", icon: AlertCircle, label: "Incident" },
  paused: { color: "text-muted-foreground", icon: AlertCircle, label: "Paused" },
};

/**
 * Card representing one piece of live infrastructure (an ADF pipeline,
 * AKS cluster, App Service, etc.). When there's an issue, the card shows
 * a banner with the AI's auto-fix offer or human-action guidance.
 */
export function LiveResourceCard({
  resource, onAction, onInspect,
}: {
  resource: LiveResource;
  onAction?: (id: string) => void;
  onInspect?: (id: string) => void;
}) {
  const meta = STATUS_META[resource.status];
  const StatusIcon = meta.icon;

  return (
    <div className="rounded-lg border border-border bg-card overflow-hidden hover:border-foreground/20 transition-colors">
      <div className="p-4">
        <div className="flex items-start justify-between gap-2 mb-2">
          <div className="min-w-0">
            <div className="text-[10px] uppercase tracking-wider text-muted-foreground">{resource.kind}</div>
            <div className="font-medium text-sm leading-tight font-mono truncate">{resource.name}</div>
            {resource.scope && <div className="text-[10px] text-muted-foreground mt-0.5">{resource.scope}</div>}
          </div>
          <div className={cn("flex items-center gap-1 text-xs font-medium shrink-0", meta.color)}>
            <StatusIcon className="h-3.5 w-3.5" />
            {meta.label}
          </div>
        </div>

        <div className="grid grid-cols-2 gap-3 items-end mt-3">
          {resource.stat && (
            <div>
              <div className="text-[10px] uppercase tracking-wider text-muted-foreground">{resource.stat.label}</div>
              <div className="text-base font-semibold tabular-nums">{resource.stat.value}</div>
            </div>
          )}
          {resource.trend && (
            <div className={cn("h-7", resource.status === "incident" ? "text-status-fail" : resource.status === "degraded" ? "text-status-warning" : "text-status-pass")}>
              <Sparkline data={resource.trend} />
            </div>
          )}
        </div>
      </div>

      {resource.issue && (
        <div className={cn(
          "border-t p-3 flex items-start gap-2.5",
          resource.issue.aiCanFix ? "border-status-info/30 bg-status-info/5" : "border-status-warning/30 bg-status-warning/5"
        )}>
          <div className={cn(
            "h-7 w-7 rounded-full flex items-center justify-center shrink-0",
            resource.issue.aiCanFix ? "bg-status-info/15 text-status-info" : "bg-status-warning/15 text-status-warning"
          )}>
            {resource.issue.aiCanFix ? <Bot className="h-3.5 w-3.5" /> : <User className="h-3.5 w-3.5" />}
          </div>
          <div className="flex-1 min-w-0">
            <div className="text-xs font-medium leading-snug">{resource.issue.headline}</div>
            <div className="text-[10px] text-muted-foreground mt-0.5 flex items-center gap-1.5">
              {resource.issue.aiCanFix ? (
                <>
                  <span className="text-status-info font-medium">AI can fix</span>
                  {resource.issue.confidence && <span>· conf {(resource.issue.confidence * 100).toFixed(0)}%</span>}
                </>
              ) : (
                <span className="text-status-warning font-medium">Needs human · steps below</span>
              )}
            </div>
          </div>
          <button
            onClick={() => (resource.issue?.aiCanFix ? onAction?.(resource.id) : onInspect?.(resource.id))}
            className={cn(
              "text-xs font-medium px-2.5 py-1 rounded-md border whitespace-nowrap shrink-0",
              resource.issue.aiCanFix
                ? "border-status-info/40 text-status-info hover:bg-status-info/10"
                : "border-border text-foreground hover:bg-accent"
            )}
          >
            {resource.issue.aiCanFix ? <><Wrench className="inline h-3 w-3 mr-1" /> Fix</> : <><Eye className="inline h-3 w-3 mr-1" /> Steps</>}
          </button>
        </div>
      )}
    </div>
  );
}
