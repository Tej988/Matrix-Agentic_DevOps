// Magic Flow stepper — the horizontal "where am I in this project's
// lifecycle?" indicator that lives at the top of every project route.
//
// 7 lifecycle steps (Deploy Mode was retired 2026-06-25 — it was a
// sub-state of Infra Studio, not a real lifecycle stage, and got
// stuck showing "HERE" even after the project had deployed):
//   1. Plan Generated       ← plan.content has body
//   2. Plan Locked          ← plan.locked
//   3. Architecture Created ← at least one arch in any env
//   4. Architecture Locked  ← active arch is locked
//   5. Terraform Generated  ← iacGeneratedAt && hash matches
//   6. Approval             ← an approval row exists (server-side)
//   7. Deploy               ← apply executed
//
// Each step is one of:
//   • DONE     → green check, fully filled
//   • ACTIVE   → purple glow + pulse animation ("you are here")
//   • UPCOMING → muted outline
//
// Clicking a step routes to the relevant surface. The current step
// is computed deterministically from project + active-arch state so
// it stays in sync even when the user lands deep in a module.
import { useEffect, useMemo, useState } from "react";
import { useLocation, useNavigate, useParams } from "react-router-dom";
import {
  Check, FileText, Lock, Network, FileCode, Inbox, Rocket,
} from "lucide-react";
import type { LucideIcon } from "lucide-react";

import { getProject, useActiveProject } from "../../lib/projects";
import { listDeployments, type Deployment } from "../../lib/api/deployments";

type StepKey =
  | "plan-generated"
  | "plan-locked"
  | "arch-created"
  | "arch-locked"
  | "tf-generated"
  | "approval"
  | "deploy";

type StepState = "done" | "active" | "upcoming";

interface StepDef {
  key: StepKey;
  label: string;
  icon: LucideIcon;
  /** Where clicking the step takes the user. Tab param for AIWorkspace
   *  is appended where useful. */
  route: (projectId: string) => string;
}

const STEPS: StepDef[] = [
  { key: "plan-generated",  label: "Plan",            icon: FileText,  route: (id) => `/p/${id}?tab=planning` },
  { key: "plan-locked",     label: "Plan locked",     icon: Lock,      route: (id) => `/p/${id}?tab=planning` },
  { key: "arch-created",    label: "Architecture",    icon: Network,   route: (id) => `/p/${id}/architecture` },
  { key: "arch-locked",     label: "Arch locked",     icon: Lock,      route: (id) => `/p/${id}/architecture` },
  { key: "tf-generated",    label: "Terraform",       icon: FileCode,  route: (id) => `/p/${id}/infrastructure` },
  { key: "approval",        label: "Approval",        icon: Inbox,     route: (id) => `/p/${id}/approvals` },
  { key: "deploy",          label: "Deployed",        icon: Rocket,    route: (id) => `/p/${id}/approvals` },
];


