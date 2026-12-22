// Stage-8 module — Documentation (Auto-Generated). Six docs are
// produced from the active architecture: knowledge transfer,
// architecture diagram (Mermaid), network topology, security design,
// operational runbook, DR runbook. A "Generate documentation pack"
// CTA assembles all of them as a downloadable bundle.
//
// Pattern parity with `features/code-quality/CodeQuality.tsx`:
// ModuleShell + per-section content, ModuleHero with the brand
// accent, and a SurfaceHero right-slot for the global download CTA.
//
// Re-generation is implicit — every section recomputes on every
// render from the active architecture, so editing the canvas and
// reopening this page shows the latest content with no manual
// re-run. The Overview section also exposes an explicit "Regenerate"
// button for the demo: it bumps a salt so the memoised content is
// dropped and recomputed.
import { useMemo, useState } from "react";
import { Link } from "react-router-dom";
import {
  FileText, BookOpenText, Network, ShieldCheck, Activity, LifeBuoy,
  GraduationCap, Download, Copy, RefreshCw, ListChecks, CheckCircle2, Sparkles,
  AlertTriangle, ArrowRight, Layers,
} from "lucide-react";
import { Card, CardContent } from "../../components/ui/card";
import { Button } from "../../components/ui/button";
import { useToast } from "../../components/ui/toast";
import { useActiveArchitecture, useProjectPath, CLOUD_META } from "../../lib/projects";
import { buildSampleArchitecture, buildProjectArchitecture } from "../architecture-studio/sample-arch";
import { ModuleShell, type ShellSection } from "../_shared/ModuleShell";
import { InboxLink } from "../_shared/InboxLink";
import { Markdown } from "./markdown-render";
import { useMermaid } from "./use-mermaid";
import ExecutiveBrief from "./ExecutiveBrief";
import { BriefErrorBoundary } from "./BriefErrorBoundary";
import {
  buildDocumentationPack, downloadDocumentationPack, downloadFile,
  type DocumentationPackInput,
} from "./zip-pack";

type Section = "brief" | "overview" | "diagram" | "topology" | "security" | "ops" | "dr" | "kt";

