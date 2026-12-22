// Renders the 7-section Matrix AI Platform Engineer response as a
// stack of distinct cards: Summary → Analysis → Risks → Recommended
// → Implementation Plan → Validation → Rollback.
//
// Each card is visually distinct (icon, accent colour, density) so an
// engineer can skim the structure in a glance and focus on the section
// that matters for their decision. Implementation-plan steps render
// as executable cards with a risk-tier badge that matches the
// tool registry — preparation for the C4 approval-gated execute path.
import { useState } from "react";
import {
 AlertTriangle,
 Boxes,
 ChevronDown,
 CircleDot,
 CornerDownRight,
 Hammer,
 HelpCircle,
 Info,
 ListChecks,
 RotateCcw,
 Shield,
 Sparkles,
 Undo2,
 Wrench,
} from "lucide-react";

import type {
 ApprovalRow,
 MatrixAiResponse,
 MatrixAiRisk,
 MatrixAiStep,
 RiskImpact,
 RiskLikelihood,
 StepSideEffect,
 ToolRiskTier,
} from "../../lib/api/matrix-ai";
import { ApprovalBanner } from "./ApprovalBanner";

interface Props {
 response: MatrixAiResponse;
 /** Approval rows for this assistant message (one per write step).
 * Indexed by ``step_index`` to attach to the matching plan card. */
 approvals?: ApprovalRow[];
 onApprovalChange?: (next: ApprovalRow) => void;
}

export function ResponseCards({ response, approvals = [], onApprovalChange }: Props) {
 const r = response;
 return (
 <div className="flex flex-col gap-3">
 <SummaryCard text={r.summary} model={r.model} costUsd={r.cost_usd} offline={r.source === "offline"} />
 <AnalysisCard text={r.analysis} />
 {r.risks.length > 0 && <RisksCard risks={r.risks} />}
 <RecommendedCard text={r.recommended_action} />
 {r.implementation_plan.length > 0 && (
 <PlanCard steps={r.implementation_plan} approvals={approvals} onApprovalChange={onApprovalChange} />
 )}
 {r.validation_steps.length > 0 && <ValidationCard items={r.validation_steps} />}
 {r.rollback_plan && <RollbackCard text={r.rollback_plan} />}
 </div>
 );
}

// ── Section cards ───────────────────────────────────────────────────

function SummaryCard({
 text, model, costUsd, offline,
}: { text: string; model: string; costUsd: number; offline: boolean }) {
 return (
 <section className="rounded-lg border border-border bg-card p-4 shadow-sm ">
 <header className="mb-2 flex items-center justify-between">
 <div className="flex items-center gap-2 text-[11px] font-semibold uppercase tracking-wider text-status-purple ">
 <Sparkles className="h-3.5 w-3.5" />
 Summary
 </div>
 <div className="flex items-center gap-2 text-[10px] text-muted-foreground">
 {offline && (
 <span className="rounded bg-status-warning px-1.5 py-0.5 font-mono font-semibold text-status-warning">
 OFFLINE
 </span>
 )}
 <span className="rounded bg-secondary/50 px-1.5 py-0.5 font-mono ">
 {model}
 </span>
 <span className="font-mono">${costUsd.toFixed(4)}</span>
 </div>
 </header>
 <p className="text-sm leading-relaxed text-foreground ">{text}</p>
 </section>
 );
}

function AnalysisCard({ text }: { text: string }) {
 return (
 <section className="rounded-lg border border-border bg-secondary/30 p-4 shadow-sm ">
 <header className="mb-2 flex items-center gap-2 text-[11px] font-semibold uppercase tracking-wider text-foreground/85 ">
 <Info className="h-3.5 w-3.5" />
 Analysis
 </header>
 <div className="whitespace-pre-wrap text-sm leading-relaxed text-foreground ">
 {text}
 </div>
 </section>
 );
}

