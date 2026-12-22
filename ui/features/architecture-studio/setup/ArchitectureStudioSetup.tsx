// Architecture Studio · First-run setup.
//
// Two opinionated steps end with the user landing on a populated
// canvas. The "Create with Matrix AI" path is the starred
// recommendation — it lets the LLM describe + seed a fresh project
// + architecture in one chain. The other paths cover users who
// already have a project or who want a deterministic kind-template.
import { useMemo, useState } from "react";
import { useNavigate } from "react-router-dom";
import {
  FolderOpen, Network, Plus, Sparkles, Wand2, type LucideIcon,
} from "lucide-react";

import {
  addArchitecture, createProject, setActiveArch, setActiveProjectId,
  useProjects, type Project,
} from "../../../lib/projects";
import { markModuleSetup } from "../../_shared/module-setup-state";
import {
  ModuleSetupShell, SetupOptionTile, type ModuleSetupStep,
} from "../../_shared/ModuleSetupShell";
import {
  buildArchitectureFromKind, ARCH_KINDS, type ArchitectureKind,
} from "../arch-templates";

type ProjectChoice =
  | { kind: "pick"; project: Project }
  | { kind: "create"; name: string; cloud: "azure" | "aws" | "gcp" }
  | { kind: "matrix-ai" };

type ArchChoice =
  | { kind: "blank"; name: string }
  | { kind: "template"; name: string; kind_: ArchitectureKind };

