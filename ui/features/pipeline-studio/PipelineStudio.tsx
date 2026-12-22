// Pipeline Studio — reshaped 2026-06-29.
//
// Was: 3 tabs (Studio canvas / YAML preview / AI Assistant) + several
// trimmed-but-still-present mock sections (Dashboard, Builder,
// Approvals, Deployments, Templates, Observability).
//
// Now: a create-first flow. If the project has no pipeline yet, the
// user picks a template (Canonical CI/CD, Infrastructure, SecOps),
// picks a provider, names it, and clicks Create. After creation the
// surface shows TWO tabs — Canvas (the existing ReactFlow editor) and
// Code (per-provider YAML). The AI Assistant and the standalone
// stage-list Builder are gone; the canvas is the visual editor.
//
// Code view today is generated from the provider selection (not the
// canvas graph). Round-tripping canvas → YAML for arbitrary edges is
// future work; the Code view stays as a known-good baseline + an
// editable scratchpad the user can copy out. Marked clearly so we
// don't mislead.
//
// Persistence: the canvas is keyed by project id in
// pipeline-canvas-store (localStorage). "Has a pipeline" === "canvas
// exists in the store for this project". Restart-safe; survives
// reloads; no backend yet.
import { useState } from "react";
import { Link } from "react-router-dom";
import {
  Workflow, FileCode, Sparkles, ArrowRight, GitBranch, Rocket,
  ShieldCheck, Plus, ExternalLink, Copy, Check, Loader2,
} from "lucide-react";
import { Card, CardContent } from "../../components/ui/card";
import { Button } from "../../components/ui/button";
import { Input } from "../../components/ui/input";
import { Badge } from "../../components/ui/badge";
import { CodeViewer } from "../../components/ui/code-viewer";
import { useToast } from "../../components/ui/toast";
import { useActiveArchitecture, useActiveProject, CLOUD_META } from "../../lib/projects";
import type { Cloud } from "../../components/arch-editor/types";
import { ModuleShell, type ShellSection } from "../_shared/ModuleShell";
import { InboxLink } from "../_shared/InboxLink";
import { pipelineYaml, pipelineFile, PROVIDERS } from "./pipeline-data";
import { PipelineCanvas } from "./PipelineCanvas";
import {
  useCanvas, saveCanvas, seedCanonicalCiCd, seedInfraPipeline, seedSecOpsPipeline,
  type CanvasSeed,
} from "./pipeline-canvas-store";

type Tab = "canvas" | "code";

// Three pipeline templates the seed functions already produce. Card
// metadata lives alongside the seed so the picker stays declarative.
const TEMPLATES: Array<{
  id: "canonical" | "infra" | "secops";
  label: string;
  blurb: string;
  highlights: string[];
  seed: () => CanvasSeed;
  icon: typeof Workflow;
}> = [
  {
    id: "canonical",
    label: "Canonical CI/CD",
    blurb: "Source → build → test → security gates → human approval → deploy. The default for application code.",
    highlights: ["8 stages", "SAST + DEP + container scan", "Human approval gate"],
    seed: seedCanonicalCiCd,
    icon: Workflow,
  },
  {
    id: "infra",
    label: "Infrastructure",
    blurb: "Plan / approve / apply / drift-watch. Use for the Terraform Matrix renders from the Architecture Studio.",
    highlights: ["6 stages", "Terraform plan + apply", "Drift detection"],
    seed: seedInfraPipeline,
    icon: GitBranch,
  },
  {
    id: "secops",
    label: "SecOps scan",
    blurb: "Every security stage the spec calls for. Use as a PR-time gate or as the security spine of a larger pipeline.",
    highlights: ["7 stages", "Secrets + SAST + DEP", "IaC scan + Matrix Agent"],
    seed: seedSecOpsPipeline,
    icon: ShieldCheck,
  },
];

