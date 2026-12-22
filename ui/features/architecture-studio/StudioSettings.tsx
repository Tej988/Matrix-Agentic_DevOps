// Brainboard-style scoped settings for an architecture. Two sub-tabs:
//  • General         — IaC binary + version, and the GitOps pull-request config.
//  • State management — remote-state backend + the state-file storage key
//                       (with {project_id}/{environment_id}/{architecture_id}
//                       template variables and a live resolved preview).
// Settings inherit Organization → Project → Environment → Architecture; this
// panel edits the Architecture scope and persists live to the project store.
import { useState } from "react";
import { X, SlidersHorizontal, Database, GitPullRequest, Boxes, Info, FileCode2, RotateCcw } from "lucide-react";
import { Button } from "../../components/ui/button";
import {
  IAC_BINARIES, IAC_BINARY_VERSIONS, BACKEND_OPTIONS, GIT_PROVIDERS,
  DEFAULT_STORAGE_KEY, resolveArchSettings, interpolateStorageKey,
  type ActiveArchitecture, type ArchSettings,
} from "../../lib/projects";

type Tab = "general" | "state";

export function StudioSettings({
  open, onClose, sel, settings, onChange, availableFiles,
}: {
  open: boolean;
  onClose: () => void;
  sel: ActiveArchitecture | null;
  settings: ArchSettings | undefined;
  onChange: (patch: Partial<ArchSettings>) => void;
  availableFiles: string[];
}) {
  const [tab, setTab] = useState<Tab>("general");
  if (!open) return null;

  const r = resolveArchSettings(settings);
  const previewKey = sel
    ? interpolateStorageKey(r.storageKey, { project: sel.project, environment: sel.environment, architecture: sel.architecture })
    : r.storageKey;
  const included = r.includedFiles ?? availableFiles;

  return (
    <div className="fixed inset-0 z-50 flex justify-end">
      <div className="absolute inset-0 bg-black/40 backdrop-blur-[1px]" onClick={onClose} />
      <div className="relative w-full max-w-3xl h-full bg-card border-l border-border shadow-2xl flex flex-col animate-in slide-in-from-right">
        {/* Header */}
        <div className="px-5 py-4 border-b border-border shrink-0">
          <div className="flex items-center justify-between">
            <div className="flex items-center gap-2.5 min-w-0">
              <span className="h-8 w-8 rounded-md bg-status-purple/15 text-status-purple flex items-center justify-center shrink-0">
                <SlidersHorizontal className="h-4 w-4" />
              </span>
              <div className="min-w-0">
                <h2 className="text-sm font-semibold leading-tight">Architecture settings</h2>
                <div className="flex items-center gap-1 text-xs text-muted-foreground truncate">
                  {sel ? (
                    <>
                      <span className="truncate">{sel.project.name}</span>
                      <span className="text-muted-foreground/50">/</span>
                      <span className="truncate">{sel.environment.name}</span>
                      <span className="text-muted-foreground/50">/</span>
                      <span className="text-foreground truncate">{sel.architecture.name}</span>
                    </>
                  ) : "No architecture selected"}
                </div>
              </div>
            </div>
            <button onClick={onClose} className="p-1.5 rounded-md text-muted-foreground hover:bg-secondary hover:text-foreground" title="Close settings">
              <X className="h-4 w-4" />
            </button>
          </div>
          {/* Inheritance note */}
          <div className="mt-3 flex items-start gap-2 rounded-md border border-status-info/30 bg-status-info/5 px-3 py-2 text-xs text-muted-foreground">
            <Info className="h-3.5 w-3.5 text-status-info mt-0.5 shrink-0" />
            <span>
              Settings inherit from the parent scope when not set here. Hierarchy:{" "}
              <span className="font-medium text-foreground">Organization → Project → Environment → Architecture</span>.
            </span>
          </div>
        </div>

        <div className="flex flex-1 min-h-0">
          {/* Sub-nav */}
          <nav className="w-48 shrink-0 border-r border-border p-2 flex flex-col gap-0.5">
            <TabButton active={tab === "general"} icon={SlidersHorizontal} label="General" onClick={() => setTab("general")} />
            <TabButton active={tab === "state"} icon={Database} label="State management" onClick={() => setTab("state")} />
          </nav>

          {/* Content */}
          <div className="flex-1 min-w-0 overflow-y-auto px-6 py-5">
            {tab === "general" ? (
              <>
                <SectionTitle icon={Boxes} title="Infrastructure as Code" subtitle="Configure your infrastructure-as-code binary and version." />
                <Row label="Binary" desc="Infrastructure-as-code binary." onReset={settings?.iacBinary ? () => onChange({ iacBinary: undefined }) : undefined}>
                  <Select value={r.iacBinary} onChange={(v) => onChange({ iacBinary: v as ArchSettings["iacBinary"] })}
                    options={IAC_BINARIES.map((b) => ({ value: b.id, label: b.label }))} />
                </Row>
                <Row label="Version" desc="Infrastructure-as-code binary version." onReset={settings?.iacVersion ? () => onChange({ iacVersion: undefined }) : undefined}>
                  <Select value={r.iacVersion} onChange={(v) => onChange({ iacVersion: v })}
                    options={IAC_BINARY_VERSIONS.map((v) => ({ value: v, label: v }))} />
                </Row>

                <Divider />

                <SectionTitle icon={GitPullRequest} title="Pull request" subtitle="Where Publish opens the GitOps pull request." />
                <Row label="Git provider" desc="Select the git provider to use for pull requests.">
                  <Select value={r.gitProvider} placeholder="Select an option" onChange={(v) => onChange({ gitProvider: v })}
                    options={GIT_PROVIDERS.map((p) => ({ value: p.id, label: p.label }))} />
                </Row>
                <Row label="Git repository" desc="Select the git repository to use for pull requests.">
                  <TextInput value={r.gitRepository ?? ""} placeholder="org/repository" onChange={(v) => onChange({ gitRepository: v })} />
                </Row>
                <Row label="Git project subfolder" desc="Select the git project subfolder to use for pull requests.">
                  <TextInput value={r.gitSubfolder ?? ""} placeholder="Root folder" onChange={(v) => onChange({ gitSubfolder: v })} />
                </Row>
                <Row label="Target branch" desc="Choose the target branch for pull requests.">
                  <TextInput value={r.targetBranch} placeholder="main" onChange={(v) => onChange({ targetBranch: v })} />
                </Row>
                <Row label="Source branch prefix" desc="Choose the source branch prefix for pull requests.">
                  <TextInput value={r.sourceBranchPrefix} placeholder="matrix" onChange={(v) => onChange({ sourceBranchPrefix: v })} />
                </Row>
                <Row label="Default included files" desc="Select the files to include in the pull request.">
                  <FileMultiSelect all={availableFiles} selected={included}
                    onToggle={(f) => {
                      const next = included.includes(f) ? included.filter((x) => x !== f) : [...included, f];
                      onChange({ includedFiles: next });
                    }} />
                </Row>
                {availableFiles.length === 0 && (
                  <p className="text-xs text-muted-foreground mt-1">No files yet — generate the architecture to populate the IaC bundle.</p>
                )}
              </>
            ) : (
              <>
                <SectionTitle icon={Database} title="Infrastructure as Code backend" subtitle="Configure where to store the state file." />
                <Row label="Backend configuration" desc="Select the backend configuration where to store the state file."
                  onReset={settings?.backend ? () => onChange({ backend: undefined }) : undefined}>
                  <Select value={r.backend} onChange={(v) => onChange({ backend: v as ArchSettings["backend"] })}
                    options={BACKEND_OPTIONS.map((b) => ({ value: b.id, label: b.label }))} />
                </Row>
                {r.backend === "matrix" && (
                  <p className="text-xs text-status-warning -mt-2 mb-4 pl-[2px]">
                    Matrix-managed state does not support migration yet — changing this later may result in state loss.
                  </p>
                )}
                <Row
                  label="Storage key"
                  desc="Update this setting to change the path to the state file. You can use template variables — e.g. {project_id}/{environment_id}/{architecture_id}.tfstate."
                  onReset={settings?.storageKey ? () => onChange({ storageKey: undefined }) : undefined}
                >
                  <div className="w-full">
                    <TextInput value={r.storageKey} placeholder={DEFAULT_STORAGE_KEY} mono onChange={(v) => onChange({ storageKey: v })} />
                    <div className="mt-2 flex items-start gap-1.5 text-[11px] text-muted-foreground">
                      <FileCode2 className="h-3.5 w-3.5 mt-0.5 shrink-0 text-status-purple" />
                      <span>Resolves to <span className="font-mono text-foreground break-all">{previewKey}</span></span>
                    </div>
                  </div>
                </Row>
              </>
            )}
          </div>
        </div>

        {/* Footer */}
        <div className="px-5 py-3 border-t border-border shrink-0 flex items-center justify-between">
          <span className="text-xs text-muted-foreground inline-flex items-center gap-1.5">
            <Database className="h-3.5 w-3.5 text-status-pass" /> Saved automatically to this architecture
          </span>
          <Button size="sm" variant="outline" onClick={onClose}>Done</Button>
        </div>
      </div>
    </div>
  );
}

