// Detected topology patterns across this project's architectures.
// Reuses detectPatterns() from the Pattern Engine (A1). Tallies pattern
// occurrences so the user sees which patterns dominate THIS project.
import { Brain } from "lucide-react";
import { useMemo } from "react";
import { getProject, useProjects } from "../../../lib/projects";
import { detectPatterns } from "../../architecture-studio/patterns";
import { WidgetShell } from "./widget-shell";

export function PatternsWidget({ projectId }: { projectId: string }) {
  useProjects(); // keep listener live for arch edits
  const project = getProject(projectId);
  const ranked = useMemo(() => {
    if (!project) return [];
    const tally = new Map<string, { name: string; count: number; avgConfidence: number }>();
    for (const e of project.environments) {
      for (const a of e.architectures) {
        if (!a.arch) continue;
        for (const pat of detectPatterns(a.arch)) {
          const cur = tally.get(pat.id) ?? { name: pat.name, count: 0, avgConfidence: 0 };
          cur.count += 1;
          cur.avgConfidence = (cur.avgConfidence * (cur.count - 1) + pat.confidence) / cur.count;
          tally.set(pat.id, cur);
        }
      }
    }
    return Array.from(tally.values()).sort((a, b) => b.count - a.count).slice(0, 5);
  }, [project]);

  return (
    <WidgetShell id="patterns" title="Detected patterns" subtitle="In this project's architectures" icon={Brain} badge={ranked.length || undefined}>
      {ranked.length === 0 ? (
        <div className="text-xs text-muted-foreground py-4 text-center">No patterns detected yet — add an architecture to surface hub-spoke, zero-trust, medallion, etc.</div>
      ) : (
        <ul className="space-y-1.5">
          {ranked.map((p) => (
            <li key={p.name} className="flex items-center gap-2 text-xs">
              <span className="flex-1 truncate">{p.name}</span>
              <span className="text-[10px] uppercase tracking-wider text-status-purple">{Math.round(p.avgConfidence * 100)}%</span>
              <span className="text-[10px] tabular-nums text-muted-foreground">×{p.count}</span>
            </li>
          ))}
        </ul>
      )}
    </WidgetShell>
  );
}
