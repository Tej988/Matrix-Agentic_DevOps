// Intelligence tab — now absorbs three former-tabs:
//   • Detected patterns (Pattern Engine output)
//   • AI suggestions (the deterministic copilot, until AS C2 replaces
//     it with the real LLM ArchitectAdvisor)
//   • AI reasoning (citations / framework / evidence that the copilot
//     attaches to suggestions — surfaced inline on each suggestion card)
//
// Studio trim — see BottomPanel.tsx's tab list. Reasoning + AI Suggestions
// no longer have their own tabs; everything "the agent has thoughts"
// lives here under three labelled sections.
import { Brain, CheckCircle2, Lightbulb, Sparkles, Telescope, Wand2 } from "lucide-react";
import { Button } from "../../../components/ui/button";
import type { PatternResult } from "../patterns";
import type { Suggestion } from "../copilot";


interface Props {
  patterns: PatternResult[];
  suggestions: Suggestion[];
  onApplyFix: (fix: NonNullable<Suggestion["fix"]>) => void;
}


export function IntelligenceTab({ patterns, suggestions, onApplyFix }: Props) {
  const empty = patterns.length === 0 && suggestions.length === 0;
  if (empty) {
    return (
      <div className="h-full overflow-y-auto p-6">
        <div className="max-w-md mx-auto text-center text-sm text-muted-foreground">
          <Telescope className="h-8 w-8 mx-auto mb-3 text-status-purple/70" />
          <p className="font-medium text-foreground">Nothing to surface yet</p>
          <p className="mt-1 text-xs">
            Add VNets, subnets, and services — the Pattern Engine recognises
            hub-spoke / zero-trust / multi-region HA / medallion / landing-zone
            shapes as they form, and the AI copilot proposes hardening fixes
            with one-click apply.
          </p>
        </div>
      </div>
    );
  }
  return (
    <div className="h-full overflow-y-auto p-3 flex flex-col gap-3">
      {patterns.length > 0 && (
        <section>
          <SectionHeader
            icon={<Brain className="h-3 w-3" />}
            label="Detected patterns"
            count={patterns.length}
          />
          <div className="flex flex-col gap-1.5">
            {patterns.map((p) => <PatternCard key={p.id} pattern={p} />)}
          </div>
        </section>
      )}
      {suggestions.length > 0 && (
        <section>
          <SectionHeader
            icon={<Sparkles className="h-3 w-3" />}
            label="AI suggestions"
            count={suggestions.length}
          />
          <div className="flex flex-col gap-1.5">
            {suggestions.map((s) => (
              <SuggestionCard key={s.id} suggestion={s} onApplyFix={onApplyFix} />
            ))}
          </div>
        </section>
      )}
    </div>
  );
}


function SectionHeader({
  icon, label, count,
}: { icon: React.ReactNode; label: string; count: number }) {
  return (
    <div className="flex items-center gap-1.5 mb-2 text-[10px] uppercase tracking-wider text-muted-foreground font-medium">
      {icon}
      {label}
      <span className="px-1 rounded bg-secondary tabular-nums">{count}</span>
    </div>
  );
}


function SuggestionCard({
  suggestion, onApplyFix,
}: { suggestion: Suggestion; onApplyFix: (fix: NonNullable<Suggestion["fix"]>) => void }) {
  return (
    <div className="rounded-md border border-border bg-background p-3">
      <div className="flex items-start justify-between gap-3">
        <div className="min-w-0">
          <div className="text-xs font-semibold">{suggestion.title}</div>
          <p className="text-[11px] text-muted-foreground mt-0.5 leading-relaxed">
            {suggestion.detail}
          </p>
        </div>
        {suggestion.fix && (
          <Button size="sm" variant="outline" onClick={() => onApplyFix(suggestion.fix!)}>
            <Wand2 className="h-3.5 w-3.5" /> Apply
          </Button>
        )}
      </div>
      {/* Inline reasoning (formerly the "AI Reasoning" tab). When the
          suggestion carries why/evidence/framework metadata, render
          a thin secondary section below — the card stays scannable. */}
      {(suggestion.why || suggestion.evidence?.length || suggestion.framework) && (
        <div className="mt-2 pt-2 border-t border-border/60 space-y-1">
          {suggestion.framework && (
            <div className="text-[10px] uppercase tracking-wider text-muted-foreground inline-flex items-center gap-1">
              <Lightbulb className="h-2.5 w-2.5" />
              {suggestion.framework}
            </div>
          )}
          {suggestion.why && (
            <p className="text-[11px] text-muted-foreground leading-relaxed">{suggestion.why}</p>
          )}
          {suggestion.evidence && suggestion.evidence.length > 0 && (
            <ul className="space-y-0.5">
              {suggestion.evidence.map((e, i) => (
                <li key={i} className="flex items-start gap-1.5 text-[11px] text-muted-foreground">
                  <CheckCircle2 className="h-2.5 w-2.5 mt-0.5 shrink-0 text-status-pass" /> {e}
                </li>
              ))}
            </ul>
          )}
        </div>
      )}
    </div>
  );
}

function PatternCard({ pattern }: { pattern: PatternResult }) {
  const pct = Math.round(pattern.confidence * 100);
  const tone = pattern.confidence >= 0.8 ? "pass" : pattern.confidence >= 0.5 ? "info" : "warning";
  const toneClass = tone === "pass" ? "text-status-pass border-status-pass/40 bg-status-pass/5"
    : tone === "info" ? "text-status-info border-status-info/40 bg-status-info/5"
    : "text-status-warning border-status-warning/40 bg-status-warning/5";
  return (
    <div className="rounded-md border border-border bg-background p-3">
      <div className="flex items-start gap-3">
        <span className="h-7 w-7 rounded-md bg-status-purple/15 text-status-purple flex items-center justify-center shrink-0">
          <Brain className="h-3.5 w-3.5" />
        </span>
        <div className="flex-1 min-w-0">
          <div className="flex items-center gap-2 flex-wrap">
            <span className="text-sm font-semibold">{pattern.name}</span>
            <span className={`text-[10px] font-semibold uppercase tracking-wider px-1.5 py-0.5 rounded border ${toneClass}`}>
              {pct}% confidence
            </span>
          </div>
          {pattern.evidence.length > 0 && (
            <ul className="mt-2 space-y-1">
              {pattern.evidence.map((e, i) => (
                <li key={i} className="flex items-start gap-1.5 text-xs text-muted-foreground">
                  <CheckCircle2 className="h-3 w-3 mt-0.5 shrink-0 text-status-pass" /> {e}
                </li>
              ))}
            </ul>
          )}
          {pattern.recommendations && pattern.recommendations.length > 0 && (
            <div className="mt-2.5 pt-2 border-t border-border/60">
              <div className="flex items-center gap-1.5 text-[10px] uppercase tracking-wider text-muted-foreground mb-1">
                <Lightbulb className="h-3 w-3" /> Strengthen this pattern
              </div>
              <ul className="space-y-1">
                {pattern.recommendations.map((r, i) => (
                  <li key={i} className="flex items-start gap-1.5 text-xs">
                    <Sparkles className="h-3 w-3 mt-0.5 shrink-0 text-status-purple" /> {r}
                  </li>
                ))}
              </ul>
            </div>
          )}
        </div>
      </div>
    </div>
  );
}
