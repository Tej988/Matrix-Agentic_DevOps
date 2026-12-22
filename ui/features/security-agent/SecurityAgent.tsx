// AI Security Agent surface — policy viewer + recent decisions.
// Per ADR-002 this is the read-only governance surface for slice 1.
// Slice 2 adds policy upload + per-tenant overrides.
import { useEffect, useMemo, useState } from "react";
import {
  Shield, CheckCircle2, XCircle, AlertTriangle, Loader2,
  Search, Filter, RefreshCw,
} from "lucide-react";
import { Button } from "../../components/ui/button";
import { Badge } from "../../components/ui/badge";
import { useToast } from "../../components/ui/toast";
import { EmptyState } from "../../components/ui/empty-state";
import { SurfaceHero } from "../../components/layout/SurfaceHero";
import {
  getPolicy, getDecisions,
  type Policy, type PolicyRule, type ClassificationResult, type Verdict,
} from "../../lib/api/security-agent";

const VERDICT_TONE: Record<Verdict, { tone: string; icon: typeof Shield; label: string }> = {
  allow:    { tone: "text-status-pass border-status-pass/30 bg-status-pass/10", icon: CheckCircle2, label: "Allow" },
  escalate: { tone: "text-status-warning border-status-warning/30 bg-status-warning/10", icon: AlertTriangle, label: "Escalate" },
  deny:     { tone: "text-status-fail border-status-fail/30 bg-status-fail/10", icon: XCircle, label: "Deny" },
};

export default function SecurityAgent() {
  const toast = useToast();
  const [policy, setPolicy] = useState<Policy | null>(null);
  const [decisions, setDecisions] = useState<ClassificationResult[]>([]);
  const [loading, setLoading] = useState(true);
  const [refreshTick, setRefreshTick] = useState(0);
  const [search, setSearch] = useState("");
  const [verdictFilter, setVerdictFilter] = useState<Verdict | "all">("all");

  useEffect(() => {
    let alive = true;
    setLoading(true);
    Promise.all([getPolicy(), getDecisions(200)])
      .then(([p, d]) => { if (alive) { setPolicy(p); setDecisions(d); setLoading(false); } })
      .catch((err) => {
        if (!alive) return;
        toast.push({ kind: "error", title: "Couldn't load security data", body: String(err) });
        setLoading(false);
      });
    return () => { alive = false; };
  }, [refreshTick, toast]);

  const filteredDecisions = useMemo(() => {
    const q = search.trim().toLowerCase();
    return decisions.filter((d) => {
      if (verdictFilter !== "all" && d.verdict !== verdictFilter) return false;
      if (!q) return true;
      return (
        d.action_type.toLowerCase().includes(q) ||
        d.target.toLowerCase().includes(q) ||
        d.agent.toLowerCase().includes(q) ||
        (d.matched_rule?.toLowerCase().includes(q) ?? false)
      );
    });
  }, [decisions, verdictFilter, search]);

  const verdictCounts = useMemo(() => {
    const counts: Record<Verdict, number> = { allow: 0, escalate: 0, deny: 0 };
    for (const d of decisions) counts[d.verdict]++;
    return counts;
  }, [decisions]);

  return (
    <div className="h-[calc(100vh-3.5rem)] flex flex-col surface-premium">
      <SurfaceHero
        eyebrow="GOVERN · AI SECURITY"
        title="Policy + recent classifications"
        description={
          `Active policy: ${policy?.name ?? "—"} · default verdict ${policy?.default_verdict ?? "—"} · ` +
          `${decisions.length} decisions in buffer · ` +
          `${verdictCounts.allow} allow · ${verdictCounts.escalate} escalate · ${verdictCounts.deny} deny.`
        }
        icon={Shield}
        accent="var(--color-agent-security)"
        actions={
          <Button
            variant="ghost" size="sm" className="gap-1.5"
            onClick={() => setRefreshTick((t) => t + 1)}
            title="Refresh policy + decisions"
          >
            <RefreshCw className={`h-3.5 w-3.5 ${loading ? "animate-spin" : ""}`} /> Refresh
          </Button>
        }
      />

      {/* Two-column body */}
      <div className="flex-1 flex overflow-hidden">
        {/* Left — policy rules */}
        <div className="w-2/5 min-w-[360px] border-r border-border overflow-y-auto">
          <div className="px-5 py-3 sticky top-0 bg-background/95 backdrop-blur border-b border-border z-10">
            <div className="text-[10px] uppercase tracking-wider text-muted-foreground">Active Policy</div>
            <div className="text-sm font-medium">{policy?.rules.length ?? 0} rules · first match wins</div>
          </div>
          {loading && !policy ? (
            <div className="p-6 text-sm text-muted-foreground inline-flex items-center gap-2">
              <Loader2 className="h-4 w-4 animate-spin" /> Loading policy…
            </div>
          ) : !policy?.rules.length ? (
            <div className="p-6">
              <EmptyState icon={Shield} title="No rules" description="The default verdict applies to every action." />
            </div>
          ) : (
            <ol className="p-3 space-y-2">
              {policy.rules.map((rule, idx) => (
                <RuleCard key={rule.name} rule={rule} index={idx + 1} />
              ))}
              <li className="rounded-md border border-dashed border-border bg-secondary/40 px-3 py-2.5 text-xs text-muted-foreground">
                Default verdict — no rule matched: <span className="font-mono">{policy.default_verdict}</span>
              </li>
            </ol>
          )}
        </div>

        {/* Right — recent decisions */}
        <div className="flex-1 min-w-0 flex flex-col overflow-hidden">
          <div className="px-5 py-3 border-b border-border flex flex-wrap items-center gap-2 shrink-0">
            <div className="flex items-center gap-1.5">
              {(["all", "allow", "escalate", "deny"] as const).map((v) => (
                <button
                  key={v}
                  onClick={() => setVerdictFilter(v)}
                  className={`px-2.5 py-1 rounded-md text-xs transition-colors ${
                    verdictFilter === v
                      ? "bg-secondary text-foreground font-medium"
                      : "text-muted-foreground hover:text-foreground hover:bg-accent"
                  }`}
                >
                  {v === "all" ? "All" : VERDICT_TONE[v].label}
                </button>
              ))}
            </div>
            <div className="relative flex-1 min-w-[180px] max-w-md ml-auto">
              <Search className="absolute left-2.5 top-1/2 -translate-y-1/2 h-3.5 w-3.5 text-muted-foreground pointer-events-none" />
              <input
                value={search}
                onChange={(e) => setSearch(e.target.value)}
                placeholder="Search agent, action, target, rule…"
                className="w-full h-8 pl-8 pr-3 text-xs bg-background border border-border rounded-md focus:outline-none focus:ring-2 focus:ring-status-purple/40"
              />
            </div>
          </div>
          <div className="flex-1 overflow-y-auto">
            {loading && decisions.length === 0 ? (
              <div className="p-6 text-sm text-muted-foreground inline-flex items-center gap-2">
                <Loader2 className="h-4 w-4 animate-spin" /> Loading decisions…
              </div>
            ) : filteredDecisions.length === 0 ? (
              <div className="p-10">
                <EmptyState
                  icon={Filter}
                  title="No matching decisions"
                  description="When agents classify actions through this gate they'll appear here. Try the inbox's Run Infra Agent / Run L1 Ops Agent buttons."
                />
              </div>
            ) : (
              <ul className="divide-y divide-border">
                {filteredDecisions.map((d) => <DecisionRow key={d.id} d={d} />)}
              </ul>
            )}
          </div>
        </div>
      </div>
    </div>
  );
}

