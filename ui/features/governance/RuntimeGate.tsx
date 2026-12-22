// Runtime Gate — folds the existing /security AI Security Agent surface
// into Stage 4 (Governance). Read-only view that fetches the live
// policy + recent classification decisions and renders them inline so
// customers see the *runtime* enforcement layer right next to the
// authoring surface (Policy Studio).
//
// Why a separate file rather than embedding SecurityAgent.tsx wholesale:
// SecurityAgent.tsx owns its own SurfaceHero + full-page chrome (it's
// a route-level component). Inside Governance we already have a
// ModuleShell + page header, so we lift the same data calls and
// re-render them in a compact two-column layout that fits the parent.

import { useEffect, useState } from "react";
import {
  Shield, CheckCircle2, XCircle, AlertTriangle, Loader2, RefreshCw, Search,
} from "lucide-react";
import { Card, CardContent } from "../../components/ui/card";
import { Button } from "../../components/ui/button";
import { Badge } from "../../components/ui/badge";
import { useToast } from "../../components/ui/toast";
import { EmptyState } from "../../components/ui/empty-state";
import {
  getPolicy, getDecisions,
  type Policy, type PolicyRule, type ClassificationResult, type Verdict,
} from "../../lib/api/security-agent";

const VERDICT_TONE: Record<Verdict, { tone: string; icon: typeof Shield; label: string }> = {
  allow:    { tone: "text-status-pass border-status-pass/30 bg-status-pass/10", icon: CheckCircle2, label: "Allow" },
  escalate: { tone: "text-status-warning border-status-warning/30 bg-status-warning/10", icon: AlertTriangle, label: "Escalate" },
  deny:     { tone: "text-status-fail border-status-fail/30 bg-status-fail/10", icon: XCircle, label: "Deny" },
};

export default function RuntimeGate() {
  const toast = useToast();
  const [policy, setPolicy] = useState<Policy | null>(null);
  const [decisions, setDecisions] = useState<ClassificationResult[]>([]);
  const [loading, setLoading] = useState(true);
  const [tick, setTick] = useState(0);
  const [search, setSearch] = useState("");
  const [verdictFilter, setVerdictFilter] = useState<Verdict | "all">("all");

  useEffect(() => {
    let alive = true;
    setLoading(true);
    Promise.all([getPolicy(), getDecisions(200)])
      .then(([p, d]) => { if (alive) { setPolicy(p); setDecisions(d); setLoading(false); } })
      .catch((err) => {
        if (!alive) return;
        toast.push({ kind: "error", title: "Couldn't load runtime gate", body: String(err) });
        setLoading(false);
      });
    return () => { alive = false; };
  }, [tick, toast]);

  const filtered = decisions.filter((d) => {
    if (verdictFilter !== "all" && d.verdict !== verdictFilter) return false;
    const q = search.trim().toLowerCase();
    if (!q) return true;
    return d.action_type.toLowerCase().includes(q)
        || d.target.toLowerCase().includes(q)
        || d.agent.toLowerCase().includes(q)
        || (d.matched_rule?.toLowerCase().includes(q) ?? false);
  });

  const verdictCounts: Record<Verdict, number> = { allow: 0, escalate: 0, deny: 0 };
  for (const d of decisions) verdictCounts[d.verdict]++;

  return (
    <div className="flex flex-col gap-3">
      <Card tone="brand">
        <CardContent className="p-4 flex flex-wrap items-center gap-3">
          <Shield className="h-5 w-5 text-status-purple shrink-0" />
          <div className="text-sm text-muted-foreground min-w-0 flex-1">
            <span className="text-foreground font-medium">{policy?.name ?? "—"}</span>
            {" · default "}<span className="font-mono">{policy?.default_verdict ?? "—"}</span>
            {" · "}<span className="text-foreground font-medium">{decisions.length}</span> recent decision{decisions.length === 1 ? "" : "s"}
            {" · "}<span className="text-status-pass">{verdictCounts.allow} allow</span>
            {" · "}<span className="text-status-warning">{verdictCounts.escalate} escalate</span>
            {" · "}<span className="text-status-fail">{verdictCounts.deny} deny</span>
          </div>
          <Button variant="outline" size="sm" onClick={() => setTick((n) => n + 1)}>
            <RefreshCw className={`h-3.5 w-3.5 ${loading ? "animate-spin" : ""}`} /> Refresh
          </Button>
        </CardContent>
      </Card>

      <div className="grid lg:grid-cols-[1fr,1.3fr] gap-3">
        {/* Active policy rules. */}
        <Card>
          <CardContent className="p-0">
            <div className="px-4 py-3 border-b border-border/60">
              <div className="text-[10px] uppercase tracking-wider text-muted-foreground">Active Policy</div>
              <div className="text-sm font-medium">{policy?.rules.length ?? 0} rules · first match wins</div>
            </div>
            <div className="p-3">
              {loading && !policy ? (
                <div className="p-4 text-sm text-muted-foreground inline-flex items-center gap-2">
                  <Loader2 className="h-4 w-4 animate-spin" /> Loading policy…
                </div>
              ) : !policy?.rules.length ? (
                <EmptyState icon={Shield} title="No rules" description="The default verdict applies to every action." />
              ) : (
                <ol className="space-y-2">
                  {policy.rules.map((rule, idx) => <RuleCard key={rule.name} rule={rule} index={idx + 1} />)}
                  <li className="rounded-md border border-dashed border-border bg-secondary/40 px-3 py-2 text-xs text-muted-foreground">
                    Default — no rule matched: <span className="font-mono">{policy.default_verdict}</span>
                  </li>
                </ol>
              )}
            </div>
          </CardContent>
        </Card>

        {/* Recent decisions. */}
        <Card>
          <CardContent className="p-0">
            <div className="px-4 py-3 border-b border-border/60 flex flex-wrap items-center gap-2">
              <div className="flex items-center gap-1">
                {(["all", "allow", "escalate", "deny"] as const).map((v) => (
                  <button
                    key={v}
                    onClick={() => setVerdictFilter(v)}
                    className={`px-2.5 py-1 rounded-md text-xs transition-colors ${
                      verdictFilter === v ? "bg-secondary text-foreground font-medium" : "text-muted-foreground hover:text-foreground hover:bg-accent"
                    }`}
                  >
                    {v === "all" ? "All" : VERDICT_TONE[v].label}
                  </button>
                ))}
              </div>
              <div className="relative flex-1 min-w-[160px] ml-auto">
                <Search className="absolute left-2.5 top-1/2 -translate-y-1/2 h-3.5 w-3.5 text-muted-foreground pointer-events-none" />
                <input
                  value={search}
                  onChange={(e) => setSearch(e.target.value)}
                  placeholder="Search agent / action / target / rule"
                  className="w-full h-8 pl-8 pr-3 text-xs bg-background border border-border rounded-md focus:outline-none focus:ring-2 focus:ring-status-purple/40"
                />
              </div>
            </div>
            <div className="max-h-[520px] overflow-y-auto">
              {loading && decisions.length === 0 ? (
                <div className="p-4 text-sm text-muted-foreground inline-flex items-center gap-2">
                  <Loader2 className="h-4 w-4 animate-spin" /> Loading decisions…
                </div>
              ) : filtered.length === 0 ? (
                <div className="p-6">
                  <EmptyState icon={Shield} title="No decisions match" description="Try clearing the search or verdict filter." />
                </div>
              ) : (
                <ul className="divide-y divide-border">
                  {filtered.map((d) => <DecisionRow key={d.id} d={d} />)}
                </ul>
              )}
            </div>
          </CardContent>
        </Card>
      </div>
    </div>
  );
}

