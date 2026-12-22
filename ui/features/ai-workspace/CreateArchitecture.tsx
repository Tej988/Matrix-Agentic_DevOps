import { useRef, useState } from "react";
import { useNavigate } from "react-router-dom";
import { Sparkles, Send, Plus, LayoutTemplate, Boxes, Upload, ArrowRight, RotateCcw, FileCode } from "lucide-react";
import { Card, CardContent } from "../../components/ui/card";
import { Button } from "../../components/ui/button";
import { Textarea } from "../../components/ui/input";
import { useToast } from "../../components/ui/toast";
import {
  updateProject, CLOUD_META, IAC_BY_CLOUD, IAC_META, resolveIacFormat, type IacFormat, type Project,
} from "../../lib/projects";
import { buildProjectArchitecture, emptyArchitecture } from "../architecture-studio/sample-arch";
import { parseArchExport } from "../architecture-studio/io";

const TEMPLATES = [
  { id: "k8s", title: "Kubernetes Platform", blurb: "Managed K8s golden path", prompt: "Production Kubernetes platform with ingress + WAF, autoscaling, private data tier, observability, and CI/CD." },
  { id: "ai", title: "AI Workload", blurb: "GPU inference + data plane", prompt: "AI inference platform with GPU compute, a model endpoint, private networking, and a data lake." },
  { id: "bank", title: "Banking Landing Zone", blurb: "PCI-compliant, DR", prompt: "PCI-compliant landing zone with Kubernetes, WAF, private endpoints, multi-region DR, and CI/CD." },
  { id: "data", title: "Data Platform", blurb: "Lakehouse + analytics", prompt: "Data platform / lakehouse with ingestion, analytics warehouse, private data tier, and observability." },
];

type Mode = null | "template" | "import";

