// Compact Infra Agent strip — surfaces at the top of the Cloud
// Assessment page. Mirrors the L1AgentBanner pattern on Operations:
//
//  1. Show how many Infra Agent approvals are pending (link to Inbox).
//  2. Trigger the Infra Agent on demand (demo spec → TF generation
//     → sandbox → approval row).
//  3. Make the inbox→agent loop discoverable without leaving the
//     Cloud Assessment surface — which is the natural pairing for
//     Infra Agent since the user is already evaluating cloud state.
import { useEffect, useState } from "react";
import { Link, useParams } from "react-router-dom";
import { Inbox, Play, Loader2, Boxes } from "lucide-react";
import { Button } from "../../components/ui/button";
import { useToast } from "../../components/ui/toast";
import { listApprovals, runInfraAgentDemo } from "../../lib/api/approvals";

export function InfraAgentBanner() {
  const { projectId = "" } = useParams<{ projectId: string }>();
  const toast = useToast();
  const [pending, setPending] = useState<number | null>(null);
  const [running, setRunning] = useState(false);
  const [refreshTick, setRefreshTick] = useState(0);

  useEffect(() => {
    let alive = true;
    listApprovals({ agent: "infra", status: "pending" })
      .then((rows) => { if (alive) setPending(rows.length); })
      .catch(() => { if (alive) setPending(null); });
    return () => { alive = false; };
  }, [refreshTick]);

  const onRun = async () => {
    setRunning(true);
    try {
      const res = await runInfraAgentDemo();
      toast.push({
        kind: "success",
        title: "Infra Agent ran",
        body: `Approval ${res.approval_id.slice(0, 8)}… queued — open the inbox to review.`,
      });
      setRefreshTick((t) => t + 1);
    } catch (err) {
      toast.push({ kind: "error", title: "Infra Agent failed", body: String(err) });
    } finally {
      setRunning(false);
    }
  };

  const inboxHref = projectId ? `/p/${projectId}/approvals` : "/approvals";

  return (
    <div className="inline-flex items-center gap-3 text-xs">
      <span className="inline-flex items-center gap-1.5 text-muted-foreground">
        <Boxes
          className="h-3.5 w-3.5"
          style={{ color: "var(--color-agent-infra)" }}
        />
        Infra Agent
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
        title="Generate TF from a demo spec via the Infra Agent. Sandbox-validate, emit an approval to the inbox."
      >
        {running
          ? <Loader2 className="h-3.5 w-3.5 animate-spin" />
          : <Play className="h-3.5 w-3.5" />}
        Run agent
      </Button>
    </div>
  );
}