function RuleCard({ rule, index }: { rule: PolicyRule; index: number }) {
  const meta = VERDICT_TONE[rule.verdict];
  const Icon = meta.icon;
  const chips: { label: string; value: string }[] = [];
  if (rule.agent) chips.push({ label: "agent", value: rule.agent });
  if (rule.action_contains) chips.push({ label: "action ~", value: rule.action_contains });
  if (rule.target_contains) chips.push({ label: "target ~", value: rule.target_contains });
  if (rule.severity_at_least) chips.push({ label: "sev ≥", value: rule.severity_at_least });
  if (rule.env) chips.push({ label: "env", value: rule.env });
  return (
    <li className="rounded-md border border-border bg-card p-3">
      <div className="flex items-center gap-2 mb-1.5">
        <span className="text-[10px] tabular-nums text-muted-foreground">#{index}</span>
        <span className="text-sm font-medium flex-1 truncate">{rule.name}</span>
        <span className={`inline-flex items-center gap-1 text-[10px] uppercase tracking-wider px-1.5 py-0.5 rounded border ${meta.tone}`}>
          <Icon className="h-3 w-3" /> {meta.label}
        </span>
      </div>
      <p className="text-xs text-muted-foreground leading-relaxed">{rule.rationale}</p>
      {chips.length > 0 ? (
        <div className="mt-1.5 flex flex-wrap gap-1">
          {chips.map((c) => (
            <span key={c.label} className="text-[10px] font-mono px-1.5 py-0.5 rounded bg-secondary text-muted-foreground">
              {c.label}: <span className="text-foreground">{c.value}</span>
            </span>
          ))}
        </div>
      ) : (
        <div className="mt-1.5 text-[10px] uppercase tracking-wider text-muted-foreground/70">matches any action</div>
      )}
    </li>
  );
}

function DecisionRow({ d }: { d: ClassificationResult }) {
  const meta = VERDICT_TONE[d.verdict];
  const Icon = meta.icon;
  return (
    <li className="px-4 py-2.5 hover:bg-accent transition-colors">
      <div className="flex items-start gap-2.5">
        <span className={`mt-0.5 inline-flex items-center gap-1 text-[10px] uppercase tracking-wider px-1.5 py-0.5 rounded border shrink-0 ${meta.tone}`}>
          <Icon className="h-3 w-3" /> {meta.label}
        </span>
        <div className="flex-1 min-w-0">
          <div className="flex items-center gap-2 flex-wrap">
            <span className="text-sm font-medium truncate">{d.action_type}</span>
            <Badge variant="outline" className="text-[10px] uppercase tracking-wider">{d.agent}</Badge>
            <span className="text-[10px] uppercase tracking-wider text-muted-foreground">{d.severity}</span>
            {d.env && <span className="text-[10px] uppercase tracking-wider px-1.5 py-0.5 rounded bg-secondary text-muted-foreground">{d.env}</span>}
            <span className="text-[10px] tabular-nums text-muted-foreground ml-auto">{relative(d.ts)}</span>
          </div>
          <p className="mt-0.5 text-xs font-mono text-muted-foreground truncate">{d.target}</p>
          <p className="mt-1 text-xs text-foreground/85 leading-relaxed">
            <span className="text-muted-foreground">{d.matched_rule ?? "(default verdict)"}</span>
            {" — "}{d.rationale}
          </p>
        </div>
      </div>
    </li>
  );
}

function relative(iso: string): string {
  const diff = Date.now() - new Date(iso).getTime();
  const min = Math.round(diff / 60_000);
  if (min < 1) return "just now";
  if (min < 60) return `${min}m ago`;
  const hr = Math.round(min / 60);
  if (hr < 24) return `${hr}h ago`;
  const day = Math.round(hr / 24);
  return `${day}d ago`;
}
