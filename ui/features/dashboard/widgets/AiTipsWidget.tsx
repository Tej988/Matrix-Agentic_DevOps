// AI Copilot tips for THIS project's architectures — top N by severity.
// Reuses the existing deterministic getSuggestions(); apply-fix lives
// back in the Studio.
import { Sparkles } from "lucide-react";
import { useMemo } from "react";
import { getProject, useProjects } from "../../../lib/projects";
import { getSuggestions } from "../../architecture-studio/copilot";
import { WidgetShell } from "./widget-shell";

export function AiTipsWidget({ projectId }: { projectId: string }) {
  useProjects();
  const project = getProject(projectId);
  const tips = useMemo(() => {
    if (!project) return [];
    const out: { archName: string; title: string; detail: string }[] = [];
    for (const e of project.environments) {
      for (const a of e.architectures) {
        if (!a.arch) continue;
        for (const s of getSuggestions(a.arch)) {
          out.push({ archName: `${e.name} / ${a.name}`, title: s.title, detail: s.detail });
        }
      }
    }
    return out.slice(0, 5);
  }, [project]);

  return (
    <WidgetShell id="tips" title="AI tips" subtitle="Top Copilot suggestions for this project" icon={Sparkles} badge={tips.length || undefined}>
      {tips.length === 0 ? (
        <div className="text-xs text-muted-foreground py-4 text-center">No tips — Copilot is happy with what you have.</div>
      ) : (
        <ul className="space-y-2.5">
          {tips.map((t, i) => (
            <li key={i} className="text-xs">
              <div className="font-medium truncate">{t.title}</div>
              <div className="text-muted-foreground line-clamp-2 mt-0.5">{t.detail}</div>
              <div className="text-[10px] text-muted-foreground/80 mt-1 truncate">{t.archName}</div>
            </li>
          ))}
        </ul>
      )}
    </WidgetShell>
  );
}
