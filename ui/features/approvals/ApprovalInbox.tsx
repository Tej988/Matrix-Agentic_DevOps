// Approval Inbox — the central HITL surface for every cloud-mutating
// agent. Per ADR-002 + ADR-004: high-risk action emits an escalate
// verdict → row lands here → project owner approves or denies → task
// either applies or halts.
//
// UX is borrowed from Databricks Genie ZeroOps: inbox-style list of
// items ordered by severity, each with RCA + proposed fix + sandbox
// validation status, with [Approve] [Deny] [View detail] actions.
import { useEffect, useMemo, useRef, useState } from "react";
import {
  Shield, AlertTriangle, Clock, CheckCircle2, XCircle, Activity,
  Boxes, Ticket, Workflow, Search, ChevronRight, Inbox, Loader2,
  ListChecks, Settings2, Play, RotateCcw, AlertCircle, Trash2,
} from "lucide-react";
import { Badge } from "../../components/ui/badge";
import { Button } from "../../components/ui/button";
import { SurfaceHero } from "../../components/layout/SurfaceHero";
import { useToast } from "../../components/ui/toast";
import { EmptyState } from "../../components/ui/empty-state";
import {
  listApprovals, approve, deny, retry, deleteApproval, runInfraAgentDemo, runL1AgentDemo,
  type Approval, type AgentId, type ApprovalStatus, type Severity, type SandboxStatus,
} from "../../lib/api/approvals";
import { ApprovalDrawer } from "./ApprovalDrawer";
import { pushNotification } from "../notifications/notifications-store";

const AGENT_META: Record<AgentId, { label: string; icon: typeof Shield; cssVar: string }> = {
  security:      { label: "Security",      icon: Shield,     cssVar: "--color-agent-security" },
  infra:         { label: "Infra",         icon: Boxes,      cssVar: "--color-agent-infra" },
  l1ops:         { label: "L1 Ops",        icon: Ticket,     cssVar: "--color-agent-l1ops" },
  cicd:          { label: "CI/CD",         icon: Workflow,   cssVar: "--color-agent-cicd" },
  monitoring:    { label: "Monitoring",    icon: Activity,   cssVar: "--color-agent-monitoring" },
  quality:       { label: "Quality",       icon: ListChecks, cssVar: "--color-agent-quality" },
  rca:           { label: "RCA",           icon: Search,     cssVar: "--color-agent-rca" },
  // FinOps + Observability are v3 agents that file cost / alert
  // changes via the same Approval Inbox surface. Both reuse existing
  // agent colour vars — FinOps rides the brand purple, Observability
  // reuses the monitoring green — until they earn their own tokens.
  finops:        { label: "FinOps",        icon: Activity,   cssVar: "--color-status-purple" },
  observability: { label: "Observability", icon: Activity,   cssVar: "--color-agent-monitoring" },
};

const SEVERITY_RANK: Record<Severity, number> = { critical: 0, high: 1, medium: 2, low: 3 };

const SEVERITY_CLASS: Record<Severity, string> = {
  critical: "bg-status-fail/10 text-status-fail border-status-fail/30",
  high:     "bg-status-fail/8 text-status-fail border-status-fail/20",
  medium:   "bg-status-warning/10 text-status-warning border-status-warning/30",
  low:      "bg-status-info/10 text-status-info border-status-info/30",
};

const STATUS_FILTERS: { id: ApprovalStatus | "all"; label: string }[] = [
  { id: "pending", label: "Pending" },
  { id: "approved", label: "Approved" },
  { id: "applied", label: "Applied" },
  { id: "denied", label: "Denied" },
  { id: "timeout", label: "Timed out" },
  { id: "all", label: "All" },
];

const AGENT_FILTERS: { id: AgentId | "all"; label: string }[] = [
  { id: "all", label: "All agents" },
  { id: "security", label: "Security" },
  { id: "infra", label: "Infra" },
  { id: "l1ops", label: "L1 Ops" },
  { id: "cicd", label: "CI/CD" },
  { id: "monitoring", label: "Monitoring" },
  { id: "quality", label: "Quality" },
  { id: "rca", label: "RCA" },
];

