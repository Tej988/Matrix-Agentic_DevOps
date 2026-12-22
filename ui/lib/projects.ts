// Lightweight client-side project store (localStorage). Each project is bound
// to ONE cloud (azure/aws/gcp); Architecture Studio scopes its catalog + the
// generated architecture to that cloud. In production this is the `project`
// entity in the backend (docs/redesign/08-data-model.md); the shape matches.
import { useEffect, useState } from "react";
import type { Cloud, NetworkArchitecture } from "../components/arch-editor/types";
// Cascade-cleanup imports for removeProject — these stores key by archId /
// projectId and would otherwise leave orphaned localStorage state behind.
import { discardAllIacEdits } from "./api/iac-edits";
import { readStagedIacBundle, clearStagedIacBundle } from "./api/infra-composer";

export type { Cloud };

export type ProjectStatus = "draft" | "generating" | "ready";

/** Infrastructure-as-Code target. Native IaC differs per cloud — Terraform is
 *  the only cross-cloud option; ARM is Azure-native, CloudFormation is AWS-native,
 *  Deployment Manager is GCP-native. */
export type IacFormat = "terraform" | "arm" | "cloudformation" | "deployment-manager";

/** Environment target — drives default scope + scaffolding decisions. */
export type EnvType = "poc" | "dev" | "staging" | "production";

/** Service scope — how much the planner adds beyond what the user named. */
export type ServiceScope = "minimal" | "recommended" | "enterprise";

/** Networking posture — public / single VNet / hub-spoke private. */
export type NetworkingScope = "none" | "basic" | "advanced";

/** Planning mode (POC speed vs CAF / Well-Architected depth). */
export type PlanMode = "quick" | "best-practice";

/** Requirements collected before the detailed plan is drafted.
 *
 *  v2 schema: the first five free-text fields stay for back-compat
 *  (older locked plans round-trip cleanly + free-text override
 *  remains possible from advanced UIs). The new typed fields drive
 *  the dropdown-controlled Planning UI and are what the generator
 *  obeys when ``strictMode`` is true. When the typed fields are
 *  absent, the generator falls back to the free-text heuristics so
 *  existing data keeps working. */
export interface PlanRequirements {
  workloads: string;
  compliance: string;
  regions: string;
  scale: string;
  constraints: string;
  /** Dropdown-controlled environment target. */
  envType?: EnvType;
  /** Dropdown-controlled service-scope policy. */
  scope?: ServiceScope;
  /** Dropdown-controlled networking posture. */
  networking?: NetworkingScope;
  /** Dropdown-controlled planning mode (quick vs best-practice). */
  mode?: PlanMode;
  /** Toggle — true means "do not add anything I didn't ask for". */
  multiEnv?: boolean;
  /** Strict mode — when true, the generator MUST honour exactly what
   *  is in the dropdowns and add NO supporting services beyond what
   *  the user named (overrides scope inference). */
  strictMode?: boolean;
  /** Selected region (canonical name per cloud). When set, regions
   *  string above is derived from this + multiEnv. */
  region?: string;
}

/** The Claude-plan-style project plan: the user states an objective, the AI
 *  helps build a detailed editable plan, then it's LOCKED to move on to the
 *  Architecture Studio (which is generated from this plan). */
export interface ProjectPlan {
  /** What the user wants to build (the seed prompt). */
  objective: string;
  /** Structured requirements (AI pre-filled, user-editable). */
  requirements: PlanRequirements;
  /** AI-generated, user-editable detailed plan (markdown). */
  content: string;
  locked: boolean;
  updatedAt: string;
  lockedAt?: string;
  /** LLM-extracted services + topology + envs from the objective.
   *  Populated when the user generates the plan via the AI extractor.
   *  Drives `planToPrompt` to encode services as a tag block so the
   *  canvas's `sample-arch.ts` can use the LLM's placement decisions
   *  directly (instead of re-running the keyword regex). Optional —
   *  legacy plans without it fall back to the regex path. */
  extraction?: PlanExtraction;
}

/** Mirror of the backend's `ServiceExtraction` schema, stored on
 *  the locked plan so the canvas can consume it deterministically. */
