import { useMemo, useState } from "react";
import { useNavigate } from "react-router-dom";
import {
  Search, ChevronRight, ChevronDown, Folder, Globe, FileText, Plus, Trash2, Lock,
  Settings, Pencil, Check, X,
} from "lucide-react";
import { Input } from "../../components/ui/input";
import {
  useProjects, useActiveArchitecture, setActiveProjectId, setActiveArch,
  addEnvironment, addArchitecture, removeArchitecture, removeEnvironment, renameEnvironment,
  ARCHITECTURE_PRESETS, CLOUD_META, type Project,
} from "../../lib/projects";
import { buildProjectArchitecture } from "../architecture-studio/sample-arch";
import { planToPrompt } from "./plan-gen";
import { ProjectSettingsModal } from "./ProjectSettingsModal";

/** Brainboard-style explorer: (scoped) Projects → Environments → Architectures.
 *
 *  When `scopedToProjectId` is set, the tree shows ONLY that project —
 *  the rest of the workspace is hidden. This enforces the founder's
 *  cross-project navigation restriction: inside `/p/:projectId`, the
 *  user never sees other projects' data. Cross-project navigation
 *  lives at the home / org window only.
 *
 *  `onNewProject` is still accepted for legacy callers but the button
 *  is hidden in scoped mode (project creation belongs to OrgHome). */
