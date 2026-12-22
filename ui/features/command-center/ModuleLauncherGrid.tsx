// Module launcher grid — the visible "where do I go?" surface on
// the Command Center.
//
// Replaces the old text-only "Quick Actions" block with a grid of
// mode-filtered module tiles. Tiles show:
//   • the module's brand icon
//   • the label + a one-line blurb
//   • a "Setup" badge when the user hasn't completed (or skipped)
//     that module's setup against the active project
//   • a small "stage" pill (beta / alpha / planned)
//
// Click → routes into the module's project-scoped page. The module
// itself decides whether to render its setup screen or its main
// content via the ModuleSetupGate pattern.
import { useNavigate } from "react-router-dom";
import { ArrowRight, Sparkles } from "lucide-react";

import {
  modulesForMode, type ModuleDef,
} from "../../lib/registry";
import { setActiveProjectId, useActiveProject, useProjects } from "../../lib/projects";
import { useActive } from "../orgs/org-store";
import { useWorkspaceMode } from "../orgs/workspace-mode";
import { useModuleSetupStatus } from "../_shared/module-setup-state";
import { Card } from "../../components/ui/card";


export function ModuleLauncherGrid() {
  const { workspace } = useActive();
  const mode = useWorkspaceMode(workspace?.id);
  const project = useActiveProject();
  const projects = useProjects();
  const navigate = useNavigate();

  const visible = modulesForMode(mode);

  function open(m: ModuleDef) {
    // Pick a project to scope into: prefer active; else first; else
    // bounce to the project list so the user creates one.
    const targetProject = project ?? projects[0] ?? null;
    if (!targetProject) {
      navigate("/projects");
      return;
    }
    if (!project) setActiveProjectId(targetProject.id);
    // Modules with no project-scope route fall back to the flat
    // route (LegacyRedirect bounces it through the last project).
    const flat = m.route.replace(/^\//, "");
    navigate(`/p/${targetProject.id}/${flat}`);
  }

  return (
    <Card className="p-5">
      <header className="mb-3 flex items-center justify-between">
        <div className="flex flex-col leading-tight">
          <span className="text-[11px] font-medium uppercase tracking-wide text-muted-foreground">
            Jump into a module
          </span>
          <span className="text-[13px] text-muted-foreground/80">
            {mode === "build"   && "Build journey — design, IaC, ship."}
            {mode === "operate" && "Operate journey — investigate, remediate, run agents."}
          </span>
        </div>
        <span className="rounded-full border border-border bg-background px-2 py-0.5 text-[10px] font-mono uppercase tracking-wider text-muted-foreground">
          {visible.length} {visible.length === 1 ? "module" : "modules"}
        </span>
      </header>

      <div className="grid grid-cols-2 gap-2.5 sm:grid-cols-3 lg:grid-cols-4">
        {visible.map((m) => (
          <ModuleTile key={m.id} mod={m} activeProjectId={project?.id ?? null} onOpen={() => open(m)} />
        ))}
      </div>
    </Card>
  );
}


function ModuleTile({
  mod, activeProjectId, onOpen,
}: {
  mod: ModuleDef;
  activeProjectId: string | null;
  onOpen: () => void;
}) {
  // Setup status drives the badge — modules with their own setup
  // screen (e.g. architecture-studio) opt in by setting a status
  // when the user completes / skips. Modules without a setup screen
  // stay "fresh" forever; we hide the badge for those by listing
  // the opted-in module ids here.
  const setupStatus = useModuleSetupStatus(mod.id, activeProjectId);
  const hasSetupFlow = MODULES_WITH_SETUP.has(mod.id);
  const needsSetup = hasSetupFlow && setupStatus === "fresh";

  const Icon = mod.icon;
  // Map module id → agent-identity colour. Modules without a matching
  // agent fall through to the brand accent (indigo as of v2).
  const accentVar = MODULE_TO_AGENT_COLOR[mod.id] ?? "var(--color-status-purple)";
  return (
    <button
      type="button"
      onClick={onOpen}
      className="group relative flex flex-col rounded-xl border border-border bg-card p-4 text-left card-premium-hoverable overflow-hidden min-h-[148px]"
    >
      {/* Diffused accent wash in the top-left — adds dimension without
          a hard rule across the tile. Brightens on hover. */}
      <span
        aria-hidden
        className="pointer-events-none absolute -top-12 -left-12 h-32 w-32 rounded-full blur-2xl opacity-25 group-hover:opacity-40 transition-opacity"
        style={{ background: accentVar }}
      />

      <div className="relative flex items-start justify-between gap-2">
        <span
          className="inline-flex h-10 w-10 items-center justify-center rounded-lg ring-1 transition-colors"
          style={{
            backgroundColor: `color-mix(in oklab, ${accentVar} 14%, transparent)`,
            borderColor: `color-mix(in oklab, ${accentVar} 28%, transparent)`,
            color: accentVar,
          } as React.CSSProperties}
        >
          <Icon className="h-[18px] w-[18px]" />
        </span>
        <span
          className={[
            "shrink-0 rounded-full px-1.5 py-0.5 text-[9px] font-bold uppercase tracking-wider",
            mod.stage === "ga"      ? "bg-status-pass/10 text-status-pass" :
            mod.stage === "beta"    ? "bg-status-info/10 text-status-info" :
            mod.stage === "alpha"   ? "bg-status-warning/10 text-status-warning" :
                                       "bg-muted text-muted-foreground",
          ].join(" ")}
        >
          {mod.stage}
        </span>
      </div>
      <h3 className="relative mt-3 text-[14.5px] font-semibold tracking-tight leading-snug">{mod.label}</h3>
      <p className="relative mt-1 line-clamp-2 text-[12px] text-muted-foreground leading-relaxed">
        {mod.blurb}
      </p>
      <div className="relative mt-auto pt-3 flex items-center justify-between text-[11px]">
        {needsSetup ? (
          <span className="inline-flex items-center gap-1 rounded-full bg-status-warning/10 px-1.5 py-0.5 font-bold uppercase tracking-wider text-status-warning">
            <Sparkles className="h-2.5 w-2.5" /> Set up
          </span>
        ) : setupStatus === "completed" ? (
          <span
            className="inline-flex items-center gap-1 font-medium"
            style={{ color: accentVar }}
          >
            Open
          </span>
        ) : (
          <span className="text-muted-foreground/80">Ready</span>
        )}
        <ArrowRight
          className="h-3.5 w-3.5 transition-transform group-hover:translate-x-1"
          style={{ color: accentVar }}
        />
      </div>
    </button>
  );
}

/** Module id → identity colour token. Keeps the launcher visually
 *  alive — each tile picks up its agent's brand colour rather than
 *  the muted secondary background. Modules without an agent map
 *  fall through to the brand purple in the consumer. */
const MODULE_TO_AGENT_COLOR: Record<string, string> = {
  security:           "var(--color-agent-security)",
  approvals:          "var(--color-agent-l1ops)",  // inbox spans agents; pick l1ops as the friendly default
  "infra-composer":   "var(--color-agent-infra)",
  "cloud-assessment": "var(--color-agent-infra)",
  "pipeline-studio":  "var(--color-agent-cicd)",
  "code-quality":     "var(--color-agent-quality)",
  operations:         "var(--color-agent-l1ops)",
  "it-management":    "var(--color-agent-l1ops)",
  "gitops-hub":       "var(--color-agent-cicd)",
  "architecture-studio": "var(--color-status-purple)",
  "ai-workspace":     "var(--color-status-purple)",
  overview:           "var(--color-status-purple)",
};

/** Modules that have a first-run setup screen wired via the
 *  ModuleSetupGate pattern. Modules in this set show the "Set up"
 *  badge when their setup state is ``"fresh"``. Add new entries
 *  as setup screens land. */
const MODULES_WITH_SETUP = new Set<string>([
  "architecture-studio",
  "operations",
  "cloud-assessment",
  // TODO: wire setup screens for the rest of the modules per the
  // layout plan (pipeline-studio, infra-composer, code-quality,
  // gitops-hub, it-management).
]);