function TabButton({ active, icon: Icon, label, onClick }: {
  active: boolean; icon: React.ComponentType<{ className?: string }>; label: string; onClick: () => void;
}) {
  return (
    <button onClick={onClick}
      className={`flex items-center gap-2 px-2.5 py-2 rounded-md text-sm text-left transition-colors ${active ? "bg-secondary text-foreground font-medium" : "text-muted-foreground hover:text-foreground hover:bg-accent"}`}>
      <Icon className="h-4 w-4 shrink-0" />
      <span className="truncate">{label}</span>
    </button>
  );
}

function SectionTitle({ icon: Icon, title, subtitle }: {
  icon: React.ComponentType<{ className?: string }>; title: string; subtitle: string;
}) {
  return (
    <div className="mb-4">
      <h3 className="flex items-center gap-2 text-xs font-semibold uppercase tracking-wider text-foreground">
        <Icon className="h-3.5 w-3.5 text-status-purple" /> {title}
      </h3>
      <p className="text-xs text-muted-foreground mt-1">{subtitle}</p>
    </div>
  );
}

function Divider() {
  return <div className="h-px bg-border my-6" />;
}

/** Two-column row: label + description on the left, control on the right. */
function Row({ label, desc, children, onReset }: {
  label: string; desc: string; children: React.ReactNode; onReset?: () => void;
}) {
  return (
    <div className="grid grid-cols-[1fr_minmax(0,18rem)] gap-4 items-start py-3">
      <div className="min-w-0">
        <div className="text-sm font-medium">{label}</div>
        <p className="text-xs text-muted-foreground mt-0.5 leading-relaxed">{desc}</p>
      </div>
      <div className="flex items-start gap-1.5">
        <div className="flex-1 min-w-0">{children}</div>
        {onReset && (
          <button onClick={onReset} title="Reset to inherited default"
            className="p-1.5 rounded-md text-muted-foreground hover:bg-secondary hover:text-foreground shrink-0">
            <RotateCcw className="h-3.5 w-3.5" />
          </button>
        )}
      </div>
    </div>
  );
}