export function NavigationTree({ onNewProject, scopedToProjectId }: { onNewProject?: () => void; scopedToProjectId?: string }) {
  const allProjects = useProjects();
  const active = useActiveArchitecture();
  const navigate = useNavigate();
  const [query, setQuery] = useState("");
  const [collapsed, setCollapsed] = useState<Set<string>>(new Set());
  // Project settings modal target — null when closed.
  const [settingsForProject, setSettingsForProject] = useState<Project | null>(null);
  // Environment rename state — { envId, value } when an inline edit is open.
  const [renamingEnv, setRenamingEnv] = useState<{ id: string; value: string } | null>(null);
  const commitEnvRename = (projectId: string) => {
    if (!renamingEnv) return;
    renameEnvironment(projectId, renamingEnv.id, renamingEnv.value);
    setRenamingEnv(null);
  };

  // Scoped mode → only the active project is in scope. Unscoped (legacy
  // entry-points) shows every project.
  const projects = useMemo(
    () => (scopedToProjectId ? allProjects.filter((p) => p.id === scopedToProjectId) : allProjects),
    [allProjects, scopedToProjectId],
  );

  const q = query.trim().toLowerCase();
  const toggle = (id: string) => setCollapsed((s) => { const n = new Set(s); n.has(id) ? n.delete(id) : n.add(id); return n; });
  const isOpen = (id: string) => !collapsed.has(id);
  const collapseAll = () => setCollapsed(new Set(projects.flatMap((p) => [p.id, ...p.environments.map((e) => e.id)])));

  const matches = (p: Project) => {
    if (!q) return true;
    if (p.name.toLowerCase().includes(q)) return true;
    return p.environments.some((e) => e.name.toLowerCase().includes(q) || e.architectures.some((a) => a.name.toLowerCase().includes(q)));
  };
  const visible = useMemo(() => projects.filter(matches), [projects, q]);

  const openArchitecture = (p: Project, envId: string, archId: string) => {
    setActiveArch(p.id, envId, archId);
    // The tree opens architectures from ANY project — explicitly use
    // p.id rather than the current scope's id so cross-project clicks
    // navigate to the right URL.
    navigate(`/p/${p.id}/architecture`);
  };

  const addArch = (p: Project, envId: string) => {
    const used = new Set(p.environments.find((e) => e.id === envId)?.architectures.map((a) => a.name));
    const name = ARCHITECTURE_PRESETS.find((n) => !used.has(n)) ?? `Architecture ${used.size + 1}`;
    // Seed from the locked plan so the canvas opens populated; editable in Studio.
    const seed = p.plan?.locked ? buildProjectArchitecture(p.cloud, planToPrompt(p.plan)) : null;
    const a = addArchitecture(p.id, envId, name, { arch: seed, iacFormat: p.iacFormat, prompt: p.plan ? planToPrompt(p.plan) : "" });
    openArchitecture(p, envId, a.id);
  };

  const scoped = !!scopedToProjectId;

  return (
    <div className="flex flex-col h-full min-h-0">
      <div className="flex items-center justify-between px-3 py-2.5">
        <div className="text-sm font-semibold tracking-tight">{scoped ? "Environments / Architectures" : "Projects / Environments / Architectures"}</div>
        <button onClick={collapseAll} className="text-[11px] text-muted-foreground hover:text-foreground inline-flex items-center gap-1">
          <ChevronDown className="h-3 w-3" /> Collapse all
        </button>
      </div>

      <div className="px-3 pb-2">
        <div className="relative">
          <Search className="absolute left-2.5 top-1/2 -translate-y-1/2 h-3.5 w-3.5 text-muted-foreground" />
          <Input value={query} onChange={(e) => setQuery(e.target.value)} placeholder={scoped ? "Search environments, architectures…" : "Search projects, environments, architectures…"} className="pl-8 h-9 text-sm" />
        </div>
      </div>

      {/* Project creation lives at OrgHome (`/`) — never inside a
          scoped project workspace. Legacy unscoped entry-points (if any
          remain) still get the affordance. */}
      {!scoped && onNewProject && (
        <div className="px-2 pb-2">
          <button onClick={onNewProject} className="w-full inline-flex items-center gap-2 rounded-md border border-dashed border-border px-3 py-2 text-sm text-muted-foreground hover:text-foreground hover:border-foreground/30 transition-colors">
            <Plus className="h-4 w-4" /> New project
          </button>
        </div>
      )}

      <div className="flex-1 min-h-0 overflow-y-auto px-1.5 pb-3">
        {visible.length === 0 ? (
          <div className="text-xs text-muted-foreground px-2 py-6 text-center">{q ? "No matches." : "No projects yet — create one above."}</div>
        ) : visible.map((p) => {
          const envCount = p.environments.length;
          return (
            <div key={p.id} className="mb-0.5">
              {/* Project row */}
              <Row
                indent={0}
                open={isOpen(p.id)}
                onToggle={() => toggle(p.id)}
                onClick={() => {
                  // Bug fix: setActiveProjectId only updates store
                  // state — the page still shows whatever route the
                  // user was on. Push a navigation so the project's
                  // landing surface (Architecture Studio) loads
                  // immediately. No manual refresh required.
                  setActiveProjectId(p.id);
                  navigate(`/p/${p.id}/architecture`);
                }}
                icon={<Folder className="h-4 w-4 text-status-purple" />}
                label={p.name}
                badge={<span className="inline-flex items-center gap-1 text-[10px] text-muted-foreground tabular-nums">{envCount}<Globe className="h-3 w-3" /></span>}
                accessory={
                  <span className="flex items-center gap-1">
                    <CloudDot cloud={p.cloud} />
                    <IconBtn title="Project settings — rename, edit, delete" onClick={() => setSettingsForProject(p)}>
                      <Settings className="h-3 w-3" />
                    </IconBtn>
                  </span>
                }
              />
              {isOpen(p.id) && (
                <>
                  {p.environments.map((env) => {
                    const isRenaming = renamingEnv?.id === env.id;
                    return (
                    <div key={env.id}>
                      {isRenaming ? (
                        // Inline rename — same UX pattern as architecture rename in
                        // AIWorkspace.tsx (Enter to commit, Escape to cancel).
                        <div className="flex items-center gap-1.5 rounded-md pr-2 py-1.5" style={{ paddingLeft: 24 }}>
                          <span className="w-3.5 shrink-0" />
                          <Globe className="h-3.5 w-3.5 text-muted-foreground shrink-0" />
                          <Input
                            value={renamingEnv!.value}
                            autoFocus
                            onChange={(e) => setRenamingEnv({ id: env.id, value: e.target.value })}
                            onKeyDown={(e) => {
                              if (e.key === "Enter") commitEnvRename(p.id);
                              else if (e.key === "Escape") setRenamingEnv(null);
                            }}
                            onBlur={() => commitEnvRename(p.id)}
                            className="h-6 text-xs flex-1"
                          />
                          <IconBtn title="Save" onClick={() => commitEnvRename(p.id)}><Check className="h-3 w-3" /></IconBtn>
                          <IconBtn title="Cancel" onClick={() => setRenamingEnv(null)}><X className="h-3 w-3" /></IconBtn>
                        </div>
                      ) : (
                      <Row
                        indent={1}
                        open={isOpen(env.id)}
                        onToggle={() => toggle(env.id)}
                        onClick={() => toggle(env.id)}
                        icon={<Globe className="h-3.5 w-3.5 text-muted-foreground" />}
                        label={env.name}
                        badge={<span className="text-[10px] text-muted-foreground tabular-nums">{env.architectures.length}</span>}
                        accessory={
                          <span className="flex items-center gap-1">
                            <IconBtn title="Rename environment" onClick={() => setRenamingEnv({ id: env.id, value: env.name })}>
                              <Pencil className="h-3 w-3" />
                            </IconBtn>
                            <IconBtn title="Add architecture" onClick={() => addArch(p, env.id)}><Plus className="h-3 w-3" /></IconBtn>
                            {envCount > 1 && <IconBtn title="Delete environment" onClick={() => removeEnvironment(p.id, env.id)}><Trash2 className="h-3 w-3" /></IconBtn>}
                          </span>
                        }
                      />
                      )}
                      {isOpen(env.id) && (
                        <>
                          {env.architectures.length === 0 && (
                            <div className="text-[11px] text-muted-foreground pl-12 py-1">No architectures — <button className="underline hover:text-foreground" onClick={() => addArch(p, env.id)}>add one</button>.</div>
                          )}
                          {env.architectures.map((a) => {
                            const sel = active?.architecture.id === a.id;
                            return (
                              <Row
                                key={a.id}
                                indent={2}
                                leaf
                                selected={sel}
                                onClick={() => openArchitecture(p, env.id, a.id)}
                                icon={<FileText className={`h-3.5 w-3.5 ${sel ? "text-status-purple" : "text-muted-foreground"}`} />}
                                label={a.name}
                                accessory={<IconBtn title="Delete architecture" onClick={() => removeArchitecture(p.id, env.id, a.id)}><Trash2 className="h-3 w-3" /></IconBtn>}
                              />
                            );
                          })}
                        </>
                      )}
                    </div>
                    );
                  })}
                  <button onClick={() => addEnvironment(p.id, `Environment ${envCount + 1}`)} className="inline-flex items-center gap-1.5 text-[11px] text-muted-foreground hover:text-foreground pl-8 py-1">
                    <Plus className="h-3 w-3" /> Add environment
                  </button>
                  {!p.plan?.locked && (
                    <div className="pl-8 py-1 text-[11px] text-status-warning inline-flex items-center gap-1"><Lock className="h-3 w-3" /> Plan not locked</div>
                  )}
                </>
              )}
            </div>
          );
        })}
      </div>
      {settingsForProject && (
        <ProjectSettingsModal project={settingsForProject} onClose={() => setSettingsForProject(null)} />
      )}
    </div>
  );
}

