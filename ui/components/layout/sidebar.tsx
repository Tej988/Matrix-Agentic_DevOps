// Sidebar — v2 mode-aware navigation.
//
// The pre-v2 sidebar grouped modules by an internal taxonomy
// (Workspace / Build / Govern / Deliver) and filtered by mode. v2
// flips the model: the sidebar is organized by JOURNEY, with explicit
// section labels the user can map to the mode chip in the topbar:
//
//   PROJECTS         (pinned, every mode)
//   BUILD / OPERATE  (the active mode's modules — header label flips)
//   ALWAYS-ON        (approvals, security, gitops — visible in both)
//
// Each nav item carries an agent-identity color dot (Infra blue,
// L1 Ops fuchsia, Security red, etc.) so the user can recognize the
// "owning" agent at a glance — same color system that drives the
// module-launcher tiles and SurfaceHero accent bubbles.
import { NavLink, useParams } from "react-router-dom";
import { Sparkles } from "lucide-react";
import { cn } from "../../lib/utils";
import {
  SIDEBAR_SECTIONS_BY_MODE, SIDEBAR_SECTION_LABEL,
  modulesInSection, accentForModule,
  type ModuleDef, type SidebarSection,
} from "../../lib/registry";
import { CURRENT_ORG, initials } from "../../features/settings/account-data";
import { useActive } from "../../features/orgs/org-store";
import { useWorkspaceMode } from "../../features/orgs/workspace-mode";

export function Sidebar({ collapsed = false }: { collapsed?: boolean }) {
  // Inside project scope every NavLink is project-prefixed via
  // useParams(). Outside project scope the sidebar shouldn't be
  // rendered at all (OrgShell omits it), but if it is, we degrade
  // gracefully by linking to the flat routes (which then bounce
  // through LegacyRedirect → /p/:last/<route>).
  const { projectId } = useParams<{ projectId?: string }>();
  const { workspace } = useActive();
  const mode = useWorkspaceMode(workspace?.id);
  const sections = SIDEBAR_SECTIONS_BY_MODE[mode];

  return (
    <aside
      className={cn(
        "border-r border-border bg-card flex flex-col h-screen sticky top-0 transition-[width] duration-200 ease-in-out",
        collapsed ? "w-16" : "w-60"
      )}
    >
      {/* Logo — brand gradient bubble + gradient wordmark so the
          first thing a user sees in every session is the brand
          identity, not a flat neutral pill. */}
      <div className={cn("border-b border-border", collapsed ? "px-3 py-5 flex justify-center" : "px-5 py-5")}>
        <div className="flex items-center gap-2.5">
          <div
            className="h-9 w-9 rounded-lg flex items-center justify-center shrink-0 text-white shadow-md"
            style={{
              background:
                "linear-gradient(135deg, var(--brand-violet) 0%, var(--brand-fuchsia) 60%, var(--brand-indigo) 100%)",
              boxShadow:
                "0 6px 18px -6px color-mix(in oklab, var(--brand-violet) 55%, transparent)",
            }}
          >
            <Sparkles className="h-4 w-4" />
          </div>
          {!collapsed && (
            <div className="flex flex-col leading-tight">
              <div className="text-[15px] font-bold tracking-tight gradient-brand">Matrix</div>
              <div className="text-[10.5px] text-muted-foreground">AI platform engineering</div>
            </div>
          )}
        </div>
      </div>

      <nav className="flex-1 overflow-y-auto px-3 py-4 flex flex-col gap-5">
        {sections.map((section) => {
          const items = modulesInSection(section);
          if (items.length === 0) return null;
          return (
            <SidebarGroup
              key={section}
              section={section}
              items={items}
              projectId={projectId}
              collapsed={collapsed}
            />
          );
        })}
      </nav>

      {/* Org footer — read-only chip showing which tenant the user is
          working under. Settings / Admin live in the topbar UserMenu. */}
      <div
        title={collapsed ? `${CURRENT_ORG.name} · ${CURRENT_ORG.scope}` : undefined}
        className={cn(
          "border-t border-border",
          collapsed ? "px-2 py-3 flex justify-center" : "px-4 py-3 flex items-center gap-2",
        )}
      >
        <div className="h-7 w-7 rounded-full bg-status-purple/20 flex items-center justify-center text-xs font-semibold text-status-purple shrink-0">
          {initials(CURRENT_ORG.name)}
        </div>
        {!collapsed && (
          <div className="flex-1 min-w-0">
            <div className="text-xs font-medium truncate">{CURRENT_ORG.name}</div>
            <div className="text-xs text-muted-foreground truncate">{CURRENT_ORG.scope}</div>
          </div>
        )}
      </div>
    </aside>
  );
}


