// Operations · First-run setup.
//
// Two opinionated steps for the Operate-mode headline module:
//   1. Project       — pick or create (same primitives as Arch Studio
//                      setup, with Matrix AI ★ recommended).
//   2. Ticket intake + on-call — wire a ServiceNow webhook URL +
//                      HMAC secret + engineer handle. Each field is
//                      optional; "Manual only / skip" is a valid
//                      finish state for users without ServiceNow.
//
// The autopilot path (Matrix AI ★) routes the user to the launcher
// with the right context loaded so the agent can chain
// portal.create_project + (future) ops.configure_intake.
import { useMemo, useState } from "react";
import { useNavigate } from "react-router-dom";
import {
  Bot, FolderOpen, Plus, Sparkles, Ticket as TicketIcon, UserRound,
} from "lucide-react";

import {
  createProject, setActiveProjectId,
  useProjects, type Project,
} from "../../../lib/projects";
import { markModuleSetup } from "../../_shared/module-setup-state";
import {
  ModuleSetupShell, SetupOptionTile, type ModuleSetupStep,
} from "../../_shared/ModuleSetupShell";
import { setOperationsConfig } from "./operations-setup-state";


type ProjectChoice =
  | { kind: "pick"; project: Project }
  | { kind: "create"; name: string; cloud: "azure" | "aws" | "gcp" }
  | { kind: "matrix-ai" };