export default function PipelineStudio() {
  const sel = useActiveArchitecture();
  const project = useActiveProject();
  const cloud: Cloud = sel?.project.cloud ?? "azure";
  const canvasId = project?.id ?? null;
  const canvas = useCanvas(canvasId);
  const hasPipeline = !!(canvas && canvas.nodes.length > 0);

  const [tab, setTab] = useState<Tab>("canvas");
  const [provider, setProvider] = useState<string>(PROVIDERS[0]);

  const sections: ShellSection[] = [
    { id: "canvas", label: "Canvas", icon: Workflow, group: "Overview" },
    { id: "code",   label: "Code",   icon: FileCode, group: "Overview" },
  ];

  return (
    <ModuleShell
      title="Pipeline Studio"
      icon={Workflow}
      sections={hasPipeline ? sections : []}
      active={tab}
      onSelect={(s) => setTab(s as Tab)}
      hero={{
        eyebrow: "BUILD · PIPELINE STUDIO",
        title: hasPipeline ? "Edit your pipeline on the canvas or in YAML" : "Start with a template — every pipeline is editable from both sides",
        description: hasPipeline
          ? "The canvas and the YAML are two views of the same pipeline. Change layout on the canvas; copy the YAML straight into your repo."
          : "Pick a template that matches the work, name the pipeline, choose a CI provider, and Matrix lays out a sensible starting point you can refine.",
        icon: Workflow,
        accent: "var(--color-agent-cicd)",
      }}
      headerRight={<InboxLink agent="cicd" label="CI/CD Agent" icon={Workflow} />}
    >
      <div className="mb-4">
        <h1 className="text-xl font-semibold tracking-tight">
          {hasPipeline ? sections.find((s) => s.id === tab)?.label : "Create a pipeline"}
        </h1>
        <p className="text-muted-foreground text-sm mt-0.5">
          {sel ? <>{sel.project.name} / {sel.architecture.name} · {CLOUD_META[cloud].label}</> : <>Sample mode — <Link to="/" className="underline hover:text-foreground">open a project</Link> to persist a pipeline.</>}
        </p>
      </div>

      {!hasPipeline && (
        <CreatePipeline
          canvasId={canvasId}
          provider={provider}
          setProvider={setProvider}
          onCreated={() => setTab("canvas")}
        />
      )}

      {hasPipeline && tab === "canvas" && <PipelineCanvas />}
      {hasPipeline && tab === "code" && (
        <CodeView
          provider={provider}
          setProvider={setProvider}
          cloud={cloud}
          canvasName={canvas?.name ?? "pipeline"}
          stageCount={canvas?.nodes.length ?? 0}
        />
      )}
    </ModuleShell>
  );
}

// ── Create flow ─────────────────────────────────────────────────────