export interface PlanExtraction {
  services: Array<{
    name: string;
    category: string;
    placement: "hub" | "spoke" | "either" | "standalone";
    environments: string[];
    count: number;
    reason: string;
  }>;
  topology_hint: "hub-spoke" | "single-vnet" | "public" | "unspecified";
  detected_environments: string[];
  /** DR region when the LLM extracted one from the brief. Empty when
   *  the user didn't ask for DR. */
  dr_region?: string;
  notes: string;
}

/** Free-form canvas decoration (Figma/Brainboard-style): sticky text notes,
 *  logos/images, and shapes. Movable + resizable + editable, layered over the
 *  generated topology. Persisted per-architecture. */
export interface CanvasAnnotation {
  id: string;
  type: "text" | "image" | "shape" | "icon";
  x: number;
  y: number;
  width: number;
  height: number;
  text?: string;     // text/shape label
  src?: string;      // image/logo URL or data URI
  color?: string;    // accent (shape bg / text color)
  /** D4 — geometric shape kind for type='shape'. Defaults to 'rect'. */
  shape?: "rect" | "rounded" | "ellipse" | "diamond" | "triangle" | "hexagon" | "parallelogram" | "cylinder" | "cloud" | "sticky" | "arrow" | "line";
  /** D4 — lucide-react icon name for type='icon'. Resolved at render time. */
  icon?: string;
}

/** IaC binary the architecture is provisioned with. Terraform / OpenTofu use
 *  HCL; the cloud-native targets ship their own toolchains. */
export type IacBinary = "terraform" | "opentofu" | "pulumi";

/** Remote state backend where the IaC state file is stored. */
export type BackendKind = "matrix" | "azurerm" | "s3" | "gcs" | "local";

/** Scoped settings for an architecture — mirrors the Brainboard
 *  Organization → Project → Environment → Architecture inheritance model.
 *  Persisted per-architecture; drives the GitOps publish (PR) flow and the
 *  generated IaC backend block. All fields optional → inherit a default. */
export interface ArchSettings {
  /** Infrastructure-as-Code toolchain + pinned version. */
  iacBinary?: IacBinary;
  iacVersion?: string;        // "latest" | "1.9.x" | …
  /** Remote-state backend + the state-file path (supports template variables
   *  like {project_id}/{environment_id}/{architecture_id}.tfstate). */
  backend?: BackendKind;
  storageKey?: string;
  /** Pull-request settings for the GitOps publish flow. */
  gitProvider?: string;       // github | gitlab | bitbucket | azure-devops
  gitRepository?: string;
  gitSubfolder?: string;      // "" = repo root
  targetBranch?: string;      // default "main"
  sourceBranchPrefix?: string;// default "matrix"
  includedFiles?: string[];   // file paths to include in the PR
}

/** Architecture kind — drives the seed template + sidebar grouping
 *  ("Infrastructure", "Data & AI", "DevOps CI/CD", "Monitoring", "Security").
 *  Optional for back-compat: pre-existing architectures default to
 *  "infrastructure" implicitly. See features/architecture-studio/arch-templates.ts. */
export type ArchitectureKind =
  | "blank"
  | "infrastructure" | "data" | "cicd" | "monitoring" | "security";

/** A snapshot of the canvas at a moment in time (A5 — version history).
 *  Stored alongside the architecture in localStorage; capped at 25 per
 *  architecture to bound size. */
export interface ArchSnapshot {
  id: string;
  ts: string;
  summary: string;          // one-line auto-summary (e.g. "+1 service, -1 subnet")
  arch: NetworkArchitecture;
}

/** A single diagram within an environment (e.g. "Infrastructure", "DevOps",
 *  "Security", "Data & AI", "Storage"). Holds its own canvas + layout + IaC. */
