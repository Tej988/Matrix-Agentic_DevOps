// Findings view — risk + cost + compliance findings against a scan's
// inventory. Rule engine lives server-side; this view renders the
// AssessmentReport with severity filtering, domain chips, and a
// per-resource cross-link to the Inventory row.
//
// Phase 5 will add a "Codify with Terraform import" button on each
// risk/compliance finding that points at a concrete resource.
import { useEffect, useMemo, useState } from "react";
import {
  AlertTriangle, Search, X, RefreshCw, ShieldAlert, DollarSign,
  Scale, AlertOctagon, Info, ChevronDown, ChevronRight, Loader2,
  Boxes, Lightbulb, ArrowRight, Download,
} from "lucide-react";
import { useNavigate, useParams } from "react-router-dom";
import { Card, CardContent } from "../../../components/ui/card";
import { Badge } from "../../../components/ui/badge";
import { Button } from "../../../components/ui/button";
import { Input } from "../../../components/ui/input";
import { listScans, getFindings, getInventory } from "../../../lib/api/cloud-connect";
import type {
  ScanStatusInfo, AssessmentReport, AssessmentFinding,
  Severity, FindingDomain, DiscoveredResource,
} from "../cloud-assessment-types";
import { markRecent } from "../../../lib/recent";
import { useProjectPath } from "../../../lib/projects";
import { CommentsThread } from "../../../components/comments/CommentsThread";
import { EmptyState } from "../../../components/ui/empty-state";

const DOMAIN_META: Record<FindingDomain, { label: string; icon: React.ComponentType<{ className?: string }>; tone: string }> = {
  risk:       { label: "Risk",       icon: ShieldAlert, tone: "text-status-fail" },
  cost:       { label: "Cost",       icon: DollarSign, tone: "text-status-warning" },
  compliance: { label: "Compliance", icon: Scale,      tone: "text-status-info" },
};

const SEV_META: Record<Severity, { tone: string; icon: React.ComponentType<{ className?: string }>; weight: number }> = {
  critical: { tone: "bg-status-fail/15 text-status-fail border-status-fail/40",       icon: AlertOctagon,   weight: 4 },
  high:     { tone: "bg-status-fail/10 text-status-fail border-status-fail/30",       icon: AlertTriangle,  weight: 3 },
  warn:     { tone: "bg-status-warning/10 text-status-warning border-status-warning/30", icon: AlertTriangle, weight: 2 },
  info:     { tone: "bg-status-info/10 text-status-info border-status-info/30",       icon: Info,           weight: 1 },
};

