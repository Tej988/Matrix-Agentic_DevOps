// Validation summary for this project — sum of high/medium/low findings
// via analyzeArchitecture. Live, deterministic, no backend round-trip.
import { ShieldCheck, ShieldAlert, CheckCircle2 } from "lucide-react";
import { useMemo } from "react";
import { getProject, useProjects } from "../../../lib/projects";
import { analyzeArchitecture } from "../../architecture-studio/analyze";
import { WidgetShell } from "./widget-shell";

export function ValidationSummaryWidget({ projectId }: { projectId: string }) {
  useProjects();
  const project = getProject(projectId);
  const totals = useMemo(() => {
    let high = 0, medium = 0, low = 0, archCount = 0;
    if (project) {
      for (const e of project.environments) {
        for (const a of e.architectures) {
          if (!a.arch) continue;
          archCount++;
          const { findings } = analyzeArchitecture(a.arch);
          for (const f of findings) {
            if (f.severity === "high") high++;
            else if (f.severity === "medium") medium++;
            else low++;
          }
        }
      }
    }
    return { high, medium, low, archCount };
  }, [project]);

  const clean = totals.high === 0 && totals.medium === 0 && totals.low === 0;
  return (
    <WidgetShell id="validation" title="Validation summary" subtitle={`${totals.archCount} architecture${totals.archCount === 1 ? "" : "s"} in this project`} icon={clean ? ShieldCheck : ShieldAlert} badge={totals.high + totals.medium + totals.low}>
      {clean ? (
        <div className="flex items-center gap-2 text-sm text-status-pass mt-2">
          <CheckCircle2 className="h-4 w-4" /> {totals.archCount === 0 ? "No architectures yet." : "All clear."}
        </div>
      ) : (
        <div className="space-y-1.5 mt-1">
          <Row label="High"   value={totals.high}   tone="fail" />
          <Row label="Medium" value={totals.medium} tone="warning" />
          <Row label="Low"    value={totals.low}    tone="info" />
        </div>
      )}
    </WidgetShell>
  );
}

function Row({ label, value, tone }: { label: string; value: number; tone: "fail" | "warning" | "info" }) {
  const dot = tone === "fail" ? "bg-status-fail" : tone === "warning" ? "bg-status-warning" : "bg-status-info";
  const color = tone === "fail" ? "text-status-fail" : tone === "warning" ? "text-status-warning" : "text-status-info";
  return (
    <div className="flex items-center gap-2 text-xs">
      <span className={`h-2 w-2 rounded-full ${dot}`} />
      <span className="text-muted-foreground flex-1">{label}</span>
      <span className={`tabular-nums font-semibold ${color}`}>{value}</span>
    </div>
  );
}