export interface Architecture {
  id: string;
  name: string;
  kind?: ArchitectureKind;
  arch: NetworkArchitecture | null;
  /** Chronological snapshot log (newest first). Optional for back-compat. */
  history?: ArchSnapshot[];
  /** User-moved canvas node positions, keyed by react-flow node id. */
  layout?: Record<string, { x: number; y: number }>;
  /** Free-form notes / logos / shapes drawn on the canvas. */
  annotations?: CanvasAnnotation[];
  /** Per-architecture IaC target; falls back to the project default. */
  iacFormat?: IacFormat;
  /** Scoped IaC / backend / pull-request settings (Brainboard-style). */
  settings?: ArchSettings;
  /** Seed prompt this architecture was generated from. */
  prompt?: string;
  /** ISO timestamp of the last explicit Terraform regeneration in
   *  Infra Studio. Combined with ``iacArchHash`` to drive the TF
   *  lifecycle state (in-sync / outdated / not-generated). */
  iacGeneratedAt?: string;
  /** Hash of the architecture at the moment Terraform was last
   *  regenerated. When the live hash differs from this, the TF is
   *  considered outdated and the user must regenerate before Deploy
   *  or Push to Git fires. */
  iacArchHash?: string;
  /** Architecture lock — symmetric to plan.locked. When true, the
   *  canvas is read-only and the deployment flow opens. Set via
   *  the 'Lock Architecture' CTA in the Studio. */
  locked?: boolean;
  /** ISO timestamp when the architecture was locked. */
  lockedAt?: string;
  /** Chosen deployment mode. Set by the user from the Deployment
   *  Mode picker in Infra Studio. Drives which downstream UI fires
   *  (push to git → GitOps Hub vs direct → SP credential capture). */
  deploymentMode?: "git" | "infra-agent";
  createdAt: string;
  updatedAt: string;
}

/** An environment (Dev/QA/Staging/Prod/… — user-defined) containing diagrams. */
export interface Environment {
  id: string;
  name: string;
  architectures: Architecture[];
  createdAt: string;
}

export interface Project {
  id: string;
  name: string;
  cloud: Cloud;
  /** Chosen IaC target for generation/export. Defaults to "terraform". */
  iacFormat?: IacFormat;
  /** Governance metadata captured at creation (enterprise provisioning rules). */
  owner?: string;
  dataClass?: string;   // public | internal | confidential | restricted
  compliance?: string;  // none | SOC 2 | PCI-DSS | HIPAA | GDPR
  region?: string;
  /** AI-assisted project plan; must be locked before the Architecture Studio. */
  plan?: ProjectPlan;
  /** Environments → architectures (the Brainboard-style hierarchy). */
  environments: Environment[];
  status: ProjectStatus;
  /** Soft-delete flag. Archived projects are hidden from the default
   *  OrgHome list and excluded from listProjects() unless the caller
   *  asks for them via `{ includeArchived: true }`. Hard delete is a
   *  separate, irreversible action (removeProject). */
  archived?: boolean;
  archivedAt?: string;
  /** Cloud-connect connection id (from /api/cloud-connect/connections)
   *  — pinned to this project so 'Deploy via Infra Agent' fires with
   *  real SP credentials instead of the backend's default sandbox
   *  subscription. Captured via the CloudConnectionModal the first
   *  time the user clicks Deploy. */
  cloudConnectionId?: string;
  createdAt: string;
  updatedAt: string;
  // ── Legacy single-arch fields (kept optional for migration/back-compat) ──
  prompt?: string;
  arch?: NetworkArchitecture | null;
  layout?: Record<string, { x: number; y: number }>;
}

/** Default architecture names offered when adding a diagram to an environment. */
export const ARCHITECTURE_PRESETS = ["Infrastructure", "DevOps", "Security", "Data & AI", "Storage", "Enterprise"];

const LKEY = "mado.projects.v1";
const AKEY = "mado.activeProject.v1";
const SKEY = "mado.activeArch.v1"; // JSON { environmentId, architectureId }

type Listener = () => void;
const listeners = new Set<Listener>();
const emit = () => listeners.forEach((l) => l());

const rid = (p: string) => p + "_" + Math.random().toString(36).slice(2, 10);

/** Bring any legacy (pre-environments) project into the new shape, losslessly.
 *  IDs are DETERMINISTIC (derived from the project id) so repeated reads return
 *  identical ids — never `Math.random()` inside read(), which would churn object
 *  identity every call and can drive render loops. */
function migrateProject(p: Project): Project {
  if (Array.isArray(p.environments)) return p;
  const now = p.updatedAt || new Date().toISOString();
  const architectures: Architecture[] = [];
  if (p.arch) {
    architectures.push({
      id: `arch_${p.id}_infra`, name: "Infrastructure", arch: p.arch, layout: p.layout,
      iacFormat: p.iacFormat, prompt: p.prompt, createdAt: p.createdAt || now, updatedAt: now,
    });
  }
  return {
    ...p,
    environments: [{ id: `env_${p.id}_dev`, name: "Development", architectures, createdAt: p.createdAt || now }],
  };
}