export function FindingsView() {
  const navigate = useNavigate();
  const pp = useProjectPath();
  const { projectId = "" } = useParams<{ projectId: string }>();
  const [scans, setScans] = useState<ScanStatusInfo[]>([]);
  const [activeScanId, setActiveScanId] = useState<string | null>(null);
  const [report, setReport] = useState<AssessmentReport | null>(null);
  const [inventory, setInventory] = useState<DiscoveredResource[]>([]);
  const [loading, setLoading] = useState(true);

  const [query, setQuery] = useState("");
  const [domainFilter, setDomainFilter] = useState<FindingDomain | null>(null);
  const [severityFilter, setSeverityFilter] = useState<Severity | null>(null);
  const [expanded, setExpanded] = useState<Set<string>>(new Set());

  useEffect(() => {
    if (!projectId) return;
    let cancelled = false;
    (async () => {
      setLoading(true);
      try {
        const ss = await listScans(projectId);
        if (cancelled) return;
        setScans(ss);
        const auto = ss[0];
        if (auto) {
          setActiveScanId(auto.id);
          const [rep, inv] = await Promise.all([getFindings(projectId, auto.id), getInventory(projectId, auto.id)]);
          if (!cancelled) {
            setReport(rep);
            setInventory(inv.resources);
          }
        }
      } finally {
        if (!cancelled) setLoading(false);
      }
    })();
    return () => { cancelled = true; };
  }, [projectId]);

  const pickScan = async (id: string) => {
    setActiveScanId(id);
    setLoading(true);
    try {
      const [rep, inv] = await Promise.all([getFindings(projectId, id), getInventory(projectId, id)]);
      setReport(rep);
      setInventory(inv.resources);
      setExpanded(new Set());
    } finally {
      setLoading(false);
    }
  };

  const resourceById = useMemo(() => new Map(inventory.map((r) => [r.id, r])), [inventory]);

  const filtered = useMemo(() => {
    if (!report) return [];
    let out = report.findings;
    if (domainFilter)   out = out.filter((f) => f.domain === domainFilter);
    if (severityFilter) out = out.filter((f) => f.severity === severityFilter);
    if (query.trim()) {
      const q = query.toLowerCase();
      out = out.filter((f) =>
        f.title.toLowerCase().includes(q)
        || f.detail.toLowerCase().includes(q)
        || (resourceById.get(f.resource_id)?.name.toLowerCase().includes(q))
      );
    }
    // Sort by severity (most severe first), then by domain, then title.
    return [...out].sort((a, b) => {
      const sevDelta = SEV_META[b.severity].weight - SEV_META[a.severity].weight;
      if (sevDelta !== 0) return sevDelta;
      if (a.domain !== b.domain) return a.domain.localeCompare(b.domain);
      return a.title.localeCompare(b.title);
    });
  }, [report, query, domainFilter, severityFilter, resourceById]);

  const stats = useMemo(() => {
    if (!report) return { byDomain: {}, bySeverity: {} } as { byDomain: Record<FindingDomain, number>; bySeverity: Record<Severity, number> };
    const byDomain = { risk: 0, cost: 0, compliance: 0 } as Record<FindingDomain, number>;
    const bySeverity = { critical: 0, high: 0, warn: 0, info: 0 } as Record<Severity, number>;
    for (const f of report.findings) {
      byDomain[f.domain] += 1;
      bySeverity[f.severity] += 1;
    }
    return { byDomain, bySeverity };
  }, [report]);

  const toggleExpanded = (id: string) => {
    setExpanded((cur) => {
      const next = new Set(cur);
      next.has(id) ? next.delete(id) : next.add(id);
      return next;
    });
    // Record the finding so ⌘K's "Recent" group can bring the user
    // straight back to it. Path resolves through the project scope.
    const f = report?.findings.find((x) => x.id === id);
    if (f) {
      markRecent({
        id: `fnd_${f.id}`, kind: "finding", label: f.title,
        subtitle: `${f.severity.toUpperCase()} · ${f.domain}`,
        path: pp("cloud-assessment?tab=findings"),
      });
    }
  };

  return (
    <div className="flex flex-col gap-5 max-w-6xl">
      {/* Header */}
      <div className="flex items-start gap-3">
        <div className="h-10 w-10 rounded-md bg-status-purple/10 text-status-purple flex items-center justify-center shrink-0">
          <AlertTriangle className="h-5 w-5" />
        </div>
        <div className="flex-1 min-w-0">
          <h1 className="text-xl font-semibold tracking-tight">Assessment findings</h1>
          <p className="text-xs text-muted-foreground mt-0.5">
            Risk + cost + compliance findings against your scanned inventory. Pluggable rule engine — drop a rule file in <code className="font-mono">assessment/rules/</code>, register it, and it joins the report on the next render.
          </p>
        </div>
        {report && report.findings.length > 0 && (
          <Button size="sm" variant="outline" onClick={() => downloadMarkdown(report, inventory, scans.find((s) => s.id === activeScanId) ?? null)} title="Download a Markdown assessment report">
            <Download className="h-3 w-3" /> Export Markdown
          </Button>
        )}
      </div>

      {/* Scan picker + rollup chips */}
      <Card><CardContent className="p-3 flex items-center gap-3 flex-wrap">
        <span className="text-[10px] uppercase tracking-wider text-muted-foreground">Scan</span>
        {loading && !report ? (
          <Loader2 className="h-3 w-3 animate-spin text-muted-foreground" />
        ) : scans.length === 0 ? (
          <span className="text-xs text-muted-foreground">No scans yet — run one in the <span className="font-medium">Scans</span> tab.</span>
        ) : (
          <select
            value={activeScanId ?? ""}
            onChange={(e) => void pickScan(e.target.value)}
            className="rounded-md border border-border bg-background px-2 py-1 text-xs font-mono"
          >
            {scans.map((s) => (
              <option key={s.id} value={s.id}>{s.id} · {new Date(s.started_at).toLocaleString()}</option>
            ))}
          </select>
        )}
        <div className="flex-1" />
        {report && (
          <>
            <Badge variant="outline" className="text-[10px]"><AlertOctagon className="h-2.5 w-2.5 mr-1" /> {report.high_severity_count} high/critical</Badge>
            <Badge variant="outline" className="text-[10px]"><DollarSign className="h-2.5 w-2.5 mr-1" /> ${report.cost_saving_usd_per_month}/mo savings</Badge>
            <Badge variant="outline" className="text-[10px]"><Scale className="h-2.5 w-2.5 mr-1" /> {report.compliance_gaps_count} compliance gaps</Badge>
          </>
        )}
      </CardContent></Card>

      {!report ? null : report.findings.length === 0 ? (
        <Card>
          <CardContent>
            <EmptyState
              icon={ShieldAlert}
              title="No findings — inventory is clean"
              description="No active rule fired against this scan's resources. Add more rules to assessment/rules/ or revisit the scan after deploying changes."
              variant="good"
            />
          </CardContent>
        </Card>
      ) : (
        <>
          {/* Filters */}
          <div className="flex flex-col gap-3">
            <div className="flex items-center gap-2 flex-wrap">
              <div className="relative flex-1 max-w-md">
                <Search className="h-3.5 w-3.5 absolute left-2.5 top-1/2 -translate-y-1/2 text-muted-foreground" />
                <Input value={query} onChange={(e) => setQuery(e.target.value)} placeholder="Search findings…" className="pl-8 text-sm" />
                {query && (
                  <button onClick={() => setQuery("")} className="absolute right-2 top-1/2 -translate-y-1/2 text-muted-foreground hover:text-foreground">
                    <X className="h-3 w-3" />
                  </button>
                )}
              </div>
              {(domainFilter || severityFilter || query) && (
                <button onClick={() => { setDomainFilter(null); setSeverityFilter(null); setQuery(""); }} className="text-xs text-muted-foreground hover:text-foreground inline-flex items-center gap-1">
                  <RefreshCw className="h-3 w-3" /> reset
                </button>
              )}
            </div>
            <div className="flex items-center gap-1.5 flex-wrap">
              <span className="text-[10px] uppercase tracking-wider text-muted-foreground">Domain</span>
              {(Object.keys(DOMAIN_META) as FindingDomain[]).map((d) => {
                const meta = DOMAIN_META[d];
                const Icon = meta.icon;
                const active = domainFilter === d;
                return (
                  <button key={d} onClick={() => setDomainFilter(active ? null : d)} className={`text-[10px] px-2 py-0.5 rounded-full border inline-flex items-center gap-1 ${active ? "border-status-purple bg-status-purple text-white" : "border-border bg-background text-muted-foreground hover:text-foreground"}`}>
                    <Icon className="h-2.5 w-2.5" /> {meta.label} <span className="opacity-70">{stats.byDomain[d] ?? 0}</span>
                  </button>
                );
              })}
              <span className="text-[10px] uppercase tracking-wider text-muted-foreground ml-2">Severity</span>
              {(Object.keys(SEV_META) as Severity[]).filter((s) => stats.bySeverity[s] > 0).map((s) => {
                const active = severityFilter === s;
                return (
                  <button key={s} onClick={() => setSeverityFilter(active ? null : s)} className={`text-[10px] px-2 py-0.5 rounded-full border capitalize ${active ? "border-status-purple bg-status-purple text-white" : "border-border bg-background text-muted-foreground hover:text-foreground"}`}>
                    {s} <span className="opacity-70">{stats.bySeverity[s]}</span>
                  </button>
                );
              })}
            </div>
          </div>

          {/* Findings list */}
          <div className="flex flex-col gap-1.5">
            {filtered.length === 0 && (
              <div className="text-xs text-muted-foreground py-4 text-center">No findings match the current filters.</div>
            )}
            {filtered.map((f) => {
              const sev = SEV_META[f.severity];
              const dom = DOMAIN_META[f.domain];
              const SevIcon = sev.icon;
              const DomIcon = dom.icon;
              const isOpen = expanded.has(f.id);
              const resource = resourceById.get(f.resource_id);
              const saving = f.impact.find((kv) => kv.key === "saving_usd_per_month")?.value;
              return (
                <Card key={f.id}><CardContent className="p-0">
                  <button onClick={() => toggleExpanded(f.id)} className="w-full text-left p-3 flex items-start gap-3 cursor-pointer transition-[transform,background-color] duration-150 ease-out hover:bg-secondary/40 active:scale-[0.997]">
                    <span className={`shrink-0 h-7 w-7 rounded-md border ${sev.tone} flex items-center justify-center`}>
                      <SevIcon className="h-3.5 w-3.5" />
                    </span>
                    <div className="flex-1 min-w-0">
                      <div className="flex items-center gap-2 flex-wrap">
                        <span className="text-sm font-medium">{f.title}</span>
                        <Badge variant="outline" className="text-[10px] inline-flex items-center gap-1"><DomIcon className="h-2.5 w-2.5" /> {dom.label}</Badge>
                        <span className="text-[10px] uppercase tracking-wider text-muted-foreground">{f.severity}</span>
                        {saving && <span className="text-[10px] text-status-warning inline-flex items-center gap-0.5"><DollarSign className="h-2.5 w-2.5" />{saving}/mo</span>}
                      </div>
                      {resource && (
                        <div className="text-[11px] text-muted-foreground mt-0.5 font-mono">
                          {resource.cloud} · {resource.region} · {resource.kind} · {resource.name}
                        </div>
                      )}
                    </div>
                    {isOpen ? <ChevronDown className="h-3.5 w-3.5 text-muted-foreground shrink-0 mt-1" /> : <ChevronRight className="h-3.5 w-3.5 text-muted-foreground shrink-0 mt-1" />}
                  </button>
                  {isOpen && (
                    <div className="px-3 pb-3 pt-1 border-t border-border/60 space-y-2.5">
                      <div className="text-xs leading-relaxed">{f.detail}</div>
                      {f.remediation_hint && (
                        <div className="rounded-md border border-status-purple/30 bg-status-purple/5 p-2.5">
                          <div className="text-[10px] uppercase tracking-wider text-status-purple mb-1 inline-flex items-center gap-1.5">
                            <Lightbulb className="h-3 w-3" /> Remediation
                          </div>
                          <div className="text-xs leading-relaxed">{f.remediation_hint}</div>
                        </div>
                      )}
                      <div className="flex gap-2">
                        {resource && (
                          <Button size="sm" variant="outline" onClick={() => navigate(`/cloud-assessment?tab=inventory`)}>
                            <Boxes className="h-3 w-3" /> View resource in inventory
                          </Button>
                        )}
                        <Button size="sm" variant="ghost" disabled title="Phase 5">
                          Codify with Terraform import <ArrowRight className="h-3 w-3" />
                        </Button>
                      </div>
                      {/* Per-finding comments thread. The targetRef
                          encodes scan + finding so a finding moved
                          between scans keeps its thread when it
                          re-appears. */}
                      <CommentsThread
                        targetRef={`finding:${f.id}`}
                        title={`Discussion · ${f.title}`}
                      />
                    </div>
                  )}
                </CardContent></Card>
              );
            })}
          </div>

          {report.executive_summary && (
            <Card><CardContent className="p-3 flex items-start gap-2">
              <Info className="h-3.5 w-3.5 text-status-info shrink-0 mt-0.5" />
              <div className="text-xs text-muted-foreground">{report.executive_summary}</div>
            </CardContent></Card>
          )}
        </>
      )}
    </div>
  );
}