export default function Documentation() {
  const sel = useActiveArchitecture();
  const pp = useProjectPath();
  const toast = useToast();
  const [active, setActive] = useState<Section>("brief");
  const [regenSalt, setRegenSalt] = useState(0);

  const cloud = sel?.project.cloud ?? "azure";

  // Three-layer arch resolution so the docs always reflect SOMETHING
  // honest:
  //   1. sel.architecture.arch — the canvas-edited arch in the store.
  //      This is what the user has been drawing. Best case.
  //   2. buildProjectArchitecture(cloud, prompt) — the project's
  //      plan-derived initial arch. Renders when the project exists
  //      but the user hasn't opened the canvas yet (architecture.arch
  //      is still null). Better than a generic sample because it
  //      reflects the project's actual cloud + plan.
  //   3. buildSampleArchitecture(0) — true sample mode (no project).
  //
  // `archSource` tracks which layer fired so the UI can warn loudly
  // when the user is looking at fallback content rather than their
  // own canvas.
  const { arch, archSource } = useMemo(() => {
    if (sel?.architecture.arch) {
      return { arch: sel.architecture.arch, archSource: "canvas" as const };
    }
    if (sel) {
      const prompt = sel.architecture.prompt ?? "";
      return { arch: buildProjectArchitecture(sel.project.cloud, prompt), archSource: "project-seed" as const };
    }
    return { arch: buildSampleArchitecture(0), archSource: "sample" as const };
  }, [sel]);

  const projectName = sel?.project.name ?? "Sample Project";
  const archName = sel?.architecture.name ?? "Sample Architecture";
  const compliance = sel?.project.compliance;

  // Counts shown in the status pill — these prove the docs are reading
  // the same shape the canvas is showing.
  const vnetCount = arch.vnets.length;
  const serviceCount = arch.vnets.reduce((n, v) => n + v.subnets.reduce((m, s) => m + s.services.length, 0), 0);

  // Recompute the six docs whenever the architecture, cloud, or the
  // regen-salt changes. The salt is bumped by the "Regenerate" button
  // so the user can force a refresh even when nothing else moved.
  const packInput: DocumentationPackInput = useMemo(
    () => ({ arch, cloud, projectName, archName, compliance }),
    [arch, cloud, projectName, archName, compliance],
  );
  const files = useMemo(
    () => buildDocumentationPack(packInput),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [packInput, regenSalt],
  );
  // Map filename → content for the per-section views.
  const byName = useMemo(() => Object.fromEntries(files.map((f) => [f.name, f.content])), [files]);

  const sections: ShellSection[] = [
    { id: "brief",    label: "Executive Brief",   icon: Sparkles,       group: "Pack" },
    { id: "overview", label: "Pack Overview",     icon: BookOpenText,   group: "Pack" },
    { id: "kt",       label: "Knowledge Transfer", icon: GraduationCap, group: "Documents" },
    { id: "diagram",  label: "Architecture Diagram", icon: Network,     group: "Documents" },
    { id: "topology", label: "Network Topology",  icon: Network,        group: "Documents" },
    { id: "security", label: "Security Design",   icon: ShieldCheck,    group: "Documents" },
    { id: "ops",      label: "Operational Runbook", icon: Activity,     group: "Documents" },
    { id: "dr",       label: "DR Runbook",         icon: LifeBuoy,      group: "Documents" },
  ];

  const downloadAll = () => {
    downloadDocumentationPack(packInput);
    toast.push({ kind: "success", title: "Documentation pack", body: "Combined markdown download started." });
  };
  const regenerate = () => {
    setRegenSalt((n) => n + 1);
    toast.push({ kind: "info", title: "Documentation regenerated", body: "Six docs rebuilt from the live architecture." });
  };

  const headerRight = (
    <div className="flex items-center gap-3">
      <InboxLink agent="quality" label="Quality Agent" icon={ListChecks} />
      <Button variant="outline" size="sm" onClick={regenerate}>
        <RefreshCw className="h-3.5 w-3.5" /> Regenerate
      </Button>
      <Button size="sm" onClick={downloadAll}>
        <Download className="h-3.5 w-3.5" /> Download pack
      </Button>
    </div>
  );

  // Map each Section id to its source filename (so per-section views
  // share the same content with the pack and never drift).
  const fileForSection: Partial<Record<Section, string>> = {
    kt:       "00-knowledge-transfer.md",
    diagram:  "01-architecture-diagram.md",
    topology: "02-network-topology.md",
    security: "03-security-design.md",
    ops:      "04-operational-runbook.md",
    dr:       "05-dr-runbook.md",
  };

  return (
    <ModuleShell
      title="Documentation"
      icon={FileText}
      sections={sections}
      active={active}
      onSelect={(s) => setActive(s as Section)}
      hero={{
        eyebrow: "STAGE 8 · DOCUMENTATION",
        title: "Auto-generated docs for the active architecture",
        description:
          "Six living documents — knowledge transfer, architecture diagram, network topology, security design, operational + DR runbooks. Regenerated from the canvas on every visit.",
        icon: FileText,
        accent: "var(--color-status-purple)",
      }}
      headerRight={headerRight}
    >
      <div className="mb-4">
        <h1 className="text-xl font-semibold tracking-tight">{sections.find((s) => s.id === active)?.label}</h1>
        <p className="text-muted-foreground text-sm mt-0.5">
          {sel
            ? <>{sel.project.name} / {sel.architecture.name} · {CLOUD_META[cloud].label}</>
            : <>Sample target — <Link to="/" className="underline hover:text-foreground">open a project</Link> to document yours.</>}
        </p>
      </div>

      {/* Status pill — proves WHICH arch is being documented. If counts
          don't match what's on the canvas, the user has a real bug to
          report. If the source is "project-seed" or "sample", we say so
          loudly so they don't mistake fallback content for their work. */}
      <div className={`mb-4 rounded-md border p-3 flex items-start gap-3 text-xs ${
        archSource === "canvas"
          ? "border-status-pass/30 bg-status-pass/5"
          : "border-status-warning/40 bg-status-warning/5"
      }`}>
        {archSource === "canvas"
          ? <CheckCircle2 className="h-4 w-4 text-status-pass shrink-0 mt-0.5" />
          : <AlertTriangle className="h-4 w-4 text-status-warning shrink-0 mt-0.5" />}
        <div className="flex-1 min-w-0">
          <div className="font-medium text-foreground">
            {archSource === "canvas" && <>Documenting your canvas</>}
            {archSource === "project-seed" && <>Canvas is empty — showing the project's initial seed</>}
            {archSource === "sample" && <>Sample mode — no project active</>}
          </div>
          <div className="text-muted-foreground mt-0.5 flex items-center gap-3 flex-wrap">
            <span className="inline-flex items-center gap-1">
              <Network className="h-3 w-3" /> {vnetCount} {cloud === "aws" ? "VPC" : "VNet"}{vnetCount === 1 ? "" : "s"}
            </span>
            <span className="inline-flex items-center gap-1">
              <Layers className="h-3 w-3" /> {serviceCount} service{serviceCount === 1 ? "" : "s"}
            </span>
            <span className="inline-flex items-center gap-1">
              <span className={`h-1.5 w-1.5 rounded-full ${archSource === "canvas" ? "bg-status-pass" : "bg-status-warning"}`} />
              source: {archSource === "canvas" ? "live canvas" : archSource === "project-seed" ? "project seed (open Studio to populate)" : "sample"}
            </span>
          </div>
        </div>
        {archSource !== "canvas" && sel && (
          <Link
            to={pp("architecture")}
            className="shrink-0 inline-flex items-center gap-1 text-status-purple hover:underline text-[11px] font-medium"
          >
            Open Architecture Studio <ArrowRight className="h-3 w-3" />
          </Link>
        )}
      </div>

      {active === "brief" && (
        <BriefErrorBoundary>
          <ExecutiveBrief arch={arch} cloud={cloud} projectName={projectName} archName={archName} />
        </BriefErrorBoundary>
      )}
      {active === "overview" && (
        <Overview files={files} onOpen={(s) => setActive(s)} onDownloadAll={downloadAll} />
      )}
      {active !== "brief" && active !== "overview" && fileForSection[active] && (
        <DocView name={fileForSection[active]!} content={byName[fileForSection[active]!]} sectionKey={active} />
      )}
    </ModuleShell>
  );
}

// ── Overview ──────────────────────────────────────────────────────────
function Overview({
  files,
  onOpen,
  onDownloadAll,
}: {
  files: { name: string; content: string }[];
  onOpen: (s: Section) => void;
  onDownloadAll: () => void;
}) {
  const nameToSection: Record<string, Section> = {
    "00-knowledge-transfer.md": "kt",
    "01-architecture-diagram.md": "diagram",
    "02-network-topology.md": "topology",
    "03-security-design.md": "security",
    "04-operational-runbook.md": "ops",
    "05-dr-runbook.md": "dr",
  };
  const totalLines = files.reduce((n, f) => n + f.content.split("\n").length, 0);
  return (
    <div className="flex flex-col gap-5">
      <Card tone="brand">
        <CardContent className="p-5 flex items-start gap-4">
          <Sparkles className="h-5 w-5 text-status-purple mt-0.5 shrink-0" />
          <div className="flex-1 min-w-0">
            <div className="font-semibold">Documentation pack</div>
            <div className="text-sm text-muted-foreground mt-1">
              {files.length} documents · {totalLines.toLocaleString()} total lines. JSZip is not in the dependency tree yet, so the pack downloads as a single combined markdown with section breaks. Multi-file zip ships with JSZip in the next release.
            </div>
            <div className="mt-3">
              <Button size="sm" onClick={onDownloadAll}>
                <Download className="h-3.5 w-3.5" /> Generate documentation pack
              </Button>
            </div>
          </div>
        </CardContent>
      </Card>

      <div className="grid sm:grid-cols-2 gap-3">
        {files.map((f) => {
          const sec = nameToSection[f.name];
          const lines = f.content.split("\n").length;
          return (
            <Card key={f.name} className="hover:border-foreground/20 transition-colors">
              <CardContent className="p-4 flex flex-col gap-2">
                <div className="flex items-center gap-2">
                  <FileText className="h-4 w-4 text-status-purple shrink-0" />
                  <span className="font-medium text-sm truncate">{humanise(f.name)}</span>
                  <span className="ml-auto text-[10px] text-muted-foreground tabular-nums shrink-0">{lines} lines</span>
                </div>
                <div className="text-[11px] text-muted-foreground font-mono truncate">{f.name}</div>
                <div className="flex items-center gap-2 mt-1">
                  <Button size="sm" variant="outline" onClick={() => onOpen(sec)}>Open</Button>
                  <Button size="sm" variant="ghost" onClick={() => downloadFile(f.name, f.content)}>
                    <Download className="h-3.5 w-3.5" /> .md
                  </Button>
                </div>
              </CardContent>
            </Card>
          );
        })}
      </div>
    </div>
  );
}

function humanise(filename: string): string {
  return filename
    .replace(/^\d+-/, "")
    .replace(/\.md$/, "")
    .split("-")
    .map((p) => p.charAt(0).toUpperCase() + p.slice(1))
    .join(" ");
}

// ── Per-document view ────────────────────────────────────────────────
function DocView({ name, content, sectionKey }: { name: string; content: string; sectionKey: Section }) {
  const toast = useToast();
  // Re-run Mermaid whenever the user lands on the diagram section so
  // the visual transforms after the doc HTML renders.
  useMermaid([sectionKey, content]);
  const copy = async () => {
    try {
      await navigator.clipboard.writeText(content);
      toast.push({ kind: "success", title: "Copied", body: `${name} markdown copied to clipboard.` });
    } catch {
      toast.push({ kind: "error", title: "Copy failed", body: "Clipboard API blocked — download the .md instead." });
    }
  };
  return (
    <div className="flex flex-col gap-3">
      <Card>
        <CardContent className="p-3 flex items-center gap-3">
          <CheckCircle2 className="h-4 w-4 text-status-pass shrink-0" />
          <div className="text-xs text-muted-foreground flex-1 min-w-0 truncate">
            <span className="font-mono">{name}</span> · {content.split("\n").length} lines · generated from the live architecture
          </div>
          <Button size="sm" variant="outline" onClick={copy} className="shrink-0">
            <Copy className="h-3.5 w-3.5" /> Copy markdown
          </Button>
          <Button size="sm" onClick={() => downloadFile(name, content)} className="shrink-0">
            <Download className="h-3.5 w-3.5" /> Download .md
          </Button>
        </CardContent>
      </Card>
      <Card>
        <CardContent className="p-5">
          <Markdown source={content} />
        </CardContent>
      </Card>
    </div>
  );
}
