// Run-template modal — dynamic form generator that walks a Template's
// parameter list, renders the right input per kind, validates required
// fields, then calls the template's `run` function. The modal handles
// navigation on success via TemplateResult.navigateTo + setActive.
//
// Parameter renderers are intentionally small (text / textarea / select
// / boolean / cloud). New parameter kinds drop into the same switch
// without touching browsing UI elsewhere.
import { useMemo, useState } from "react";
import { useNavigate } from "react-router-dom";
import { X, Sparkles, AlertTriangle, ChevronDown, Loader2 } from "lucide-react";
import { Card, CardContent } from "../../components/ui/card";
import { Button } from "../../components/ui/button";
import { Input } from "../../components/ui/input";
import { useToast } from "../../components/ui/toast";
import { CLOUD_META, setActiveProjectId, setActiveArch } from "../../lib/projects";
import type { Cloud } from "../../components/arch-editor/types";
import type {
  Template, TemplateParameter, TemplateValues, TemplateResult,
} from "./template-types";
import { AnimatedModal } from "../../components/ui/animated-modal";

export function RunTemplateModal({ template, onClose }: { template: Template; onClose: () => void }) {
  const toast = useToast();
  const navigate = useNavigate();
  // Re-evaluated each open — templates that need live project lookups
  // (e.g. "pick a destination architecture") see fresh options.
  const parameters = useMemo(() => template.parameters(), [template]);
  const [values, setValues] = useState<TemplateValues>(() => seedDefaults(parameters));
  const [running, setRunning] = useState(false);

  const missing = useMemo(() => {
    const out: string[] = [];
    for (const p of parameters) {
      if (!("required" in p) || !p.required) continue;
      const v = values[p.key];
      if (typeof v === "string" && v.trim() === "") out.push(p.key);
      if (v == null) out.push(p.key);
    }
    return out;
  }, [parameters, values]);

  const setValue = (key: string, value: string | boolean | undefined) =>
    setValues((cur) => ({ ...cur, [key]: value }));

  const submit = () => {
    if (missing.length > 0) {
      toast.push({ kind: "info", title: "Required fields missing", body: missing.join(", ") });
      return;
    }
    setRunning(true);
    let result: TemplateResult | null = null;
    try {
      result = template.run(values);
    } catch (err) {
      toast.push({ kind: "error", title: "Template failed", body: err instanceof Error ? err.message : "Unknown error." });
      setRunning(false);
      return;
    }
    toast.push({ kind: "success", title: "Template applied", body: result.message });
    if (result.setActive) {
      setActiveProjectId(result.setActive.projectId);
      if (result.setActive.environmentId && result.setActive.architectureId) {
        setActiveArch(result.setActive.projectId, result.setActive.environmentId, result.setActive.architectureId);
      }
    }
    setRunning(false);
    onClose();
    if (result.navigateTo) navigate(result.navigateTo);
  };

  return (
    <AnimatedModal open onClose={onClose}>
      <div className="bg-card border border-border rounded-lg shadow-xl max-h-[90vh] flex flex-col overflow-hidden">
        {/* Header */}
        <header className="px-4 py-3 border-b border-border flex items-start gap-3">
          <span className="h-9 w-9 rounded-md bg-status-purple/10 text-status-purple flex items-center justify-center shrink-0">
            <template.icon className="h-4 w-4" />
          </span>
          <div className="flex-1 min-w-0">
            <div className="text-[10px] uppercase tracking-wider text-muted-foreground">{template.category}</div>
            <div className="font-semibold text-sm">{template.name}</div>
            <p className="text-[11px] text-muted-foreground mt-0.5">{template.description}</p>
          </div>
          <button onClick={onClose} className="p-1 rounded-md text-muted-foreground hover:bg-secondary hover:text-foreground shrink-0">
            <X className="h-3.5 w-3.5" />
          </button>
        </header>

        {/* Body */}
        <div className="flex-1 min-h-0 overflow-y-auto p-4 flex flex-col gap-3">
          {parameters.length === 0 ? (
            <div className="text-xs text-muted-foreground italic">This template needs no inputs — click Run.</div>
          ) : parameters.map((p) => (
            <ParameterField key={p.key} param={p} value={values[p.key]} onChange={(v) => setValue(p.key, v)} />
          ))}
        </div>

        {/* Footer */}
        <footer className="px-4 py-3 border-t border-border flex items-center gap-2">
          {missing.length > 0 && (
            <div className="text-[11px] text-status-warning inline-flex items-center gap-1.5">
              <AlertTriangle className="h-3 w-3" /> {missing.length} required field{missing.length === 1 ? "" : "s"} missing
            </div>
          )}
          <div className="flex-1" />
          <Button size="sm" variant="ghost" onClick={onClose}>Cancel</Button>
          <Button size="sm" onClick={submit} disabled={running || missing.length > 0}>
            {running ? <><Loader2 className="h-3 w-3 animate-spin" /> Running…</> : <><Sparkles className="h-3 w-3" /> Run template</>}
          </Button>
        </footer>
      </div>
    </AnimatedModal>
  );
}