function rawRead(): Project[] {
  const raw = localStorage.getItem(LKEY);
  if (!raw) return [];
  try {
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed) ? (parsed as Project[]) : [];
  } catch {
    // Corrupted JSON: back it up rather than discard, so a later write can't
    // silently overwrite recoverable data with an empty list.
    try { localStorage.setItem(LKEY + ".corrupt." + Date.now(), raw); } catch {}
    return [];
  }
}
function read(): Project[] {
  return rawRead().map(migrateProject);
}
function write(ps: Project[]) {
  try {
    localStorage.setItem(LKEY, JSON.stringify(ps));
  } catch (err) {
    // Quota/serialization failure: keep the previous persisted state intact and
    // surface the problem instead of dropping projects.
    console.error("Failed to persist projects (storage quota?):", err);
    return; // do not emit — in-memory readers stay consistent with what's stored
  }
  emit();
}

// One-time upgrade of stored data to the environments shape (no data loss).
try {
  const raw = rawRead();
  if (raw.some((p) => !Array.isArray(p.environments))) write(raw.map(migrateProject));
} catch { /* non-fatal */ }

export interface ListProjectsOpts {
  /** When true, archived projects are included alongside active ones.
   *  Default false — most surfaces never want to see archived work. */
  includeArchived?: boolean;
}
export function listProjects(opts: ListProjectsOpts = {}): Project[] {
  const all = read().sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));
  return opts.includeArchived ? all : all.filter((p) => !p.archived);
}
export function getProject(id: string): Project | undefined {
  return read().find((p) => p.id === id);
}
export interface ProjectInit {
  iacFormat?: IacFormat;
  owner?: string;
  dataClass?: string;
  compliance?: string;
  region?: string;
}
export function createProject(name: string, cloud: Cloud, init: ProjectInit = {}): Project {
  const now = new Date().toISOString();
  const id = rid("prj");
  const p: Project = {
    id,
    name: name.trim() || "Untitled project",
    cloud,
    iacFormat: init.iacFormat ?? "terraform",
    owner: init.owner,
    dataClass: init.dataClass,
    compliance: init.compliance,
    region: init.region,
    environments: [{ id: `env_${id}_dev`, name: "Development", architectures: [], createdAt: now }],
    status: "draft",
    createdAt: now,
    updatedAt: now,
  };
  write([p, ...read()]);
  setActiveProjectId(p.id);
  return p;
}
export function updateProject(id: string, patch: Partial<Project>): void {
  write(read().map((p) => (p.id === id ? { ...p, ...patch, updatedAt: new Date().toISOString() } : p)));
}
/** Explicit rename helper. Trims; ignores an empty new name so the modal
 *  doesn't need to guard the field itself. Goes through updateProject so
 *  the updatedAt stamp is consistent. */
export function renameProject(id: string, name: string): void {
  const trimmed = name.trim();
  if (!trimmed) return;
  updateProject(id, { name: trimmed });
}
/** Soft-archive a project. Reversible (see `unarchiveProject`); the
 *  project disappears from the default OrgHome list but cascades and
 *  references stay intact, so an unarchive restores the prior state
 *  with zero data loss. Active-project pointer is cleared if it was
 *  pointing at the archived id (so the topbar chip doesn't reference
 *  an archived project). */
export function archiveProject(id: string): void {
  updateProject(id, { archived: true, archivedAt: new Date().toISOString() });
  if (getActiveProjectId() === id) setActiveProjectId(null);
}
export function unarchiveProject(id: string): void {
  updateProject(id, { archived: false, archivedAt: undefined });
}

/** Delete a project AND cascade-cleanup the localStorage stores that
 *  reference its archIds / projectId. Lives in the store (not the modal)
 *  so any future delete entry-point inherits the cleanup automatically. */
export function removeProject(id: string): void {
  const proj = read().find((p) => p.id === id);
  if (proj) {
    // Cascade IaC edits for every architecture under this project.
    for (const env of proj.environments ?? []) {
      for (const arch of env.architectures ?? []) {
        discardAllIacEdits(arch.id);
      }
    }
    // Clear the Composer's staged bundle if it pointed at this project.
    const staged = readStagedIacBundle();
    if (staged?.archRef.projectId === id) clearStagedIacBundle();
  }
  write(read().filter((p) => p.id !== id));
  if (getActiveProjectId() === id) setActiveProjectId(null);
}