export function ProjectFlowStepper() {
  const { projectId } = useParams<{ projectId: string }>();
  const navigate = useNavigate();
  const location = useLocation();
  // Subscribe to the project so the stepper recomputes when plan
  // locks, arch is created, TF is regenerated, etc. Falls back to
  // a direct lookup if useActiveProject's pointer is stale on the
  // very first render after a route switch.
  const liveProject = useActiveProject();
  const project = useMemo(() => {
    if (liveProject?.id === projectId) return liveProject;
    if (projectId) return getProject(projectId) ?? null;
    return null;
  }, [liveProject, projectId]);

  // Poll the backend for this project's deployments so the Approval +
  // Deploy steps reflect real state. Light poll while anything is in
  // flight; idle poll (15s) once the latest deployment hits a terminal
  // state — covers the "deploy completed in another tab" case.
  const [deployments, setDeployments] = useState<Deployment[]>([]);
  useEffect(() => {
    if (!projectId) return;
    let alive = true;
    const fetchOnce = () => listDeployments({ projectId })
      .then((d) => { if (alive) setDeployments(d); })
      .catch(() => { /* non-fatal */ });
    fetchOnce();
    const anyInFlight = deployments.some((d) =>
      d.status === "PENDING_APPROVAL" || d.status === "APPROVED" || d.status === "RUNNING",
    );
    const ms = anyInFlight ? 2_000 : 15_000;
    const id = setInterval(fetchOnce, ms);
    return () => { alive = false; clearInterval(id); };
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [projectId, deployments.length, deployments.map((d) => d.status).join(",")]);

  // Compute step states from project shape.
  const states = useMemo<Record<StepKey, StepState>>(() => {
    const allDone: Record<StepKey, StepState> = {
      "plan-generated": "upcoming",
      "plan-locked": "upcoming",
      "arch-created": "upcoming",
      "arch-locked": "upcoming",
      "tf-generated": "upcoming",
      "approval": "upcoming",
      "deploy": "upcoming",
    };
    if (!project) return allDone;
    const planHasContent = !!project.plan?.content?.trim();
    const planLocked = !!project.plan?.locked;
    const archs = project.environments.flatMap((e) => e.architectures);
    const hasArch = archs.length > 0;
    const lockedArch = archs.find((a) => a.locked);
    const anyArchHasTf = archs.some((a) => !!a.iacGeneratedAt);

    // Mark all completed steps. The 'active' is the FIRST upcoming
    // step (the one the user should do next).
    const next: Record<StepKey, StepState> = { ...allDone };
    if (planHasContent) next["plan-generated"] = "done";
    if (planLocked)     next["plan-locked"]    = "done";
    if (hasArch)        next["arch-created"]   = "done";
    if (lockedArch)     next["arch-locked"]    = "done";
    if (anyArchHasTf)   next["tf-generated"]   = "done";

    // Approval + Deploy lift off the backend Deployments view.
    // Latest deployment wins — multiple deploys per project are
    // counted once we see at least one of each terminal kind.
    const hasAnyDeployment = deployments.length > 0;
    const everApproved = deployments.some((d) =>
      d.status === "APPROVED" || d.status === "RUNNING" || d.status === "SUCCESS",
    );
    const everSucceeded = deployments.some((d) => d.status === "SUCCESS");
    if (hasAnyDeployment) next["approval"] = "done";    // approval row was at least created
    if (everApproved)    next["approval"]  = "done";    // belt-and-suspenders for naming clarity
    if (everSucceeded)   next["deploy"]    = "done";

    // Promote the first upcoming step to "active". Walk in order.
    for (const s of STEPS) {
      if (next[s.key] === "upcoming") {
        next[s.key] = "active";
        break;
      }
    }
    return next;
  }, [project, deployments]);

  if (!projectId || !project) return null;

  // Highlight the step the user is currently looking at, if it
  // corresponds to a step the route knows about. This is a softer
  // signal than "active" — used to draw a focus ring around the
  // step that matches the open module.
  const inRoute = STEPS.findIndex((s) =>
    matchesStep(s.key, location.pathname, location.search),
  );

  return (
    <div className="sticky top-14 z-10 bg-background/95 backdrop-blur supports-[backdrop-filter]:bg-background/75 border-b border-border">
      <div className="px-4 lg:px-6 py-2 overflow-x-auto">
        <ol className="flex items-center gap-1.5 min-w-max">
          {STEPS.map((step, i) => {
            const state = states[step.key];
            const focused = i === inRoute;
            return (
              <li key={step.key} className="flex items-center gap-1.5 shrink-0">
                <StepPill
                  step={step}
                  state={state}
                  focused={focused}
                  index={i + 1}
                  onClick={() => navigate(step.route(projectId))}
                />
                {i < STEPS.length - 1 && (
                  <span
                    aria-hidden
                    className="h-px w-4 sm:w-6"
                    style={{
                      background: state === "done"
                        ? "var(--color-status-pass)"
                        : "var(--color-border)",
                      opacity: state === "done" ? 0.8 : 0.5,
                    }}
                  />
                )}
              </li>
            );
          })}
        </ol>
      </div>
    </div>
  );
}


function StepPill({
  step, state, focused, index, onClick,
}: {
  step: StepDef;
  state: StepState;
  focused: boolean;
  index: number;
  onClick: () => void;
}) {
  const Icon = step.icon;
  const palette =
    state === "done"
      ? { bg: "color-mix(in oklab, var(--color-status-pass) 10%, transparent)",
          border: "color-mix(in oklab, var(--color-status-pass) 30%, transparent)",
          fg: "var(--color-status-pass)" }
      : state === "active"
        ? { bg: "color-mix(in oklab, var(--color-status-purple) 10%, transparent)",
            border: "var(--color-status-purple)",
            fg: "var(--color-status-purple)" }
        : { bg: "transparent",
            border: "var(--color-border)",
            fg: "var(--color-muted-foreground)" };
  return (
    <button
      type="button"
      onClick={onClick}
      title={
        state === "active"
          ? `Step ${index} · ${step.label} · You are here`
          : state === "done"
            ? `Step ${index} · ${step.label} · Done — click to revisit`
            : `Step ${index} · ${step.label} · Upcoming`
      }
      className={[
        "group relative inline-flex items-center gap-1.5 rounded-full border px-2.5 py-1 text-[11px] font-semibold tracking-[0.02em] transition-colors",
        focused ? "ring-1 ring-status-purple/50" : "",
      ].join(" ")}
      style={{
        background: palette.bg,
        borderColor: palette.border,
        color: palette.fg,
        boxShadow:
          state === "active"
            ? `0 0 0 3px color-mix(in oklab, var(--color-status-purple) 10%, transparent)`
            : undefined,
      }}
    >
      <span
        className="inline-flex h-4 w-4 items-center justify-center rounded-full shrink-0"
        style={{
          background: state === "done"
            ? "color-mix(in oklab, var(--color-status-pass) 18%, transparent)"
            : state === "active"
              ? "color-mix(in oklab, var(--color-status-purple) 18%, transparent)"
              : "transparent",
        }}
      >
        {state === "done"
          ? <Check className="h-3 w-3" />
          : state === "active"
            ? <Icon className="h-3 w-3 animate-pulse" />
            : <span className="text-[9px] font-bold">{index}</span>}
      </span>
      <span className="whitespace-nowrap">{step.label}</span>
      {state === "active" && (
        <span
          aria-hidden
          className="ml-0.5 text-[8.5px] font-bold uppercase tracking-[0.18em] px-1 py-px rounded"
          style={{
            background: "color-mix(in oklab, var(--color-status-purple) 16%, transparent)",
          }}
        >
          HERE
        </span>
      )}
    </button>
  );
}


/** Best-effort match between a route + a stepper step, so the step
 *  the user is currently viewing shows a focus ring. */
function matchesStep(key: StepKey, pathname: string, search: string): boolean {
  const params = new URLSearchParams(search);
  const tab = params.get("tab");
  if (key === "plan-generated" || key === "plan-locked") {
    return /\/p\/[^/]+($|\?)/.test(pathname) && (tab === "planning" || !tab);
  }
  if (key === "arch-created" || key === "arch-locked") {
    return pathname.includes("/architecture");
  }
  if (key === "tf-generated") {
    return pathname.includes("/infrastructure");
  }
  if (key === "approval" || key === "deploy") {
    return pathname.includes("/approvals");
  }
  return false;
}