function RisksCard({ risks }: { risks: MatrixAiRisk[] }) {
 const verifierCount = risks.filter((r) => r.flagged_by).length;
 return (
 <section className="rounded-lg border border-status-warning/40 bg-status-warning p-4 shadow-sm ">
 <header className="mb-2 flex items-center justify-between gap-2 text-[11px] font-semibold uppercase tracking-wider text-status-warning ">
 <span className="inline-flex items-center gap-2">
 <AlertTriangle className="h-3.5 w-3.5" />
 Risks ({risks.length})
 </span>
 {verifierCount > 0 && (
 <span
 className="rounded-full bg-status-warning/10 px-2 py-0.5 text-[9px] font-bold uppercase tracking-wider text-status-warning "
 title={`${verifierCount} risk(s) flagged by the adversarial verifier panel`}
 >
 ★ {verifierCount} verifier-flagged
 </span>
 )}
 </header>
 <div className="overflow-hidden rounded border border-status-warning/40 ">
 <table className="w-full text-[12px]">
 <thead className="bg-status-warning/10 text-[10px] uppercase tracking-wider text-status-warning ">
 <tr>
 <th className="px-3 py-1.5 text-left font-semibold">Risk</th>
 <th className="px-3 py-1.5 text-left font-semibold">Likelihood</th>
 <th className="px-3 py-1.5 text-left font-semibold">Impact</th>
 <th className="px-3 py-1.5 text-left font-semibold">Mitigation</th>
 </tr>
 </thead>
 <tbody>
 {risks.map((risk, i) => (
 <tr key={i} className="border-t border-status-warning/40 align-top ">
 <td className="px-3 py-2 font-medium text-foreground ">
 <div className="flex items-start gap-2">
 <span>{risk.title}</span>
 {risk.flagged_by && <VerifierBadge lens={risk.flagged_by} />}
 </div>
 </td>
 <td className="px-3 py-2"><LikelihoodPill v={risk.likelihood} /></td>
 <td className="px-3 py-2"><ImpactPill v={risk.impact} /></td>
 <td className="px-3 py-2 text-foreground/85 ">{risk.mitigation}</td>
 </tr>
 ))}
 </tbody>
 </table>
 </div>
 </section>
 );
}

function VerifierBadge({ lens }: { lens: "security" | "cost" | "reliability" | "" }) {
 if (!lens) return null;
 const tone =
 lens === "security" ? { bg: "#fee2e2", fg: "#b91c1c" } :
 lens === "cost" ? { bg: "#fef3c7", fg: "#b45309" } :
 { bg: "#dbeafe", fg: "#1d4ed8" };
 return (
 <span
 className="inline-flex shrink-0 items-center rounded px-1.5 py-0.5 text-[9px] font-bold uppercase tracking-wider"
 style={{ background: tone.bg, color: tone.fg }}
 title={`Flagged by the adversarial ${lens} verifier`}
 >
 ★ {lens}
 </span>
 );
}

function RecommendedCard({ text }: { text: string }) {
 return (
 <section className="rounded-lg border-2 border-status-purple/40 bg-status-purple p-4 shadow-sm ">
 <header className="mb-2 flex items-center gap-2 text-[11px] font-semibold uppercase tracking-wider text-status-purple ">
 <CircleDot className="h-3.5 w-3.5" />
 Recommended Action
 </header>
 <p className="text-sm font-medium leading-relaxed text-foreground ">{text}</p>
 </section>
 );
}

function PlanCard({
 steps, approvals, onApprovalChange,
}: { steps: MatrixAiStep[]; approvals: ApprovalRow[]; onApprovalChange?: (next: ApprovalRow) => void }) {
 return (
 <section className="rounded-lg border border-border bg-card p-4 shadow-sm ">
 <header className="mb-2 flex items-center gap-2 text-[11px] font-semibold uppercase tracking-wider text-foreground/85 ">
 <Hammer className="h-3.5 w-3.5" />
 Implementation Plan ({steps.length})
 </header>
 <ol className="flex flex-col gap-2">
 {steps.map((step, i) => (
 <StepCard
 key={i}
 index={i + 1}
 step={step}
 approval={approvals.find((a) => a.step_index === i)}
 onApprovalChange={onApprovalChange}
 />
 ))}
 </ol>
 </section>
 );
}

function StepCard({
 index, step, approval, onApprovalChange,
}: { index: number; step: MatrixAiStep; approval?: ApprovalRow; onApprovalChange?: (next: ApprovalRow) => void }) {
 const tier = step.tool_risk_tier ?? step.side_effect;
 const tierStyle = tierStyleFor(tier);
 return (
 <li className="rounded border border-border bg-secondary/30/60 p-3 ">
 <div className="flex items-start gap-3">
 <span className="mt-0.5 inline-flex h-5 w-5 shrink-0 items-center justify-center rounded-full bg-secondary text-[10px] font-bold text-foreground/85 ">
 {index}
 </span>
 <div className="min-w-0 flex-1">
 <div className="flex flex-wrap items-center gap-2">
 <h4 className="text-[13px] font-semibold text-foreground ">{step.title}</h4>
 <span
 className="inline-flex items-center gap-1 rounded px-1.5 py-0.5 text-[10px] font-bold uppercase tracking-wider"
 style={{ background: tierStyle.bg, color: tierStyle.fg }}
 title={`Side-effect class: ${tier}`}
 >
 {tier}
 </span>
 <ToolBadge tool={step.tool} label={step.tool_label} />
 </div>
 <div className="mt-1 flex items-start gap-1.5 text-[12px] text-foreground/85 ">
 <CornerDownRight className="mt-0.5 h-3 w-3 shrink-0 text-muted-foreground" />
 <span>{step.rationale}</span>
 </div>
 {approval && <ApprovalBanner approval={approval} onDecision={onApprovalChange} />}
 </div>
 </div>
 </li>
 );
}