export function emptyPlan(): ProjectPlan {
  return {
    objective: "",
    requirements: { workloads: "", compliance: "", regions: "", scale: "", constraints: "" },
    content: "",
    locked: false,
    updatedAt: new Date().toISOString(),
  };
}

/** Merge a patch into the project's plan (creating one if absent). */
export function updatePlan(id: string, patch: Partial<ProjectPlan>): void {
  const p = getProject(id);
  if (!p) return;
  const plan: ProjectPlan = { ...(p.plan ?? emptyPlan()), ...patch, updatedAt: new Date().toISOString() };
  updateProject(id, { plan });
}

/** Lock or unlock the plan. Locking stamps lockedAt. */
export function setPlanLocked(id: string, locked: boolean): void {
  updatePlan(id, { locked, ...(locked ? { lockedAt: new Date().toISOString() } : {}) });
}

export function getActiveProjectId(): string | null {
  return localStorage.getItem(AKEY);
}
export function setActiveProjectId(id: string | null): void {
  if (id) localStorage.setItem(AKEY, id);
  else { localStorage.removeItem(AKEY); localStorage.removeItem(SKEY); }
  emit();
}

// ─── Environments & architectures (CRUD) ─────────────────────────────
function mutateProject(id: string, fn: (p: Project) => Project): void {
  write(read().map((p) => (p.id === id ? { ...fn(p), updatedAt: new Date().toISOString() } : p)));
}

export function addEnvironment(projectId: string, name: string): Environment {
  const env: Environment = { id: rid("env"), name: name.trim() || "Environment", architectures: [], createdAt: new Date().toISOString() };
  mutateProject(projectId, (p) => ({ ...p, environments: [...p.environments, env] }));
  return env;
}
export function renameEnvironment(projectId: string, envId: string, name: string): void {
  mutateProject(projectId, (p) => ({ ...p, environments: p.environments.map((e) => (e.id === envId ? { ...e, name: name.trim() || e.name } : e)) }));
}
export function removeEnvironment(projectId: string, envId: string): void {
  mutateProject(projectId, (p) => ({ ...p, environments: p.environments.filter((e) => e.id !== envId) }));
}

export function addArchitecture(projectId: string, envId: string, name: string, init?: Partial<Architecture>): Architecture {
  const now = new Date().toISOString();
  const a: Architecture = {
    id: rid("arch"), name: name.trim() || "Architecture", kind: init?.kind,
    arch: init?.arch ?? null, layout: init?.layout, iacFormat: init?.iacFormat, prompt: init?.prompt,
    createdAt: now, updatedAt: now,
  };
  mutateProject(projectId, (p) => ({ ...p, environments: p.environments.map((e) => (e.id === envId ? { ...e, architectures: [...e.architectures, a] } : e)) }));
  return a;
}
export function updateArchitecture(projectId: string, envId: string, archId: string, patch: Partial<Architecture>): void {
  mutateProject(projectId, (p) => ({
    ...p,
    environments: p.environments.map((e) => (e.id !== envId ? e : {
      ...e, architectures: e.architectures.map((a) => (a.id === archId ? { ...a, ...patch, updatedAt: new Date().toISOString() } : a)),
    })),
  }));
}
export function removeArchitecture(projectId: string, envId: string, archId: string): void {
  mutateProject(projectId, (p) => ({
    ...p,
    environments: p.environments.map((e) => (e.id !== envId ? e : { ...e, architectures: e.architectures.filter((a) => a.id !== archId) })),
  }));
}

/** A5 — append a snapshot to the architecture's history. Cap at 25 newest. */
export function appendArchSnapshot(
  projectId: string, envId: string, archId: string, snapshot: ArchSnapshot,
): void {
  mutateProject(projectId, (p) => ({
    ...p,
    environments: p.environments.map((e) => e.id !== envId ? e : {
      ...e,
      architectures: e.architectures.map((a) => a.id !== archId ? a : {
        ...a,
        history: [snapshot, ...(a.history ?? [])].slice(0, 25),
        updatedAt: new Date().toISOString(),
      }),
    }),
  }));
}

// ─── Active architecture selection (project + environment + architecture) ──
export interface ArchRef { environmentId: string; architectureId: string }

