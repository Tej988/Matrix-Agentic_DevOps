// Post-login org + workspace picker.
//
// Renders the orgs the current user belongs to as cards, each card
// listing its workspaces. Picking a workspace sets the active selection
// and navigates the user into the app. Empty state (truly zero orgs)
// routes the user to the first-time onboarding wizard.
//
// Visually calmer than the login hero — this is a transitional screen,
// not a marketing moment. Soft gradient wash + centered card stack.
import { useNavigate, Navigate, useLocation } from "react-router-dom";
import { motion, useReducedMotion } from "framer-motion";
import {
  Activity,
  ArrowRight,
  Building2,
  ChevronRight,
  Crown,
  LogOut,
  Plus,
  Shield,
  Sparkles,
  Users,
} from "lucide-react";

import { signOut, useSession } from "../auth/auth-store";
import { Logo } from "../auth/Logo";
import {
  formatRelative,
  orgInitials,
  setActive,
  useOrgs,
  type Org,
  type OrgRole,
  type Workspace,
} from "./org-store";


export default function OrgSelector() {
  const session = useSession();
  const orgs = useOrgs();
  const navigate = useNavigate();
  const location = useLocation();
  const reduced = useReducedMotion();

  // If the user isn't signed in, bounce back to login. (AuthGate handles
  // this for app routes; OrgSelector is publicly routed at /select-org
  // so it can also be reached BY a logged-in user from the menu.)
  if (!session) {
    return <Navigate to="/login" replace state={{ from: location.pathname }} />;
  }

  const onPick = (orgId: string, workspaceId: string): void => {
    setActive(orgId, workspaceId);
    const dest = (location.state as { from?: string } | null)?.from ?? "/";
    navigate(dest);
  };

  const onSignOut = (): void => {
    signOut();
    navigate("/login");
  };

  return (
    <div className="min-h-screen w-full bg-background relative overflow-hidden">
      {/* Soft brand wash — calmer than the login hero */}
      <Backdrop reduced={!!reduced} />

      <div className="relative z-10 mx-auto flex min-h-screen max-w-2xl flex-col px-6 py-10">
        {/* Header — wordmark + greeting */}
        <header className="mb-10 flex items-center justify-between">
          <Logo size={28} wordmark />
          <button
            type="button"
            onClick={onSignOut}
            className="inline-flex items-center gap-1.5 rounded-md border border-border bg-card px-2.5 py-1.5 text-[12px] text-muted-foreground hover:text-foreground hover:border-foreground/30 transition-colors"
          >
            <LogOut className="h-3 w-3" />
            Sign out
          </button>
        </header>

        <motion.div
          initial={reduced ? false : { opacity: 0, y: 14 }}
          animate={{ opacity: 1, y: 0 }}
          transition={{ duration: 0.4, ease: [0.4, 0, 0.2, 1] }}
          className="mb-8"
        >
          <p className="text-xs font-medium uppercase tracking-wide text-status-purple">
            {firstNameFromSession(session.email, session.name)
              ? `Welcome back, ${firstNameFromSession(session.email, session.name)}`
              : "Welcome back"}
          </p>
          <h1 className="mt-1 text-3xl font-semibold tracking-tight">
            {orgs.length === 0
              ? "Let's get you started."
              : "Pick a workspace to continue."}
          </h1>
          <p className="mt-2 text-sm text-muted-foreground max-w-md">
            {orgs.length === 0
              ? "MATRIX is built for teams. Create your first organization to invite engineers and connect clouds."
              : "Your organisations and the workspaces inside them. Each workspace is a fresh slate of projects, agents, and infrastructure."}
          </p>
        </motion.div>

        {/* Body — orgs OR empty state */}
        {orgs.length === 0 ? (
          <EmptyState onCreate={() => navigate("/welcome")} />
        ) : (
          <motion.div
            initial={reduced ? false : { opacity: 0, y: 14 }}
            animate={{ opacity: 1, y: 0 }}
            transition={{ duration: 0.45, delay: 0.08, ease: [0.4, 0, 0.2, 1] }}
            className="flex flex-col gap-4"
          >
            {orgs.map((org) => (
              <OrgCard key={org.id} org={org} onPickWorkspace={(w) => onPick(org.id, w.id)} />
            ))}

            <button
              type="button"
              onClick={() => navigate("/welcome")}
              className="group flex items-center justify-center gap-2 rounded-lg border border-dashed border-border bg-transparent px-4 py-3 text-[13px] text-muted-foreground hover:text-foreground hover:border-foreground/30 transition-colors"
            >
              <Plus className="h-3.5 w-3.5" />
              Add another organization
            </button>
          </motion.div>
        )}

        {/* Footer — trust strip */}
        <footer className="mt-auto pt-10 flex items-center justify-between text-[11px] text-muted-foreground">
          <div className="inline-flex items-center gap-1.5">
            <Shield className="h-3 w-3" />
            Signed in as <span className="text-foreground">{session.email}</span>
            <span className="text-muted-foreground/70">
              {" · via "}
              {session.provider === "entra" ? "Microsoft" :
               session.provider === "google" ? "Google" :
               session.provider === "github" ? "GitHub" : "email"}
            </span>
          </div>
          <div className="flex items-center gap-3">
            <a className="hover:text-foreground transition-colors" href="https://status.matrix.dev">Status</a>
            <span className="h-0.5 w-0.5 rounded-full bg-muted-foreground/50" />
            <a className="hover:text-foreground transition-colors" href="mailto:security@matrix.dev">Security</a>
          </div>
        </footer>
      </div>
    </div>
  );
}