export function CreateArchitecture({ project, draft, setDraft, onGenerate }: {
  project: Project;
  draft: string;
  setDraft: (v: string) => void;
  onGenerate: () => void;
}) {
  const navigate = useNavigate();
  const toast = useToast();
  const [mode, setMode] = useState<Mode>(null);
  const [tf, setTf] = useState("");
  const [iac, setIac] = useState<IacFormat>(() => resolveIacFormat(project.cloud, project.iacFormat));
  const restoreInput = useRef<HTMLInputElement>(null);
  const iacOptions = IAC_BY_CLOUD[project.cloud];

  const pickIac = (f: IacFormat) => { setIac(f); updateProject(project.id, { iacFormat: f }); };

  const openStudioWith = (arch: ReturnType<typeof emptyArchitecture>, prompt?: string) => {
    updateProject(project.id, { arch, status: "ready", iacFormat: iac, ...(prompt ? { prompt } : {}) });
    navigate(`/p/${project.id}/architecture`);
  };

  const onRestoreFile = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    e.target.value = ""; // allow re-selecting the same file
    if (!file) return;
    try {
      const bundle = parseArchExport(await file.text());
      updateProject(project.id, {
        arch: bundle.arch,
        layout: bundle.layout,
        status: "ready",
        iacFormat: resolveIacFormat(project.cloud, bundle.project?.iacFormat),
      });
      toast.push({ kind: "success", title: "Architecture restored", body: `Loaded “${file.name}”.` });
      navigate(`/p/${project.id}/architecture`);
    } catch (err) {
      toast.push({ kind: "error", title: "Couldn't restore", body: err instanceof Error ? err.message : "Invalid file." });
    }
  };

  return (
    <div className="flex flex-col gap-6">
      <div>
        <h1 className="text-2xl font-semibold tracking-tight">Create your architecture</h1>
        <p className="text-muted-foreground mt-1.5 text-sm">
          Describe it and let agents build it, start from scratch, pick a template, or import existing infrastructure —
          scoped to <span className="font-medium">{CLOUD_META[project.cloud].label}</span>.
        </p>
      </div>

      {/* IaC target — scoped to the project's cloud (Terraform everywhere; ARM
          on Azure, CloudFormation on AWS, Deployment Manager on GCP). */}
      <Card>
        <CardContent className="p-3 flex flex-wrap items-center gap-3">
          <div className="flex items-center gap-2 text-xs text-muted-foreground">
            <FileCode className="h-3.5 w-3.5 text-status-purple" />
            <span className="uppercase tracking-wider">Infrastructure-as-Code</span>
          </div>
          <div className="flex items-center rounded-md border border-border overflow-hidden">
            {iacOptions.map((f) => (
              <button
                key={f}
                onClick={() => pickIac(f)}
                className={`px-3 py-1 text-xs font-medium transition-colors ${iac === f ? "bg-secondary text-foreground" : "text-muted-foreground hover:text-foreground"}`}
                title={`Generate ${IAC_META[f].label} (${IAC_META[f].filename})`}
              >
                {IAC_META[f].label}
              </button>
            ))}
          </div>
          <span className="text-[11px] text-muted-foreground ml-auto">Generates {IAC_META[iac].filename} · editable later in Studio</span>
        </CardContent>
      </Card>

      {/* Hero — Describe with AI */}
      <Card tone="brand">
        <CardContent className="p-3">
          <div className="flex items-center gap-2 text-xs uppercase tracking-wider text-status-purple mb-2 px-1">
            <Sparkles className="h-3.5 w-3.5" /> Describe with AI
          </div>
          <Textarea
            value={draft}
            onChange={(e) => setDraft(e.target.value)}
            onKeyDown={(e) => { if ((e.metaKey || e.ctrlKey) && e.key === "Enter") onGenerate(); }}
            placeholder={`e.g. PCI-compliant Kubernetes platform on ${CLOUD_META[project.cloud].label} with WAF, private data tier, and DR…`}
            className="min-h-[110px] text-sm border-0 shadow-none focus-visible:ring-0 resize-none bg-transparent"
          />
          <div className="flex items-center justify-between pt-2 border-t border-border mt-1">
            <span className="text-[11px] text-muted-foreground">⌘↵ to generate</span>
            <Button onClick={onGenerate} disabled={!draft.trim()}><Send className="h-4 w-4" /> Generate with AI</Button>
          </div>
        </CardContent>
      </Card>

      {/* Other entry modes (Brainboard-style) */}
      <div className="grid sm:grid-cols-3 gap-3">
        <ModeCard
          icon={Plus} title="From scratch" blurb="Blank canvas — design your infrastructure yourself."
          onClick={() => openStudioWith(emptyArchitecture(project.cloud))}
        />
        <ModeCard
          icon={LayoutTemplate} title="From a template" blurb="Start from a curated reference architecture."
          active={mode === "template"} onClick={() => setMode(mode === "template" ? null : "template")}
        />
        <ModeCard
          icon={Boxes} title="From your infrastructure" blurb="Import from Terraform or your cloud provider."
          badge="Import" active={mode === "import"} onClick={() => setMode(mode === "import" ? null : "import")}
        />
      </div>

      {mode === "template" && (
        <Card>
          <CardContent className="p-4">
            <div className="text-xs uppercase tracking-wider text-muted-foreground mb-2">Pick a template</div>
            <div className="grid sm:grid-cols-2 gap-2">
              {TEMPLATES.map((t) => (
                <button
                  key={t.id}
                  onClick={() => openStudioWith(buildProjectArchitecture(project.cloud, t.prompt), t.prompt)}
                  className="text-left rounded-md border border-border hover:border-foreground/30 p-3 transition-colors flex items-center justify-between gap-2 group"
                >
                  <div>
                    <div className="font-medium text-sm">{t.title}</div>
                    <div className="text-xs text-muted-foreground">{t.blurb}</div>
                  </div>
                  <ArrowRight className="h-4 w-4 text-muted-foreground group-hover:text-foreground" />
                </button>
              ))}
            </div>
          </CardContent>
        </Card>
      )}

      {mode === "import" && (
        <Card>
          <CardContent className="p-4 flex flex-col gap-3">
            <div className="text-xs uppercase tracking-wider text-muted-foreground">Import from your infrastructure</div>
            <Textarea
              value={tf}
              onChange={(e) => setTf(e.target.value)}
              placeholder={"Paste Terraform (.tf) here, or connect a cloud account…"}
              className="min-h-[140px] font-mono text-[12px]"
            />
            <div className="flex items-center justify-between">
              <span className="text-[11px] text-muted-foreground">Demo: import reconstructs a representative {CLOUD_META[project.cloud].label} architecture.</span>
              <div className="flex gap-2">
                <Button variant="outline" size="sm" onClick={() => toast.push({ kind: "info", title: "Connect cloud", body: "Cloud import is coming soon." })}>
                  <Upload className="h-3.5 w-3.5" /> Connect cloud
                </Button>
                <Button size="sm" disabled={!tf.trim()} onClick={() => { openStudioWith(buildProjectArchitecture(project.cloud, tf)); toast.push({ kind: "success", title: "Imported", body: "Reconstructed from your Terraform (demo)." }); }}>
                  Import <ArrowRight className="h-3.5 w-3.5" />
                </Button>
              </div>
            </div>
          </CardContent>
        </Card>
      )}

      <input
        ref={restoreInput}
        type="file"
        accept="application/json,.json"
        className="hidden"
        onChange={onRestoreFile}
      />
      <button
        onClick={() => restoreInput.current?.click()}
        className="inline-flex items-center gap-1.5 text-xs text-muted-foreground hover:text-foreground self-start"
      >
        <RotateCcw className="h-3.5 w-3.5" /> Restore architecture export (.json)
      </button>
    </div>
  );
}

function ModeCard({ icon: Icon, title, blurb, onClick, active, badge }: {
  icon: React.ComponentType<{ className?: string }>; title: string; blurb: string;
  onClick: () => void; active?: boolean; badge?: string;
}) {
  return (
    <button onClick={onClick} className="text-left">
      <Card className={`h-full transition-colors ${active ? "border-status-purple/50" : "hover:border-foreground/30"}`}>
        <CardContent className="p-4 flex flex-col gap-2">
          <div className="flex items-center justify-between">
            <div className="h-9 w-9 rounded-md bg-secondary flex items-center justify-center text-status-purple">
              <Icon className="h-4 w-4" />
            </div>
            {badge && <span className="text-[10px] font-semibold uppercase tracking-wider px-1.5 py-0.5 rounded bg-status-purple/15 text-status-purple">{badge}</span>}
          </div>
          <div className="font-medium text-sm">{title}</div>
          <div className="text-xs text-muted-foreground leading-snug">{blurb}</div>
        </CardContent>
      </Card>
    </button>
  );
}