export function getActiveArchRef(): ArchRef | null {
  try { return JSON.parse(localStorage.getItem(SKEY) ?? "null"); } catch { return null; }
}
export function setActiveArch(projectId: string, environmentId: string, architectureId: string): void {
  localStorage.setItem(AKEY, projectId);
  localStorage.setItem(SKEY, JSON.stringify({ environmentId, architectureId }));
  emit();
}
export function clearActiveArch(): void {
  localStorage.removeItem(SKEY);
  emit();
}

export interface ActiveArchitecture { project: Project; environment: Environment; architecture: Architecture }

/** Resolve the active project + environment + architecture, falling back to the
 *  first available architecture when the stored ref is missing/stale. */
export function getActiveArchitecture(): ActiveArchitecture | null {
  const pid = getActiveProjectId();
  if (!pid) return null;
  const project = getProject(pid);
  if (!project) return null;
  const ref = getActiveArchRef();
  let environment: Environment | undefined;
  let architecture: Architecture | undefined;
  if (ref) {
    environment = project.environments.find((e) => e.id === ref.environmentId);
    architecture = environment?.architectures.find((a) => a.id === ref.architectureId);
  }
  if (!architecture) {
    for (const e of project.environments) {
      if (e.architectures.length) { environment = e; architecture = e.architectures[0]; break; }
    }
  }
  if (!environment || !architecture) return null;
  return { project, environment, architecture };
}

// ─── React hooks ────────────────────────────────────────────────────
export function useProjects(opts: ListProjectsOpts = {}): Project[] {
  // Memoize the opts object across renders so the effect doesn't churn
  // — every caller passes a fresh `{ includeArchived: true }` literal.
  const includeArchived = !!opts.includeArchived;
  const [v, setV] = useState<Project[]>(() => listProjects({ includeArchived }));
  useEffect(() => {
    const l = () => setV(listProjects({ includeArchived }));
    listeners.add(l);
    return () => { listeners.delete(l); };
  }, [includeArchived]);
  return v;
}
export function useActiveProject(): Project | null {
  const resolve = () => {
    const id = getActiveProjectId();
    return id ? getProject(id) ?? null : null;
  };
  const [v, setV] = useState<Project | null>(resolve);
  useEffect(() => {
    const l = () => setV(resolve());
    listeners.add(l);
    return () => { listeners.delete(l); };
  }, []);
  return v;
}
export function useActiveArchitecture(): ActiveArchitecture | null {
  const [v, setV] = useState<ActiveArchitecture | null>(getActiveArchitecture);
  useEffect(() => {
    const l = () => setV(getActiveArchitecture());
    listeners.add(l);
    return () => { listeners.delete(l); };
  }, []);
  return v;
}

export const CLOUD_META: Record<Cloud, { label: string; color: string }> = {
  azure: { label: "Azure", color: "#0078d4" },
  aws: { label: "AWS", color: "#ff9900" },
  gcp: { label: "GCP", color: "#4285f4" },
};

export const IAC_META: Record<IacFormat, { label: string; short: string; filename: string; language: string; ext: string }> = {
  terraform:            { label: "Terraform",          short: "TF",  filename: "main.tf",         language: "hcl",  ext: "tf" },
  arm:                  { label: "ARM Template",       short: "ARM", filename: "azuredeploy.json", language: "json", ext: "json" },
  cloudformation:       { label: "CloudFormation",     short: "CFN", filename: "template.yaml",    language: "yaml", ext: "yaml" },
  "deployment-manager": { label: "Deployment Manager", short: "DM",  filename: "config.yaml",      language: "yaml", ext: "yaml" },
};

/** Which IaC targets each cloud can emit. Terraform everywhere; the rest are
 *  the cloud-native templating languages. */
export const IAC_BY_CLOUD: Record<Cloud, IacFormat[]> = {
  azure: ["terraform", "arm"],
  aws: ["terraform", "cloudformation"],
  gcp: ["terraform", "deployment-manager"],
};

/** Coerce a possibly-stale/unsupported format to one valid for the cloud. */
export function resolveIacFormat(cloud: Cloud, format: IacFormat | undefined): IacFormat {
  const allowed = IAC_BY_CLOUD[cloud];
  return format && allowed.includes(format) ? format : allowed[0];
}

// ─── Scoped architecture settings (IaC · backend · pull request) ─────────────