// ── Markdown export ───────────────────────────────────────────────────────
function downloadMarkdown(report: AssessmentReport, inventory: DiscoveredResource[], scan: ScanStatusInfo | null): void {
  const byId = new Map(inventory.map((r) => [r.id, r]));
  const lines: string[] = [];
  lines.push("# MATRIX — Cloud Assessment Report");
  lines.push("");
  if (scan) {
    lines.push(`Scan **${scan.id}** · started ${new Date(scan.started_at).toLocaleString()} · ${scan.resource_count} resources.`);
    lines.push("");
  }
  lines.push("## Executive summary");
  lines.push("");
  lines.push(report.executive_summary || "_(no summary)_");
  lines.push("");
  lines.push("## Headline numbers");
  lines.push("");
  lines.push(`- High / critical findings: **${report.high_severity_count}**`);
  lines.push(`- Estimated cost-saving: **$${report.cost_saving_usd_per_month}/mo**`);
  lines.push(`- Compliance gaps: **${report.compliance_gaps_count}**`);
  lines.push("");
  // Group findings by domain.
  const groups: Record<FindingDomain, AssessmentFinding[]> = { risk: [], cost: [], compliance: [] };
  for (const f of report.findings) groups[f.domain].push(f);
  for (const [domain, items] of Object.entries(groups) as [FindingDomain, AssessmentFinding[]][]) {
    if (items.length === 0) continue;
    lines.push(`## ${domain.charAt(0).toUpperCase() + domain.slice(1)} (${items.length})`);
    lines.push("");
    const sorted = [...items].sort((a, b) => SEV_META[b.severity].weight - SEV_META[a.severity].weight);
    for (const f of sorted) {
      const resource = byId.get(f.resource_id);
      lines.push(`### \`${f.severity.toUpperCase()}\` — ${f.title}`);
      lines.push("");
      lines.push(f.detail);
      lines.push("");
      if (resource) lines.push(`**Resource:** \`${resource.cloud}/${resource.region}/${resource.kind}/${resource.name}\``);
      if (f.remediation_hint) {
        lines.push("");
        lines.push(`**Remediation:** ${f.remediation_hint}`);
      }
      const saving = f.impact.find((kv) => kv.key === "saving_usd_per_month")?.value;
      if (saving) {
        lines.push("");
        lines.push(`**Impact:** $${saving}/mo saving when resolved.`);
      }
      lines.push("");
      lines.push("---");
      lines.push("");
    }
  }
  lines.push("_Generated by MATRIX · Cloud Connect & Assess._");
  const blob = new Blob([lines.join("\n")], { type: "text/markdown" });
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = `assessment-${report.scan_id}.md`;
  a.click();
  URL.revokeObjectURL(url);
}