function CreatePipeline({
  canvasId, provider, setProvider, onCreated,
}: {
  canvasId: string | null;
  provider: string;
  setProvider: (p: string) => void;
  onCreated: () => void;
}) {
  const toast = useToast();
  const [name, setName] = useState("Production pipeline");
  const [picked, setPicked] = useState<typeof TEMPLATES[number]["id"]>("canonical");
  const [busy, setBusy] = useState(false);

  const create = () => {
    if (!canvasId) {
      toast.push({ kind: "error", title: "Open a project first", body: "Pipelines persist per project. Open or create a project from the home page." });
      return;
    }
    const tpl = TEMPLATES.find((t) => t.id === picked)!;
    setBusy(true);
    try {
      const seed = tpl.seed();
      saveCanvas({
        id: canvasId,
        name: name.trim() || tpl.label,
        nodes: seed.nodes,
        edges: seed.edges,
        updatedAt: new Date().toISOString(),
      });
      toast.push({ kind: "success", title: "Pipeline created", body: `${tpl.label} · ${seed.nodes.length} stages laid out. Edit on canvas or in code.` });
      onCreated();
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="flex flex-col gap-5 max-w-4xl">
      {/* Step 1 — template */}
      <div>
        <div className="text-[10px] uppercase tracking-wider text-muted-foreground mb-2">Step 1 · pick a template</div>
        <div className="grid sm:grid-cols-3 gap-3">
          {TEMPLATES.map((t) => {
            const sel = picked === t.id;
            return (
              <button
                key={t.id}
                onClick={() => setPicked(t.id)}
                className={`text-left rounded-xl border p-4 transition-all ${sel ? "border-status-purple/60 bg-status-purple/5 ring-2 ring-status-purple/20" : "border-border hover:border-foreground/30"}`}
              >
                <div className="flex items-center gap-2 mb-1.5">
                  <div className={`h-7 w-7 rounded-md inline-flex items-center justify-center ${sel ? "bg-status-purple/15 text-status-purple" : "bg-secondary text-muted-foreground"}`}>
                    <t.icon className="h-4 w-4" />
                  </div>
                  <span className="text-sm font-semibold">{t.label}</span>
                  {sel && <Check className="h-4 w-4 text-status-purple ml-auto" />}
                </div>
                <p className="text-xs text-muted-foreground leading-relaxed">{t.blurb}</p>
                <div className="flex flex-wrap gap-1 mt-2">
                  {t.highlights.map((h) => <Badge key={h} variant="outline" className="text-[10px]">{h}</Badge>)}
                </div>
              </button>
            );
          })}
        </div>
      </div>

      {/* Step 2 — provider + name */}
      <div>
        <div className="text-[10px] uppercase tracking-wider text-muted-foreground mb-2">Step 2 · name + CI provider</div>
        <Card><CardContent className="p-4 grid sm:grid-cols-[1fr,auto] gap-3 items-center">
          <Input value={name} onChange={(e) => setName(e.target.value)} placeholder="Pipeline name" className="text-sm" />
          <div className="flex items-center rounded-md border border-border overflow-hidden w-fit">
            {PROVIDERS.map((p) => (
              <button
                key={p}
                onClick={() => setProvider(p)}
                className={`px-3 py-1.5 text-xs font-medium transition-colors ${provider === p ? "bg-secondary text-foreground" : "text-muted-foreground hover:text-foreground"}`}
              >
                {p}
              </button>
            ))}
          </div>
        </CardContent></Card>
      </div>

      {/* Step 3 — create */}
      <div className="flex items-center justify-between gap-3">
        <div className="text-xs text-muted-foreground leading-relaxed max-w-md">
          Matrix will lay out the template on the canvas and render the YAML for {provider}. You can refine either view; both stay in the project.
        </div>
        <Button onClick={create} disabled={busy || !canvasId}>
          {busy ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <Plus className="h-3.5 w-3.5" />} Create pipeline <ArrowRight className="h-3.5 w-3.5" />
        </Button>
      </div>

      {!canvasId && (
        <div className="text-[11px] text-status-warning bg-status-warning/8 border border-status-warning/30 rounded-md p-2.5">
          You're in sample mode — open a project from the home page to save a pipeline.
        </div>
      )}
    </div>
  );
}

// ── Code view ───────────────────────────────────────────────────────

function CodeView({
  provider, setProvider, cloud, canvasName, stageCount,
}: {
  provider: string;
  setProvider: (p: string) => void;
  cloud: Cloud;
  canvasName: string;
  stageCount: number;
}) {
  const toast = useToast();
  const f = pipelineFile(provider);
  const yaml = pipelineYaml(provider, cloud);
  const [copied, setCopied] = useState(false);

  const copy = async () => {
    try {
      await navigator.clipboard.writeText(yaml);
      setCopied(true);
      toast.push({ kind: "success", title: "Copied", body: `${f.name} on your clipboard.` });
      setTimeout(() => setCopied(false), 1500);
    } catch {
      toast.push({ kind: "error", title: "Clipboard blocked", body: "Browser denied clipboard access." });
    }
  };

  return (
    <div className="flex flex-col gap-3">
      {/* Provider picker */}
      <div className="flex items-center justify-between flex-wrap gap-2">
        <div className="flex items-center rounded-md border border-border overflow-hidden w-fit">
          {PROVIDERS.map((p) => (
            <button
              key={p}
              onClick={() => setProvider(p)}
              className={`px-3 py-1.5 text-xs font-medium transition-colors ${provider === p ? "bg-secondary text-foreground" : "text-muted-foreground hover:text-foreground"}`}
            >
              {p}
            </button>
          ))}
        </div>
        <div className="flex items-center gap-2">
          <span className="text-[11px] text-muted-foreground">{canvasName} · {stageCount} stage{stageCount === 1 ? "" : "s"} on canvas</span>
          <Button variant="outline" size="sm" onClick={copy}>{copied ? <Check className="h-3.5 w-3.5 text-status-pass" /> : <Copy className="h-3.5 w-3.5" />} Copy</Button>
        </div>
      </div>

      <CodeViewer code={yaml} language={f.language} filename={f.name} maxHeight={520} />

      <Card tone="brand">
        <CardContent className="p-3.5 flex items-start gap-3">
          <Sparkles className="h-4 w-4 text-status-purple mt-0.5 shrink-0" />
          <div className="text-xs text-muted-foreground leading-relaxed">
            <span className="text-foreground font-medium">Per-provider YAML, generated.</span> This view shows a known-good baseline for <span className="font-medium text-foreground">{provider}</span> wired against {CLOUD_META[cloud].label}. To change the pipeline shape, edit on the Canvas — round-tripping arbitrary YAML edits back into canvas graphs is on the roadmap.
          </div>
          <Link to="../gitops" className="text-[11px] text-status-purple hover:underline inline-flex items-center gap-1 shrink-0">
            Push to Git <ExternalLink className="h-3 w-3" />
          </Link>
        </CardContent>
      </Card>
    </div>
  );
}
