// Project KPI tile — counts environments / architectures / services in
// THIS project (the per-project Dashboard ships scoped widgets so the
// numbers reflect the workspace the user is actually in, not the
// whole org).
import { FolderGit2 } from "lucide-react";
import { getProject } from "../../../lib/projects";
import { useProjects } from "../../../lib/projects";
import { WidgetShell } from "./widget-shell";

export function ProjectKpiWidget({ projectId }: { projectId: string }) {
  // useProjects() keeps the listener subscription live so renames /
  // architecture additions reflow this widget without a page reload.
  useProjects();
  const project = getProject(projectId);
  const envCount = project?.environments.length ?? 0;
  const archCount = project?.environments.reduce((s, e) => s + e.architectures.length, 0) ?? 0;
  const svcCount = project?.environments.reduce(
    (s, e) => s + e.architectures.reduce(
      (ss, a) => ss + (a.arch?.vnets ?? []).reduce(
        (sss, v) => sss + v.subnets.reduce(
          (ssss, sub) => ssss + sub.services.length, 0,
        ), 0,
      ), 0,
    ), 0,
  ) ?? 0;

  const tiles: { label: string; value: number }[] = [
    { label: "Environments",  value: envCount },
    { label: "Architectures", value: archCount },
    { label: "Services",      value: svcCount },
  ];
  return (
    <WidgetShell id="kpi" title="Project KPI" subtitle={project?.name ?? "—"} icon={FolderGit2}>
      <div className="grid grid-cols-3 gap-2">
        {tiles.map((t) => (
          <div key={t.label} className="rounded-lg border border-border bg-background p-2.5">
            <div className="text-[10px] uppercase tracking-wider text-muted-foreground">{t.label}</div>
            <div className="text-xl font-semibold tabular-nums mt-0.5">{t.value}</div>
          </div>
        ))}
      </div>
    </WidgetShell>
  );
}
