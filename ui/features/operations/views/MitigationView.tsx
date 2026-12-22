// SRE Mitigation Plan — numbered immediate steps with rollback per step,
// the durable runbook (markdown), SLO impact, and the escalation directive.
// When the analysis ran against catalog Components, the runbook can be
// one-click-attached to the top impacted Component as a TechDoc.
import { useState } from "react";
import { Link } from "react-router-dom";
import { Rocket, RotateCcw, Megaphone, Gauge, ShieldCheck, Copy, BookOpen, Check } from "lucide-react";
import { useToast } from "../../../components/ui/toast";
import type { MitigationPlan, TriageResult } from "../sre-types";
import { useCatalogEntities } from "../../catalog/catalog-store";
import { refOf } from "../../catalog/catalog-types";
import { upsertDoc, slugify } from "../../catalog/techdocs-store";

export function MitigationView({ mitigation, triage }: { mitigation: MitigationPlan; triage?: TriageResult }) {
  const toast = useToast();
  const catalog = useCatalogEntities();
  const inCatalog = new Set(catalog.filter((e) => e.kind === "Component").map((e) => e.name));
  // Top impacted component that ALSO exists in the catalog — the natural
  // attach target. Falls back to the top-confidence impacted if nothing
  // matches; in that case the action is disabled (nowhere to attach).
  const attachTarget = triage?.impacted.find((c) => inCatalog.has(c.name)) ?? null;
  const [savedDocId, setSavedDocId] = useState<string | null>(null);

  const copyRunbook = () => {
    navigator.clipboard?.writeText(mitigation.runbook_markdown);
    toast.push({ kind: "success", title: "Runbook copied", body: "Paste into your incident channel or docs." });
  };
  const saveToTechDocs = () => {
    if (!attachTarget) {
      toast.push({ kind: "info", title: "No catalog component matched", body: "Register an impacted service in the Software Catalog first to attach this runbook." });
      return;
    }
    const ref = refOf("Component", attachTarget.name);
    const title = `Runbook · ${attachTarget.name} · ${new Date().toLocaleDateString()}`;
    const doc = upsertDoc({
      entityRef: ref,
      slug: slugify(`runbook-${attachTarget.name}-${Date.now()}`),
      title,
      content: mitigation.runbook_markdown,
      source: "sre-runbook",
    });
    setSavedDocId(doc.id);
    toast.push({ kind: "success", title: "Runbook attached", body: `Saved to TechDocs on ${attachTarget.name}.` });
  };

  return (
    <div className="max-w-4xl space-y-5">
      {/* Immediate steps */}
      <div>
        <div className="flex items-center gap-2 mb-2">
          <Rocket className="h-4 w-4 text-status-purple" />
          <h2 className="text-sm font-semibold flex-1">Immediate actions · do these now, in order</h2>
          <span className="text-[10px] uppercase tracking-wider text-muted-foreground">Confidence: {mitigation.confidence}</span>
        </div>
        <ol className="space-y-2">
          {mitigation.immediate.map((s) => (
            <li key={s.order} className="rounded-md border border-border bg-card p-3">
              <div className="flex items-start gap-3">
                <span className="h-6 w-6 rounded-full bg-status-purple text-white flex items-center justify-center text-[11px] font-semibold tabular-nums shrink-0">{s.order}</span>
                <div className="flex-1 min-w-0">
                  <div className="text-sm font-medium">{s.action}</div>
                  <div className="text-xs text-muted-foreground mt-1">{s.why}</div>
                  <div className="mt-2 inline-flex items-center gap-1.5 text-[11px] text-status-warning">
                    <RotateCcw className="h-3 w-3" />
                    <span><b>Rollback:</b> {s.rollback}</span>
                  </div>
                </div>
              </div>
            </li>
          ))}
        </ol>
      </div>

      {/* SLO impact */}
      {mitigation.slo_impact.length > 0 && (
        <div>
          <div className="flex items-center gap-2 mb-2">
            <Gauge className="h-4 w-4 text-status-purple" />
            <h2 className="text-sm font-semibold">SLO impact</h2>
          </div>
          <div className="space-y-2">
            {mitigation.slo_impact.map((s, i) => (
              <div key={i} className="rounded-md border border-status-warning/40 bg-status-warning/5 p-3">
                <div className="text-sm font-medium">{s.slo}</div>
                <div className="text-xs text-muted-foreground mt-0.5">{s.impact}</div>
                <div className="text-xs mt-1.5"><b>Action:</b> {s.recommended_action}</div>
              </div>
            ))}
          </div>
        </div>
      )}

      {/* Escalation */}
      <div className="rounded-md border border-status-fail/40 bg-status-fail/5 p-3">
        <div className="flex items-center gap-2 mb-1">
          <Megaphone className="h-4 w-4 text-status-fail" />
          <h2 className="text-sm font-semibold text-status-fail">Escalation</h2>
        </div>
        <div className="text-sm leading-relaxed">{mitigation.escalation}</div>
      </div>

      {/* Runbook */}
      <div>
        <div className="flex items-center gap-2 mb-2 flex-wrap">
          <ShieldCheck className="h-4 w-4 text-status-purple" />
          <h2 className="text-sm font-semibold flex-1">Durable runbook</h2>
          {savedDocId ? (
            <Link
              to={`/catalog?focus=${encodeURIComponent(refOf("Component", attachTarget!.name))}`}
              className="inline-flex items-center gap-1 text-xs rounded-md border border-status-pass/40 bg-status-pass/5 text-status-pass px-2.5 py-1 hover:bg-status-pass/10"
            >
              <Check className="h-3 w-3" /> Saved to {attachTarget!.name} → view
            </Link>
          ) : (
            <button
              onClick={saveToTechDocs}
              disabled={!attachTarget}
              title={attachTarget ? `Attach to ${attachTarget.name}` : "No impacted Component in the catalog"}
              className="inline-flex items-center gap-1 text-xs rounded-md border border-border bg-background px-2.5 py-1 hover:border-status-purple/40 disabled:opacity-40 disabled:cursor-not-allowed"
            >
              <BookOpen className="h-3 w-3" /> Save to TechDocs{attachTarget ? ` · ${attachTarget.name}` : ""}
            </button>
          )}
          <button onClick={copyRunbook} className="inline-flex items-center gap-1 text-xs rounded-md border border-border bg-background px-2.5 py-1 hover:border-status-purple/40">
            <Copy className="h-3 w-3" /> Copy markdown
          </button>
        </div>
        <pre className="rounded-md border border-border bg-card p-3 text-[11px] font-mono leading-relaxed whitespace-pre-wrap overflow-x-auto max-h-[60vh]">{mitigation.runbook_markdown}</pre>
      </div>
    </div>
  );
}