// ─── components ──────────────────────────────────────────────────────

function RuleCard({ rule, index }: { rule: PolicyRule; index: number }) {
  const meta = VERDICT_TONE[rule.verdict];
  const Icon = meta.icon;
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
      <Matchers rule={rule} />
    </li>
  );
}

function Matchers({ rule }: { rule: PolicyRule }) {
  const chips: { label: string; value: string }[] = [];
  if (rule.agent) chips.push({ label: "agent", value: rule.agent });
  if (rule.action_contains) chips.push({ label: "action ~", value: rule.action_contains });
  if (rule.target_contains) chips.push({ label: "target ~", value: rule.target_contains });
  if (rule.severity_at_least) chips.push({ label: "sev ≥", value: rule.severity_at_least });
  if (rule.env) chips.push({ label: "env", value: rule.env });
  if (chips.length === 0) {
    return (
      <div className="mt-2 text-[10px] uppercase tracking-wider text-muted-foreground/70">
        matches any action
      </div>
    );
  }
  return (
    <div className="mt-2 flex flex-wrap gap-1">
      {chips.map((c) => (
        <span key={c.label} className="text-[10px] font-mono px-1.5 py-0.5 rounded bg-secondary text-muted-foreground">
          {c.label}: <span className="text-foreground">{c.value}</span>
        </span>
      ))}
    </div>
  );
}

function DecisionRow({ d }: { d: ClassificationResult }) {
  const meta = VERDICT_TONE[d.verdict];
  const Icon = meta.icon;
  return (
    <li className="px-5 py-3 hover:bg-accent transition-colors">
      <div className="flex items-start gap-3">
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
            {" — "}
            {d.rationale}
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
