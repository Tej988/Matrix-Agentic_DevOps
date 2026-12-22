// SRE Triage result — impacted components ranked by confidence, severity
// badge, blast-radius callout, assumptions footer.
import { Link } from "react-router-dom";
import { Network, AlertTriangle, AlertOctagon, Activity, Info, BookMarked } from "lucide-react";
import type { TriageResult, Severity } from "../sre-types";
import { useCatalogEntities } from "../../catalog/catalog-store";
import { refOf } from "../../catalog/catalog-types";

const SEV_TONE: Record<Severity, { bg: string; fg: string; icon: React.ComponentType<{ className?: string }>; label: string }> = {
  SEV1: { bg: "bg-status-fail/10",    fg: "text-status-fail",    icon: AlertOctagon,   label: "SEV1 — outage" },
  SEV2: { bg: "bg-status-warning/10", fg: "text-status-warning", icon: AlertTriangle,  label: "SEV2 — degraded" },
  SEV3: { bg: "bg-status-info/10",    fg: "text-status-info",    icon: Activity,       label: "SEV3 — partial" },
  SEV4: { bg: "bg-secondary",         fg: "text-muted-foreground", icon: Info,         label: "SEV4 — informational" },
};

export function TriageView({ triage }: { triage: TriageResult }) {
  const sev = SEV_TONE[triage.severity_assessed];
  // Components in the catalog get a deep-link badge so the on-call can
  // pull up owners / annotations without leaving the analysis flow.
  const catalog = useCatalogEntities();
  const inCatalog = new Set(catalog.filter((e) => e.kind === "Component").map((e) => e.name));
  return (
    <div className="max-w-4xl space-y-5">
      <div className={`rounded-md border border-border ${sev.bg} px-4 py-3 flex items-center gap-3`}>
        <sev.icon className={`h-5 w-5 ${sev.fg} shrink-0`} />
        <div className="flex-1 min-w-0">
          <div className={`text-sm font-semibold ${sev.fg}`}>{sev.label}</div>
          <div className="text-xs text-muted-foreground mt-0.5">{triage.blast_radius_summary}</div>
        </div>
      </div>

      <div>
        <h3 className="text-xs font-semibold uppercase tracking-wider text-muted-foreground mb-2">Impacted components</h3>
        {triage.impacted.length === 0 ? (
          <div className="text-sm text-muted-foreground rounded-md border border-border bg-card p-4">No components matched the incident text directly. Treat the whole top-level workload as suspect and probe systematically.</div>
        ) : (
          <div className="grid sm:grid-cols-2 gap-3">
            {triage.impacted.map((c) => {
              const hasCatalog = inCatalog.has(c.name);
              return (
                <div key={`${c.name}-${c.where}`} className="rounded-md border border-border bg-card p-3">
                  <div className="flex items-center gap-2 mb-1">
                    <Network className="h-3.5 w-3.5 text-status-purple shrink-0" />
                    <span className="font-medium text-sm truncate flex-1">{c.name}</span>
                    <span className="text-[10px] uppercase tracking-wider text-status-purple shrink-0">{Math.round(c.confidence * 100)}%</span>
                  </div>
                  <div className="text-[10px] font-mono text-muted-foreground mb-1.5 flex items-center justify-between gap-2">
                    <span>{c.where}</span>
                    {hasCatalog && (
                      <Link
                        to={`/catalog?focus=${encodeURIComponent(refOf("Component", c.name))}`}
                        className="inline-flex items-center gap-1 text-status-purple hover:underline normal-case"
                      >
                        <BookMarked className="h-2.5 w-2.5" /> catalog
                      </Link>
                    )}
                  </div>
                  <div className="text-xs text-muted-foreground leading-relaxed">{c.why}</div>
                  <div className="mt-2 h-1 w-full rounded bg-secondary overflow-hidden">
                    <div className="h-full bg-status-purple" style={{ width: `${Math.round(c.confidence * 100)}%` }} />
                  </div>
                </div>
              );
            })}
          </div>
        )}
      </div>

      {triage.assumptions.length > 0 && (
        <div>
          <h3 className="text-xs font-semibold uppercase tracking-wider text-muted-foreground mb-2 flex items-center gap-1.5"><Info className="h-3.5 w-3.5" /> Assumptions</h3>
          <ul className="space-y-1">
            {triage.assumptions.map((a, i) => <li key={i} className="text-xs text-muted-foreground leading-relaxed">• {a}</li>)}
          </ul>
        </div>
      )}
    </div>
  );
}
