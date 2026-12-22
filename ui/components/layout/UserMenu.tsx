// User menu — avatar/initials button in the topbar that opens a
// dropdown with identity + active workspace + actions.
//
// The identity header surfaces:
//   • Name + email + provider (Microsoft / Google / Enterprise SSO)
//   • Active organisation + workspace, with a "Switch organization"
//     affordance that drops the user back to the picker.
//
// Same hand-rolled popover pattern as ProjectChip + AI Architect FAB —
// no shared popover primitive yet.
import { useEffect, useRef, useState } from "react";
import { Link, useNavigate } from "react-router-dom";
import {
  Building2,
  Check,
  Compass,
  LifeBuoy,
  LogOut,
  Mail,
  Moon,
  Repeat,
  Settings,
  Sun,
  UserCog,
} from "lucide-react";

import { useSession, signOut, initialsFor } from "../../features/auth/auth-store";
import { useActive, clearActive } from "../../features/orgs/org-store";
import {
  setWorkspaceMode, useWorkspaceMode, type WorkspaceMode,
} from "../../features/orgs/workspace-mode";

export function UserMenu({ dark, onToggleTheme }: { dark: boolean; onToggleTheme: () => void }) {
  const navigate = useNavigate();
  const session = useSession();
  const { org, workspace } = useActive();
  const mode = useWorkspaceMode(workspace?.id);
  const [open, setOpen] = useState(false);
  const rootRef = useRef<HTMLDivElement>(null);

  // Outside-click close — same pattern ProjectChip uses.
  useEffect(() => {
    if (!open) return;
    const onDown = (e: MouseEvent) => {
      if (rootRef.current && !rootRef.current.contains(e.target as Node)) setOpen(false);
    };
    window.addEventListener("mousedown", onDown);
    return () => window.removeEventListener("mousedown", onDown);
  }, [open]);

  if (!session) return null;
  const initials = initialsFor(session);

  const onSignOut = () => {
    signOut();
    setOpen(false);
    navigate("/login");
  };

  const onSwitchOrg = () => {
    setOpen(false);
    // Clear the active selection so the picker shows all options
    // (otherwise it would auto-pass through for single-org users).
    clearActive();
    navigate("/select-org");
  };

  function pickMode(next: WorkspaceMode) {
    if (!workspace?.id || next === mode) return;
    setWorkspaceMode(workspace.id, next);
    setOpen(false);
    navigate(next === "operate" ? "/operations" : "/");
  }

  return (
    <div ref={rootRef} className="relative shrink-0">
      <button
        onClick={() => setOpen((o) => !o)}
        title={`Signed in as ${session.name} (${session.email})`}
        className="h-8 w-8 rounded-full bg-status-purple/15 text-status-purple text-[11px] font-semibold inline-flex items-center justify-center hover:bg-status-purple/25 transition-colors"
      >
        {initials}
      </button>

      {open && (
        <div className="absolute right-0 top-full mt-1 w-72 rounded-md border border-border bg-card shadow-xl z-30 overflow-hidden">
          {/* Identity header */}
          <div className="px-3 py-3 border-b border-border">
            <div className="text-sm font-semibold truncate">{session.name}</div>
            <div className="text-[11px] text-muted-foreground truncate inline-flex items-center gap-1">
              <Mail className="h-2.5 w-2.5" /> {session.email}
            </div>
            <div className="text-[10px] uppercase tracking-wider text-muted-foreground mt-1">
              via {providerLabel(session.provider)}
            </div>
          </div>

          {/* Active org + workspace + "Switch organization" */}
          {org && (
            <div className="px-3 py-3 border-b border-border bg-secondary/25">
              <div className="text-[10px] uppercase tracking-wider text-muted-foreground mb-1.5">
                Active workspace
              </div>
              <div className="flex items-start gap-2.5">
                <span className="mt-0.5 inline-flex h-7 w-7 items-center justify-center rounded-md bg-gradient-to-br from-fuchsia-500/15 via-violet-500/15 to-indigo-500/15 ring-1 ring-status-purple/30 text-status-purple text-[10px] font-semibold">
                  {org.name.slice(0, 2).toUpperCase()}
                </span>
                <div className="flex-1 min-w-0">
                  <div className="text-[13px] font-medium truncate">{org.name}</div>
                  <div className="text-[11px] text-muted-foreground truncate inline-flex items-center gap-1">
                    <Building2 className="h-2.5 w-2.5" />
                    {workspace?.name ?? "(no workspace)"}
                  </div>
                </div>
              </div>
              <button
                onClick={onSwitchOrg}
                className="mt-2 inline-flex items-center gap-1.5 rounded-md border border-border bg-card px-2 py-1 text-[11px] hover:border-status-purple/40 hover:text-status-purple transition-colors"
              >
                <Repeat className="h-3 w-3" />
                Switch organization
              </button>
            </div>
          )}

          {/* Workspace mode switch — the only place mode toggles live
              (per founder direction). Build / Operate are mutually
              exclusive; picking flips ``workspace.mode`` + routes the
              user to the mode-appropriate home. */}
          {workspace && (
            <div className="border-b border-border px-3 py-2.5">
              <div className="mb-1.5 text-[10px] font-medium uppercase tracking-[0.16em] text-muted-foreground">
                Workspace mode
              </div>
              <div className="grid grid-cols-2 gap-1.5">
                <button
                  onClick={() => pickMode("build")}
                  className={[
                    "inline-flex items-center justify-center gap-1.5 rounded-md border px-2 py-1.5 text-[11px] font-semibold uppercase tracking-[0.14em] transition-colors",
                    mode === "build"
                      ? "border-indigo-400 bg-indigo-500/10 text-indigo-300"
                      : "border-border text-muted-foreground hover:border-indigo-400/40 hover:text-foreground",
                  ].join(" ")}
                >
                  <Compass className="h-3 w-3" /> Build
                  {mode === "build" && <Check className="h-3 w-3 text-status-pass" />}
                </button>
                <button
                  onClick={() => pickMode("operate")}
                  className={[
                    "inline-flex items-center justify-center gap-1.5 rounded-md border px-2 py-1.5 text-[11px] font-semibold uppercase tracking-[0.14em] transition-colors",
                    mode === "operate"
                      ? "border-emerald-400 bg-emerald-500/10 text-emerald-300"
                      : "border-border text-muted-foreground hover:border-emerald-400/40 hover:text-foreground",
                  ].join(" ")}
                >
                  <LifeBuoy className="h-3 w-3" /> Operate
                  {mode === "operate" && <Check className="h-3 w-3 text-status-pass" />}
                </button>
              </div>
            </div>
          )}

          {/* Items */}
          <div className="py-1">
            <button onClick={() => { onToggleTheme(); }} className="w-full text-left px-3 py-1.5 flex items-center gap-2 text-xs hover:bg-accent">
              {dark ? <Sun className="h-3 w-3" /> : <Moon className="h-3 w-3" />}
              Switch to {dark ? "light" : "dark"} theme
            </button>
            <Link onClick={() => setOpen(false)} to="/settings" className="w-full text-left px-3 py-1.5 flex items-center gap-2 text-xs hover:bg-accent">
              <Settings className="h-3 w-3" /> Settings
            </Link>
            <Link onClick={() => setOpen(false)} to="/admin" className="w-full text-left px-3 py-1.5 flex items-center gap-2 text-xs hover:bg-accent">
              <UserCog className="h-3 w-3" /> Identity &amp; Admin
            </Link>
          </div>

          <div className="border-t border-border py-1">
            <button onClick={onSignOut} className="w-full text-left px-3 py-1.5 flex items-center gap-2 text-xs text-status-fail hover:bg-accent">
              <LogOut className="h-3 w-3" /> Sign out
            </button>
          </div>
        </div>
      )}
    </div>
  );
}


function providerLabel(p: "local" | "entra" | "saml" | "oidc" | "google" | "github"): string {
  switch (p) {
    case "entra":  return "Microsoft (Entra ID)";
    case "saml":   return "SAML SSO";
    case "oidc":   return "OIDC";
    case "google": return "Google";
    case "github": return "GitHub";
    case "local":  return "email";
  }
}
