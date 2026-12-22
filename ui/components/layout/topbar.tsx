import { Search, Bell, Moon, Sun, Command, HelpCircle, PanelLeftClose, PanelLeftOpen } from "lucide-react";
import { Button } from "../ui/button";
import { Tour, clearTourSeen } from "../ui/tour";
import { buildDemoTourSteps } from "../../lib/tour-steps";
import { useEffect, useState } from "react";
import { NotificationsPanel } from "../../features/notifications/NotificationsPanel";
import { useNotifications } from "../../features/notifications/notifications-store";
import { SearchPalette } from "../../features/search/SearchPalette";
import { ProjectChip } from "./ProjectChip";
import { ModeChip } from "./ModeChip";
import { UserMenu } from "./UserMenu";

export function Topbar({ onToggleSidebar, sidebarCollapsed }: { onToggleSidebar?: () => void; sidebarCollapsed?: boolean }) {
  const [dark, setDark] = useState(() =>
    typeof document !== "undefined" && document.documentElement.classList.contains("dark")
  );
  const [tourOpen, setTourOpen] = useState(false);
  const [inboxOpen, setInboxOpen] = useState(false);
  const [searchOpen, setSearchOpen] = useState(false);
  const { unread } = useNotifications();

  useEffect(() => {
    document.documentElement.classList.toggle("dark", dark);
  }, [dark]);

  // Global ⌘K / Ctrl+K toggles the federated search palette.
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if ((e.metaKey || e.ctrlKey) && (e.key === "k" || e.key === "K")) {
        e.preventDefault();
        setSearchOpen((o) => !o);
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, []);

  // Tour is opt-in only (via the help button). It must NOT auto-launch — its
  // legacy steps navigate to old routes and hijack the new home on first load.

  const launchTour = () => {
    clearTourSeen();
    setTourOpen(true);
  };

  return (
    <header className="h-14 border-b border-border bg-topbar sticky top-0 z-20 flex items-center px-6 gap-4">
      <Button
        variant="ghost"
        size="icon"
        onClick={onToggleSidebar}
        aria-label={sidebarCollapsed ? "Expand sidebar" : "Collapse sidebar"}
        title={sidebarCollapsed ? "Expand sidebar" : "Collapse sidebar"}
        className="-ml-2 shrink-0"
      >
        {sidebarCollapsed ? <PanelLeftOpen className="h-4 w-4" /> : <PanelLeftClose className="h-4 w-4" />}
      </Button>

      {/* Active-project chip — visible on every module so the "which
          project am I in?" thread doesn't get lost on navigation. */}
      <ProjectChip />

      {/* Persistent mode indicator — Build / Operate is now visible in
          the chrome at all times (was hidden inside the user menu). */}
      <ModeChip />

      <button
        type="button"
        onClick={() => setSearchOpen(true)}
        aria-label="Open search"
        className="flex-1 max-w-lg h-9 relative text-left rounded-md bg-secondary hover:bg-accent transition-colors"
      >
        <Search className="absolute left-3 top-1/2 -translate-y-1/2 h-4 w-4 text-muted-foreground" />
        <span className="block pl-9 pr-14 text-sm text-muted-foreground leading-9 truncate">Search modules, projects, architectures, resources…</span>
        <kbd className="absolute right-2 top-1/2 -translate-y-1/2 hidden md:inline-flex items-center gap-0.5 rounded border border-border bg-background px-1.5 py-0.5 text-[10px] font-mono text-muted-foreground">
          <Command className="h-2.5 w-2.5" /> K
        </kbd>
      </button>

      <div className="ml-auto flex items-center gap-3">
        {/* Backend live-ping. Polls `/api/health` every 30s — green
            when reachable, red when not. The 6/6 count maps to the
            six in-process agent modules: Architect (infra), Security,
            GitOps, L1 Ops, Quality (code-quality), Platform Engineer
            (matrix-ai). All run inside the same uvicorn process, so
            "backend up" === "all agents up" in this build. When the
            health endpoint stops responding, we down-count to 0/6. */}
        <AgentHealthPill />

        <div className="flex items-center gap-0.5">
          {/* Mode switch lives in the user menu (UserMenu dropdown). */}
          <Button variant="ghost" size="icon" onClick={launchTour} aria-label="Quick tour" title="Quick tour">
            <HelpCircle className="h-4 w-4" />
          </Button>
          <Button variant="ghost" size="icon" onClick={() => setDark(!dark)} aria-label="Toggle theme">
            {dark ? <Sun className="h-4 w-4" /> : <Moon className="h-4 w-4" />}
          </Button>
          <div className="relative">
            <Button
              variant="ghost"
              size="icon"
              aria-label="Notifications"
              className="relative"
              onClick={() => setInboxOpen((o) => !o)}
            >
              <Bell className="h-4 w-4" />
              {unread > 0 && (
                <span className="absolute top-1 right-1 min-w-3.5 h-3.5 px-1 rounded-full bg-status-fail text-white text-[9px] font-semibold leading-3.5 text-center">
                  {unread > 9 ? "9+" : unread}
                </span>
              )}
            </Button>
            <NotificationsPanel open={inboxOpen} onClose={() => setInboxOpen(false)} />
          </div>
          {/* User menu — replaces the bare /settings link. Settings +
              Admin now live inside this dropdown so they're reachable
              without putting them in the per-project sidebar. */}
          <UserMenu dark={dark} onToggleTheme={() => setDark(!dark)} />
        </div>
      </div>

      <Tour steps={buildDemoTourSteps()} open={tourOpen} onClose={() => setTourOpen(false)} />
      <SearchPalette open={searchOpen} onClose={() => setSearchOpen(false)} />
    </header>
  );
}


