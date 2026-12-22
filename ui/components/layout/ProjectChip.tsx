// Topbar project chip — locked to the current project.
//
// Per the user's instruction ("each project is a separate workspace
// and separate entity with separate features. don't give option to
// directly jump from one project to another"), this chip NO LONGER
// switches projects via a topbar dropdown. To open a different
// project the user goes back to `/` (the OrgHome) and picks one.
//
// What the chip shows:
//   • A clickable "← Projects" button that returns to the OrgHome.
//   • The active project's name + cloud dot — a label, not a switcher.
//   • A small "Manage" trigger that opens the ProjectSettingsModal
//     for the active project (rename / edit metadata / delete).
//
// This matches the Azure DevOps top-left affordance (org name +
// project breadcrumb) without the GitLab-style multi-project picker.
import { useState } from "react";
import { useNavigate } from "react-router-dom";
import { FolderOpen, Settings, ArrowLeft } from "lucide-react";
import { useActiveProject, CLOUD_META } from "../../lib/projects";
import { ProjectSettingsModal } from "../../features/ai-workspace/ProjectSettingsModal";
import { pressableChip } from "../../lib/interaction";

export function ProjectChip() {
  const navigate = useNavigate();
  const active = useActiveProject();
  const [settingsOpen, setSettingsOpen] = useState(false);

  // No active project — show a "Pick a project" affordance that
  // takes the user to the OrgHome.
  if (!active) {
    return (
      <button
        onClick={() => navigate("/")}
        title="Pick a project"
        className={`${pressableChip} inline-flex items-center gap-1.5 h-8 px-2.5 rounded-md border border-dashed border-border text-xs text-muted-foreground hover:border-status-purple/40 hover:text-foreground`}
      >
        <FolderOpen className="h-3 w-3" /> Select a project →
      </button>
    );
  }

  return (
    <div className="shrink-0 inline-flex items-center gap-1">
      {/* Back to projects — single-click drop out of project scope.
          No dropdown; no cross-project hop. */}
      <button
        onClick={() => navigate("/")}
        title="Back to projects"
        className={`${pressableChip} inline-flex items-center gap-1.5 h-8 px-2 rounded-md text-xs text-muted-foreground hover:bg-accent hover:text-foreground`}
      >
        <ArrowLeft className="h-3.5 w-3.5" />
        <span className="hidden sm:inline">Projects</span>
      </button>

      <span className="text-muted-foreground/40 text-xs">/</span>

      {/* Active project label — read-only chip (NOT a switcher). */}
      <div
        title={`Active workspace · ${active.name}`}
        className="inline-flex items-center gap-1.5 h-8 px-2.5 rounded-md bg-secondary text-xs"
      >
        <span className="h-2 w-2 rounded-full shrink-0" style={{ background: CLOUD_META[active.cloud].color }} />
        <span className="font-medium truncate max-w-[180px]">{active.name}</span>
      </div>

      {/* Manage — opens ProjectSettingsModal for rename / metadata /
          danger-zone delete. Distinct from the user menu (org-scope). */}
      <button
        onClick={() => setSettingsOpen(true)}
        title="Project settings"
        className={`${pressableChip} inline-flex items-center justify-center h-8 w-8 rounded-md text-muted-foreground hover:bg-accent hover:text-foreground`}
      >
        <Settings className="h-3.5 w-3.5" />
      </button>

      {settingsOpen && (
        <ProjectSettingsModal project={active} onClose={() => setSettingsOpen(false)} />
      )}
    </div>
  );
}
