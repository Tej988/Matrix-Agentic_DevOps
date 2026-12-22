// Inline Approve / Reject banner rendered on every write-tier
// implementation step in a Matrix AI response.
//
// Lifecycle:
// pending → "Approve" + "Reject" buttons + the tool's args table
// approved → spinner while the client-side executor runs
// executed → "Applied ✓" + the executor's summary
// failed → red banner with the failure reason
// rejected → muted "Rejected" badge
//
// The banner OWNS its own state machine — the parent passes the
// initial ``ApprovalRow`` + ``onDecision`` callback for when state
// changes (so the parent can re-render aggregate status, e.g. "2/3
// approved" in the response header).
import { useState } from "react";
import { AlertCircle, Check, Clock, Loader2, X } from "lucide-react";

import {
 decideApproval,
 recordApprovalExecution,
 type ApprovalRow,
 type ApprovalStatus,
 type ToolArg,
} from "../../lib/api/matrix-ai";
import { executeApprovedTool } from "./tool-executor";

interface Props {
 approval: ApprovalRow;
 /** Notified whenever the approval's status changes so the parent
 * can re-render any aggregate views. */
 onDecision?: (next: ApprovalRow) => void;
}

export function ApprovalBanner({ approval, onDecision }: Props) {
 const [row, setRow] = useState<ApprovalRow>(approval);
 const [working, setWorking] = useState(false);

 const tier = row.risk_tier;
 const tone = TIER_TONE[tier];

 function update(next: ApprovalRow) {
 setRow(next);
 onDecision?.(next);
 }

 async function onApprove() {
 if (working) return;
 setWorking(true);
 try {
 const decided = await decideApproval(row.id, "approved");
 update(decided);
 // Run the client-side tool, then record the outcome so the
 // audit closes.
 const result = await executeApprovedTool(row.tool_id, row.tool_args);
 const closed = await recordApprovalExecution(
 row.id,
 result.ok,
 { summary: result.summary, ...(result.details ?? {}) },
 );
 update(closed);
 } catch (e) {
 const closed = await recordApprovalExecution(
 row.id,
 false,
 { summary: e instanceof Error ? e.message : String(e) },
 ).catch(() => null);
 if (closed) update(closed);
 } finally {
 setWorking(false);
 }
 }

 async function onReject() {
 if (working) return;
 setWorking(true);
 try {
 const decided = await decideApproval(row.id, "rejected");
 update(decided);
 } finally {
 setWorking(false);
 }
 }

 return (
 <div className={`mt-2 rounded-md border p-2.5 text-[12px] shadow-sm ${tone.wrapperClass}`}>
 <div className="flex items-start gap-2">
 <StatusGlyph status={row.status} working={working} />
 <div className="min-w-0 flex-1">
 <div className="flex flex-wrap items-center gap-1.5">
 <span className={`rounded px-1.5 py-0.5 font-mono text-[10px] font-bold uppercase tracking-wider ${tone.chipClass}`}>
 {tier}
 </span>
 <span className="font-mono text-[11px] text-foreground/85 ">
 {row.tool_id}
 </span>
 <span className="text-[10px] text-muted-foreground">{statusLabel(row.status)}</span>
 </div>
 {row.tool_args.length > 0 && <ArgsTable args={row.tool_args} />}
 {row.status === "executed" && row.execution_result?.summary ? (
 <p className="mt-1.5 text-[11px] text-status-pass">
 {String(row.execution_result.summary)}
 </p>
 ) : null}
 {row.status === "failed" && row.execution_result?.summary ? (
 <p className="mt-1.5 text-[11px] text-status-fail">
 {String(row.execution_result.summary)}
 </p>
 ) : null}
 </div>
 {row.status === "pending" && (
 <div className="flex shrink-0 items-center gap-1">
 <button
 type="button"
 onClick={onReject}
 disabled={working}
 className="inline-flex h-7 items-center gap-1 rounded border border-status-fail/40 bg-card px-2 text-[11px] font-semibold text-status-fail transition-colors hover:bg-status-fail/10 disabled:opacity-50 "
 >
 <X className="h-3 w-3" />
 Reject
 </button>
 <button
 type="button"
 onClick={onApprove}
 disabled={working}
 className="inline-flex h-7 items-center gap-1 rounded bg-status-purple px-2 text-[11px] font-semibold text-white shadow-sm transition-colors hover:bg-status-purple disabled:opacity-50"
 >
 <Check className="h-3 w-3" />
 Approve & Apply
 </button>
 </div>
 )}
 </div>
 </div>
 );
}

// ── Helpers ─────────────────────────────────────────────────────────
//
// Tier tones map to design-system status tokens so the banner reads
// correctly in dark mode + follows any future palette change without
// touching this file. Previously these were baked-in hex — flagged by
// the 2026-06-30 UI audit as the biggest legacy palette instance.

const TIER_TONE: Record<"read" | "write" | "approval", {
 wrapperClass: string;
 chipClass: string;
}> = {
 read:     { wrapperClass: "border-status-pass/30 bg-status-pass/5",       chipClass: "bg-status-pass/15 text-status-pass" },
 write:    { wrapperClass: "border-status-fail/30 bg-status-fail/5",       chipClass: "bg-status-fail/15 text-status-fail" },
 approval: { wrapperClass: "border-status-warning/30 bg-status-warning/5", chipClass: "bg-status-warning/15 text-status-warning" },
};

function statusLabel(s: ApprovalStatus): string {
 switch (s) {
 case "pending": return "pending your approval";
 case "approved": return "approved · running…";
 case "executed": return "applied";
 case "failed": return "failed";
 case "rejected": return "rejected";
 }
}

function StatusGlyph({ status, working }: { status: ApprovalStatus; working: boolean }) {
 if (working || status === "approved") return <Loader2 className="mt-0.5 h-3.5 w-3.5 shrink-0 animate-spin text-status-purple" />;
 switch (status) {
 case "pending": return <Clock className="mt-0.5 h-3.5 w-3.5 shrink-0 text-status-warning" />;
 case "executed": return <Check className="mt-0.5 h-3.5 w-3.5 shrink-0 text-status-pass" />;
 case "failed": return <AlertCircle className="mt-0.5 h-3.5 w-3.5 shrink-0 text-status-fail" />;
 case "rejected": return <X className="mt-0.5 h-3.5 w-3.5 shrink-0 text-muted-foreground" />;
 }
}

function ArgsTable({ args }: { args: ToolArg[] }) {
 return (
 <div className="mt-1.5 grid grid-cols-[auto_1fr] gap-x-3 gap-y-0.5 rounded bg-secondary/40 px-2 py-1 font-mono text-[10.5px] ">
 {args.map((a, i) => (
 <div key={i} className="contents">
 <span className="text-muted-foreground">{a.name}</span>
 <span className="text-foreground ">{a.value}</span>
 </div>
 ))}
 </div>
 );
}