export function OperationsSetup() {
  const navigate = useNavigate();
  const projects = useProjects();
  const [projectChoice, setProjectChoice] = useState<ProjectChoice | null>(null);
  const [createName, setCreateName] = useState("acme-platform-ops");
  const [createCloud, setCreateCloud] = useState<"azure" | "aws" | "gcp">("azure");
  // Step 2 form state — ticket source + on-call.
  const [servicenowUrl, setServicenowUrl] = useState("");
  const [servicenowSecret, setServicenowSecret] = useState("");
  const [onCallHandle, setOnCallHandle] = useState("");
  const [snEnabled, setSnEnabled] = useState(false);

  // Step 1 — pick or create a project.
  const step1: ModuleSetupStep = useMemo(() => ({
    title: "Project",
    caption: "Pick or create a project",
    canContinue: !!(
      (projectChoice?.kind === "pick") ||
      (projectChoice?.kind === "create" && createName.trim().length >= 2) ||
      projectChoice?.kind === "matrix-ai"
    ),
    body: (
      <div className="flex flex-col gap-4">
        <header className="flex flex-col gap-1">
          <h2 className="text-[22px] font-semibold tracking-tight">
            Which workspace does Operations watch?
          </h2>
          <p className="text-[13px] text-muted-foreground max-w-md">
            Tickets, incidents, and runbook execution all attach to a
            project. Pick one — or let Matrix AI bootstrap one for an
            existing ServiceNow instance.
          </p>
        </header>

        <SetupOptionTile
          label="Set up with Matrix AI"
          sub="Describe your incident inbox — Matrix AI provisions the project, scaffolds runbooks, and connects ServiceNow."
          icon={Sparkles}
          recommended
          selected={projectChoice?.kind === "matrix-ai"}
          onClick={() => setProjectChoice({ kind: "matrix-ai" })}
        />

        {projects.length > 0 && (
          <div className="rounded-lg border border-border bg-card p-3">
            <div className="mb-2 text-[11px] font-medium uppercase tracking-wide text-muted-foreground">
              Use an existing project
            </div>
            <div className="flex flex-col gap-2">
              {projects.slice(0, 4).map((p) => (
                <button
                  key={p.id}
                  type="button"
                  onClick={() => setProjectChoice({ kind: "pick", project: p })}
                  className={[
                    "flex items-center gap-3 rounded-md border px-3 py-2 text-left transition-colors",
                    projectChoice?.kind === "pick" && projectChoice.project.id === p.id
                      ? "border-emerald-500/50 bg-emerald-500/5"
                      : "border-border hover:border-foreground/30",
                  ].join(" ")}
                >
                  <FolderOpen className="h-4 w-4 text-muted-foreground shrink-0" />
                  <span className="flex-1 truncate text-[13px] font-medium">{p.name}</span>
                  <span className="text-[10.5px] uppercase tracking-wider text-muted-foreground">
                    {p.cloud}
                  </span>
                </button>
              ))}
            </div>
          </div>
        )}

        <div className="rounded-lg border border-border bg-card p-3">
          <button
            type="button"
            onClick={() => setProjectChoice({ kind: "create", name: createName, cloud: createCloud })}
            className={[
              "flex w-full items-center gap-3 rounded-md border px-3 py-2 text-left transition-colors",
              projectChoice?.kind === "create"
                ? "border-emerald-500/50 bg-emerald-500/5"
                : "border-border hover:border-foreground/30",
            ].join(" ")}
          >
            <Plus className="h-4 w-4 text-muted-foreground shrink-0" />
            <span className="text-[13px] font-medium">Create a new project</span>
          </button>
          {projectChoice?.kind === "create" && (
            <div className="mt-3 grid grid-cols-[1fr_auto] gap-2">
              <input
                type="text"
                value={createName}
                onChange={(e) => {
                  setCreateName(e.target.value);
                  setProjectChoice({ kind: "create", name: e.target.value, cloud: createCloud });
                }}
                placeholder="e.g. acme-platform-ops"
                className="rounded-md border border-border bg-background px-2.5 py-1.5 text-[13px] focus:border-status-purple/50 focus:outline-none"
              />
              <div className="flex gap-1">
                {(["azure", "aws", "gcp"] as const).map((c) => (
                  <button
                    key={c}
                    type="button"
                    onClick={() => {
                      setCreateCloud(c);
                      setProjectChoice({ kind: "create", name: createName, cloud: c });
                    }}
                    className={[
                      "rounded-md border px-2.5 py-1.5 text-[10.5px] font-bold uppercase tracking-wider transition-colors",
                      createCloud === c
                        ? "border-emerald-500 text-emerald-500 bg-emerald-500/10"
                        : "border-border text-muted-foreground hover:text-foreground",
                    ].join(" ")}
                  >
                    {c}
                  </button>
                ))}
              </div>
            </div>
          )}
        </div>
      </div>
    ),
  }), [projectChoice, projects, createName, createCloud]);

  // Step 2 — ticket source + on-call.
  const step2: ModuleSetupStep = useMemo(() => ({
    title: "Intake",
    caption: "Wire tickets + on-call",
    canContinue: true, // every field optional — manual-only is valid
    body: (
      <div className="flex flex-col gap-5">
        <header className="flex flex-col gap-1">
          <h2 className="text-[22px] font-semibold tracking-tight">
            Where do incidents come from?
          </h2>
          <p className="text-[13px] text-muted-foreground max-w-md">
            Wire ServiceNow (or any HMAC-signed webhook) so tickets
            flow into the Triage agent automatically. Or skip — you
            can still create tickets manually from the Incidents tab.
          </p>
        </header>

        {projectChoice?.kind === "matrix-ai" ? (
          <div className="rounded-lg border border-emerald-500/40 bg-emerald-500/5 p-4">
            <div className="mb-1 inline-flex items-center gap-1.5 text-[11px] font-medium uppercase tracking-wide text-emerald-400">
              <Bot className="h-3 w-3" /> Matrix AI will handle wiring
            </div>
            <p className="text-[13px] text-foreground">
              When you finish setup, the launcher opens preloaded with
              an ops-intake prompt — Matrix AI provisions the
              webhook URL, generates the HMAC secret, and posts setup
              instructions for your ServiceNow admin.
            </p>
          </div>
        ) : (
          <>
            {/* ServiceNow webhook block */}
            <div className="rounded-lg border border-border bg-card p-4">
              <label className="flex items-start gap-3 cursor-pointer">
                <input
                  type="checkbox"
                  checked={snEnabled}
                  onChange={(e) => setSnEnabled(e.target.checked)}
                  className="mt-1 h-4 w-4 accent-emerald-500"
                />
                <div className="flex flex-col flex-1">
                  <span className="text-[14px] font-medium inline-flex items-center gap-2">
                    <TicketIcon className="h-4 w-4 text-muted-foreground" />
                    Connect ServiceNow (HMAC webhook)
                  </span>
                  <span className="mt-0.5 text-[12px] text-muted-foreground">
                    POST incidents to Matrix; HMAC-SHA256 signed.
                  </span>
                </div>
              </label>
              {snEnabled && (
                <div className="mt-3 flex flex-col gap-2">
                  <div>
                    <label className="text-[10.5px] font-medium uppercase tracking-wider text-muted-foreground">
                      Webhook URL on Matrix
                    </label>
                    <input
                      type="text"
                      value={servicenowUrl}
                      onChange={(e) => setServicenowUrl(e.target.value)}
                      placeholder="https://matrix.<org>/api/it4it/intake/servicenow"
                      className="mt-1 w-full rounded-md border border-border bg-background px-2.5 py-1.5 text-[13px] font-mono focus:border-status-purple/50 focus:outline-none"
                    />
                  </div>
                  <div>
                    <label className="text-[10.5px] font-medium uppercase tracking-wider text-muted-foreground">
                      Shared HMAC secret
                    </label>
                    <input
                      type="text"
                      value={servicenowSecret}
                      onChange={(e) => setServicenowSecret(e.target.value)}
                      placeholder="paste-or-generate-a-32+-char-secret"
                      className="mt-1 w-full rounded-md border border-border bg-background px-2.5 py-1.5 text-[13px] font-mono focus:border-status-purple/50 focus:outline-none"
                    />
                    <button
                      type="button"
                      onClick={() => setServicenowSecret(randomSecret())}
                      className="mt-1.5 text-[11px] text-emerald-400 hover:text-emerald-300"
                    >
                      Generate one for me →
                    </button>
                  </div>
                </div>
              )}
            </div>

            {/* On-call block */}
            <div className="rounded-lg border border-border bg-card p-4">
              <div className="text-[14px] font-medium inline-flex items-center gap-2">
                <UserRound className="h-4 w-4 text-muted-foreground" />
                Who's the first on-call?
              </div>
              <p className="mt-0.5 text-[12px] text-muted-foreground">
                The Triage agent posts back to this handle when a
                production write needs human approval. Leave blank
                to skip until PagerDuty is wired.
              </p>
              <input
                type="text"
                value={onCallHandle}
                onChange={(e) => setOnCallHandle(e.target.value)}
                placeholder="e.g. @oncall or #sre-on-call"
                className="mt-3 w-full rounded-md border border-border bg-background px-2.5 py-1.5 text-[13px] font-mono focus:border-status-purple/50 focus:outline-none"
              />
            </div>
          </>
        )}
      </div>
    ),
  }), [projectChoice, snEnabled, servicenowUrl, servicenowSecret, onCallHandle]);

  function complete() {
    // Matrix AI path: spin up a placeholder project + route to the
    // launcher; Matrix AI handles the rest from there.
    if (projectChoice?.kind === "matrix-ai") {
      const created = createProject("acme-platform-ops", "azure");
      markModuleSetup("operations", created.id, "completed");
      navigate("/matrix-ai");
      return;
    }

    let projectId: string;
    if (projectChoice?.kind === "pick") {
      projectId = projectChoice.project.id;
      setActiveProjectId(projectId);
    } else if (projectChoice?.kind === "create") {
      const created = createProject(projectChoice.name, projectChoice.cloud);
      projectId = created.id;
    } else {
      return; // canContinue gates this — defensive
    }

    // Persist any wired bits. All optional; ``setOperationsConfig``
    // happily stores blank strings.
    setOperationsConfig(projectId, {
      servicenowUrl: snEnabled ? servicenowUrl.trim() : "",
      servicenowSecret: snEnabled ? servicenowSecret.trim() : "",
      onCallHandle: onCallHandle.trim(),
    });
    markModuleSetup("operations", projectId, "completed");
    navigate(`/p/${projectId}/operations`);
  }

  function skip() {
    const projectId =
      projectChoice?.kind === "pick" ? projectChoice.project.id :
      projects[0]?.id ?? "";
    markModuleSetup("operations", projectId || null, "skipped");
    if (projectId) {
      setActiveProjectId(projectId);
      navigate(`/p/${projectId}/operations`);
    } else {
      navigate("/projects");
    }
  }

  function exit() {
    navigate("/");
  }

  return (
    <ModuleSetupShell
      moduleId="operations"
      moduleLabel="Operations"
      icon={TicketIcon}
      accent="emerald"
      steps={[step1, step2]}
      onSkip={skip}
      onComplete={complete}
      onExit={exit}
    />
  );
}


/** Generate a 32-char URL-safe random string suitable for HMAC.
 *  Uses ``crypto.getRandomValues`` when available (every modern
 *  browser); falls back to ``Math.random`` strings for SSR safety. */
function randomSecret(): string {
  if (typeof crypto !== "undefined" && crypto.getRandomValues) {
    const bytes = new Uint8Array(24);
    crypto.getRandomValues(bytes);
    return Array.from(bytes).map((b) => b.toString(16).padStart(2, "0")).join("");
  }
  return Array.from({ length: 32 }, () =>
    Math.floor(Math.random() * 36).toString(36),
  ).join("");
}