export function ArchitectureStudioSetup() {
  const navigate = useNavigate();
  const projects = useProjects();
  const [projectChoice, setProjectChoice] = useState<ProjectChoice | null>(null);
  const [archChoice, setArchChoice] = useState<ArchChoice | null>(null);
  const [createName, setCreateName] = useState("acme-fintech");
  const [createCloud, setCreateCloud] = useState<"azure" | "aws" | "gcp">("azure");
  const [archName, setArchName] = useState("Production landing zone");
  const [archKind, setArchKind] = useState<ArchitectureKind>("infrastructure");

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
            Where will this design live?
          </h2>
          <p className="text-[13px] text-muted-foreground max-w-md">
            Every architecture belongs to a project. Pick an existing one or
            create a new one — Matrix AI can name it from a one-line brief.
          </p>
        </header>

        <SetupOptionTile
          label="Create with Matrix AI"
          sub="Describe what you're building — Matrix AI chains project + starter architecture + IaC."
          icon={Sparkles}
          recommended
          selected={projectChoice?.kind === "matrix-ai"}
          onClick={() => {
            setProjectChoice({ kind: "matrix-ai" });
            setArchChoice(null);
          }}
        />

        {projects.length > 0 && (
          <div className="rounded-lg border border-border bg-card p-3">
            <div className="mb-2 text-[11px] font-medium uppercase tracking-wide text-muted-foreground">
              Open an existing project
            </div>
            <div className="flex flex-col gap-2">
              {projects.slice(0, 4).map((p) => (
                <button
                  key={p.id}
                  type="button"
                  onClick={() => {
                    setProjectChoice({ kind: "pick", project: p });
                    setArchChoice(null);
                  }}
                  className={[
                    "flex items-center gap-3 rounded-md border px-3 py-2 text-left transition-colors",
                    projectChoice?.kind === "pick" && projectChoice.project.id === p.id
                      ? "border-status-purple bg-status-purple/5"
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
            onClick={() =>
              setProjectChoice({ kind: "create", name: createName, cloud: createCloud })
            }
            className={[
              "flex w-full items-center gap-3 rounded-md border px-3 py-2 text-left transition-colors",
              projectChoice?.kind === "create"
                ? "border-status-purple bg-status-purple/5"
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
                placeholder="e.g. acme-fintech"
                className="rounded-md border border-border bg-background px-2.5 py-1.5 text-[13px] focus:border-status-purple focus:outline-none"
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
                        ? "border-status-purple text-status-purple bg-status-purple/10"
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

  // Step 2 — pick the architecture template / seed kind.
  const step2: ModuleSetupStep = useMemo(() => ({
    title: "Architecture",
    caption: "Seed the canvas",
    canContinue:
      projectChoice?.kind === "matrix-ai" ||
      (!!archChoice && archName.trim().length >= 1),
    body: (
      <div className="flex flex-col gap-4">
        <header className="flex flex-col gap-1">
          <h2 className="text-[22px] font-semibold tracking-tight">
            What does the canvas start as?
          </h2>
          <p className="text-[13px] text-muted-foreground max-w-md">
            Pick a starter template so you have something concrete to mutate
            — or let Matrix AI design one from your description.
          </p>
        </header>

        {projectChoice?.kind === "matrix-ai" ? (
          <div className="rounded-lg border border-status-purple/40 bg-status-purple/5 p-4">
            <div className="mb-1 inline-flex items-center gap-1.5 text-[11px] font-medium uppercase tracking-wide text-status-purple">
              <Sparkles className="h-3 w-3" /> Matrix AI will handle it
            </div>
            <p className="text-[13px] text-foreground">
              When you finish setup, the launcher opens with a Matrix AI prompt
              pre-loaded — describe what you're building and approve the chain
              (create project → seed architecture → open canvas).
            </p>
          </div>
        ) : (
          <>
            <input
              type="text"
              value={archName}
              onChange={(e) => setArchName(e.target.value)}
              placeholder="e.g. Production landing zone"
              className="rounded-md border border-border bg-background px-3 py-2 text-[13px] focus:border-status-purple focus:outline-none"
            />

            <SetupOptionTile
              label="Start empty"
              sub="A blank canvas — add VNets, subnets, and services by hand."
              icon={Network}
              selected={archChoice?.kind === "blank"}
              onClick={() => setArchChoice({ kind: "blank", name: archName })}
            />

            <div className="rounded-lg border border-border bg-card p-3">
              <div className="mb-2 text-[11px] font-medium uppercase tracking-wide text-muted-foreground">
                Seed from a template
              </div>
              <div className="grid grid-cols-2 gap-2">
                {ARCH_KINDS.map((k) => (
                  <button
                    key={k.id}
                    type="button"
                    onClick={() => {
                      setArchKind(k.id);
                      setArchChoice({ kind: "template", name: archName, kind_: k.id });
                    }}
                    className={[
                      "rounded-md border px-3 py-2 text-left transition-colors",
                      archChoice?.kind === "template" && archKind === k.id
                        ? "border-status-purple bg-status-purple/5"
                        : "border-border hover:border-foreground/30",
                    ].join(" ")}
                  >
                    <div className="text-[13px] font-medium">{k.label}</div>
                    <div className="mt-0.5 text-[11px] text-muted-foreground line-clamp-2">
                      {k.description}
                    </div>
                  </button>
                ))}
              </div>
            </div>
          </>
        )}
      </div>
    ),
  }), [projectChoice, archChoice, archName, archKind]);

  function complete() {
    // Matrix AI path: spin up a placeholder project so the user
    // has somewhere to land, then route to the launcher with a
    // prefilled prompt baked into URL state. Matrix AI then chains
    // create_architecture + add_* against this project.
    if (projectChoice?.kind === "matrix-ai") {
      const created = createProject("Untitled (Matrix AI)", "azure");
      markModuleSetup("architecture-studio", created.id, "completed");
      navigate("/matrix-ai");
      return;
    }

    // Deterministic path: either pick an existing project or create
    // one. In both cases we need the project + its first env so we
    // can drop a fresh architecture into it.
    let projectId: string;
    let envId: string;
    let cloud: "azure" | "aws" | "gcp";
    if (projectChoice?.kind === "pick") {
      const p = projectChoice.project;
      projectId = p.id;
      cloud = p.cloud;
      envId = p.environments[0]?.id ?? `env_${p.id}_dev`;
      setActiveProjectId(projectId);
    } else if (projectChoice?.kind === "create") {
      const created = createProject(projectChoice.name, projectChoice.cloud);
      projectId = created.id;
      cloud = created.cloud;
      envId = created.environments[0]?.id ?? `env_${created.id}_dev`;
    } else {
      // canContinue gating should prevent this; defensive return.
      return;
    }

    // Create the architecture per the user's archChoice.
    let archId: string;
    if (archChoice?.kind === "blank") {
      const a = addArchitecture(projectId, envId, archChoice.name || archName || "Architecture");
      archId = a.id;
    } else if (archChoice?.kind === "template") {
      const seeded = buildArchitectureFromKind(cloud, archChoice.kind_);
      const a = addArchitecture(projectId, envId, archChoice.name || archName || "Architecture", {
        kind: archChoice.kind_,
        arch: seeded,
      });
      archId = a.id;
    } else {
      // No arch choice but the project was picked — give them a
      // named blank canvas so they're not staring at zero arches.
      const a = addArchitecture(projectId, envId, archName || "Architecture");
      archId = a.id;
    }
    setActiveArch(projectId, envId, archId);
    markModuleSetup("architecture-studio", projectId, "completed");
    navigate(`/p/${projectId}/architecture`);
  }

  function skip() {
    // Mark skipped against the active project (or the first project,
    // or a workspace-scope marker if neither exists) so the gate
    // stops re-showing.
    const projectId =
      projectChoice?.kind === "pick" ? projectChoice.project.id :
      projects[0]?.id ?? "";
    markModuleSetup("architecture-studio", projectId || null, "skipped");
    // If they at least picked a project, route into it; otherwise
    // drop them on the project list.
    if (projectId) {
      setActiveProjectId(projectId);
      navigate(`/p/${projectId}/architecture`);
    } else {
      navigate("/projects");
    }
  }

  function exit() {
    navigate("/");
  }

  return (
    <ModuleSetupShell
      moduleId="architecture-studio"
      moduleLabel="Architecture Studio"
      icon={Wand2}
      accent="indigo"
      steps={[step1, step2]}
      onSkip={skip}
      onComplete={complete}
      onExit={exit}
    />
  );
}
