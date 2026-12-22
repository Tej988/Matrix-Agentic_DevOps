// SRE Incident Analyzer — the Operations module's first concrete surface.
//   1. Intake   — description + severity + component hints + log paste
//   2. Discover — Analyze button → typed client (offline-aware) → SREAnalysis
//   3. Results  — three sub-tabs (Triage / RCA / Mitigation), each rich-card
//
// Backend wiring drops in seamlessly: lib/api/sre.ts already falls through
// to synthesizeAnalysis when /api/sre/analyze is unreachable, so this UI
// works offline-only too.
import { useMemo, useState } from "react";
import {
  AlertTriangle, Rocket, ChevronDown, X, Loader2,
  Activity, Brain, ShieldCheck, Sparkles, FileText, Server,
} from "lucide-react";
import { Card, CardContent } from "../../components/ui/card";
import { Button } from "../../components/ui/button";
import { useToast } from "../../components/ui/toast";
import { Tabs } from "../../components/ui/tabs";
import { useActiveArchitecture } from "../../lib/projects";
import { pushNotification } from "../notifications/notifications-store";
import { analyzeIncident } from "../../lib/api/sre";
import type { SREAnalysis, SREIncident, Severity } from "./sre-types";
import { TriageView } from "./views/TriageView";
import { RcaView } from "./views/RcaView";
import { MitigationView } from "./views/MitigationView";
import { useCatalogEntities } from "../catalog/catalog-store";
import { LIFECYCLE_TONE } from "../catalog/catalog-meta";
import { Ticket as TicketIcon } from "lucide-react";
import { createTicket, type TicketSeverity } from "./tickets-store";
import { useParams } from "react-router-dom";

const SAMPLE = "payments-api on aks-prod throwing 503s; p99 latency 8s for the last 10 min on the /checkout endpoint after the 14:02 deploy.";

const SEV_OPTIONS: { value: Severity | ""; label: string }[] = [
  { value: "", label: "Let agent infer" },
  { value: "SEV1", label: "SEV1 · outage" },
  { value: "SEV2", label: "SEV2 · degraded" },
  { value: "SEV3", label: "SEV3 · partial" },
  { value: "SEV4", label: "SEV4 · informational" },
];

type ResultTab = "triage" | "rca" | "mitigation";

