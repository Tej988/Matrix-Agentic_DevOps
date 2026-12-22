// Cloud Assessment · First-run setup.
//
// Two opinionated steps + an emerald (Operate-mode) accent:
//   1. Project       — pick or create (same primitives as the other
//                      setup screens). ★ Matrix AI recommendation.
//   2. Scan scope    — Inventory only / Inventory + findings / Full
//                      assess (inventory + findings + Terraform
//                      codification). Drives the default scope
//                      preselected in the Scans tab afterwards.
//
// The actual cloud-credential capture (SP / access key / OIDC)
// happens in the Connections tab once the user lands there — this
// setup just bootstraps the project + scan-scope preference.
import { useMemo, useState } from "react";
import { useNavigate } from "react-router-dom";
import {
  Boxes, Cloud, FileCode, FolderOpen, Plus, ScanLine, Sparkles,
} from "lucide-react";

import {
  createProject, setActiveProjectId, useProjects, type Project,
} from "../../../lib/projects";
import { markModuleSetup } from "../../_shared/module-setup-state";
import {
  ModuleSetupShell, SetupOptionTile, type ModuleSetupStep,
} from "../../_shared/ModuleSetupShell";
import { setCloudAssessmentConfig, type ScanScope } from "./cloud-assessment-setup-state";


type ProjectChoice =
  | { kind: "pick"; project: Project }
  | { kind: "create"; name: string; cloud: "azure" | "aws" | "gcp" }
  | { kind: "matrix-ai" };


export function CloudAssessmentSetup() {
  const navigate = useNavigate();
  const projects = useProjects();
  const [projectChoice, setProjectChoice] = useState<ProjectChoice | null>(null);
  const [createName, setCreateName] = useState("acme-landing-zone");
  const [createCloud, setCreateCloud] = useState<"azure" | "aws" | "gcp">("azure");
  const [scope, setScope] = useState<ScanScope>("inventory-and-findings");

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
            Which workspace will hold the scan results?
          </h2>
          <p className="text-[13px] text-muted-foreground max-w-md">
            Connections, inventory, and findings all attach to a
            project. Pick one — or let Matrix AI bootstrap a
            project ready for cloud onboarding.
          </p>
        </header>

        <SetupOptionTile
          label="Set up with Matrix AI"
          sub="Describe your environment — Matrix AI provisions the project, suggests scan scope, and points you at the right Connections form."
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
                placeholder="e.g. acme-landing-zone"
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

  const step2: ModuleSetupStep = useMemo(() => ({
    title: "Scope",
    caption: "Pick your scan scope",
    canContinue: true,
    body: (
      <div className="flex flex-col gap-4">
        <header className="flex flex-col gap-1">
          <h2 className="text-[22px] font-semibold tracking-tight">
            How deep should the scan go?
          </h2>
          <p className="text-[13px] text-muted-foreground max-w-md">
            Start narrow — broaden later. All scans are read-only;
            no resource is created or modified in your cloud.
          </p>
        </header>

        <SetupOptionTile
          label="Inventory only"
          sub="Enumerate compute, networking, storage. Fast, no findings or scoring."
          icon={Boxes}
          selected={scope === "inventory-only"}
          onClick={() => setScope("inventory-only")}
        />

        <SetupOptionTile
          label="Inventory + findings"
          sub="Add CAF / WAF / CIS findings on top of the inventory — security gaps, drift, cost flags."
          icon={ScanLine}
          recommended
          selected={scope === "inventory-and-findings"}
          onClick={() => setScope("inventory-and-findings")}
        />

        <SetupOptionTile
          label="Full assess + Terraform codification"
          sub="Inventory + findings + Terraform import for click-ops resources. Heaviest scan; surfaces what you can codify."
          icon={FileCode}
          selected={scope === "full-assess"}
          onClick={() => setScope("full-assess")}
        />
      </div>
    ),
  }), [scope]);

  function complete() {
    if (projectChoice?.kind === "matrix-ai") {
      const created = createProject("acme-landing-zone", "azure");
      setCloudAssessmentConfig(created.id, scope);
      markModuleSetup("cloud-assessment", created.id, "completed");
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
      return;
    }

    setCloudAssessmentConfig(projectId, scope);
    markModuleSetup("cloud-assessment", projectId, "completed");
    // Land users on the Connections tab — the actual cloud-credential
    // capture happens there. The scan-scope preference is read by
    // ScansView when the user kicks off the first scan.
    navigate(`/p/${projectId}/cloud-assessment`);
  }

  function skip() {
    const projectId =
      projectChoice?.kind === "pick" ? projectChoice.project.id :
      projects[0]?.id ?? "";
    markModuleSetup("cloud-assessment", projectId || null, "skipped");
    if (projectId) {
      setActiveProjectId(projectId);
      navigate(`/p/${projectId}/cloud-assessment`);
    } else {
      navigate("/projects");
    }
  }

  function exit() {
    navigate("/");
  }

  return (
    <ModuleSetupShell
      moduleId="cloud-assessment"
      moduleLabel="Cloud Assessment"
      icon={Cloud}
      accent="emerald"
      steps={[step1, step2]}
      onSkip={skip}
      onComplete={complete}
      onExit={exit}
    />
  );
}
