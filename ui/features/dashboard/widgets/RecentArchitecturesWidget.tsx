// Recent architectures inside THIS project — clicking jumps into the
// Studio with that architecture active. The org-wide variant lived
// here before; per-project scoping aligns with the new workspace IA
// where each project is its own bubble.
import { Network, ArrowRight } from "lucide-react";
import { useMemo } from "react";
import { useNavigate } from "react-router-dom";
import { useProjects, getProject, setActiveArch } from "../../../lib/projects";
import { WidgetShell } from "./widget-shell";

export function RecentArchitecturesWidget({ projectId }: { projectId: string }) {
  useProjects();
  const project = getProject(projectId);
  const navigate = useNavigate();
  const recent = useMemo(() => {
    if (!project) return [];
    const out: { envId: string; envName: string; archId: string; name: string; updatedAt: string }[] = [];
    for (const e of project.environments) {
      for (const a of e.architectures) {
        out.push({ envId: e.id, envName: e.name, archId: a.id, name: a.name, updatedAt: a.updatedAt });
      }
    }
    return out
      .sort((a, b) => b.updatedAt.localeCompare(a.updatedAt))
      .slice(0, 5);
  }, [project]);
  const open = (envId: string, archId: string) => {
    if (!project) return;
    setActiveArch(project.id, envId, archId);
    navigate(`/p/${project.id}/architecture`);
  };
  return (
    <WidgetShell id="recent" title="Recent architectures" subtitle="In this project · newest first" icon={Network} badge={recent.length || undefined}>
      {recent.length === 0 ? (
        <div className="text-xs text-muted-foreground py-4 text-center">No architectures yet — open the Studio to create one.</div>
      ) : (
        <ul className="divide-y divide-border -my-1">
          {recent.map((a) => (
            <li key={a.archId}>
              <button onClick={() => open(a.envId, a.archId)} className="w-full flex items-center gap-2 py-2 text-left group">
                <div className="flex-1 min-w-0">
                  <div className="text-sm truncate">{a.name}</div>
                  <div className="text-[10px] text-muted-foreground truncate">{a.envName} · {relativeShort(a.updatedAt)}</div>
                </div>
                <ArrowRight className="h-3.5 w-3.5 text-muted-foreground shrink-0 opacity-0 group-hover:opacity-100 transition-opacity" />
              </button>
            </li>
          ))}
        </ul>
      )}
    </WidgetShell>
  );
}

/** Compact relative time ("just now", "5m", "3h", "2d") — kept local
 *  so this widget doesn't drag in the heavier settings/account-data
 *  helper for a single string. */
function relativeShort(iso: string): string {
  const t = new Date(iso).getTime();
  if (Number.isNaN(t)) return "—";
  const s = Math.round((Date.now() - t) / 1000);
  if (s < 60) return "just now";
  const m = Math.round(s / 60);
  if (m < 60) return `${m}m`;
  const h = Math.round(m / 60);
  if (h < 24) return `${h}h`;
  const d = Math.round(h / 24);
  return `${d}d`;
}