function Row({ indent, open, onToggle, onClick, icon, label, badge, accessory, leaf, selected }: {
  indent: number; open?: boolean; onToggle?: () => void; onClick?: () => void;
  icon: React.ReactNode; label: string; badge?: React.ReactNode; accessory?: React.ReactNode; leaf?: boolean; selected?: boolean;
}) {
  return (
    <div
      className={`group flex items-center gap-1.5 rounded-md pr-2 py-1.5 cursor-pointer transition-colors ${selected ? "bg-secondary" : "hover:bg-accent"}`}
      style={{ paddingLeft: 8 + indent * 16 }}
      onClick={onClick}
    >
      {!leaf ? (
        <button onClick={(e) => { e.stopPropagation(); onToggle?.(); }} className="text-muted-foreground/70 hover:text-foreground shrink-0">
          {open ? <ChevronDown className="h-3.5 w-3.5" /> : <ChevronRight className="h-3.5 w-3.5" />}
        </button>
      ) : <span className="w-3.5 shrink-0" />}
      {icon}
      <span className="flex-1 text-sm truncate">{label}</span>
      {badge}
      <span className="opacity-0 group-hover:opacity-100 transition-opacity">{accessory}</span>
    </div>
  );
}

function IconBtn({ children, title, onClick }: { children: React.ReactNode; title: string; onClick: () => void }) {
  return (
    <button title={title} onClick={(e) => { e.stopPropagation(); onClick(); }} className="p-0.5 rounded text-muted-foreground hover:text-foreground hover:bg-secondary">
      {children}
    </button>
  );
}

function CloudDot({ cloud }: { cloud: Project["cloud"] }) {
  return <span className="h-2 w-2 rounded-full shrink-0" style={{ background: CLOUD_META[cloud].color }} title={CLOUD_META[cloud].label} />;
}
