// Approval detail drawer — right-side panel with the full RCA, proposed
// fix, diff, sandbox output, and the Approve / Deny action footer.
// Slides in from the right per the Linear / Vercel feel from ADR-005.
import { useEffect, useState } from "react";
import {
  X, CheckCircle2, XCircle, Loader2, Clock, AlertTriangle,
  Search, FileCode, Shield, Boxes, Ticket, Workflow, Activity, ListChecks,
  Terminal, RotateCcw, AlertCircle, GitBranch, ExternalLink, ListChecks as Checklist,
  Sparkles,
} from "lucide-react";
import { Button } from "../../components/ui/button";
import { useToast } from "../../components/ui/toast";
import type { Approval, AgentId, SandboxStatus, PrecheckStatus } from "../../lib/api/approvals";
import { autoFixApproval, type AutoFixResponse } from "../../lib/api/approvals";

const AGENT_META: Record<AgentId, { label: string; icon: typeof Shield; cssVar: string }> = {
  security:      { label: "Security",      icon: Shield,     cssVar: "--color-agent-security" },
  infra:         { label: "Infra",         icon: Boxes,      cssVar: "--color-agent-infra" },
  l1ops:         { label: "L1 Ops",        icon: Ticket,     cssVar: "--color-agent-l1ops" },
  cicd:          { label: "CI/CD",         icon: Workflow,   cssVar: "--color-agent-cicd" },
  monitoring:    { label: "Monitoring",    icon: Activity,   cssVar: "--color-agent-monitoring" },
  quality:       { label: "Quality",       icon: ListChecks, cssVar: "--color-agent-quality" },
  rca:           { label: "RCA",           icon: Search,     cssVar: "--color-agent-rca" },
  finops:        { label: "FinOps",        icon: Activity,   cssVar: "--color-status-purple" },
  observability: { label: "Observability", icon: Activity,   cssVar: "--color-agent-monitoring" },
};