function ToolBadge({ tool, label }: { tool: string; label: string | null }) {
 if (tool === "advisory") {
 return (
 <span className="inline-flex items-center gap-1 rounded bg-secondary/50 px-1.5 py-0.5 font-mono text-[10px] text-foreground/85 ">
 <HelpCircle className="h-3 w-3" />
 advisory
 </span>
 );
 }
 return (
 <span
 className="inline-flex items-center gap-1 rounded bg-status-purple px-1.5 py-0.5 font-mono text-[10px] text-status-purple "
 title={label ?? tool}
 >
 <Wrench className="h-3 w-3" />
 {tool}
 </span>
 );
}

function ValidationCard({ items }: { items: { description: string; method: string }[] }) {
 return (
 <section className="rounded-lg border border-status-pass/40 bg-status-pass/10 p-4 shadow-sm ">
 <header className="mb-2 flex items-center gap-2 text-[11px] font-semibold uppercase tracking-wider text-status-pass ">
 <ListChecks className="h-3.5 w-3.5" />
 Validation Steps ({items.length})
 </header>
 <ul className="flex flex-col gap-1.5">
 {items.map((item, i) => (
 <li key={i} className="text-[12px]">
 <div className="font-medium text-foreground ">{item.description}</div>
 <code className="mt-0.5 block whitespace-pre-wrap rounded bg-card px-2 py-1 font-mono text-[11px] text-foreground/85 ">
 {item.method}
 </code>
 </li>
 ))}
 </ul>
 </section>
 );
}

function RollbackCard({ text }: { text: string }) {
 const [open, setOpen] = useState(false);
 return (
 <section className="rounded-lg border border-border bg-card shadow-sm ">
 <button
 onClick={() => setOpen((v) => !v)}
 className="flex w-full items-center justify-between p-4 text-left"
 >
 <div className="flex items-center gap-2 text-[11px] font-semibold uppercase tracking-wider text-status-fail ">
 <Undo2 className="h-3.5 w-3.5" />
 Rollback Plan
 </div>
 <ChevronDown
 className={`h-4 w-4 text-muted-foreground transition-transform ${open ? "rotate-180" : ""}`}
 />
 </button>
 {open && (
 <div className="border-t border-border px-4 pb-4 pt-3 ">
 <p className="whitespace-pre-wrap text-sm leading-relaxed text-foreground ">
 {text}
 </p>
 </div>
 )}
 </section>
 );
}

// ── Helpers ─────────────────────────────────────────────────────────

const LIKELIHOOD_TINT: Record<RiskLikelihood, { bg: string; fg: string }> = {
 low: { bg: "#dcfce7", fg: "#15803d" },
 medium: { bg: "#fef3c7", fg: "#b45309" },
 high: { bg: "#fee2e2", fg: "#b91c1c" },
};

const IMPACT_TINT: Record<RiskImpact, { bg: string; fg: string }> = {
 low: { bg: "#dcfce7", fg: "#15803d" },
 medium: { bg: "#fef3c7", fg: "#b45309" },
 high: { bg: "#fee2e2", fg: "#b91c1c" },
 critical: { bg: "#7f1d1d", fg: "#fef2f2" },
};

function LikelihoodPill({ v }: { v: RiskLikelihood }) {
 const t = LIKELIHOOD_TINT[v];
 return (
 <span
 className="inline-flex items-center rounded px-1.5 py-0.5 text-[10px] font-bold uppercase"
 style={{ background: t.bg, color: t.fg }}
 >
 {v}
 </span>
 );
}

function ImpactPill({ v }: { v: RiskImpact }) {
 const t = IMPACT_TINT[v];
 return (
 <span
 className="inline-flex items-center rounded px-1.5 py-0.5 text-[10px] font-bold uppercase"
 style={{ background: t.bg, color: t.fg }}
 >
 {v}
 </span>
 );
}

function tierStyleFor(t: ToolRiskTier | StepSideEffect): { bg: string; fg: string } {
 switch (t) {
 case "read": return { bg: "#dcfce7", fg: "#15803d" };
 case "write": return { bg: "#fee2e2", fg: "#b91c1c" };
 case "approval": return { bg: "#fef3c7", fg: "#b45309" };
 }
}

// Silence unused-import lint for icons used conditionally elsewhere.
void Shield; void Boxes;
