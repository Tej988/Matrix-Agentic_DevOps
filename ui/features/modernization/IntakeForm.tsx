// Modernization Discovery — Intake form. File drop + paste + source/target
// cloud + IaC + constraints. Submits a ModernizationIntake to onSubmit.
import { useRef, useState } from "react";
import { Upload, FileText, X, Wand2, Sparkles, AlertTriangle } from "lucide-react";
import { Button } from "../../components/ui/button";
import { CLOUD_META, IAC_BY_CLOUD, IAC_META, type Cloud, type IacFormat } from "../../lib/projects";
import type { ModernizationIntake, SourceEnvironment } from "./types";

const SOURCES: { id: SourceEnvironment; label: string }[] = [
  { id: "azure",   label: "Azure" },
  { id: "aws",     label: "AWS" },
  { id: "gcp",     label: "GCP" },
  { id: "on-prem", label: "On-prem" },
];

const COMPLIANCE_OPTIONS = ["none", "SOC 2", "PCI-DSS", "HIPAA", "GDPR", "FedRAMP"];

export function IntakeForm({ onSubmit, busy }: {
  onSubmit: (intake: ModernizationIntake) => void;
  busy?: boolean;
}) {
  const [source, setSource] = useState<SourceEnvironment>("azure");
  const [targetCloud, setTargetCloud] = useState<Cloud>("azure");
  const [targetIac, setTargetIac] = useState<IacFormat>("terraform");
  const [description, setDescription] = useState("");
  const [hint, setHint] = useState("");
  const [files, setFiles] = useState<{ name: string; content: string }[]>([]);
  const [compliance, setCompliance] = useState("none");
  const [regions, setRegions] = useState("");
  const [scale, setScale] = useState("");
  const fileInput = useRef<HTMLInputElement>(null);
  const [dragActive, setDragActive] = useState(false);

  const onCloudChange = (c: Cloud) => {
    setTargetCloud(c);
    if (!IAC_BY_CLOUD[c].includes(targetIac)) setTargetIac(IAC_BY_CLOUD[c][0]);
  };

  const addFiles = async (incoming: FileList | File[]) => {
    const list = Array.from(incoming).slice(0, 8);
    const parsed: { name: string; content: string }[] = [];
    for (const f of list) {
      if (f.size > 2 * 1024 * 1024) continue; // 2 MB cap per file
      try {
        const content = await f.text();
        parsed.push({ name: f.name, content });
      } catch { /* skip unreadable */ }
    }
    if (parsed.length) setFiles((cur) => [...cur, ...parsed]);
  };

  const onDrop = (e: React.DragEvent) => {
    e.preventDefault();
    setDragActive(false);
    if (e.dataTransfer.files?.length) addFiles(e.dataTransfer.files);
  };
  const onPick = (e: React.ChangeEvent<HTMLInputElement>) => {
    if (e.target.files?.length) addFiles(e.target.files);
    e.target.value = "";
  };

  const removeFile = (name: string) => setFiles((cur) => cur.filter((f) => f.name !== name));

  const canSubmit = !busy && (description.trim().length >= 10 || files.length > 0);

  const submit = () => {
    if (!canSubmit) return;
    onSubmit({
      source, target_cloud: targetCloud, target_iac: targetIac,
      description: description.trim(), files,
      constraints: {
        compliance: compliance === "none" ? undefined : compliance,
        regions: regions.trim() || undefined,
        scale: scale.trim() || undefined,
      },
      hint: hint.trim() || undefined,
    });
  };

  return (
    <div className="max-w-3xl">
      <div className="mb-6">
        <h2 className="text-base font-semibold flex items-center gap-2">
          <Wand2 className="h-4 w-4 text-status-purple" /> Modernization intake
        </h2>
        <p className="text-xs text-muted-foreground mt-1">Upload existing-infra artefacts (Terraform state, Azure Resource Graph, AWS Config, CSV inventory) or paste a description. The AI generates a dependency map, modernization roadmap, and target landing-zone architecture.</p>
      </div>

      <Section title="Source">
        <Row>
          <Field label="Current environment">
            <div className="flex gap-1">
              {SOURCES.map((s) => (
                <button key={s.id} onClick={() => setSource(s.id)}
                  className={`px-2.5 py-1.5 rounded-md text-xs border transition-colors ${source === s.id ? "border-status-purple bg-status-purple/10 text-status-purple" : "border-border text-muted-foreground hover:border-muted-foreground"}`}>
                  {s.label}
                </button>
              ))}
            </div>
          </Field>
          <Field label="System name (optional)">
            <input className={inputCls} value={hint} placeholder="payments-platform" onChange={(e) => setHint(e.target.value)} />
          </Field>
        </Row>
      </Section>

      <Section title="Target">
        <Row>
          <Field label="Target cloud">
            <div className="flex gap-1">
              {(["azure", "aws", "gcp"] as Cloud[]).map((c) => (
                <button key={c} onClick={() => onCloudChange(c)}
                  className={`px-2.5 py-1.5 rounded-md text-xs border transition-colors ${targetCloud === c ? "border-status-purple bg-status-purple/10 text-status-purple" : "border-border text-muted-foreground hover:border-muted-foreground"}`}
                  style={targetCloud === c ? { borderColor: CLOUD_META[c].color, color: CLOUD_META[c].color } : {}}>
                  {CLOUD_META[c].label}
                </button>
              ))}
            </div>
          </Field>
          <Field label="IaC format">
            <select className={inputCls} value={targetIac} onChange={(e) => setTargetIac(e.target.value as IacFormat)}>
              {IAC_BY_CLOUD[targetCloud].map((f) => (
                <option key={f} value={f}>{IAC_META[f].label}</option>
              ))}
            </select>
          </Field>
        </Row>
      </Section>

      <Section title="Existing-infra artefacts">
        <div
          onDragOver={(e) => { e.preventDefault(); setDragActive(true); }}
          onDragLeave={() => setDragActive(false)}
          onDrop={onDrop}
          className={`rounded-md border-2 border-dashed p-6 text-center transition-colors ${dragActive ? "border-status-purple bg-status-purple/5" : "border-border"}`}
        >
          <Upload className="h-5 w-5 mx-auto mb-2 text-muted-foreground" />
          <p className="text-xs text-muted-foreground">Drop Terraform state, CSV inventory, Azure Resource Graph or AWS Config JSON here, or</p>
          <input ref={fileInput} type="file" multiple className="hidden" onChange={onPick}
            accept=".tf,.tfstate,.json,.yaml,.yml,.csv,.txt,.md" />
          <button onClick={() => fileInput.current?.click()} className="text-xs text-status-purple underline mt-1">browse files</button>
          <p className="text-[10px] text-muted-foreground/80 mt-2">≤8 files, ≤2 MB each. Text-based formats only.</p>
        </div>
        {files.length > 0 && (
          <ul className="mt-3 space-y-1.5">
            {files.map((f) => (
              <li key={f.name} className="flex items-center gap-2 text-xs px-2.5 py-1.5 rounded border border-border bg-background">
                <FileText className="h-3.5 w-3.5 text-muted-foreground shrink-0" />
                <span className="font-mono truncate flex-1">{f.name}</span>
                <span className="text-[10px] text-muted-foreground">{(f.content.length / 1024).toFixed(1)} KB</span>
                <button onClick={() => removeFile(f.name)} className="p-1 rounded text-muted-foreground hover:bg-secondary hover:text-destructive"><X className="h-3 w-3" /></button>
              </li>
            ))}
          </ul>
        )}
      </Section>

      <Section title="Free-text description (alternative when no structured artefacts)">
        <textarea className={`${inputCls} min-h-[120px] resize-y`} value={description}
          onChange={(e) => setDescription(e.target.value)}
          placeholder="Describe the existing stack — services, databases, message buses, integration points, scale, pain points." />
      </Section>

      <Section title="Constraints (optional)">
        <Row three>
          <Field label="Compliance">
            <select className={inputCls} value={compliance} onChange={(e) => setCompliance(e.target.value)}>
              {COMPLIANCE_OPTIONS.map((c) => <option key={c} value={c}>{c}</option>)}
            </select>
          </Field>
          <Field label="Regions">
            <input className={inputCls} value={regions} placeholder="UK South, West Europe" onChange={(e) => setRegions(e.target.value)} />
          </Field>
          <Field label="Scale">
            <input className={inputCls} value={scale} placeholder="500 req/s · 12 TB" onChange={(e) => setScale(e.target.value)} />
          </Field>
        </Row>
      </Section>

      {!canSubmit && !busy && (
        <div className="flex items-center gap-2 text-xs text-status-warning mb-3">
          <AlertTriangle className="h-3.5 w-3.5" /> Add at least one file or 10+ characters of description.
        </div>
      )}

      <Button onClick={submit} disabled={!canSubmit} className="gap-2">
        <Sparkles className="h-3.5 w-3.5" /> {busy ? "Discovering…" : "Discover"}
      </Button>
    </div>
  );
}

const inputCls = "w-full px-2.5 py-1.5 text-sm bg-background border border-border rounded-md focus:outline-none focus:ring-2 focus:ring-status-purple/40";

function Section({ title, children }: { title: string; children: React.ReactNode }) {
  return (
    <div className="mb-5">
      <div className="text-[10px] font-semibold uppercase tracking-wider text-muted-foreground mb-2">{title}</div>
      {children}
    </div>
  );
}
function Row({ children, three }: { children: React.ReactNode; three?: boolean }) {
  return <div className={`grid gap-3 ${three ? "sm:grid-cols-3" : "sm:grid-cols-2"}`}>{children}</div>;
}
function Field({ label, children }: { label: string; children: React.ReactNode }) {
  return (
    <div>
      <label className="block text-[10px] font-semibold uppercase tracking-wider text-muted-foreground mb-1">{label}</label>
      {children}
    </div>
  );
}
