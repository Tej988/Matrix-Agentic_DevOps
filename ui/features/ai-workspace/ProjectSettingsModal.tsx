// Project Settings — single contained modal that handles the three
// project-edit gestures we didn't have UI for before:
//   • Identity   — rename (validated via the existing project-rules.ts)
//   • Governance — owner / region / data class / compliance (after-create
//                  edits; cloud stays locked because every stencil
//                  reference would break on flip).
//   • Danger     — Delete with a GitHub-style "type the project name"
//                  confirmation. Cascade-cleanup lives in the store
//                  (removeProject) so this modal stays single-concern.
//
// Opens from the AIWorkspace ProjectHeader gear and from the
// NavigationTree per-project menu. State is local; the modal is unmounted
// on close so there's no half-stored draft hanging around.
import { useMemo, useState } from "react";
import {
  X, Save, Trash2, ShieldCheck, Building2, Users, MapPin, AlertTriangle, Lock, Archive,
} from "lucide-react";
import { Button } from "../../components/ui/button";
import { Input } from "../../components/ui/input";
import { Badge } from "../../components/ui/badge";
import { useToast } from "../../components/ui/toast";
import {
  type Project, useProjects, updateProject, renameProject, removeProject,
  archiveProject, unarchiveProject, CLOUD_META,
} from "../../lib/projects";
import {
  validateProject, DATA_CLASSES, COMPLIANCE_OPTIONS, REGION_BY_CLOUD,
} from "./project-rules";
import { AnimatedModal } from "../../components/ui/animated-modal";