export default function ApprovalInbox() {
  const toast = useToast();
  const [rows, setRows] = useState<Approval[]>([]);
  const [loading, setLoading] = useState(true);
  const [statusFilter, setStatusFilter] = useState<ApprovalStatus | "all">("pending");
  const [agentFilter, setAgentFilter] = useState<AgentId | "all">("all");
  const [search, setSearch] = useState("");
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [runningInfra, setRunningInfra] = useState(false);
  const [runningL1, setRunningL1] = useState(false);
  const [refreshTick, setRefreshTick] = useState(0);

  // Track whether we've ever finished a successful fetch — used below
  // to suppress the loading skeleton on every 2-second poll tick.
  const hasLoadedOnceRef = useRef(false);

  useEffect(() => {
    let alive = true;
    // Only show the loading skeleton on the *initial* fetch. Polls
    // and filter changes update silently in the background so the
    // list doesn't flash every 2s.
    if (!hasLoadedOnceRef.current) setLoading(true);
    listApprovals({ status: statusFilter, agent: agentFilter })
      .then((data) => {
        if (!alive) return;
        // Detect lifecycle transitions vs the previous render and
        // emit notifications for terminal states. The polling
        // interval (2s while in-flight) is the trigger; we re-derive
        // "which rows just flipped to applied/failed" by diffing
        // against the current setRows.
        setRows((prev) => {
          const byId = new Map(prev.map((r) => [r.id, r.status]));
          for (const row of data) {
            const before = byId.get(row.id);
            if (before && before !== row.status) {
              const transition = `${before} → ${row.status}`;
              if (row.status === "applied") {
                pushNotification({
                  channel: row.actionType === "push to git" ? "gitops" : "deploy",
                  title: `Applied · ${row.actionType}`,
                  body: `${row.target}. ${transition}.`,
                  link: "/approvals",
                });
              } else if (row.status === "failed") {
                pushNotification({
                  channel: "validation",
                  title: `Failed · ${row.actionType}`,
                  body: row.error?.reason ?? `${row.target} executor reported failure.`,
                  link: "/approvals",
                });
              } else if (row.status === "applying" && before === "approved") {
                pushNotification({
                  channel: row.actionType === "push to git" ? "gitops" : "deploy",
                  title: `Running · ${row.actionType}`,
                  body: `${row.target}. Executor started.`,
                  link: "/approvals",
                });
              }
            }
          }
          return data;
        });
        setLoading(false);
        hasLoadedOnceRef.current = true;
      })
      .catch((err) => {
        if (!alive) return;
        setRows([]); setLoading(false);
        toast.push({ kind: "error", title: "Couldn't load approvals", body: String(err) });
      });
    return () => { alive = false; };
  }, [statusFilter, agentFilter, toast, refreshTick]);

  // Auto-poll while any row is in flight (approved → applying →
  // applied). The simulated-apply background task takes a few seconds
  // for typical bundles; polling every 2s gives the user a believable
  // "watch it apply" feel without hammering the API.
  const hasInflight = useMemo(
    () => rows.some((r) => r.status === "approved" || r.status === "applying"),
    [rows],
  );
  useEffect(() => {
    if (!hasInflight) return;
    const id = setInterval(() => setRefreshTick((t) => t + 1), 2_000);
    return () => clearInterval(id);
  }, [hasInflight]);

  const filtered = useMemo(() => {
    const q = search.trim().toLowerCase();
    const matchSearch = (a: Approval) =>
      !q ||
      a.actionType.toLowerCase().includes(q) ||
      a.target.toLowerCase().includes(q) ||
      a.proposedFix.toLowerCase().includes(q) ||
      (a.rca?.toLowerCase().includes(q) ?? false);
    return [...rows]
      .filter(matchSearch)
      .sort((a, b) => {
        const sev = SEVERITY_RANK[a.severity] - SEVERITY_RANK[b.severity];
        if (sev !== 0) return sev;
        return b.requestedAt.localeCompare(a.requestedAt);
      });
  }, [rows, search]);

  const selected = useMemo(
    () => rows.find((r) => r.id === selectedId) ?? null,
    [rows, selectedId],
  );

  const pendingCount = rows.filter((r) => r.status === "pending").length;

  const onApprove = async (id: string, comment?: string) => {
    try {
      const updated = await approve(id, comment);
      setRows((cur) => cur.map((r) => (r.id === id ? updated : r)));
      toast.push({ kind: "success", title: "Approved · applying…", body: `${updated.actionType} is running. Watch it in the drawer.` });
      pushNotification({
        channel: updated.actionType === "push to git" ? "gitops" : "deploy",
        title: `Approved · ${updated.actionType}`,
        body: `${updated.target}. Executor running — watch logs in the drawer.`,
        link: "/approvals",
      });
      // Switch the filter to "all" so when the row transitions out
      // of pending → approved → applying → applied it doesn't fall
      // out of the visible list and close the drawer. Leave the
      // drawer open; auto-polling (every 2s while any row is
      // approved or applying) refreshes the drawer's contents.
      setStatusFilter("all");
    } catch (err) {
      toast.push({ kind: "error", title: "Approve failed", body: String(err) });
    }
  };

  const onDeny = async (id: string, reason: string) => {
    try {
      const updated = await deny(id, reason);
      setRows((cur) => cur.map((r) => (r.id === id ? updated : r)));
      toast.push({ kind: "info", title: "Denied", body: `${updated.actionType} halted` });
      pushNotification({
        channel: "deploy",
        title: `Denied · ${updated.actionType}`,
        body: `${updated.target}. Reason: ${reason}`,
        link: "/approvals",
      });
      setSelectedId(null);
    } catch (err) {
      toast.push({ kind: "error", title: "Deny failed", body: String(err) });
    }
  };

  const onRetry = async (id: string) => {
    try {
      const updated = await retry(id);
      setRows((cur) => cur.map((r) => (r.id === id ? updated : r)));
      toast.push({
        kind: "success",
        title: "Retrying…",
        body: `${updated.actionType} re-queued. Watch the apply log in the drawer.`,
      });
      // Keep the drawer open so the operator sees the new run land.
      setStatusFilter("all");
      setRefreshTick((t) => t + 1);
    } catch (err) {
      toast.push({ kind: "error", title: "Retry failed", body: String(err) });
    }
  };

  const onDelete = async (id: string) => {
    const row = rows.find((r) => r.id === id);
    const label = row ? row.actionType : id.slice(0, 8);
    if (!confirm(`Delete approval "${label}"? This is permanent.`)) return;
    try {
      await deleteApproval(id);
      setRows((cur) => cur.filter((r) => r.id !== id));
      if (selectedId === id) setSelectedId(null);
      toast.push({ kind: "info", title: "Approval deleted", body: label });
    } catch (err) {
      toast.push({
        kind: "error",
        title: "Couldn't delete",
        body: err instanceof Error ? err.message : String(err),
      });
    }
  };

  const onRunInfraDemo = async () => {
    setRunningInfra(true);
    try {
      const res = await runInfraAgentDemo();
      toast.push({
        kind: "success",
        title: "Infra Agent ran",
        body: `Approval ${res.approval_id.slice(0, 8)}… queued. ${res.summary}`,
      });
      setStatusFilter("pending");
      setRefreshTick((t) => t + 1);
    } catch (err) {
      toast.push({ kind: "error", title: "Infra Agent failed", body: String(err) });
    } finally {
      setRunningInfra(false);
    }
  };

  const onRunL1Demo = async () => {
    setRunningL1(true);
    try {
      const res = await runL1AgentDemo();
      toast.push({
        kind: "success",
        title: "L1 Ops Agent ran",
        body: `Approval ${res.approval_id.slice(0, 8)}… queued. ${res.summary}`,
      });
      setStatusFilter("pending");
      setRefreshTick((t) => t + 1);
    } catch (err) {
      toast.push({ kind: "error", title: "L1 Ops Agent failed", body: String(err) });
    } finally {
      setRunningL1(false);
    }
  };

  return (
    <div className="h-[calc(100vh-3.5rem)] flex flex-col surface-premium">
      <SurfaceHero
        eyebrow="WORKSPACE · APPROVALS"
        title="Cloud-mutating agent actions waiting on your decision"
        description={`${pendingCount} pending · every action passed through the AI Security gate before landing here. Approve, deny, or let it time out.`}
        icon={Inbox}
        actions={
          <>
            <Button
              variant="outline" size="sm" className="gap-1.5"
              onClick={onRunInfraDemo}
              disabled={runningInfra}
              title="Trigger the Infra Agent with a demo spec. Emits an approval into this inbox."
            >
              {runningInfra ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <Play className="h-3.5 w-3.5" />}
              Run Infra Agent
            </Button>
            <Button
              variant="outline" size="sm" className="gap-1.5"
              onClick={onRunL1Demo}
              disabled={runningL1}
              title="Trigger the L1 Ops Agent with a demo ServiceNow ticket. Emits an approval into this inbox."
            >
              {runningL1 ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <Play className="h-3.5 w-3.5" />}
              Run L1 Ops Agent
            </Button>
            <Button variant="ghost" size="sm" className="gap-1.5" title="Inbox preferences (coming soon)">
              <Settings2 className="h-3.5 w-3.5" /> Preferences
            </Button>
          </>
        }
      />

      {/* Filters */}
      <div className="border-b border-border px-6 py-3 flex flex-wrap items-center gap-2 shrink-0">
        <div className="flex items-center gap-1.5">
          {STATUS_FILTERS.map((f) => (
            <button
              key={f.id}
              onClick={() => setStatusFilter(f.id)}
              className={`px-2.5 py-1 rounded-md text-xs transition-colors ${
                statusFilter === f.id
                  ? "bg-secondary text-foreground font-medium"
                  : "text-muted-foreground hover:text-foreground hover:bg-accent"
              }`}
            >
              {f.label}
            </button>
          ))}
        </div>
        <div className="h-4 w-px bg-border mx-1" />
        <select
          value={agentFilter}
          onChange={(e) => setAgentFilter(e.target.value as AgentId | "all")}
          className="text-xs px-2 py-1 rounded-md border border-border bg-background focus:outline-none focus:ring-2 focus:ring-status-purple/40"
        >
          {AGENT_FILTERS.map((f) => (
            <option key={f.id} value={f.id}>{f.label}</option>
          ))}
        </select>
        <div className="relative flex-1 min-w-[200px] max-w-md ml-auto">
          <Search className="absolute left-2.5 top-1/2 -translate-y-1/2 h-3.5 w-3.5 text-muted-foreground pointer-events-none" />
          <input
            value={search}
            onChange={(e) => setSearch(e.target.value)}
            placeholder="Search action, target, fix…"
            className="w-full h-8 pl-8 pr-3 text-xs bg-background border border-border rounded-md focus:outline-none focus:ring-2 focus:ring-status-purple/40"
          />
        </div>
      </div>

      {/* List */}
      <div className="flex-1 overflow-y-auto">
        {loading ? (
          <div className="flex items-center justify-center h-40 text-muted-foreground text-sm gap-2">
            <Loader2 className="h-4 w-4 animate-spin" /> Loading approvals…
          </div>
        ) : filtered.length === 0 ? (
          <div className="p-12">
            <EmptyState
              icon={CheckCircle2}
              title="Inbox zero"
              description={
                statusFilter === "pending"
                  ? "No actions are waiting on your approval right now."
                  : "No items match the current filters."
              }
            />
          </div>
        ) : (
          <ul className="divide-y divide-border">
            {filtered.map((row) => (
              <ApprovalRow
                key={row.id}
                row={row}
                onSelect={() => setSelectedId(row.id)}
                onRetry={() => onRetry(row.id)}
                onDelete={() => onDelete(row.id)}
              />
            ))}
          </ul>
        )}
      </div>

      {/* Detail drawer */}
      {selected && (
        <ApprovalDrawer
          row={selected}
          onClose={() => setSelectedId(null)}
          onApprove={onApprove}
          onDeny={onDeny}
          onRetry={onRetry}
        />
      )}
    </div>
  );
}

