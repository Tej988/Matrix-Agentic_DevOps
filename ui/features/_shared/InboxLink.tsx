// Slim inbox shortcut that lives in the ModuleShell headerRight slot.
// For surfaces whose corresponding agent backend doesn't exist yet
// (CI/CD, Quality, RCA, …) this is the lightweight bridge — no
// "Run agent" button, just a pending-count + link.
//
// Once an agent backend ships, that surface upgrades to the richer
// L1AgentBanner / InfraAgentBanner pattern with its own Run button.
import { useEffect, useState } from "react";
import { Link, useParams } from "react-router-dom";
import { Inbox } from "lucide-react";
import { listApprovals, type AgentId } from "../../lib/api/approvals";

export function InboxLink({
  agent,
  label,
  icon: Icon,
}: {
  agent?: AgentId;            // omit to show count across all agents
  label: string;              // e.g. "CI/CD Agent" or "Approval Inbox"
  icon: React.ComponentType<{ className?: string; style?: React.CSSProperties }>;
}) {
  const { projectId = "" } = useParams<{ projectId: string }>();
  const [pending, setPending] = useState<number | null>(null);

  useEffect(() => {
    let alive = true;
    listApprovals({ agent, status: "pending" })
      .then((rows) => { if (alive) setPending(rows.length); })
      .catch(() => { if (alive) setPending(null); });
    return () => { alive = false; };
  }, [agent]);

  const inboxHref = projectId
    ? agent
      ? `/p/${projectId}/approvals?agent=${agent}`
      : `/p/${projectId}/approvals`
    : "/approvals";

  // Identity colour comes from the agent token; for the "all agents"
  // case we fall back to the brand accent.
  const colorVar = agent ? `var(--color-agent-${agent})` : "var(--color-status-purple)";

  return (
    <div className="inline-flex items-center gap-3 text-xs">
      <span className="inline-flex items-center gap-1.5 text-muted-foreground">
        <Icon className="h-3.5 w-3.5" style={{ color: colorVar }} />
        {label}
      </span>
      <Link
        to={inboxHref}
        className="inline-flex items-center gap-1.5 text-muted-foreground hover:text-foreground transition-colors"
        title={`View ${label.toLowerCase()} approvals waiting on your decision`}
      >
        <Inbox className="h-3.5 w-3.5" />
        {pending === null
          ? "Inbox"
          : pending === 0
            ? "Inbox · zero pending"
            : `Inbox · ${pending} pending`}
      </Link>
    </div>
  );
}
