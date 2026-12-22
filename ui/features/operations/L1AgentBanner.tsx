// Compact L1 Ops Agent strip — surfaces at the top of the Operations
// page. Three jobs:
//
//  1. Show how many L1 Ops approvals are pending (link to Inbox).
//  2. Trigger the L1 Ops Agent on demand (synthesised demo ticket).
//  3. Make the inbox→agent loop discoverable without leaving Operations.
//
// Lives in features/operations/ because it's Operations-specific UI;
// the runL1AgentDemo + listApprovals helpers in lib/api/approvals.ts
// already have offline fallbacks so this strip renders with or
// without the backend.
import { useEffect, useState } from "react";
import { Link, useParams } from "react-router-dom";
import { Inbox, Play, Loader2, Ticket } from "lucide-react";
import { Button } from "../../components/ui/button";
import { useToast } from "../../components/ui/toast";
import { listApprovals, runL1AgentDemo } from "../../lib/api/approvals";

export function L1AgentBanner() {
  const { projectId = "" } = useParams<{ projectId: string }>();
  const toast = useToast();
  const [pending, setPending] = useState<number | null>(null);
  const [running, setRunning] = useState(false);
  const [refreshTick, setRefreshTick] = useState(0);

  useEffect(() => {
    let alive = true;
    listApprovals({ agent: "l1ops", status: "pending" })
      .then((rows) => { if (alive) setPending(rows.length); })
      .catch(() => { if (alive) setPending(null); });
    return () => { alive = false; };
  }, [refreshTick]);

  const onRun = async () => {
    setRunning(true);
    try {
      const res = await runL1AgentDemo();
      toast.push({
        kind: "success",
        title: "L1 Ops Agent ran",
        body: `Approval ${res.approval_id.slice(0, 8)}… queued — open the inbox to review.`,
      });
      setRefreshTick((t) => t + 1);
    } catch (err) {
      toast.push({ kind: "error", title: "L1 Ops Agent failed", body: String(err) });
    } finally {
      setRunning(false);
    }
  };

  const inboxHref = projectId ? `/p/${projectId}/approvals` : "/approvals";

  return (
    <div className="inline-flex items-center gap-3 text-xs">
      <span className="inline-flex items-center gap-1.5 text-muted-foreground">
        <Ticket
          className="h-3.5 w-3.5"
          style={{ color: "var(--color-agent-l1ops)" }}
        />
        L1 Ops Agent
      </span>
      <Link
        to={inboxHref}
        className="inline-flex items-center gap-1.5 text-muted-foreground hover:text-foreground transition-colors"
        title="View approvals waiting on your decision"
      >
        <Inbox className="h-3.5 w-3.5" />
        {pending === null ? "Inbox" : pending === 0 ? "Inbox · zero pending" : `Inbox · ${pending} pending`}
      </Link>
      <Button
        size="sm"
        variant="outline"
        className="gap-1.5"
        onClick={onRun}
        disabled={running}
        title="Triage a synthesised demo ticket via the L1 Ops Agent. The resulting approval lands in the inbox."
      >
        {running
          ? <Loader2 className="h-3.5 w-3.5 animate-spin" />
          : <Play className="h-3.5 w-3.5" />}
        Run agent
      </Button>
    </div>
  );
}
