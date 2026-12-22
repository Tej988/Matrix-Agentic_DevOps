// Per-project customisable dashboard. Renders the widgets the user has
// enabled in the order they've configured, scoped to a single project
// (each project gets its own widget layout). Hide/show via the per-
// widget X; reorder via up/down chevrons; a small "Add widgets" drawer
// restores hidden ones.
//
// The widget renderers take a `projectId` so the data they display is
// always scoped to the right project — the org-wide variants were
// removed once the IA restructured around per-project workspaces.
import { useState } from "react";
import { Eye, RotateCcw, ChevronUp, ChevronDown } from "lucide-react";
import {
  useDashboard, showWidget, hideWidget, resetDashboard, moveWidget, ALL_WIDGETS, type WidgetId,
} from "./dashboard-store";
import { ProjectKpiWidget } from "./widgets/ProjectKpiWidget";
import { PatternsWidget } from "./widgets/PatternsWidget";
import { ValidationSummaryWidget } from "./widgets/ValidationSummaryWidget";
import { CostSummaryWidget } from "./widgets/CostSummaryWidget";
import { RecentArchitecturesWidget } from "./widgets/RecentArchitecturesWidget";
import { AiTipsWidget } from "./widgets/AiTipsWidget";

/** Renderers receive the projectId so they can filter their data
 *  source. Widgets that don't need it simply ignore the prop. */
type WidgetRenderer = React.ComponentType<{ projectId: string }>;

const RENDERERS: Record<WidgetId, WidgetRenderer> = {
  kpi: ProjectKpiWidget,
  patterns: PatternsWidget,
  validation: ValidationSummaryWidget,
  cost: CostSummaryWidget,
  recent: RecentArchitecturesWidget,
  tips: AiTipsWidget,
};

export function Dashboard({ projectId }: { projectId: string }) {
  const { order, hidden } = useDashboard(projectId);
  const visible = order.filter((id) => !hidden.includes(id));
  const [addOpen, setAddOpen] = useState(false);
  const hiddenList = ALL_WIDGETS.filter((w) => hidden.includes(w.id));

  // Reorder controls — keyboard-style up/down chevrons on each widget.
  // (A full drag-drop reorder is feasible but felt over-engineered for
  // a localStorage-only feature; the chevrons are zero-cost and work
  // on mobile.)
  const indexOf = (id: WidgetId) => visible.indexOf(id);
  const moveUp = (id: WidgetId) => moveWidget(projectId, id, indexOf(id) - 1);
  const moveDown = (id: WidgetId) => moveWidget(projectId, id, indexOf(id) + 1);

  return (
    <div className="p-6">
      <div className="flex items-center justify-between mb-5">
        <div>
          <h2 className="text-base font-semibold">Project dashboard</h2>
          <p className="text-xs text-muted-foreground mt-0.5">
            Live counts across this project's architectures, validation, cost, and AI signals. Customise via the per-widget controls.
          </p>
        </div>
        <div className="flex items-center gap-1">
          {hiddenList.length > 0 && (
            <button
              onClick={() => setAddOpen((o) => !o)}
              className="inline-flex items-center gap-1.5 text-xs rounded-md border border-border px-2.5 py-1.5 text-muted-foreground hover:bg-accent hover:text-foreground transition-colors"
            >
              <Eye className="h-3.5 w-3.5" /> Add widgets ({hiddenList.length})
            </button>
          )}
          <button
            onClick={() => resetDashboard(projectId)}
            title="Reset to default layout"
            className="inline-flex items-center gap-1.5 text-xs rounded-md border border-border px-2.5 py-1.5 text-muted-foreground hover:bg-accent hover:text-foreground transition-colors"
          >
            <RotateCcw className="h-3.5 w-3.5" /> Reset layout
          </button>
        </div>
      </div>

      {addOpen && hiddenList.length > 0 && (
        <div className="mb-5 rounded-md border border-border bg-card p-3">
          <div className="text-[10px] uppercase tracking-wider text-muted-foreground mb-2">Hidden widgets</div>
          <div className="flex flex-wrap gap-2">
            {hiddenList.map((w) => (
              <button
                key={w.id}
                onClick={() => { showWidget(projectId, w.id); if (hiddenList.length === 1) setAddOpen(false); }}
                className="text-xs rounded-md border border-border bg-background px-2.5 py-1.5 hover:border-status-purple/40 transition-colors"
                title={w.desc}
              >
                + {w.label}
              </button>
            ))}
          </div>
        </div>
      )}

      {visible.length === 0 ? (
        <div className="rounded-xl border border-dashed border-border p-10 text-center text-sm text-muted-foreground">
          All widgets hidden. Click "Add widgets" above to restore them — or "Reset layout" to start fresh.
        </div>
      ) : (
        <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-4">
          {visible.map((id, i) => {
            const W = RENDERERS[id];
            const isFirst = i === 0;
            const isLast = i === visible.length - 1;
            return (
              <div key={id} className="relative group">
                {/* Reorder + hide controls — visible on hover so the
                    widget body stays clean at rest. */}
                <div className="absolute top-2 right-2 z-10 flex items-center gap-0.5 opacity-0 group-hover:opacity-100 transition-opacity">
                  <button
                    onClick={() => moveUp(id)}
                    disabled={isFirst}
                    title="Move up"
                    className="h-6 w-6 rounded-md bg-card border border-border text-muted-foreground hover:text-foreground disabled:opacity-40 disabled:cursor-not-allowed flex items-center justify-center"
                  >
                    <ChevronUp className="h-3 w-3" />
                  </button>
                  <button
                    onClick={() => moveDown(id)}
                    disabled={isLast}
                    title="Move down"
                    className="h-6 w-6 rounded-md bg-card border border-border text-muted-foreground hover:text-foreground disabled:opacity-40 disabled:cursor-not-allowed flex items-center justify-center"
                  >
                    <ChevronDown className="h-3 w-3" />
                  </button>
                  <button
                    onClick={() => hideWidget(projectId, id)}
                    title="Hide widget"
                    className="h-6 w-6 rounded-md bg-card border border-border text-muted-foreground hover:text-status-fail flex items-center justify-center"
                  >
                    ×
                  </button>
                </div>
                <W projectId={projectId} />
              </div>
            );
          })}
        </div>
      )}
    </div>
  );
}
