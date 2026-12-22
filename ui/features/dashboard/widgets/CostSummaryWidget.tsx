// Estimated monthly cost for THIS project — sum of analyzeArchitecture
// outputs across every architecture in the project. Each env uses its
// OWN cost factor (DEV 0.35×, QA 0.55×, UAT 0.8×, PROD 1.0×) so the
// per-environment line items reflect what that env actually costs, not
// the prod ceiling. The total at top is honest about the mix.
import { PiggyBank } from "lucide-react";
import { useMemo } from "react";
import { getProject, useProjects } from "../../../lib/projects";
import { analyzeArchitecture } from "../../architecture-studio/analyze";
import { envCostFactorFromName, envIdFromName } from "../../architecture-studio/environments";
import { WidgetShell } from "./widget-shell";

export function CostSummaryWidget({ projectId }: { projectId: string }) {
  useProjects();
  const project = getProject(projectId);
  const totals = useMemo(() => {
    if (!project) return { total: 0, perEnvironment: {} as Record<string, { amount: number; factor: number }> };
    let total = 0;
    const perEnvironment: Record<string, { amount: number; factor: number }> = {};
    for (const e of project.environments) {
      const factor = envCostFactorFromName(e.name);
      let envTotal = 0;
      for (const a of e.architectures) {
        if (!a.arch) continue;
        const { monthlyUsd } = analyzeArchitecture(a.arch, factor);
        envTotal += monthlyUsd;
      }
      total += envTotal;
      perEnvironment[e.name] = { amount: envTotal, factor };
    }
    return { total, perEnvironment };
  }, [project]);

  return (
    <WidgetShell id="cost" title="Cost summary" subtitle="Estimated · per-env factor" icon={PiggyBank}>
      <div className="text-2xl font-semibold tabular-nums mt-1">${totals.total.toLocaleString()}<span className="text-xs text-muted-foreground font-normal"> / mo</span></div>
      {Object.keys(totals.perEnvironment).length > 0 && (
        <div className="mt-3 space-y-1">
          {Object.entries(totals.perEnvironment).map(([env, { amount, factor }]) => (
            <div key={env} className="flex items-center text-xs">
              <span className="uppercase tracking-wider text-muted-foreground flex-1 truncate">{env}</span>
              <span className="text-[10px] text-muted-foreground/70 mr-2 tabular-nums">{envIdFromName(env)} · {Math.round(factor * 100)}%</span>
              <span className="tabular-nums">${amount.toLocaleString()}</span>
            </div>
          ))}
        </div>
      )}
    </WidgetShell>
  );
}
