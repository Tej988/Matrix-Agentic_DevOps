// OrgShell — the slim layout used at organization scope (the `/`
// project list + /settings + /admin). NO sidebar; no module nav.
// Topbar is a stripped-down variant: brand + user menu + theme +
// notifications + sign out (via UserMenu's dropdown). The project
// list is the body.
//
// Inside-project scope uses ProjectShell instead (Commit 3 of the
// nav restructure).
import { useEffect, useState } from "react";
import { Outlet } from "react-router-dom";
import { Link } from "react-router-dom";
import { Bell, HelpCircle, Moon, Sun, Sparkles, Search, Command } from "lucide-react";
import { Button } from "../ui/button";
import { UserMenu } from "./UserMenu";
import { Tour, clearTourSeen, hasSeenTour } from "../ui/tour";
import { buildDemoTourSteps } from "../../lib/tour-steps";
import { NotificationsPanel } from "../../features/notifications/NotificationsPanel";
import { useNotifications } from "../../features/notifications/notifications-store";
import { SearchPalette } from "../../features/search/SearchPalette";
// seedIfEmpty intentionally not imported — auto-seeding is disabled
// (see the firstRun useEffect below). Use window.matrix.seedReset()
// from the console if you need the demo data back.
import { listProjects } from "../../lib/projects";

export function OrgShell() {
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

  // First-run experience — auto-launch the tour for users who haven't
  // seen it. Sample-data seeding is OFF by default so new users land
  // on an empty workspace and create their first project explicitly
  // (no pre-populated demo projects called "payments-platform" or
  // "data-lakehouse" sitting in their list).
  //
  // The sample data is still available via the JS console
  // (`window.matrix.seedReset()`) for demo / screenshot purposes.
  useEffect(() => {
    if (hasSeenTour()) return;
    if (listProjects().length === 0) return;
    const t = setTimeout(() => setTourOpen(true), 400);
    return () => clearTimeout(t);
  }, []);

  // The WelcomeBanner (and anyone else) opens the tour by dispatching
  // a custom event — keeps tour state owned by this shell while
  // letting any child trigger it without prop-drilling.
  useEffect(() => {
    const open = () => { clearTourSeen(); setTourOpen(true); };
    window.addEventListener("matrix:start-tour", open as EventListener);
    return () => window.removeEventListener("matrix:start-tour", open as EventListener);
  }, []);

  return (
    <div className="min-h-screen flex flex-col">
      {/* Slim topbar — no sidebar toggle, no project chip. Brand on the
          left, search palette in the middle, action buttons + user
          menu on the right. */}
      <header className="h-14 border-b border-border bg-topbar sticky top-0 z-20 flex items-center px-6 gap-4">
        <Link to="/" className="flex items-center gap-2 shrink-0">
          <div className="h-8 w-8 rounded-md bg-primary text-primary-foreground flex items-center justify-center">
            <Sparkles className="h-4 w-4" />
          </div>
          <div className="hidden sm:flex flex-col leading-tight">
            <div className="text-sm font-semibold">Matrix</div>
            <div className="text-[10px] text-muted-foreground">AI-native autonomous platform engineering</div>
          </div>
        </Link>

        <button
          type="button"
          onClick={() => setSearchOpen(true)}
          aria-label="Open search"
          className="flex-1 max-w-lg h-9 relative text-left rounded-md bg-secondary hover:bg-accent transition-colors"
        >
          <Search className="absolute left-3 top-1/2 -translate-y-1/2 h-4 w-4 text-muted-foreground" />
          <span className="block pl-9 pr-14 text-sm text-muted-foreground leading-9 truncate">Search projects, modules…</span>
          <kbd className="absolute right-2 top-1/2 -translate-y-1/2 hidden md:inline-flex items-center gap-0.5 rounded border border-border bg-background px-1.5 py-0.5 text-[10px] font-mono text-muted-foreground">
            <Command className="h-2.5 w-2.5" /> K
          </kbd>
        </button>

        <div className="ml-auto flex items-center gap-0.5">
          {/* Mode switch lives in the user menu only (per founder
              direction). Topbar + sidebar pills are intentionally
              gone — one place, no duplication. */}
          <Button variant="ghost" size="icon" onClick={() => { clearTourSeen(); setTourOpen(true); }} aria-label="Quick tour">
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
          <UserMenu dark={dark} onToggleTheme={() => setDark(!dark)} />
        </div>
      </header>

      <main className="flex-1 overflow-x-hidden">
        <Outlet />
      </main>

      <Tour steps={buildDemoTourSteps()} open={tourOpen} onClose={() => setTourOpen(false)} />
      <SearchPalette open={searchOpen} onClose={() => setSearchOpen(false)} />
    </div>
  );
}
