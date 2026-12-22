import { useEffect, useRef } from "react";
import { Link } from "react-router-dom";
import { Network, ShieldCheck, Bot, Rocket, UploadCloud, FolderGit2, Download, FileDown, FolderUp, PanelLeft, Library, CheckCircle2, SlidersHorizontal, Brain, Maximize2, Minimize2, History, Share2, Link2 } from "lucide-react";
import { EXPORT_FORMATS, type DiagramExportFormat } from "./diagram-export";
import { useFocus, toggleFocus, setFocus } from "./focus-mode";
import { Button } from "../../components/ui/button";
import { useToast } from "../../components/ui/toast";
import {
  CLOUD_META, IAC_BY_CLOUD, IAC_META, setActiveProjectId, type Cloud, type IacFormat, type Project,
} from "../../lib/projects";
import { ENVIRONMENTS, type EnvId } from "./environments";
import { parseArchExport, type ArchExport } from "./io";
import type { Analysis } from "./analyze";
import type { PatternResult } from "./patterns";

export function StudioTopBar({
  project, environmentName, architectureName, explorerOpen, onToggleExplorer, onOpenLibrary, onOpenSettings, onOpenHistory,
  env, setEnv, analysis, suggestionCount, patterns,
  iacFormat, setIacFormat, onExportArch, onExportIac, onExportDiagram, onCopyShareLink, onImportArch, onPublish,
}: {
  project: Project | null;
  environmentName?: string;
  architectureName?: string;
  explorerOpen?: boolean;
  onToggleExplorer?: () => void;
  onOpenLibrary?: () => void;
  onOpenSettings?: () => void;
  onOpenHistory?: () => void;
  patterns: PatternResult[];
  env: EnvId;
  setEnv: (e: EnvId) => void;
  analysis: Analysis;
  suggestionCount: number;
  iacFormat: IacFormat;
  setIacFormat: (f: IacFormat) => void;
  onExportArch: () => void;
  onExportIac: () => void;
  /** Diagram export — draw.io / Markdown / raw JSON. Picked from a
   *  small dropdown next to the existing JSON / IaC export buttons. */
  onExportDiagram: (fmt: DiagramExportFormat) => void;
  /** Designer A14 — copy a public read-only share link (the arch lives
   *  in the URL payload). */
  onCopyShareLink: () => void;
  onImportArch: (bundle: ArchExport) => void;
  /** Publish hand-off to Infrastructure Composer — stages the IaC bundle + navigates. */
  onPublish: () => void;
}) {
  const toast = useToast();
  const cloud = project?.cloud ?? analysis.clouds[0];
  const iacCloud: Cloud = project?.cloud ?? "azure";
  const importInput = useRef<HTMLInputElement>(null);
  const highIssues = analysis.findings.filter((f) => f.severity === "high").length;
  const focus = useFocus();

  // Esc exits focus mode (only when focused; ignored if a text field has focus).
  useEffect(() => {
    if (!focus) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== "Escape") return;
      const t = e.target as HTMLElement | null;
      if (t && (t.tagName === "INPUT" || t.tagName === "TEXTAREA" || t.tagName === "SELECT" || t.isContentEditable)) return;
      e.preventDefault();
      setFocus(false);
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [focus]);

  const onImportFile = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    e.target.value = "";
    if (!file) return;
    try {
      const bundle = parseArchExport(await file.text());
      onImportArch(bundle);
      toast.push({ kind: "success", title: "Architecture imported", body: `Loaded “${file.name}” onto the canvas.` });
    } catch (err) {
      toast.push({ kind: "error", title: "Couldn't import", body: err instanceof Error ? err.message : "Invalid file." });
    }
  };
  return (
    <div className="flex items-center gap-3 px-4 h-12 border-b border-border bg-card/70 shrink-0">
      {/* Explorer (Projects / Environments / Architectures) toggle */}
      <button onClick={onToggleExplorer} className={`p-1.5 rounded-md transition-colors ${explorerOpen ? "bg-secondary text-foreground" : "text-muted-foreground hover:bg-secondary hover:text-foreground"}`} title="Toggle projects explorer">
        <PanelLeft className="h-4 w-4" />
      </button>
      <button onClick={onOpenLibrary} className="p-1.5 rounded-md text-muted-foreground hover:bg-secondary hover:text-foreground transition-colors" title="Architecture library">
        <Library className="h-4 w-4" />
      </button>
      <button onClick={onOpenSettings} className="p-1.5 rounded-md text-muted-foreground hover:bg-secondary hover:text-foreground transition-colors" title="Architecture settings (IaC · state · pull request)">
        <SlidersHorizontal className="h-4 w-4" />
      </button>
      <button onClick={onOpenHistory} className="p-1.5 rounded-md text-muted-foreground hover:bg-secondary hover:text-foreground transition-colors" title="Version history">
        <History className="h-4 w-4" />
      </button>
      <button
        onClick={toggleFocus}
        className={`p-1.5 rounded-md transition-colors ${focus ? "bg-status-purple/15 text-status-purple" : "text-muted-foreground hover:bg-secondary hover:text-foreground"}`}
        title={focus ? "Exit focus mode (Esc)" : "Enter focus mode — hide the app shell"}
        aria-label={focus ? "Exit focus mode" : "Enter focus mode"}
      >
        {focus ? <Minimize2 className="h-4 w-4" /> : <Maximize2 className="h-4 w-4" />}
      </button>

      {/* Breadcrumb: Project › Environment › Architecture */}
      <div className="flex items-center gap-1.5 text-sm min-w-0">
        <Network className="h-4 w-4 text-status-purple shrink-0" />
        <Link to="/" onClick={() => setActiveProjectId(null)} className="font-medium hover:opacity-80 truncate" title="Back to Projects">
          {project ? project.name : "Architecture Studio"}
        </Link>
        {environmentName && <><span className="text-muted-foreground/50">/</span><span className="text-muted-foreground truncate">{environmentName}</span></>}
        {architectureName && <><span className="text-muted-foreground/50">/</span><span className="text-foreground truncate">{architectureName}</span></>}
        <FolderGit2 className="h-3.5 w-3.5 text-muted-foreground shrink-0" />
      </div>
      {cloud && (
        <span className="text-[10px] font-semibold uppercase tracking-wider px-1.5 py-0.5 rounded"
          style={{ background: `${CLOUD_META[cloud as "azure"].color}1a`, color: CLOUD_META[cloud as "azure"].color }}>
          {CLOUD_META[cloud as "azure"].label}
        </span>
      )}
      {/* Live pattern chip — top recognised pattern from the Pattern Engine. */}
      {patterns.length > 0 && (
        <span
          className="inline-flex items-center gap-1 text-[10px] font-semibold uppercase tracking-wider px-1.5 py-0.5 rounded bg-status-purple/10 text-status-purple"
          title={patterns.slice(0, 3).map((p) => `${p.name} · ${Math.round(p.confidence * 100)}%`).join("  ·  ")}
        >
          <Brain className="h-3 w-3" /> {patterns[0].name} · {Math.round(patterns[0].confidence * 100)}%
        </span>
      )}

      {/* Environment segmented control */}
      <div className="flex items-center rounded-md border border-border overflow-hidden ml-1">
        {ENVIRONMENTS.map((e) => (
          <button
            key={e.id}
            onClick={() => setEnv(e.id)}
            className={`px-2.5 py-1 text-[11px] font-medium transition-colors ${env === e.id ? "bg-secondary text-foreground" : "text-muted-foreground hover:text-foreground"}`}
            title={`${e.label} · ${e.sizing} · ${e.replicas} replicas`}
          >
            {e.label}
          </button>
        ))}
      </div>

      {/* IaC target — scoped to the project's cloud. Always visible so
          the "what format am I generating?" choice is explicit at all
          times (matches the founder's "give option to generate TF, ARM
          etc." instruction). Active format is also surfaced on the
          canvas next to the AI Generate button. */}
      <div className="flex items-center gap-1.5">
        <span className="text-[10px] uppercase tracking-wider text-muted-foreground hidden md:inline">IaC</span>
        <div className="flex items-center rounded-md border border-border overflow-hidden" title="Infrastructure-as-Code target">
          {IAC_BY_CLOUD[iacCloud].map((f) => (
            <button
              key={f}
              onClick={() => setIacFormat(f)}
              className={`px-2.5 py-1 text-[11px] font-medium cursor-pointer transition-[background-color,color,transform] duration-100 ease-out active:scale-[0.94] ${iacFormat === f ? "bg-status-purple/15 text-status-purple" : "text-muted-foreground hover:text-foreground hover:bg-secondary"}`}
              title={`Generate ${IAC_META[f].label} (${IAC_META[f].filename})`}
            >
              {IAC_META[f].short}
            </button>
          ))}
        </div>
      </div>

      {/* Right cluster: live status strip · auto-save · artifact exports · publish */}
      <div className="ml-auto flex items-center gap-3">
        {/* Compact status strip — one bordered group, dot + value per signal */}
        <div className="hidden md:flex items-center gap-3 rounded-md border border-border px-2.5 py-1">
          <StatusDot icon={ShieldCheck} label="Validation"
            value={highIssues ? `${highIssues} issue${highIssues > 1 ? "s" : ""}` : "passing"}
            tone={highIssues ? "warning" : "pass"} />
          <span className="w-px h-3.5 bg-border" />
          <StatusDot icon={Bot} label="AI" value={suggestionCount ? `${suggestionCount} tips` : "idle"} tone={suggestionCount ? "info" : "muted"} />
          <span className="w-px h-3.5 bg-border" />
          <StatusDot icon={Rocket} label="Deploy" value="not deployed" tone="muted" />
        </div>

        {/* Auto-save indicator — the canvas persists every edit, so there's no manual Save */}
        <span className="hidden sm:inline-flex items-center gap-1.5 text-[11px] text-muted-foreground" title="Every change is saved to the project automatically">
          <CheckCircle2 className="h-3.5 w-3.5 text-status-pass" /> Saved
        </span>

        {/* Artifact exports: import · architecture · IaC */}
        <input ref={importInput} type="file" accept="application/json,.json" className="hidden" onChange={onImportFile} />
        <div className="flex items-center rounded-md border border-border overflow-hidden">
          <button onClick={() => importInput.current?.click()} className="px-2 py-1.5 text-muted-foreground hover:bg-secondary hover:text-foreground" title="Upload / restore architecture (.json)">
            <FolderUp className="h-3.5 w-3.5" />
          </button>
          <button onClick={onExportArch} className="px-2 py-1.5 text-muted-foreground hover:bg-secondary hover:text-foreground border-l border-border" title="Download architecture (.matrix.json)">
            <Download className="h-3.5 w-3.5" />
          </button>
          <button onClick={onExportIac} className="px-2 py-1.5 text-muted-foreground hover:bg-secondary hover:text-foreground border-l border-border" title={`Download all ${IAC_META[iacFormat].label} files`}>
            <FileDown className="h-3.5 w-3.5" />
          </button>
          {/* Diagram-share dropdown — draw.io / Markdown / JSON.
              Lets the user paste the architecture into a deck or doc
              without leaving MATRIX. Renders as an inline <select>
              styled to match the icon-button strip — picking a value
              fires the export and immediately resets to placeholder. */}
          <label className="relative border-l border-border" title="Share diagram (draw.io / Markdown / JSON)">
            <span className="px-2 py-1.5 text-muted-foreground hover:bg-secondary hover:text-foreground flex items-center cursor-pointer">
              <Share2 className="h-3.5 w-3.5" />
            </span>
            <select
              defaultValue=""
              onChange={(e) => {
                const v = e.currentTarget.value as DiagramExportFormat;
                if (v) onExportDiagram(v);
                e.currentTarget.value = "";
              }}
              className="absolute inset-0 opacity-0 cursor-pointer"
              aria-label="Share diagram"
            >
              <option value="" disabled>Share as…</option>
              {EXPORT_FORMATS.map((f) => (
                <option key={f.id} value={f.id}>{f.label}</option>
              ))}
            </select>
          </label>
          {/* Designer A14 — copy a read-only public share link. The
              arch lives in the URL payload; stakeholders without a
              MATRIX account open it at /share?arch=…. */}
          <button
            onClick={onCopyShareLink}
            className="px-2 py-1.5 text-muted-foreground hover:bg-secondary hover:text-foreground border-l border-border"
            title="Copy public read-only share link"
          >
            <Link2 className="h-3.5 w-3.5" />
          </button>
        </div>

        {/* Publish → GitOps PR flow */}
        <Button size="sm" onClick={onPublish} title="Push this architecture to Infrastructure Composer as scripts">
          <UploadCloud className="h-3.5 w-3.5" /> Publish
        </Button>
      </div>
    </div>
  );
}

function StatusDot({ icon: Icon, label, value, tone }: {
  icon: React.ComponentType<{ className?: string }>; label: string; value: string;
  tone: "pass" | "warning" | "info" | "muted";
}) {
  const c = tone === "pass" ? "text-status-pass" : tone === "warning" ? "text-status-warning" : tone === "info" ? "text-status-info" : "text-muted-foreground";
  return (
    <span className="inline-flex items-center gap-1.5 text-[11px]" title={`${label}: ${value}`}>
      <Icon className={`h-3.5 w-3.5 ${c}`} />
      <span className={c}>{value}</span>
    </span>
  );
}