function SidebarGroup({
  section, items, projectId, collapsed,
}: {
  section: SidebarSection;
  items: ModuleDef[];
  projectId: string | undefined;
  collapsed: boolean;
}) {
  // BUILD / OPERATE section labels also flag the active journey by
  // tinting the section header in the mode accent. PROJECTS +
  // ALWAYS-ON stay neutral.
  const label = SIDEBAR_SECTION_LABEL[section];
  const sectionAccent =
    section === "build"   ? "var(--color-agent-infra)" :
    section === "operate" ? "var(--color-agent-l1ops)" :
                             "var(--color-muted-foreground)";
  return (
    <div className="flex flex-col gap-1">
      {collapsed ? (
        <div className="mx-2 mb-1 h-px bg-border" aria-label={label} />
      ) : (
        <div
          className="px-2 text-[10px] uppercase tracking-[0.18em] font-bold mb-1"
          style={{ color: sectionAccent }}
        >
          {label}
        </div>
      )}
      <ul className="flex flex-col gap-0.5">
        {items.map((m) => (
          <SidebarItem
            key={m.id}
            m={m}
            projectId={projectId}
            collapsed={collapsed}
          />
        ))}
      </ul>
    </div>
  );
}


function SidebarItem({
  m, projectId, collapsed,
}: {
  m: ModuleDef;
  projectId: string | undefined;
  collapsed: boolean;
}) {
  // Project-scoped sidebars build `/p/:projectId/<sub-path>`. When no
  // project context exists (sidebar accidentally rendered at org scope),
  // we keep the flat path so LegacyRedirect bounces through gracefully.
  const sub = m.route.replace(/^\//, "");
  const target =
    projectId
      ? (m.id === "ai-workspace" ? `/p/${projectId}` :
         m.id === "finops"       ? `/p/${projectId}/finops` :
                                    `/p/${projectId}/${sub}`)
      : m.route;
  const end = projectId ? target === `/p/${projectId}` : m.route === "/";
  const accent = accentForModule(m);
  const badge = m.stage === "planned" ? "soon" : undefined;
  return (
    <li>
      <NavLink
        to={target}
        end={end}
        title={collapsed ? m.label : undefined}
        className={({ isActive }) =>
          cn(
            "relative flex items-center rounded-md text-sm",
            "cursor-pointer transition-[transform,background-color,color] duration-150 ease-out active:scale-[0.98]",
            collapsed ? "justify-center px-0 py-2" : "gap-2.5 pl-3.5 pr-2.5 py-2",
            isActive
              ? "font-semibold"
              : "text-muted-foreground hover:text-foreground hover:bg-accent"
          )
        }
        style={({ isActive }) =>
          isActive
            ? {
                background: `linear-gradient(90deg, color-mix(in oklab, ${accent} 14%, transparent) 0%, color-mix(in oklab, ${accent} 4%, transparent) 100%)`,
                color: accent,
              }
            : undefined
        }
      >
        {({ isActive }) => (
          <>
            {/* Active rail — a 2px gradient strip on the left, only
                rendered for the active item. Replaces the flat
                "active-bg" of the previous design; reads more like
                Linear's nav highlight. */}
            {isActive && !collapsed && (
              <span
                aria-hidden
                className="absolute left-0 top-1.5 bottom-1.5 w-[2px] rounded-r"
                style={{
                  background: `linear-gradient(180deg, ${accent} 0%, color-mix(in oklab, ${accent} 60%, var(--brand-fuchsia)) 100%)`,
                }}
              />
            )}
            {/* Identity dot — primary visual cue per module. Carries
                the agent-identity color. Pulses subtly when active so
                the user sees "you are here" without staring. */}
            <span
              aria-hidden
              className={cn("shrink-0 h-1.5 w-1.5 rounded-full", isActive && "pulse-soft")}
              style={{ background: accent }}
            />
            <m.icon className="h-4 w-4 shrink-0" />
            {!collapsed && <span className="flex-1">{m.label}</span>}
            {!collapsed && badge && (
              <span className="text-[10px] uppercase font-medium tracking-wider px-1.5 py-0.5 rounded bg-status-info/15 text-status-info">
                {badge}
              </span>
            )}
          </>
        )}
      </NavLink>
    </li>
  );
}