// ─────────────────────────────────────────────────────────────────
//  AgentHealthPill — live ping of /api/health every 30s.
//
//  All six "agents" in this build are in-process modules of the same
//  uvicorn backend (Architect / Security / GitOps / L1 Ops / Quality
//  / Platform Engineer). So the health story is binary: backend
//  reachable → 6 / 6, unreachable → 0 / 6. When a real per-agent
//  health endpoint ships, this hook switches to reading from that.
// ─────────────────────────────────────────────────────────────────

const TOTAL_AGENTS = 6;

function AgentHealthPill() {
  const [healthy, setHealthy] = useState<number | null>(null);

  useEffect(() => {
    let alive = true;
    const probe = async () => {
      try {
        const res = await fetch("/api/health", { cache: "no-store" });
        if (!alive) return;
        setHealthy(res.ok ? TOTAL_AGENTS : 0);
      } catch {
        if (alive) setHealthy(0);
      }
    };
    probe();
    const t = setInterval(probe, 30_000);
    return () => { alive = false; clearInterval(t); };
  }, []);

  const isUp = healthy != null && healthy === TOTAL_AGENTS;
  const isDown = healthy === 0;
  const dotColor =
    healthy === null   ? "var(--color-muted-foreground)"
    : isUp             ? "var(--brand-emerald)"
    : isDown           ? "var(--color-status-fail)"
                       : "var(--brand-fuchsia)";
  const label =
    healthy === null   ? "checking…"
    : isUp             ? `agents healthy · ${healthy} / ${TOTAL_AGENTS}`
    : isDown           ? `backend offline · 0 / ${TOTAL_AGENTS}`
                       : `degraded · ${healthy} / ${TOTAL_AGENTS}`;

  return (
    <span
      className="hidden sm:inline-flex items-center gap-1.5 text-xs"
      style={{ color: isUp ? "var(--color-muted-foreground)" : dotColor }}
      title={isUp ? "Backend reachable, all in-process agent modules responsive." : isDown ? "Backend not responding to /api/health." : "Live status check pending…"}
    >
      <span className="relative inline-flex h-2 w-2">
        {isUp && (
          <span
            className="absolute inline-flex h-full w-full rounded-full opacity-75 animate-subtle-pulse"
            style={{ background: dotColor }}
          />
        )}
        <span
          className="relative inline-flex rounded-full h-2 w-2"
          style={{ background: dotColor }}
        />
      </span>
      {label}
    </span>
  );
}