export function IncidentAnalyzer() {
  const active = useActiveArchitecture();
  const toast = useToast();
  // Tickets persist per-project; the URL is the source of truth.
  const { projectId = "" } = useParams<{ projectId: string }>();
  const [description, setDescription] = useState("");
  const [severity, setSeverity] = useState<Severity | "">("");
  const [hints, setHints] = useState<string[]>([]);
  const [events, setEvents] = useState("");
  const [analyzing, setAnalyzing] = useState(false);
  const [result, setResult] = useState<SREAnalysis | null>(null);
  const [tab, setTab] = useState<ResultTab>("triage");

  // Catalog enrichment — when a service has a Component entity, surface
  // its owner + lifecycle next to the chip so on-call knows whose service
  // they're hinting.
  const catalog = useCatalogEntities();
  const componentByName = useMemo(() => {
    const m = new Map<string, ReturnType<typeof useCatalogEntities>[number]>();
    for (const e of catalog) if (e.kind === "Component") m.set(e.name, e);
    return m;
  }, [catalog]);

  // Flatten the active architecture's services for the hint chips.
  const services = useMemo(() => {
    if (!active?.architecture.arch) return [];
    const out: { name: string; where: string; owner?: string; lifecycle?: string }[] = [];
    for (const v of active.architecture.arch.vnets ?? []) {
      for (const s of v.subnets ?? []) {
        for (const svc of s.services ?? []) {
          const ent = componentByName.get(svc.name);
          out.push({ name: svc.name, where: `${v.name}/${s.name}`, owner: ent?.owner, lifecycle: ent?.lifecycle });
        }
      }
    }
    return out;
  }, [active?.architecture, componentByName]);

  const canAnalyze = description.trim().length >= 5 && !!active?.architecture.arch && !analyzing;

  const toggleHint = (name: string) => {
    setHints((prev) => prev.includes(name) ? prev.filter((h) => h !== name) : [...prev, name]);
  };

  const reset = () => {
    setResult(null);
    setTab("triage");
  };

  const onAnalyze = async () => {
    if (!active?.architecture.arch) {
      toast.push({ kind: "info", title: "No active architecture", body: "Open or create an architecture in the Studio first — the SRE agent needs it as context." });
      return;
    }
    const incident: SREIncident = {
      description: description.trim(),
      severity: severity || undefined,
      affected_components_hint: hints,
      recent_events: events.trim() ? events.split(/\r?\n/).map((l) => l.trim()).filter(Boolean) : [],
    };
    setAnalyzing(true);
    try {
      const analysis = await analyzeIncident(incident, active.architecture.arch);
      setResult(analysis);
      setTab("triage");
      pushNotification({
        channel: "agents",
        title: "SRE analysis complete",
        body: `${analysis.triage.severity_assessed} · ${analysis.triage.impacted.length} component${analysis.triage.impacted.length === 1 ? "" : "s"} impacted · ${analysis.rca.ranked.length} hypotheses`,
        link: "/operations",
      });
      toast.push({
        kind: "success",
        title: `Analysis ready · ${analysis.triage.severity_assessed}`,
        body: analysis.source === "offline"
          ? "Synthesized offline — the gpt-4.1 agent runs when the backend is reachable."
          : "Triage → RCA → Mitigation rendered below.",
      });
    } catch (err) {
      toast.push({ kind: "error", title: "Analysis failed", body: err instanceof Error ? err.message : "Unknown error." });
    } finally {
      setAnalyzing(false);
    }
  };

  if (!active) {
    return (
      <Card><CardContent className="p-6 flex items-start gap-3">
        <AlertTriangle className="h-5 w-5 text-status-warning shrink-0 mt-0.5" />
        <div>
          <div className="font-medium text-sm">No active architecture</div>
          <p className="text-xs text-muted-foreground mt-1">The SRE agent needs an architecture to ground its analysis — services, blast radius, and dependencies are all read from there. Open a project and architecture in the Studio first.</p>
        </div>
      </CardContent></Card>
    );
  }

  return (
    <div className="flex flex-col gap-5">
      {/* Header strip */}
      <div className="flex items-start gap-3">
        <div className="h-10 w-10 rounded-md bg-status-purple/10 text-status-purple flex items-center justify-center shrink-0">
          <Activity className="h-5 w-5" />
        </div>
        <div className="min-w-0 flex-1">
          <h1 className="text-xl font-semibold tracking-tight">Incident Analyzer</h1>
          <p className="text-xs text-muted-foreground mt-0.5">
            Paste what you're seeing — the SRE agent triages, ranks root causes, and writes the runbook. Grounded in
            <span className="text-foreground font-medium"> {active.project.name}</span> ·
            <span className="text-foreground"> {active.environment.name}</span> ·
            <span className="text-foreground"> {active.architecture.name}</span>.
          </p>
        </div>
        {result && (
          <Button size="sm" variant="outline" onClick={reset} className="shrink-0">
            <X className="h-3.5 w-3.5 mr-1.5" /> New incident
          </Button>
        )}
      </div>

      {/* Intake — collapses to a one-liner once we have results */}
      {!result && (
        <Card><CardContent className="p-5 flex flex-col gap-4">
          <div>
            <label className="text-xs font-semibold uppercase tracking-wider text-muted-foreground mb-1.5 flex items-center gap-1.5">
              <FileText className="h-3.5 w-3.5" /> What's happening?
            </label>
            <textarea
              value={description}
              onChange={(e) => setDescription(e.target.value)}
              rows={4}
              placeholder={`e.g. "${SAMPLE}"`}
              className="w-full rounded-md border border-border bg-background px-3 py-2 text-sm font-mono leading-relaxed focus:outline-none focus:ring-2 focus:ring-status-purple/40 resize-y"
            />
            <div className="flex items-center justify-between mt-1.5">
              <span className="text-[10px] text-muted-foreground">{description.length} chars · minimum 5</span>
              <button
                onClick={() => setDescription(SAMPLE)}
                className="text-[10px] text-status-purple hover:underline inline-flex items-center gap-1"
              >
                <Sparkles className="h-3 w-3" /> Use sample
              </button>
            </div>
          </div>

          <div className="grid sm:grid-cols-2 gap-4">
            <div>
              <label className="text-xs font-semibold uppercase tracking-wider text-muted-foreground mb-1.5 block">Severity</label>
              <div className="relative">
                <select
                  value={severity}
                  onChange={(e) => setSeverity(e.target.value as Severity | "")}
                  className="w-full appearance-none rounded-md border border-border bg-background px-3 py-2 pr-9 text-sm focus:outline-none focus:ring-2 focus:ring-status-purple/40"
                >
                  {SEV_OPTIONS.map((o) => <option key={o.value} value={o.value}>{o.label}</option>)}
                </select>
                <ChevronDown className="h-3.5 w-3.5 absolute right-2.5 top-1/2 -translate-y-1/2 text-muted-foreground pointer-events-none" />
              </div>
            </div>

            <div>
              <label className="text-xs font-semibold uppercase tracking-wider text-muted-foreground mb-1.5 block">Recent log lines / events <span className="font-normal normal-case text-[10px]">(optional, one per line)</span></label>
              <textarea
                value={events}
                onChange={(e) => setEvents(e.target.value)}
                rows={2}
                placeholder={"e.g.\n14:02  deploy payments-api:v3.2.1\n14:07  ERROR pool exhausted (active=200/200)"}
                className="w-full rounded-md border border-border bg-background px-3 py-2 text-[11px] font-mono leading-relaxed focus:outline-none focus:ring-2 focus:ring-status-purple/40 resize-y"
              />
            </div>
          </div>

          {services.length > 0 && (
            <div>
              <label className="text-xs font-semibold uppercase tracking-wider text-muted-foreground mb-1.5 flex items-center gap-1.5">
                <Server className="h-3.5 w-3.5" /> Hint impacted services <span className="font-normal normal-case text-[10px] text-muted-foreground/70">(optional, click to toggle · owner + lifecycle from catalog)</span>
              </label>
              <div className="flex flex-wrap gap-1.5">
                {services.map((s) => {
                  const on = hints.includes(s.name);
                  const lifecycleClass = s.lifecycle === "production" ? "bg-status-pass"
                    : s.lifecycle === "experimental" ? "bg-status-info"
                    : s.lifecycle === "deprecated" ? "bg-status-warning"
                    : "";
                  return (
                    <button
                      key={s.name + s.where}
                      onClick={() => toggleHint(s.name)}
                      className={`text-[11px] px-2 py-1 rounded-full border transition-colors inline-flex items-center gap-1.5 ${on ? "border-status-purple bg-status-purple text-white" : "border-border bg-background text-muted-foreground hover:border-status-purple/40 hover:text-foreground"}`}
                      title={`${s.where}${s.owner ? ` · ${s.owner}` : ""}${s.lifecycle ? ` · ${s.lifecycle}` : ""}`}
                    >
                      {lifecycleClass && <span className={`h-1.5 w-1.5 rounded-full ${lifecycleClass}`} />}
                      <span>{s.name}</span>
                      {s.owner && <span className="opacity-70 text-[10px]">· {s.owner}</span>}
                    </button>
                  );
                })}
              </div>
            </div>
          )}

          <div className="flex items-center gap-3 pt-1">
            <Button onClick={onAnalyze} disabled={!canAnalyze} className="bg-status-purple hover:bg-status-purple/90 text-white">
              {analyzing
                ? <><Loader2 className="h-3.5 w-3.5 mr-2 animate-spin" /> Analyzing…</>
                : <><Rocket className="h-3.5 w-3.5 mr-2" /> Analyze incident</>}
            </Button>
            <span className="text-[10px] text-muted-foreground">
              Triage → root cause → mitigation runs on Azure <span className="font-mono">gpt-4.1</span>; falls back offline if unreachable.
            </span>
          </div>
        </CardContent></Card>
      )}

      {/* Results */}
      {result && (
        <div className="space-y-4">
          {/* Recap strip + "Create ticket" CTA. The button persists
              the analysis as a Ticket so the on-call engineer can
              continue working it after the modal closes. Auto-triage
              kicks in inside createTicket — severity + assignee come
              from the AI artefacts. */}
          <Card><CardContent className="p-3 flex items-start gap-3">
            <div className="text-[10px] uppercase tracking-wider text-muted-foreground shrink-0 mt-0.5">Incident</div>
            <div className="flex-1 min-w-0 text-sm leading-relaxed">{result.incident.description}</div>
            <Button
              size="sm"
              variant="outline"
              onClick={() => {
                if (!projectId) {
                  toast.push({ kind: "info", title: "Pick a project first", body: "Tickets are scoped to a project." });
                  return;
                }
                const t = createTicket({
                  projectId,
                  title: result.incident.description.split(/[.!?\n]/)[0].slice(0, 80) || "Incident",
                  description: result.incident.description,
                  severity: (result.triage.severity_assessed as TicketSeverity | undefined) ?? undefined,
                  triage: result.triage,
                  rca: result.rca,
                  mitigation: result.mitigation,
                });
                toast.push({
                  kind: "success",
                  title: `Ticket ${t.id} created`,
                  body: `${t.severity} · auto-assigned to @${t.assignee}. Open the Tickets tab to continue.`,
                });
                pushNotification({
                  channel: "ai",
                  title: `Ticket ${t.id} opened from RCA`,
                  body: `${t.severity} · ${t.title}`,
                  link: "/",
                });
              }}
            >
              <TicketIcon className="h-3.5 w-3.5" /> Create ticket
            </Button>
            <span className={`text-[10px] px-1.5 py-0.5 rounded shrink-0 ${result.source === "offline" ? "bg-status-warning/10 text-status-warning" : "bg-status-pass/10 text-status-pass"}`}>
              {result.source === "offline" ? "Offline synthesis" : "AI agent"}
            </span>
          </CardContent></Card>

          <Tabs
            tabs={[
              { id: "triage",     label: <>Triage <span className="ml-1 text-[10px] text-muted-foreground">{result.triage.impacted.length}</span></>, icon: AlertTriangle },
              { id: "rca",        label: <>Root cause <span className="ml-1 text-[10px] text-muted-foreground">{result.rca.ranked.length}</span></>, icon: Brain },
              { id: "mitigation", label: <>Mitigation <span className="ml-1 text-[10px] text-muted-foreground">{result.mitigation.immediate.length}</span></>, icon: ShieldCheck },
            ]}
            value={tab}
            onChange={(id) => setTab(id as ResultTab)}
          />
          <div className="pt-2">
            {tab === "triage" && <TriageView triage={result.triage} />}
            {tab === "rca" && <RcaView rca={result.rca} />}
            {tab === "mitigation" && <MitigationView mitigation={result.mitigation} triage={result.triage} />}
          </div>
        </div>
      )}
    </div>
  );
}
