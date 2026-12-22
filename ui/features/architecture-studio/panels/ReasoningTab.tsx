// AI Reasoning tab (A4) — the trust layer. Surfaces the full reasoning behind
// every active Copilot suggestion (the floating panel is compact; this tab is
// deep) plus the Pattern Engine evidence. Lets a reviewer answer "why did the
// AI say this?" without leaving the Studio.
import { Brain, Lightbulb, CheckCircle2, ShieldCheck, AlertTriangle, Sparkles } from "lucide-react";
import type { Suggestion } from "../copilot";
import type { PatternResult } from "../patterns";

const SEV_TONE: Record<string, string> = {
  high: "text-status-fail border-status-fail/40 bg-status-fail/5",
  medium: "text-status-warning border-status-warning/40 bg-status-warning/5",
  low: "text-status-info border-status-info/40 bg-status-info/5",
};

export function ReasoningTab({ suggestions, patterns }: {
  suggestions: Suggestion[];
  patterns: PatternResult[];
}) {
  if (suggestions.length === 0 && patterns.length === 0) {
    return (
      <div className="h-full overflow-y-auto p-6">
        <div className="max-w-md mx-auto text-center text-sm text-muted-foreground">
          <Brain className="h-8 w-8 mx-auto mb-3 text-status-purple/70" />
          <p className="font-medium text-foreground">No AI reasoning yet</p>
          <p className="mt-1 text-xs">Once the Copilot has suggestions or the Pattern Engine detects something, the full why + evidence + framework lives here.</p>
        </div>
      </div>
    );
  }
  return (
    <div className="h-full overflow-y-auto p-3 flex flex-col gap-3">
      {suggestions.length > 0 && (
        <Section icon={Sparkles} title="Copilot suggestions" subtitle={`${suggestions.length} active`}>
          <div className="flex flex-col gap-2">
            {suggestions.map((s) => <SuggestionCard key={s.id} s={s} />)}
          </div>
        </Section>
      )}
      {patterns.length > 0 && (
        <Section icon={Brain} title="Pattern engine" subtitle={`${patterns.length} detected`}>
          <div className="flex flex-col gap-2">
            {patterns.map((p) => <PatternCard key={p.id} p={p} />)}
          </div>
        </Section>
      )}
    </div>
  );
}

function Section({ icon: Icon, title, subtitle, children }: {
  icon: React.ComponentType<{ className?: string }>; title: string; subtitle?: string; children: React.ReactNode;
}) {
  return (
    <div>
      <div className="flex items-center gap-2 mb-2 px-1">
        <Icon className="h-3.5 w-3.5 text-status-purple" />
        <span className="text-xs font-semibold uppercase tracking-wider">{title}</span>
        {subtitle && <span className="text-[10px] text-muted-foreground">· {subtitle}</span>}
      </div>
      {children}
    </div>
  );
}

function SuggestionCard({ s }: { s: Suggestion }) {
  const tone = SEV_TONE[s.severity] ?? SEV_TONE.low;
  return (
    <div className="rounded-md border border-border bg-background p-3">
      <div className="flex items-start gap-2 mb-1.5">
        <span className={`text-[10px] font-semibold uppercase tracking-wider px-1.5 py-0.5 rounded border shrink-0 ${tone}`}>
          {s.severity}
        </span>
        <span className="text-sm font-semibold flex-1">{s.title}</span>
        {s.framework && (
          <span className="text-[10px] uppercase tracking-wider text-muted-foreground shrink-0">{s.framework}</span>
        )}
      </div>
      <p className="text-xs text-muted-foreground leading-relaxed mb-2">{s.detail}</p>

      {s.why && (
        <div className="rounded-md border border-status-purple/30 bg-status-purple/5 p-2.5 mb-2">
          <div className="text-[10px] uppercase tracking-wider text-status-purple mb-1 flex items-center gap-1">
            <Lightbulb className="h-3 w-3" /> Why this matters
          </div>
          <div className="text-xs leading-relaxed">{s.why}</div>
        </div>
      )}

      {s.evidence && s.evidence.length > 0 && (
        <div className="mb-2">
          <div className="text-[10px] uppercase tracking-wider text-muted-foreground mb-1">Evidence</div>
          <ul className="space-y-0.5">
            {s.evidence.map((e, i) => (
              <li key={i} className="flex items-start gap-1.5 text-xs text-muted-foreground">
                <CheckCircle2 className="h-3 w-3 mt-0.5 shrink-0 text-status-purple" /> {e}
              </li>
            ))}
          </ul>
        </div>
      )}

      <div className="flex items-center gap-2 text-[10px] text-muted-foreground mt-1">
        {s.fix ? (
          s.autoFixSafe ? (
            <span className="inline-flex items-center gap-1 text-status-pass"><ShieldCheck className="h-3 w-3" /> Apply-Fix is non-destructive</span>
          ) : (
            <span className="inline-flex items-center gap-1 text-status-warning"><AlertTriangle className="h-3 w-3" /> Apply-Fix materially changes the topology</span>
          )
        ) : (
          <span>No automatic fix — manual change required.</span>
        )}
      </div>
    </div>
  );
}

function PatternCard({ p }: { p: PatternResult }) {
  const pct = Math.round(p.confidence * 100);
  return (
    <div className="rounded-md border border-border bg-background p-3">
      <div className="flex items-center gap-2 mb-1">
        <span className="text-sm font-semibold flex-1">{p.name}</span>
        <span className="text-[10px] font-semibold uppercase tracking-wider px-1.5 py-0.5 rounded bg-status-purple/15 text-status-purple">
          {pct}% confidence
        </span>
      </div>
      {p.evidence.length > 0 && (
        <ul className="space-y-0.5 mt-2">
          {p.evidence.map((e, i) => (
            <li key={i} className="flex items-start gap-1.5 text-xs text-muted-foreground">
              <CheckCircle2 className="h-3 w-3 mt-0.5 shrink-0 text-status-pass" /> {e}
            </li>
          ))}
        </ul>
      )}
      {p.recommendations && p.recommendations.length > 0 && (
        <div className="mt-2 pt-2 border-t border-border/60">
          <div className="text-[10px] uppercase tracking-wider text-muted-foreground mb-1">Strengthen this pattern</div>
          <ul className="space-y-0.5">
            {p.recommendations.map((r, i) => (
              <li key={i} className="flex items-start gap-1.5 text-xs">
                <Sparkles className="h-3 w-3 mt-0.5 shrink-0 text-status-purple" /> {r}
              </li>
            ))}
          </ul>
        </div>
      )}
    </div>
  );
}