// ── Org card ─────────────────────────────────────────────────────


function OrgCard({
  org, onPickWorkspace,
}: { org: Org; onPickWorkspace: (w: Workspace) => void }) {
  const totalProjects = org.workspaces.reduce((acc, w) => acc + w.projectCount, 0);
  return (
    <div className="rounded-xl border border-border bg-card shadow-sm overflow-hidden">
      {/* Org header row */}
      <div className="flex items-start gap-3 p-4 border-b border-border bg-secondary/30">
        <div className="flex h-11 w-11 items-center justify-center rounded-md bg-gradient-to-br from-fuchsia-500/15 via-violet-500/15 to-indigo-500/15 ring-1 ring-status-purple/30 text-status-purple text-sm font-semibold tracking-tight">
          {orgInitials(org)}
        </div>
        <div className="flex-1 min-w-0">
          <div className="flex items-center gap-2 flex-wrap">
            <h2 className="text-[15px] font-semibold tracking-tight text-foreground truncate">
              {org.name}
            </h2>
            <RoleChip role={org.role} />
            <PlanChip plan={org.plan} />
          </div>
          <p className="mt-0.5 text-[12px] text-muted-foreground inline-flex items-center gap-3">
            <span className="inline-flex items-center gap-1">
              <Users className="h-3 w-3" />
              {org.workspaces.length} workspace{org.workspaces.length === 1 ? "" : "s"}
            </span>
            <span className="inline-flex items-center gap-1">
              <Activity className="h-3 w-3" />
              {totalProjects} project{totalProjects === 1 ? "" : "s"}
            </span>
          </p>
        </div>
      </div>

      {/* Workspaces */}
      <ul className="divide-y divide-border">
        {org.workspaces.map((w) => (
          <li key={w.id}>
            <button
              type="button"
              onClick={() => onPickWorkspace(w)}
              className="group w-full flex items-center gap-3 px-4 py-3.5 text-left hover:bg-secondary/40 transition-colors"
            >
              <div className="flex h-8 w-8 items-center justify-center rounded-md bg-secondary/60 ring-1 ring-border text-muted-foreground group-hover:text-foreground transition-colors">
                <Building2 className="h-3.5 w-3.5" />
              </div>
              <div className="flex-1 min-w-0">
                <div className="text-[14px] font-medium text-foreground truncate">{w.name}</div>
                <div className="text-[11.5px] text-muted-foreground truncate">
                  {w.description ? <>{w.description} · </> : null}
                  {w.projectCount} project{w.projectCount === 1 ? "" : "s"} · last active {formatRelative(w.lastActivityAt)}
                </div>
              </div>
              <ChevronRight className="h-4 w-4 text-muted-foreground group-hover:text-foreground transition-colors" />
            </button>
          </li>
        ))}
        <li>
          <button
            type="button"
            className="w-full flex items-center gap-2 px-4 py-2.5 text-[12px] text-muted-foreground hover:text-foreground transition-colors"
            // No real "create workspace" flow yet — drop into onboarding;
            // the wizard will handle workspace creation in the next commit.
            onClick={(e) => { e.preventDefault(); /* placeholder */ }}
          >
            <Plus className="h-3 w-3" />
            New workspace
          </button>
        </li>
      </ul>
    </div>
  );
}