// ─── Row ──────────────────────────────────────────────────────────────

function ApprovalRow({ row, onSelect, onRetry, onDelete }: {
  row: Approval;
  onSelect: () => void;
  onRetry: () => void;
  onDelete: () => void;
}) {
  const meta = AGENT_META[row.agent];
  const Icon = meta.icon;
  const sevClass = SEVERITY_CLASS[row.severity];

  const expiresIn = useExpiresIn(row.expiresAt);
  const isPending = row.status === "pending";
  const isTerminal = row.status === "failed" || row.status === "timeout";
  const canRetry = isTerminal && (row.error?.retryable !== false);
  // Backend refuses delete on "approved" / "applying" — mirror that
  // here so the button doesn't show when it would 409.
  const canDelete = row.status !== "approved" && row.status !== "applying";

  return (
    <li>
      <button
        onClick={onSelect}
        className="w-full text-left px-6 py-3.5 flex items-start gap-3 hover:bg-accent transition-colors group"
      >
        {/* Agent identity bar */}
        <span
          className="mt-1 h-8 w-8 rounded-md flex items-center justify-center shrink-0"
          style={{ backgroundColor: `color-mix(in oklab, var(${meta.cssVar}) 15%, transparent)`, color: `var(${meta.cssVar})` }}
        >
          <Icon className="h-4 w-4" />
        </span>

        <div className="flex-1 min-w-0">
          {/* Top row: action + agent + severity + status + security */}
          <div className="flex items-center gap-2 flex-wrap">
            <span className="text-sm font-medium truncate">{row.actionType}</span>
            <Badge variant="outline" className="text-[10px] uppercase tracking-wider">
              {meta.label}
            </Badge>
            <span className={`text-[10px] uppercase tracking-wider px-1.5 py-0.5 rounded border ${sevClass}`}>
              {row.severity}
            </span>
            <StatusPill status={row.status} />
            {row.security && row.security.verdict !== "allow" && (
              <span
                className="text-[10px] uppercase tracking-wider px-1.5 py-0.5 rounded border border-status-info/30 bg-status-info/10 text-status-info inline-flex items-center gap-1"
                title={row.security.rationale ?? undefined}
              >
                <Shield className="h-2.5 w-2.5" /> Security: {row.security.verdict}
              </span>
            )}
          </div>

          {/* Target + proposed fix preview */}
          <p className="mt-1 text-xs text-muted-foreground truncate">
            <span className="font-mono">{row.target}</span>
          </p>
          <p className="mt-0.5 text-xs text-foreground/85 line-clamp-2">{row.proposedFix}</p>

          {/* Fix-action chip — only on failed/timeout rows */}
          {row.error && (
            <div className="mt-2 flex items-start gap-2 rounded-md border border-status-fail/30 bg-status-fail/5 px-2 py-1.5 text-[11px]">
              <AlertCircle className="h-3 w-3 mt-0.5 text-status-fail shrink-0" />
              <div className="flex-1 min-w-0">
                <div className="font-medium text-status-fail">{row.error.reason}</div>
                <div className="text-muted-foreground mt-0.5 line-clamp-2">
                  <span className="text-foreground/70">Fix:</span> {row.error.fix_action}
                </div>
              </div>
            </div>
          )}

          {/* Bottom row: sandbox + timing + identity */}
          <div className="mt-2 flex items-center gap-3 text-[11px] text-muted-foreground flex-wrap">
            <SandboxBadge status={row.sandbox.status} tier={row.sandbox.tier} />
            {isPending && (
              <span className="inline-flex items-center gap-1">
                <Clock className="h-3 w-3" />
                {expiresIn === "expired"
                  ? <span className="text-status-fail">Expired</span>
                  : <>Expires in {expiresIn}</>}
              </span>
            )}
            {!isPending && row.decidedAt && (
              <span className="inline-flex items-center gap-1">
                <Clock className="h-3 w-3" /> Decided {relative(row.decidedAt)}
                {row.decidedBy && ` · ${shortenIdentity(row.decidedBy)}`}
              </span>
            )}
            {row.createdBy && (
              <span className="inline-flex items-center gap-1 text-muted-foreground/80">
                · created by {shortenIdentity(row.createdBy)}
              </span>
            )}
          </div>
        </div>

        {/* Retry button — inline so the operator doesn't have to open the drawer */}
        {canRetry && (
          <button
            type="button"
            onClick={(e) => { e.stopPropagation(); e.preventDefault(); onRetry(); }}
            className="self-center inline-flex items-center gap-1.5 px-2 py-1 rounded-md border border-status-warning/40 bg-status-warning/10 text-[11px] text-status-warning hover:bg-status-warning/20 transition-colors shrink-0"
            title="Re-fire the executor on this approval"
          >
            <RotateCcw className="h-3 w-3" />
            Retry
          </button>
        )}

        {canDelete && (
          <button
            type="button"
            onClick={(e) => { e.stopPropagation(); e.preventDefault(); onDelete(); }}
            className="self-center inline-flex items-center justify-center h-7 w-7 rounded-md text-muted-foreground hover:bg-status-fail/10 hover:text-status-fail transition-colors shrink-0 opacity-0 group-hover:opacity-100"
            title="Delete this approval (terminal-state rows only)"
          >
            <Trash2 className="h-3.5 w-3.5" />
          </button>
        )}

        <ChevronRight className="h-4 w-4 mt-2 text-muted-foreground group-hover:text-foreground transition-colors shrink-0" />
      </button>
    </li>
  );
}