export const IAC_BINARIES: { id: IacBinary; label: string }[] = [
  { id: "terraform", label: "Terraform" },
  { id: "opentofu",  label: "OpenTofu" },
  { id: "pulumi",    label: "Pulumi" },
];
export const IAC_BINARY_VERSIONS = ["latest", "1.9.x", "1.8.x", "1.7.x", "1.6.x"];

/** Remote-state backends. "matrix" is the managed default (like Brainboard's
 *  own backend); the rest are the per-cloud native backends + local. */
export const BACKEND_OPTIONS: { id: BackendKind; label: string; note?: string }[] = [
  { id: "matrix",  label: "Matrix (default)", note: "Managed remote state — no cloud setup required." },
  { id: "azurerm", label: "Azure Storage (azurerm)" },
  { id: "s3",      label: "AWS S3 + DynamoDB" },
  { id: "gcs",     label: "Google Cloud Storage" },
  { id: "local",   label: "Local (not recommended)" },
];

export const GIT_PROVIDERS: { id: string; label: string }[] = [
  { id: "github",       label: "GitHub" },
  { id: "gitlab",       label: "GitLab" },
  { id: "bitbucket",    label: "Bitbucket" },
  { id: "azure-devops", label: "Azure DevOps" },
];

/** Default storage-key template — uses the same {…} variables Brainboard does. */
export const DEFAULT_STORAGE_KEY = "{project_id}/{environment_id}/{architecture_id}.tfstate";

/** Settings resolved against their defaults (so the UI always renders concrete
 *  values even when nothing's been configured yet). */
export function resolveArchSettings(s: ArchSettings | undefined): Required<Omit<ArchSettings, "gitRepository" | "gitSubfolder" | "includedFiles">> & Pick<ArchSettings, "gitRepository" | "gitSubfolder" | "includedFiles"> {
  return {
    iacBinary: s?.iacBinary ?? "terraform",
    iacVersion: s?.iacVersion ?? "latest",
    backend: s?.backend ?? "matrix",
    storageKey: s?.storageKey ?? DEFAULT_STORAGE_KEY,
    gitProvider: s?.gitProvider ?? "",
    targetBranch: s?.targetBranch ?? "main",
    sourceBranchPrefix: s?.sourceBranchPrefix ?? "matrix",
    gitRepository: s?.gitRepository,
    gitSubfolder: s?.gitSubfolder,
    includedFiles: s?.includedFiles,
  };
}

/** Interpolate {project_id}/{environment_id}/{architecture_id} (and slugged
 *  *_name variants) into a storage-key template for a live preview. */
export function interpolateStorageKey(
  template: string,
  ctx: { project: Project; environment: Environment; architecture: Architecture },
): string {
  const slug = (v: string) => v.toLowerCase().trim().replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "");
  const vars: Record<string, string> = {
    project_id: ctx.project.id,
    environment_id: ctx.environment.id,
    architecture_id: ctx.architecture.id,
    project_name: slug(ctx.project.name),
    environment_name: slug(ctx.environment.name),
    architecture_name: slug(ctx.architecture.name),
    cloud: ctx.project.cloud,
  };
  return template.replace(/\{(\w+)\}/g, (m, k) => (k in vars ? vars[k] : m));
}


// ── Project URL helpers (Azure-DevOps-style /p/:projectId scoping) ────
/**
 * useProjectPath() — returns a builder that prefixes a sub-path with
 * the current /p/:projectId scope. Components inside project scope
 * read the project id from URL params, not from localStorage.
 *
 *   const pp = useProjectPath();
 *   navigate(pp("architecture"));     // -> /p/:projectId/architecture
 *   <Link to={pp("/operations")} />   // leading slash is stripped
 *
 * When called outside any project scope (e.g. /settings, /admin) the
 * builder falls back to the last-visited active-project pointer in
 * localStorage so a stray cross-module Link still resolves somewhere
 * useful rather than 404ing.
 */
import { useParams as _useParams } from "react-router-dom";
export function useProjectPath(): (sub: string) => string {
  const params = _useParams<{ projectId?: string }>();
  const fallback = getActiveProjectId();
  const id = params.projectId ?? fallback;
  return (sub: string) => {
    const trimmed = sub.replace(/^\//, "");
    return id ? `/p/${id}/${trimmed}` : `/${trimmed}`;
  };
}