// ── Per-parameter renderers ────────────────────────────────────────────────
function ParameterField({ param, value, onChange }: {
  param: TemplateParameter;
  value: string | boolean | undefined;
  onChange: (next: string | boolean | undefined) => void;
}) {
  return (
    <div>
      <label className="block text-xs font-medium mb-1">
        {param.label}
        {"required" in param && param.required && <span className="text-status-fail ml-0.5">*</span>}
      </label>
      {renderInput(param, value, onChange)}
      {param.description && <div className="text-[10px] text-muted-foreground mt-1">{param.description}</div>}
    </div>
  );
}

function renderInput(param: TemplateParameter, value: string | boolean | undefined, onChange: (v: string | boolean | undefined) => void) {
  switch (param.kind) {
    case "text":
      return <Input value={typeof value === "string" ? value : ""} onChange={(e) => onChange(e.target.value)} placeholder={param.placeholder} className="text-sm" />;
    case "textarea":
      return (
        <textarea
          value={typeof value === "string" ? value : ""}
          onChange={(e) => onChange(e.target.value)}
          placeholder={param.placeholder}
          rows={param.rows ?? 3}
          className="w-full rounded-md border border-border bg-background px-3 py-2 text-sm focus:outline-none focus:ring-2 focus:ring-status-purple/40 resize-y"
        />
      );
    case "select":
      return (
        <div className="relative">
          <select
            value={typeof value === "string" ? value : (param.default ?? "")}
            onChange={(e) => onChange(e.target.value)}
            className="w-full appearance-none rounded-md border border-border bg-background px-3 py-2 pr-9 text-sm focus:outline-none focus:ring-2 focus:ring-status-purple/40"
          >
            {param.options.map((o) => <option key={o.value} value={o.value}>{o.label}</option>)}
          </select>
          <ChevronDown className="h-3.5 w-3.5 absolute right-2.5 top-1/2 -translate-y-1/2 text-muted-foreground pointer-events-none" />
          {/* Optional per-option descriptions — show the picked one. */}
          {(() => {
            const pickedOpt = param.options.find((o) => o.value === (typeof value === "string" ? value : param.default));
            return pickedOpt?.description ? (
              <div className="text-[10px] text-muted-foreground/80 mt-1 italic">{pickedOpt.description}</div>
            ) : null;
          })()}
        </div>
      );
    case "boolean":
      return (
        <button
          type="button"
          onClick={() => onChange(!value)}
          className={`text-xs px-2.5 py-1 rounded-md border ${value ? "border-status-purple bg-status-purple/10 text-foreground" : "border-border text-muted-foreground"}`}
        >
          {value ? "Enabled" : "Disabled"}
        </button>
      );
    case "cloud":
      return (
        <div className="flex gap-1.5">
          {(["azure", "aws", "gcp"] as const).map((c) => {
            const active = (typeof value === "string" ? value : param.default ?? "azure") === c;
            return (
              <button
                key={c}
                type="button"
                onClick={() => onChange(c)}
                className={`text-xs px-2.5 py-1 rounded-md border inline-flex items-center gap-1.5 ${active ? "border-status-purple bg-status-purple/10 text-foreground" : "border-border text-muted-foreground hover:text-foreground"}`}
              >
                <span className="h-2 w-2 rounded-full" style={{ background: CLOUD_META[c as Cloud].color }} />
                {CLOUD_META[c as Cloud].label}
              </button>
            );
          })}
        </div>
      );
  }
}

function seedDefaults(parameters: TemplateParameter[]): TemplateValues {
  const out: TemplateValues = {};
  for (const p of parameters) {
    if (p.kind === "boolean") out[p.key] = p.default ?? false;
    else if (p.kind === "cloud") out[p.key] = p.default ?? "azure";
    else if (p.kind === "select") out[p.key] = p.default ?? p.options[0]?.value ?? "";
    else out[p.key] = p.default ?? "";
  }
  return out;
}