function shortenIdentity(s: string): string {
  // "agent:infra" → "agent:infra", "alice@matrix.dev" → "alice@…"
  if (s.startsWith("agent:") || s.startsWith("system:")) return s;
  const at = s.indexOf("@");
  if (at <= 0) return s;
  return `${s.slice(0, at)}@…`;
}

function StatusPill({ status }: { status: ApprovalStatus }) {
  switch (status) {
    case "pending":
      return <span className="text-[10px] uppercase tracking-wider px-1.5 py-0.5 rounded bg-secondary text-muted-foreground">Pending</span>;
    case "approved":
      return <span className="text-[10px] uppercase tracking-wider px-1.5 py-0.5 rounded bg-status-info/10 text-status-info">Approved</span>;
    case "applying":
      return <span className="text-[10px] uppercase tracking-wider px-1.5 py-0.5 rounded bg-status-info/10 text-status-info inline-flex items-center gap-1"><Loader2 className="h-2.5 w-2.5 animate-spin" /> Applying</span>;
    case "applied":
      return <span className="text-[10px] uppercase tracking-wider px-1.5 py-0.5 rounded bg-status-pass/10 text-status-pass">Applied</span>;
    case "denied":
      return <span className="text-[10px] uppercase tracking-wider px-1.5 py-0.5 rounded bg-status-fail/10 text-status-fail">Denied</span>;
    case "timeout":
      return <span className="text-[10px] uppercase tracking-wider px-1.5 py-0.5 rounded bg-status-warning/10 text-status-warning">Timed out</span>;
    case "failed":
      return <span className="text-[10px] uppercase tracking-wider px-1.5 py-0.5 rounded bg-status-fail/10 text-status-fail">Failed</span>;
  }
}