export function ProjectSettingsModal({ project, onClose }: { project: Project; onClose: () => void }) {
  const toast = useToast();
  // Settings modal needs the archived-aware list because it's editing
  // a project that may itself be archived (so unarchive controls work).
  const allProjects = useProjects({ includeArchived: true });

  // Local form draft — starts from the persisted project; Save is only
  // enabled when something actually changed AND validation passes.
  const [name, setName] = useState(project.name);
  const [owner, setOwner] = useState(project.owner ?? "");
  const [region, setRegion] = useState(project.region ?? "");
  const [dataClass, setDataClass] = useState(project.dataClass ?? "");
  const [compliance, setCompliance] = useState(project.compliance ?? "");

  // Delete-confirm state — the user has to type the project's exact
  // name (case-sensitive) to enable the Delete button.
  const [deleteOpen, setDeleteOpen] = useState(false);
  const [deleteConfirm, setDeleteConfirm] = useState("");

  // Counts shown in the danger-zone confirmation so the user knows
  // exactly how much they're destroying.
  const envCount = project.environments.length;
  const archCount = project.environments.reduce((acc, e) => acc + e.architectures.length, 0);

  // Re-use the same validator that gates createProject.
  const validation = useMemo(() => {
    const existingNames = allProjects
      .filter((p) => p.id !== project.id)        // exclude self so unchanged name passes
      .map((p) => p.name.trim().toLowerCase());
    return validateProject(
      { name, cloud: project.cloud, owner, dataClass, compliance, region },
      existingNames,
    );
  }, [name, owner, region, dataClass, compliance, project, allProjects]);

  const dirty =
    name.trim() !== project.name
    || owner !== (project.owner ?? "")
    || region !== (project.region ?? "")
    || dataClass !== (project.dataClass ?? "")
    || compliance !== (project.compliance ?? "");
  const canSave = validation.ok && dirty;

  const save = () => {
    if (!canSave) return;
    if (name.trim() !== project.name) renameProject(project.id, name.trim());
    updateProject(project.id, {
      owner: owner.trim() || undefined,
      region: region.trim() || undefined,
      dataClass: dataClass || undefined,
      compliance: compliance || undefined,
    });
    toast.push({ kind: "success", title: "Project saved", body: `${name.trim()} updated.` });
    onClose();
  };

  const confirmDelete = () => {
    if (deleteConfirm !== project.name) return;
    removeProject(project.id);
    toast.push({ kind: "info", title: "Project deleted", body: `${project.name} and its ${archCount} architecture${archCount === 1 ? "" : "s"} removed. IaC edits + staged bundle cleared.` });
    onClose();
  };

  const onArchive = () => {
    archiveProject(project.id);
    toast.push({
      kind: "info", title: "Project archived",
      body: `${project.name} is hidden from the project list. Toggle "Show archived" on the home screen to restore it.`,
    });
    onClose();
  };
  const onUnarchive = () => {
    unarchiveProject(project.id);
    toast.push({ kind: "success", title: "Project restored", body: `${project.name} is back in your active list.` });
    onClose();
  };

  return (
    <AnimatedModal open onClose={onClose}>
      <div className="bg-card border border-border rounded-lg shadow-xl max-h-[90vh] flex flex-col overflow-hidden">
        {/* Header */}
        <header className="px-4 py-3 border-b border-border flex items-center gap-2 shrink-0">
          <ShieldCheck className="h-4 w-4 text-status-purple" />
          <div className="flex-1 min-w-0">
            <div className="font-semibold text-sm truncate">Project settings · {project.name}</div>
            <div className="text-[11px] text-muted-foreground">Rename, edit governance metadata, or delete.</div>
          </div>
          <button onClick={onClose} className="p-1 rounded-md text-muted-foreground hover:bg-secondary hover:text-foreground" title="Close"><X className="h-3.5 w-3.5" /></button>
        </header>

        <div className="flex-1 min-h-0 overflow-y-auto p-4 space-y-5">
          {/* Identity */}
          <section>
            <h3 className="text-[10px] font-semibold uppercase tracking-wider text-muted-foreground mb-2">Identity</h3>
            <label className="block text-xs mb-1 font-medium">Project name</label>
            <Input
              value={name}
              onChange={(e) => setName(e.target.value)}
              placeholder="e.g. payments-platform"
              className="text-sm"
            />
            {/* Show only errors related to the name field. */}
            {validation.results.filter((r) => !r.ok && r.severity === "error" && r.id.startsWith("name")).map((r) => (
              <div key={r.id} className="mt-1 text-[11px] text-status-fail flex items-center gap-1.5">
                <AlertTriangle className="h-3 w-3" /> {r.detail}
              </div>
            ))}

            <label className="block text-xs mt-3 mb-1 font-medium flex items-center gap-1.5">
              <Lock className="h-3 w-3 text-muted-foreground" /> Cloud <span className="font-normal text-muted-foreground">— locked after creation</span>
            </label>
            <Badge variant="outline" className="text-[10px]" title="Changing cloud after creation would break every stencil reference in your architectures.">
              {CLOUD_META[project.cloud].label}
            </Badge>
          </section>

          {/* Governance */}
          <section>
            <h3 className="text-[10px] font-semibold uppercase tracking-wider text-muted-foreground mb-2">Governance metadata</h3>
            <div className="grid sm:grid-cols-2 gap-3">
              <Field icon={Users} label="Owner / team">
                <Input value={owner} onChange={(e) => setOwner(e.target.value)} placeholder="team-payments" className="text-sm" />
              </Field>
              <Field icon={MapPin} label="Primary region">
                <select value={region} onChange={(e) => setRegion(e.target.value)} className="w-full rounded-md border border-border bg-background px-2.5 py-1.5 text-sm focus:outline-none focus:ring-2 focus:ring-status-purple/40">
                  <option value="">—</option>
                  {REGION_BY_CLOUD[project.cloud].map((r) => <option key={r} value={r}>{r}</option>)}
                </select>
              </Field>
              <Field icon={Building2} label="Data classification">
                <select value={dataClass} onChange={(e) => setDataClass(e.target.value)} className="w-full rounded-md border border-border bg-background px-2.5 py-1.5 text-sm focus:outline-none focus:ring-2 focus:ring-status-purple/40">
                  <option value="">—</option>
                  {DATA_CLASSES.map((c) => <option key={c} value={c}>{c}</option>)}
                </select>
              </Field>
              <Field icon={ShieldCheck} label="Compliance regime">
                <select value={compliance} onChange={(e) => setCompliance(e.target.value)} className="w-full rounded-md border border-border bg-background px-2.5 py-1.5 text-sm focus:outline-none focus:ring-2 focus:ring-status-purple/40">
                  <option value="">—</option>
                  {COMPLIANCE_OPTIONS.map((c) => <option key={c} value={c}>{c}</option>)}
                </select>
              </Field>
            </div>
          </section>

          {/* Archive (soft-delete) — sits between governance + danger
              because it's reversible and far less scary than delete.
              We surface the alternate state when the project is
              already archived so the same modal handles restore. */}
          <section className="rounded-md border border-border bg-secondary/20 p-3">
            <h3 className="text-[10px] font-semibold uppercase tracking-wider text-muted-foreground mb-2 inline-flex items-center gap-1.5">
              <Archive className="h-3 w-3" /> Lifecycle
            </h3>
            {project.archived ? (
              <>
                <div className="text-xs text-foreground/90">
                  This project is currently <span className="font-medium">archived</span>. It's hidden from the project list but every architecture, IaC edit, and finding is preserved. Restore it to bring it back into the active set.
                </div>
                <Button size="sm" variant="outline" className="mt-3" onClick={onUnarchive}>
                  <Archive className="h-3 w-3" /> Restore project
                </Button>
              </>
            ) : (
              <>
                <div className="text-xs text-foreground/90">
                  Archiving hides <span className="font-medium">{project.name}</span> from the project list without deleting anything. Every architecture, IaC edit and finding stays intact and you can restore it later. Use this for done-for-now projects you don't want cluttering the home screen.
                </div>
                <Button size="sm" variant="outline" className="mt-3" onClick={onArchive}>
                  <Archive className="h-3 w-3" /> Archive project
                </Button>
              </>
            )}
          </section>

          {/* Danger zone */}
          <section className="rounded-md border border-status-fail/30 bg-status-fail/5 p-3">
            <h3 className="text-[10px] font-semibold uppercase tracking-wider text-status-fail mb-2 inline-flex items-center gap-1.5">
              <AlertTriangle className="h-3 w-3" /> Danger zone
            </h3>
            <div className="text-xs text-foreground/90">
              Deleting <span className="font-medium">{project.name}</span> will remove{" "}
              <span className="font-medium">{envCount}</span> environment{envCount === 1 ? "" : "s"} and{" "}
              <span className="font-medium">{archCount}</span> architecture{archCount === 1 ? "" : "s"}.
              IaC edits + the staged Composer bundle (if pointed here) are cleared. This can't be undone.
            </div>
            {!deleteOpen ? (
              <Button size="sm" variant="outline" className="mt-3 border-status-fail/40 text-status-fail hover:bg-status-fail/10" onClick={() => setDeleteOpen(true)}>
                <Trash2 className="h-3 w-3" /> Delete project…
              </Button>
            ) : (
              <div className="mt-3 space-y-2">
                <label className="block text-[11px] text-muted-foreground">
                  Type <span className="font-mono font-medium text-foreground">{project.name}</span> to confirm:
                </label>
                <Input
                  value={deleteConfirm}
                  onChange={(e) => setDeleteConfirm(e.target.value)}
                  placeholder={project.name}
                  className="text-sm font-mono"
                  autoFocus
                />
                <div className="flex gap-2">
                  <Button size="sm" variant="ghost" onClick={() => { setDeleteOpen(false); setDeleteConfirm(""); }}>Cancel</Button>
                  <Button size="sm" onClick={confirmDelete} disabled={deleteConfirm !== project.name} className="bg-status-fail text-white hover:bg-status-fail/90 disabled:bg-status-fail/40">
                    <Trash2 className="h-3 w-3" /> Delete permanently
                  </Button>
                </div>
              </div>
            )}
          </section>
        </div>

        {/* Footer */}
        <footer className="px-4 py-3 border-t border-border flex items-center justify-end gap-2 shrink-0">
          <Button size="sm" variant="ghost" onClick={onClose}>Cancel</Button>
          <Button size="sm" onClick={save} disabled={!canSave}>
            <Save className="h-3 w-3" /> Save changes
          </Button>
        </footer>
      </div>
    </AnimatedModal>
  );
}

function Field({ icon: Icon, label, children }: { icon: React.ComponentType<{ className?: string }>; label: string; children: React.ReactNode }) {
  return (
    <div>
      <label className="block text-[10px] uppercase tracking-wider text-muted-foreground mb-1 inline-flex items-center gap-1">
        <Icon className="h-3 w-3" /> {label}
      </label>
      {children}
    </div>
  );
}