function RoleChip({ role }: { role: OrgRole }) {
  const meta = roleMeta(role);
  return (
    <span className={"inline-flex items-center gap-1 rounded-full px-1.5 py-0.5 text-[10px] font-medium ring-1 " + meta.classes}>
      {meta.icon}
      {meta.label}
    </span>
  );
}
function roleMeta(role: OrgRole) {
  switch (role) {
    case "owner":
      return { label: "Owner", icon: <Crown className="h-2.5 w-2.5" />, classes: "bg-amber-500/10 text-amber-600 ring-amber-500/20 dark:text-amber-400" };
    case "admin":
      return { label: "Admin", icon: <Shield className="h-2.5 w-2.5" />, classes: "bg-status-purple/10 text-status-purple ring-status-purple/20" };
    case "member":
      return { label: "Member", icon: <Users className="h-2.5 w-2.5" />, classes: "bg-secondary text-muted-foreground ring-border" };
  }
}


function PlanChip({ plan }: { plan: Org["plan"] }) {
  if (plan === "free") {
    return (
      <span className="rounded-full bg-secondary px-1.5 py-0.5 text-[10px] font-medium text-muted-foreground ring-1 ring-border">
        Free
      </span>
    );
  }
  if (plan === "team") {
    return (
      <span className="rounded-full bg-status-info/10 px-1.5 py-0.5 text-[10px] font-medium text-status-info ring-1 ring-status-info/20">
        Team
      </span>
    );
  }
  return (
    <span className="rounded-full bg-gradient-to-r from-fuchsia-500/15 to-indigo-500/15 px-1.5 py-0.5 text-[10px] font-medium text-status-purple ring-1 ring-status-purple/30">
      Enterprise
    </span>
  );
}


// ── Empty state (zero orgs) ──────────────────────────────────────


function EmptyState({ onCreate }: { onCreate: () => void }) {
  return (
    <div className="rounded-xl border border-dashed border-border bg-card p-8 text-center">
      <div className="mx-auto flex h-12 w-12 items-center justify-center rounded-full bg-gradient-to-br from-fuchsia-500/15 via-violet-500/15 to-indigo-500/15 ring-1 ring-status-purple/30 text-status-purple">
        <Sparkles className="h-5 w-5" />
      </div>
      <h3 className="mt-4 text-base font-semibold tracking-tight">Create your first organization</h3>
      <p className="mt-1.5 text-[13px] text-muted-foreground max-w-sm mx-auto">
        Organizations group your workspaces, projects, and cloud connections.
        Set yours up in under a minute.
      </p>
      <button
        type="button"
        onClick={onCreate}
        className="mt-5 inline-flex items-center gap-1.5 rounded-md bg-status-purple hover:brightness-110 text-white text-sm font-medium px-4 py-2 transition-all shadow-sm shadow-status-purple/30"
      >
        Start onboarding
        <ArrowRight className="h-3.5 w-3.5" />
      </button>
    </div>
  );
}


// ── Decorative background ────────────────────────────────────────


function Backdrop({ reduced }: { reduced: boolean }) {
  return (
    <>
      {/* Soft brand wash — top-right */}
      <div
        aria-hidden
        className="absolute inset-0 pointer-events-none"
        style={{
          background:
            "radial-gradient(720px 540px at 80% 0%, rgba(168,85,247,0.10) 0%, rgba(168,85,247,0.02) 45%, transparent 75%)",
        }}
      />
      {/* Indigo wash — bottom-left */}
      <div
        aria-hidden
        className="absolute inset-0 pointer-events-none"
        style={{
          background:
            "radial-gradient(640px 480px at 12% 100%, rgba(37,99,235,0.10) 0%, rgba(37,99,235,0.02) 45%, transparent 75%)",
        }}
      />
      {!reduced && (
        <motion.div
          aria-hidden
          className="absolute inset-0 pointer-events-none"
          animate={{ opacity: [0.4, 0.7, 0.4] }}
          transition={{ duration: 8, repeat: Infinity, ease: "easeInOut" }}
          style={{
            background:
              "radial-gradient(500px 360px at 50% 30%, rgba(244,114,182,0.07) 0%, transparent 60%)",
          }}
        />
      )}
    </>
  );
}


// ── Helpers ──────────────────────────────────────────────────────


function firstNameFromSession(email: string, name: string): string {
  if (name) {
    const first = name.trim().split(/\s+/)[0];
    if (first) return first;
  }
  const local = email.split("@")[0] ?? "";
  const guess = local.split(/[._-]+/)[0] ?? "";
  return guess.charAt(0).toUpperCase() + guess.slice(1);
}