function SandboxBadge({ status, tier }: { status: SandboxStatus; tier?: 1 | 2 }) {
  const label = tier ? `Sandbox T${tier}` : "Sandbox";
  switch (status) {
    case "passed":
      return <span className="inline-flex items-center gap-1 text-status-pass"><CheckCircle2 className="h-3 w-3" /> {label} passed</span>;
    case "failed":
      return <span className="inline-flex items-center gap-1 text-status-fail"><XCircle className="h-3 w-3" /> {label} failed</span>;
    case "pending":
      return <span className="inline-flex items-center gap-1"><Loader2 className="h-3 w-3 animate-spin" /> {label} running</span>;
    case "skipped":
      return <span className="inline-flex items-center gap-1 text-muted-foreground"><AlertTriangle className="h-3 w-3" /> {label} skipped</span>;
  }
}

// ─── Helpers ──────────────────────────────────────────────────────────

function useExpiresIn(iso: string): string {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    const t = setInterval(() => setNow(Date.now()), 30_000);
    return () => clearInterval(t);
  }, []);
  const diff = new Date(iso).getTime() - now;
  if (diff <= 0) return "expired";
  const min = Math.round(diff / 60_000);
  if (min < 60) return `${min}m`;
  const hr = Math.round(min / 60);
  if (hr < 24) return `${hr}h`;
  const day = Math.round(hr / 24);
  return `${day}d`;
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