function Select({ value, options, onChange, placeholder }: {
  value: string; options: { value: string; label: string }[]; onChange: (v: string) => void; placeholder?: string;
}) {
  return (
    <select value={value} onChange={(e) => onChange(e.target.value)}
      className="w-full h-9 rounded-md border border-border bg-background px-2.5 text-sm text-foreground focus:outline-none focus:ring-2 focus:ring-status-purple/40">
      {placeholder && <option value="">{placeholder}</option>}
      {options.map((o) => <option key={o.value} value={o.value}>{o.label}</option>)}
    </select>
  );
}

function TextInput({ value, onChange, placeholder, mono }: {
  value: string; onChange: (v: string) => void; placeholder?: string; mono?: boolean;
}) {
  return (
    <input value={value} placeholder={placeholder} onChange={(e) => onChange(e.target.value)}
      className={`w-full h-9 rounded-md border border-border bg-background px-2.5 text-sm text-foreground placeholder:text-muted-foreground/60 focus:outline-none focus:ring-2 focus:ring-status-purple/40 ${mono ? "font-mono text-xs" : ""}`} />
  );
}

/** Chip-style multi-select for IaC file paths. Empty selection = all files. */
function FileMultiSelect({ all, selected, onToggle }: {
  all: string[]; selected: string[]; onToggle: (f: string) => void;
}) {
  if (all.length === 0) return <div className="text-xs text-muted-foreground py-2">—</div>;
  return (
    <div className="flex flex-wrap gap-1.5 rounded-md border border-border bg-background p-2 max-h-40 overflow-y-auto">
      {all.map((f) => {
        const on = selected.includes(f);
        return (
          <button key={f} onClick={() => onToggle(f)}
            className={`inline-flex items-center gap-1 rounded px-2 py-1 text-[11px] font-mono transition-colors ${on ? "bg-status-purple/15 text-status-purple border border-status-purple/40" : "bg-secondary text-muted-foreground border border-transparent hover:text-foreground"}`}>
            <FileCode2 className="h-3 w-3" /> {f}
          </button>
        );
      })}
    </div>
  );
}