export function ApprovalDrawer({
  row, onClose, onApprove, onDeny, onRetry,
}: {
  row: Approval;
  onClose: () => void;
  onApprove: (id: string, comment?: string) => void | Promise<void>;
  onDeny: (id: string, reason: string) => void | Promise<void>;
  onRetry?: (id: string) => void | Promise<void>;
}) {
  const [comment, setComment] = useState("");
  const [denyMode, setDenyMode] = useState(false);
  const [busy, setBusy] = useState(false);
  // AI fix state — separate from `busy` so the button can be
  // disabled independently and the progress banner shows even after
  // the spinner clears.
  const [fixing, setFixing] = useState(false);
  const [fixResult, setFixResult] = useState<AutoFixResponse | null>(null);
  const toast = useToast();
  const meta = AGENT_META[row.agent];
  const Icon = meta.icon;

  // Close on Escape.
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => { if (e.key === "Escape") onClose(); };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [onClose]);

  const isPending = row.status === "pending";
  const isTerminal = row.status === "failed" || row.status === "timeout";
  const canRetry = isTerminal && (row.error?.retryable !== false) && !!onRetry;
  const canDecide = isPending && !busy;

  const handleApprove = async () => {
    setBusy(true);
    await onApprove(row.id, comment.trim() || undefined);
    setBusy(false);
  };

  const handleDeny = async () => {
    const reason = comment.trim();
    if (!reason) return;
    setBusy(true);
    await onDeny(row.id, reason);
    setBusy(false);
  };

  const handleRetry = async () => {
    if (!onRetry) return;
    setBusy(true);
    await onRetry(row.id);
    setBusy(false);
  };

  // Fix-with-AI — call the new /auto-fix endpoint. Backend reads the
  // apply log + current iac_files, calls the LLM fixer, persists the
  // patched files into raw_args, returns a summary. After success the
  // user clicks Retry to re-apply the FIXED bundle.
  const handleAutoFix = async () => {
    setFixing(true);
    setFixResult(null);
    try {
      const res = await autoFixApproval(row.id);
      setFixResult(res);
      toast.push({
        kind: res.fix_applied ? "success" : "info",
        title: res.fix_applied
          ? `AI applied ${res.edits.length} edit${res.edits.length === 1 ? "" : "s"}`
          : "AI couldn't construct a confident fix",
        body: res.next_step,
      });
    } catch (e) {
      const msg = e instanceof Error ? e.message : String(e);
      toast.push({ kind: "error", title: "Auto-fix failed", body: msg });
    } finally {
      setFixing(false);
    }
  };

  return (
    <div className="fixed inset-0 z-40 flex">
      <button
        aria-label="Close drawer"
        onClick={onClose}
        className="flex-1 bg-background/40 backdrop-blur-sm cursor-default"
      />
      <aside className="w-full max-w-2xl bg-card border-l border-border shadow-2xl flex flex-col">
        {/* Header */}
        <div className="px-5 py-4 border-b border-border flex items-start gap-3 shrink-0">
          <span
            className="h-9 w-9 rounded-md flex items-center justify-center shrink-0"
            style={{
              backgroundColor: `color-mix(in oklab, var(${meta.cssVar}) 15%, transparent)`,
              color: `var(${meta.cssVar})`,
            }}
          >
            <Icon className="h-4 w-4" />
          </span>
          <div className="flex-1 min-w-0">
            <div className="text-[10px] uppercase tracking-wider text-muted-foreground">{meta.label} agent · {row.severity}</div>
            <h2 className="text-base font-semibold truncate">{row.actionType}</h2>
            <p className="text-xs font-mono text-muted-foreground truncate">{row.target}</p>
          </div>
          <button onClick={onClose} className="p-1 rounded hover:bg-secondary text-muted-foreground shrink-0" title="Close (Esc)">
            <X className="h-4 w-4" />
          </button>
        </div>

        {/* Body */}
        <div className="flex-1 overflow-y-auto p-5 space-y-5">
          {/* Error / fix-action banner — shown when the executor ran and
              failed. Surfaced at the top so the operator sees the
              actionable next step before scrolling the apply log. */}
          {row.error && (
            <div className="rounded-md border border-status-fail/40 bg-status-fail/5 p-3 space-y-2">
              <div className="flex items-center gap-2 text-status-fail">
                <AlertCircle className="h-4 w-4 shrink-0" />
                <div className="font-medium text-sm">{row.error.reason}</div>
                <span className="ml-auto text-[10px] uppercase tracking-wider px-1.5 py-0.5 rounded bg-status-fail/10 text-status-fail border border-status-fail/30">
                  {row.error.kind}
                </span>
              </div>
              <div className="text-xs text-foreground/85 leading-relaxed">
                <span className="font-medium text-foreground">Fix:</span> {row.error.fix_action}
              </div>
              {canRetry && (
                <div className="flex flex-wrap gap-2">
                  {/* AI auto-fix — reads the apply log + the row's
                      current .tf files, calls the LLM fixer, persists
                      patched files back into raw_args. After success
                      the operator clicks Retry to re-apply the FIXED
                      bundle. The two buttons are deliberately separate
                      so the operator gets a chance to review the
                      diff before the retry actually fires. */}
                  <Button
                    size="sm"
                    onClick={handleAutoFix}
                    disabled={fixing || busy}
                    className="gap-1.5"
                    style={{
                      background: "linear-gradient(135deg, var(--brand-violet) 0%, var(--brand-fuchsia) 100%)",
                      color: "white",
                      boxShadow: "0 6px 18px -6px color-mix(in oklab, var(--brand-violet) 55%, transparent)",
                    }}
                    title="Read the apply log and patch the Terraform automatically. Re-validates the fix before persisting."
                  >
                    {fixing ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <Sparkles className="h-3.5 w-3.5" />}
                    {fixing ? "Fixing…" : "Fix with AI"}
                  </Button>
                  <Button size="sm" variant="outline" onClick={handleRetry} disabled={busy || fixing} className="gap-1.5">
                    {busy ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <RotateCcw className="h-3.5 w-3.5" />}
                    Retry
                  </Button>
                </div>
              )}
              {/* AI-fix result panel — appears after handleAutoFix
                  completes, showing what got patched (or why the
                  fixer gave up). When fix_applied=true the operator
                  is invited to click Retry; the patched files are
                  already persisted in raw_args. */}
              {fixResult && (
                <div
                  className={`mt-2 rounded-md border p-2.5 text-xs ${
                    fixResult.fix_applied ? "border-status-pass/40 bg-status-pass/5" : "border-status-warning/40 bg-status-warning/5"
                  }`}
                >
                  <div className="flex items-center gap-1.5 font-semibold mb-1">
                    {fixResult.fix_applied
                      ? <><CheckCircle2 className="h-3.5 w-3.5 text-status-pass" /> <span>AI applied {fixResult.edits.length} edit{fixResult.edits.length === 1 ? "" : "s"} (confidence {Math.round(fixResult.confidence * 100)}%)</span></>
                      : <><AlertCircle className="h-3.5 w-3.5 text-status-warning" /> <span>AI couldn't auto-fix this one</span></>}
                  </div>
                  <div className="text-[11.5px] text-muted-foreground mb-1.5">{fixResult.next_step}</div>
                  {fixResult.edits.length > 0 && (
                    <ul className="space-y-0.5 text-[11.5px] mt-1">
                      {fixResult.edits.map((e, i) => (
                        <li key={i} className="flex items-start gap-1.5">
                          <span className="text-status-purple shrink-0">·</span>
                          <span><span className="font-mono text-foreground/80">{e.file}</span> — {e.rationale}</span>
                        </li>
                      ))}
                    </ul>
                  )}
                  {fixResult.skipped.length > 0 && (
                    <div className="mt-1.5 text-[11px] text-muted-foreground">
                      <span className="font-medium">Skipped:</span>{" "}
                      {fixResult.skipped.length} edit{fixResult.skipped.length === 1 ? "" : "s"} (anchor not found in the current file — usually means the fixer's view of the .tf was slightly stale).
                    </div>
                  )}
                  {fixResult.structural_hint && (
                    <div className="mt-1.5 text-[11px] text-status-purple">
                      <Sparkles className="h-3 w-3 inline mr-1" />
                      Structural hint logged: {fixResult.structural_hint.bug_pattern} — added to the schema-override store so future deploys won't hit this.
                    </div>
                  )}
                  {fixResult.give_up_reason && !fixResult.fix_applied && (
                    <div className="mt-1.5 text-[11px] text-status-warning leading-relaxed">{fixResult.give_up_reason}</div>
                  )}
                </div>
              )}
            </div>
          )}

          {/* Prechecks — the three platform-engineering checks the
              spec asks for. Each rendered as a chip with a status
              icon + one-line detail. */}
          {row.prechecks && Object.keys(row.prechecks).length > 0 && (
            <Section title="Pre-checks" icon={Checklist}>
              <div className="space-y-1.5">
                {Object.entries(row.prechecks).map(([key, p]) => (
                  <PrecheckChip key={key} kind={key} status={p.status} detail={p.detail ?? null} />
                ))}
              </div>
            </Section>
          )}

          {/* Git refs — when this row is a push-to-git approval that
              ran successfully, deep-link to the PR + commit. */}
          {row.git && (row.git.pr_url || row.git.commit_url || row.git.branch) && (
            <Section title="Pull request" icon={GitBranch}>
              <div className="rounded-md border border-border bg-background p-3 text-xs space-y-1">
                {row.git.branch && (
                  <div><span className="text-muted-foreground">Branch:</span> <span className="font-mono">{row.git.branch}</span></div>
                )}
                {row.git.pr_url && (
                  <div>
                    <a href={row.git.pr_url} target="_blank" rel="noopener noreferrer"
                       className="text-status-info hover:underline inline-flex items-center gap-1">
                      <ExternalLink className="h-3 w-3" /> Open PR
                    </a>
                  </div>
                )}
                {row.git.commit_url && (
                  <div>
                    <a href={row.git.commit_url} target="_blank" rel="noopener noreferrer"
                       className="text-status-info hover:underline inline-flex items-center gap-1">
                      <ExternalLink className="h-3 w-3" /> View commit
                    </a>
                  </div>
                )}
              </div>
            </Section>
          )}

          {/* Security verdict — surfaced from the policy gate at create
              time. Shows the rule that matched so the operator can
              cross-check against the policy library. */}
          {row.security && (
            <Section title="Security verdict" icon={Shield}>
              <div className="rounded-md border border-border bg-background p-3 text-xs space-y-1">
                <div className="flex items-center gap-2">
                  <span className={`font-medium ${
                    row.security.verdict === "allow" ? "text-status-pass"
                    : row.security.verdict === "deny" ? "text-status-fail"
                    : "text-status-warning"
                  }`}>
                    {row.security.verdict === "allow" && "Auto-allowed"}
                    {row.security.verdict === "escalate" && "Escalated to human"}
                    {row.security.verdict === "deny" && "Denied by policy"}
                  </span>
                  {row.security.matched_rule && (
                    <span className="text-muted-foreground">· rule <span className="font-mono">{row.security.matched_rule}</span></span>
                  )}
                </div>
                {row.security.rationale && (
                  <p className="text-muted-foreground leading-relaxed">{row.security.rationale}</p>
                )}
              </div>
            </Section>
          )}

          {row.rca && (
            <Section title="Root cause analysis" icon={Search}>
              <p className="text-sm leading-relaxed">{row.rca}</p>
            </Section>
          )}

          <Section title="Proposed fix" icon={CheckCircle2}>
            <p className="text-sm leading-relaxed">{row.proposedFix}</p>
          </Section>

          {row.diff && (
            <Section title="Diff" icon={FileCode}>
              <pre className="text-[11px] font-mono bg-secondary/60 rounded-md p-3 overflow-x-auto whitespace-pre">
                {row.diff}
              </pre>
            </Section>
          )}

          <Section title="Sandbox validation" icon={SandboxIcon(row.sandbox.status)}>
            <SandboxBlock row={row} />
          </Section>

          {/* Execution log — shown when the executor (real or simulated)
              has written one. The header includes the live "applying"
              spinner when status is in-flight so the operator gets
              feedback while the apply runs. */}
          {(row.execution || row.status === "applying") && (
            <Section
              title={row.status === "applying" ? "Apply in progress…" : "Apply log"}
              icon={row.status === "applying" ? Loader2 : Terminal}
            >
              <ExecutionBlock row={row} />
            </Section>
          )}

          <Section title="Timing" icon={Clock}>
            <dl className="text-xs space-y-1">
              <Row label="Requested">{new Date(row.requestedAt).toLocaleString()}</Row>
              {row.createdBy && <Row label="Created by">{row.createdBy}</Row>}
              <Row label={isPending ? "Expires" : "Decided"}>
                {isPending
                  ? new Date(row.expiresAt).toLocaleString()
                  : row.decidedAt
                    ? new Date(row.decidedAt).toLocaleString()
                    : "—"}
              </Row>
              {row.decidedBy && !isPending && <Row label="Decided by">{row.decidedBy}</Row>}
              {row.execution?.startedAt && (
                <Row label="Apply started">{new Date(row.execution.startedAt).toLocaleString()}</Row>
              )}
              {row.execution?.completedAt && (
                <Row label="Apply finished">{new Date(row.execution.completedAt).toLocaleString()}</Row>
              )}
              <Row label="Agent run">{row.agentRunId}</Row>
              {row.comment && <Row label="Comment">{row.comment}</Row>}
            </dl>
          </Section>
        </div>

        {/* Footer — retry button for failed/timeout rows */}
        {canRetry && !isPending && (
          <div className="border-t border-border p-4 shrink-0 flex items-center justify-end gap-2 bg-card">
            <Button size="sm" variant="outline" onClick={handleRetry} disabled={busy} className="gap-1.5">
              {busy ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <RotateCcw className="h-3.5 w-3.5" />}
              Retry
            </Button>
          </div>
        )}

        {/* Footer — approve/deny actions only render when pending */}
        {isPending && (
          <div className="border-t border-border p-4 shrink-0 space-y-2 bg-card">
            <textarea
              value={comment}
              onChange={(e) => setComment(e.target.value)}
              placeholder={denyMode ? "Reason for denial (required)…" : "Approver comment (optional)…"}
              rows={2}
              className="w-full px-3 py-2 text-xs bg-background border border-border rounded-md focus:outline-none focus:ring-2 focus:ring-status-purple/40 resize-none"
            />
            <div className="flex items-center gap-2 justify-end">
              {denyMode ? (
                <>
                  <Button variant="ghost" size="sm" onClick={() => { setDenyMode(false); setComment(""); }} disabled={busy}>
                    Cancel
                  </Button>
                  <Button variant="destructive" size="sm" onClick={handleDeny} disabled={busy || !comment.trim()} className="gap-1.5">
                    {busy ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <XCircle className="h-3.5 w-3.5" />}
                    Deny
                  </Button>
                </>
              ) : (
                <>
                  <Button variant="ghost" size="sm" onClick={() => setDenyMode(true)} disabled={!canDecide}>
                    Deny…
                  </Button>
                  <Button size="sm" onClick={handleApprove} disabled={!canDecide} className="gap-1.5">
                    {busy ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <CheckCircle2 className="h-3.5 w-3.5" />}
                    Approve
                  </Button>
                </>
              )}
            </div>
          </div>
        )}
      </aside>
    </div>
  );
}

// ─── helpers ──────────────────────────────────────────────────────────

function Section({ title, icon: Icon, children }: {
  title: string;
  icon: typeof Shield;
  children: React.ReactNode;
}) {
  return (
    <section>
      <div className="flex items-center gap-1.5 text-[11px] uppercase tracking-wider text-muted-foreground mb-2">
        <Icon className="h-3 w-3" /> {title}
      </div>
      {children}
    </section>
  );
}

function Row({ label, children }: { label: string; children: React.ReactNode }) {
  return (
    <div className="flex gap-3">
      <dt className="w-24 shrink-0 text-muted-foreground">{label}</dt>
      <dd className="flex-1 min-w-0 break-words">{children}</dd>
    </div>
  );
}

function SandboxIcon(status: SandboxStatus) {
  switch (status) {
    case "passed": return CheckCircle2;
    case "failed": return XCircle;
    case "pending": return Loader2;
    case "skipped": return AlertTriangle;
  }
}

function SandboxBlock({ row }: { row: Approval }) {
  const { status, tier, output, durationMs } = row.sandbox;
  const tierLabel = tier ? `Tier ${tier}` : "—";
  const durationLabel = durationMs ? formatDuration(durationMs) : "—";
  const statusClass =
    status === "passed" ? "text-status-pass"
    : status === "failed" ? "text-status-fail"
    : status === "skipped" ? "text-status-warning"
    : "text-muted-foreground";
  return (
    <div className="rounded-md border border-border bg-background p-3 space-y-2 text-xs">
      <div className="flex items-center gap-4 flex-wrap">
        <span className={`font-medium ${statusClass}`}>
          {status === "passed" && "Passed"}
          {status === "failed" && "Failed"}
          {status === "pending" && "Running"}
          {status === "skipped" && "Skipped"}
        </span>
        <span className="text-muted-foreground">{tierLabel}</span>
        <span className="text-muted-foreground">{durationLabel}</span>
      </div>
      {output && (
        <p className="text-muted-foreground leading-relaxed">{output}</p>
      )}
    </div>
  );
}

function PrecheckChip({ kind, status, detail }: { kind: string; status: PrecheckStatus; detail: string | null }) {
  const label = ({
    terraform_validate: "Terraform validate",
    security_scan:      "Security scan",
    drift_detection:    "Drift detection",
  } as Record<string, string>)[kind] ?? kind;

  const meta: Record<PrecheckStatus, { cls: string; icon: typeof CheckCircle2; word: string }> = {
    passed:          { cls: "text-status-pass border-status-pass/30 bg-status-pass/5",       icon: CheckCircle2, word: "passed" },
    clean:           { cls: "text-status-pass border-status-pass/30 bg-status-pass/5",       icon: CheckCircle2, word: "clean" },
    failed:          { cls: "text-status-fail border-status-fail/30 bg-status-fail/5",       icon: XCircle,      word: "failed" },
    drift_detected:  { cls: "text-status-warning border-status-warning/30 bg-status-warning/5", icon: AlertTriangle, word: "drift detected" },
    escalated:       { cls: "text-status-info border-status-info/30 bg-status-info/5",       icon: Shield,       word: "escalated" },
    skipped:         { cls: "text-muted-foreground border-border bg-secondary/40",            icon: AlertTriangle, word: "skipped" },
    pending:         { cls: "text-muted-foreground border-border bg-secondary/40",            icon: Loader2,      word: "pending" },
  };
  const m = meta[status];
  const Icon = m.icon;
  return (
    <div className={`flex items-start gap-2 rounded-md border p-2 text-xs ${m.cls}`}>
      <Icon className={`h-3.5 w-3.5 mt-0.5 shrink-0 ${status === "pending" ? "animate-spin" : ""}`} />
      <div className="flex-1 min-w-0">
        <div className="font-medium">{label} <span className="text-muted-foreground font-normal">· {m.word}</span></div>
        {detail && <div className="text-foreground/70 mt-0.5 leading-relaxed">{detail}</div>}
      </div>
    </div>
  );
}

function formatDuration(ms: number): string {
  if (ms < 1000) return `${ms}ms`;
  const s = Math.round(ms / 1000);
  if (s < 60) return `${s}s`;
  const m = Math.floor(s / 60);
  const rs = s % 60;
  return rs ? `${m}m ${rs}s` : `${m}m`;
}

function ExecutionBlock({ row }: { row: Approval }) {
  const execution = row.execution;
  const isApplying = row.status === "applying";
  return (
    <div className="rounded-md border border-border bg-[#0a0a0a] text-[#e5e5e5] p-3 space-y-1 font-mono text-[11px] leading-relaxed overflow-x-auto max-h-[260px] overflow-y-auto">
      {execution?.lines.length ? execution.lines.map((line, i) => (
        <div key={i} className="whitespace-pre">{line}</div>
      )) : null}
      {isApplying && (
        <div className="inline-flex items-center gap-2 text-[#a3a3a3]">
          <Loader2 className="h-3 w-3 animate-spin" /> running…
        </div>
      )}
      {execution?.completedAt && (
        <div className="text-[#22c55e] mt-1">
          ✓ completed in {formatDuration(execution.durationMs ?? 0)}
        </div>
      )}
    </div>
  );
}
