import { useEffect, useMemo, useState, type ComponentType, type ReactNode } from "react";
import { Link, useNavigate } from "react-router-dom";
import {
  Boxes, Gauge, Network, Package, Layers, ShieldCheck, GitBranch, AlertTriangle,
  Sparkles, Building2, FileText, Folder, Download, Plus, ArrowRight, CheckCircle2, ExternalLink, X,
  Pencil, Save, RotateCcw, Eye,
} from "lucide-react";
import { Card, CardContent } from "../../components/ui/card";
import { Button } from "../../components/ui/button";
import { Badge } from "../../components/ui/badge";
import { NumberTicker } from "../../components/ui/number-ticker";
import { CodeViewer } from "../../components/ui/code-viewer";
import { MonacoEditor, MonacoDiffViewer } from "../../components/ui/monaco-editor";
import { lintHcl, summarizeMarkers, toMonacoSeverity } from "./hcl-lint";
import { useToast } from "../../components/ui/toast";
import { useActiveArchitecture, useProjectPath, resolveIacFormat, IAC_META, CLOUD_META, setActiveArch, updateArchitecture, updateProject } from "../../lib/projects";
import { publishArchitectureToInfraAgent, publishArchitectureToGit } from "../../lib/api/approvals";
import { CloudConnectionModal } from "../_shared/CloudConnectionModal";
import { loadRunnerConfig, type RunnerConfig } from "../_shared/RunnerSection";
import {
  getProjectStateBackend, type StateBackendConfig,
} from "../../lib/api/state-backend";
import { GitProviderConnectModal } from "../_shared/GitProviderConnectModal";
import { PushProviderPicker, type PushGitProvider } from "../_shared/PushProviderPicker";
import { pushNotification } from "../notifications/notifications-store";
import { validateArchitectureConfig } from "../architecture-studio/resource-schemas";
import { listBranches } from "../../lib/api/gitops";
import type { Cloud } from "../../components/arch-editor/types";
import { buildSampleArchitecture } from "../architecture-studio/sample-arch";
import { generateIacBundle, type IacFile } from "../architecture-studio/iac-gen";
import { applyOverridesToBundle, useSchemaOverrides } from "../../lib/api/schema-overrides";
import { downloadText } from "../architecture-studio/io";
import { analyzeArchitecture } from "../architecture-studio/analyze";
import { ENVIRONMENTS, envCostFactorFromName } from "../architecture-studio/environments";
import { aiReview } from "../code-quality/ai-review";
import { ModuleShell, type ShellSection } from "../_shared/ModuleShell";
import { useStagedIacBundle, clearStagedIacBundle } from "../../lib/api/infra-composer";
import { useIacEdits, saveIacEdit, discardIacEdit, discardAllIacEdits } from "../../lib/api/iac-edits";
import {
  useIacFileTree, addFile, removeAddedFile, markPathDeleted, unmarkPathDeleted,
  updateAddedFileContent, languageFromPath, validateFilename, type AddedFile,
} from "../../lib/api/iac-files";
import { AnimatedModal } from "../../components/ui/animated-modal";
import { Input } from "../../components/ui/input";

// v3 — collapsed sections.
//   • `studio`     = unified Infrastructure Studio view (replaces
//                    dashboard / visual-composer / terraform-summary /
//                    validation / gitops-pointer / ai-assistant tabs).
//   • `terraform`  = full Monaco file editor. NOT in the sidebar; the
//                    Studio surfaces a "Open editor" button to land
//                    here for power users.
//   • `modules` / `environments` / `drift` / `landing-zones` stay as
//                    secondary tabs (catalog + ops). The user can
//                    happily ignore them; the Studio answers the
//                    "what next?" question on its own.
type Section = "studio" | "terraform" | "modules" | "environments" | "drift" | "landing-zones";

const MODULE_CATALOG = [
  { name: "network/hub-spoke", desc: "Hub-spoke network with subnets, peering, NAT", uses: 1280, tags: ["network", "landing-zone"] },
  { name: "compute/kubernetes", desc: "Managed K8s with node pools + autoscaler", uses: 980, tags: ["compute", "containers"] },
  { name: "data/lakehouse", desc: "Object store + warehouse + medallion layout", uses: 640, tags: ["data"] },
  { name: "security/key-vault", desc: "Managed secrets + CMK + access policies", uses: 870, tags: ["security"] },
  { name: "observability/baseline", desc: "Central logs, metrics, dashboards, alerts", uses: 520, tags: ["monitoring"] },
  { name: "edge/waf-gateway", desc: "WAF + L7 load balancing + TLS", uses: 410, tags: ["edge", "security"] },
];

const LANDING_ZONES = [
  { name: "Enterprise Azure Landing Zone", desc: "Management groups, hub-spoke, policy baseline, Defender", icon: Building2 },
  { name: "Enterprise AWS Landing Zone", desc: "Control Tower-style OUs, network, guardrails, logging", icon: Building2 },
  { name: "Banking Landing Zone", desc: "PCI-DSS, private-only, multi-region DR, change control", icon: ShieldCheck },
  { name: "AI Platform Landing Zone", desc: "GPU compute, model endpoints, data lake, governance", icon: Sparkles },
  { name: "Kubernetes Landing Zone", desc: "Private clusters, ingress, RBAC, policy, GitOps", icon: Boxes },
];

const DRIFT = [
  { resource: "aks-prod / node-pool", detail: "Scaled to 6 (IaC: 3)", severity: "medium" },
  { resource: "payments-rg / NSG", detail: "Inbound 0.0.0.0/0:22 added out-of-band", severity: "high" },
];

/** Tri-state for the Terraform section's status pill. */
type TfLifecycleState = "in-sync" | "outdated" | "not-generated";

/** Visible stages of the Regenerate-Terraform progress modal. The
 *  whole flow is client-side today (the bundle is deterministic from
 *  the canvas) but the stages map to where real backend steps will
 *  plug in: stages 4-5 will hit `terraform fmt/validate` and the
 *  tfsec/Checkov runners once the sandbox worker lands. */
const REGEN_STAGES = [
  { label: "Parsing latest architecture",  detail: "Walking VNets, subnets, and services." },
  { label: "Applying mode + scope rules",   detail: "POC / Standard / Enterprise + Strict mode are read off the locked plan." },
  { label: "Generating Terraform modules",  detail: "Network, compute, data, and secrets modules — one root, modular layout." },
  { label: "Materialising the file tree",   detail: "providers.tf · versions.tf · variables.tf · main.tf · backend.tf · environment-scoped tfvars." },
  { label: "Running security checks",        detail: "tfsec + Checkov rules — Strict + POC mode skips enterprise gates." },
  { label: "Finalising output",              detail: "Stamping the generation hash + timestamp so 'outdated' is detectable next time you edit the canvas." },
] as const;

/** Stable hash of an architecture's shape — drives the outdated
 *  detector. We don't need a cryptographic hash; just something
 *  that changes when ANY observable field on the canvas changes.
 *  JSON.stringify gives a stable string for the same object since
 *  every key shows up in the same order across calls. */
function hashArch(arch: { vnets: unknown[] } | null | undefined): string {
  if (!arch) return "empty";
  try {
    return JSON.stringify(arch);
  } catch {
    return `arch_${Date.now()}`; // pathological — circular refs shouldn't happen
  }
}

export default function InfrastructureComposer() {
  const sel = useActiveArchitecture();
  const toast = useToast();
  const navigate = useNavigate();
  const pp = useProjectPath();
  const staged = useStagedIacBundle();

  // Land on the unified Studio view. The Studio surfaces a Terraform
  // section + an 'Open editor' button so power users still reach the
  // full Monaco surface when they need it.
  const [active, setActive] = useState<Section>("studio");

  const cloud: Cloud = staged?.archRef.cloud ?? sel?.project.cloud ?? "azure";
  const arch = sel?.architecture.arch ?? buildSampleArchitecture(0);
  const format = staged?.format ?? resolveIacFormat(cloud, sel?.architecture.iacFormat ?? sel?.project.iacFormat);
  // Identity used to key per-file edits. Staged bundle wins because the user
  // just clicked Publish; otherwise the active architecture; otherwise the
  // demo sample (so the editor is still usable on the empty-state view).
  const archId = staged?.archRef.architectureId ?? sel?.architecture.id ?? "sample";
  const edits = useIacEdits(archId);
  // File-tree mutations layer (deep-studio Commit 3): user-added files
  // + tombstones for canonical paths the user has deleted.
  const { added: addedFiles, deleted: deletedPaths } = useIacFileTree(archId);
  // When a staged bundle is present, prefer it — those are the exact scripts
  // the user just generated in the Studio. Otherwise compute live from arch.
  // Schema-override layer: any patches the IaC fixer has persisted server-side
  // (from prior deploys that hit structural bugs) get spliced into matching
  // resource blocks before downstream consumers (deploy, diff, file tree)
  // see the TF — so the user's deploy carries the durable fix, not the
  // pre-fixer broken render.
  const { index: overridesByType } = useSchemaOverrides();
  const liveBundle = useMemo(() => {
    const bundle = generateIacBundle(arch, cloud, "PROD", format);
    return { ...bundle, files: applyOverridesToBundle(bundle.files, overridesByType) };
  }, [arch, cloud, format, overridesByType]);
  const canonicalBundle = useMemo(
    () => staged ? { files: staged.files, primary: IAC_META[staged.format].filename } : liveBundle,
    [staged, liveBundle],
  );
  // Overlay any saved per-file edits on top of the canonical generated bundle
  // so downstream consumers (Terraform tab, AI Assistant, file counts) all
  // see the user's edits. Edit-overlay files inherit the canonical language.
  // Then drop tombstoned paths and append user-added files so the file
  // tree reflects every mutation the user made.
  const bundle = useMemo(() => {
    const fromCanonical = canonicalBundle.files
      .filter((f) => !deletedPaths.has(f.path))
      .map((f) => edits[f.path] != null ? { ...f, content: edits[f.path] } : f);
    const fromAdded: IacFile[] = addedFiles.map((af) => ({
      path: af.path,
      content: af.content,
      // The IacFile language type accepts hcl / markdown today; broader
      // types we accept (yaml, json) fall back to hcl for highlighting
      // purposes, which Monaco renders fine.
      language: (af.language === "hcl" || af.language === "markdown") ? af.language : "hcl",
    }));
    return {
      primary: canonicalBundle.primary,
      files: [...fromCanonical, ...fromAdded],
    };
  }, [canonicalBundle, edits, addedFiles, deletedPaths]);
  const dirtyCount = useMemo(
    () => canonicalBundle.files.filter((f) => edits[f.path] != null && edits[f.path] !== f.content).length,
    [canonicalBundle, edits],
  );
  // Fuzzy-match the selected env name to a cost factor so DEV/QA/UAT
  // show their reduced multipliers (0.35 / 0.55 / 0.8) instead of the
  // PROD ceiling. Was hardcoded to 1 — that's why operators on a
  // "Development" env saw prod-equivalent dollars.
  const analysis = useMemo(
    () => analyzeArchitecture(arch, envCostFactorFromName(sel?.environment.name)),
    [arch, sel?.environment.name],
  );
  const ai = useMemo(() => aiReview(arch, cloud), [arch, cloud]);

  // ── Terraform lifecycle state ─────────────────────────────────
  // The bundle in this Studio is always derived live from `arch` —
  // but the user's mental model is 'I generated TF at point X; if I
  // change the canvas, the TF is now outdated until I regenerate.'
  // We track that by storing a hash of the arch at last regenerate
  // on the architecture record. Comparing the stored hash to the
  // current arch hash gives us the tri-state status pill.
  const currentArchHash = useMemo(() => hashArch(arch), [arch]);
  const lastGenAt = sel?.architecture.iacGeneratedAt;
  const lastGenHash = sel?.architecture.iacArchHash;
  const tfState: TfLifecycleState =
    !lastGenAt ? "not-generated"
    : lastGenHash !== currentArchHash ? "outdated"
    : "in-sync";

  const openInStudio = () => {
    if (staged) setActiveArch(staged.archRef.projectId, staged.archRef.environmentId, staged.archRef.architectureId);
    navigate(pp("architecture"));
  };

  // ── Deploy / Push handlers (moved here from ArchitectureStudio) ──
  //
  // The canvas no longer fires deploy actions; this is the single
  // place where "Deploy via Infra Agent" and "Push to Git" live.
  // Both gate on:
  //   • Required-field validation (validateArchitectureConfig)
  //   • Terraform in-sync state (the deploy strip already disables
  //     the cards when tfState !== "in-sync"; this is defence-in-depth)
  //   • For Deploy: a picked cloud connection (modal opens when missing)
  //   • For Push: a configured Git provider + an explicit branch name
  const project = sel?.project ?? null;
  const cloudConnectionId = project?.cloudConnectionId ?? null;

  // ── State-backend context for the CloudConnectionModal ──
  // The modal's State Backend section needs the project's saved config
  // (so it renders collapsed/pre-filled if the user already picked one)
  // plus the workload / env / region / slug used by the AI-suggest mode
  // to produce CAF-correct names.
  const [stateBackendConfig, setStateBackendConfig] = useState<StateBackendConfig | null>(null);
  useEffect(() => {
    if (!project?.id) { setStateBackendConfig(null); return; }
    let alive = true;
    getProjectStateBackend(project.id)
      .then((cfg) => { if (alive) setStateBackendConfig(cfg); })
      .catch(() => { if (alive) setStateBackendConfig(null); });
    return () => { alive = false; };
  }, [project?.id]);

  // ── Runner config (ADR 007) ──
  // Client-side localStorage today, backend table lands with Slice 12.A.
  // Default mode "matrix" means today's in-process executor, so users
  // who never touch the section behave exactly as before.
  const [runnerConfig, setRunnerConfig] = useState<RunnerConfig | null>(null);
  useEffect(() => {
    if (!project?.id) { setRunnerConfig(null); return; }
    setRunnerConfig(loadRunnerConfig(project.id));
  }, [project?.id]);
  const projectSlug = useMemo(
    () => (project?.name ?? "project")
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, "-")
      .replace(/^-+|-+$/g, "") || "project",
    [project?.name],
  );
  const workload = useMemo(() => arch.vnets[0]?.name ?? projectSlug, [arch.vnets, projectSlug]);
  const envName = useMemo(
    () => (sel?.environment.name ?? "prod").toLowerCase().replace(/[^a-z0-9]+/g, "") || "prod",
    [sel?.environment.name],
  );
  const deployRegion = useMemo(
    () => arch.vnets[0]?.region ?? project?.region ?? "eastus",
    [arch.vnets, project?.region],
  );
  const configErrors = useMemo(
    () => validateArchitectureConfig(arch, cloud),
    [arch, cloud],
  );
  const iacTfFiles = useMemo(
    () => bundle.files.filter((f) => f.path.endsWith(".tf")).map((f) => ({ path: f.path, content: f.content })),
    [bundle],
  );

  // Modal state for the deploy + push flows.
  const [connectionModalOpen, setConnectionModalOpen] = useState(false);
  const [publishingViaAgent, setPublishingViaAgent] = useState(false);
  const [pushPickerOpen, setPushPickerOpen] = useState(false);
  const [gitModalOpen, setGitModalOpen] = useState(false);
  const [branchModalOpen, setBranchModalOpen] = useState(false);
  const [pushProvider, setPushProvider] = useState<PushGitProvider>("github");
  const [pushBranch, setPushBranch] = useState<string>("");
  const [pushing, setPushing] = useState(false);

  // Refuse to proceed when required fields are missing. Toast lists
  // the first three offenders with their location so the operator
  // can jump back to the canvas and fix them.
  const refuseIfConfigErrors = (): boolean => {
    if (configErrors.length === 0) return false;
    toast.push({
      kind: "error",
      title: `Fix ${configErrors.length} required field${configErrors.length === 1 ? "" : "s"} first`,
      body: configErrors.slice(0, 3).map((e) => `• ${e.message}`).join("\n")
            + (configErrors.length > 3 ? `\n… and ${configErrors.length - 3} more.` : ""),
    });
    return true;
  };

  const runDeploy = async (connId: string) => {
    if (!project) return;
    setPublishingViaAgent(true);
    try {
      const res = await publishArchitectureToInfraAgent(arch, connId, {
        projectId: project.id,
        architectureId: sel?.architecture.id,
        iacFiles: iacTfFiles,
      });
      const inboxHref = pp("approvals");
      toast.push({
        kind: "success",
        title: "Deploy queued for approval",
        body: `Approval ${res.approval_id.slice(0, 8)}… is pending. Open it in Approvals to review and approve.`,
      });
      pushNotification({
        channel: "deploy",
        title: "Deploy via Infra Agent — pending approval",
        body: `${project.name}: ${res.summary}`,
        link: inboxHref,
      });
      navigate(inboxHref);
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      const looksLikeConnectionProblem = /connection/i.test(msg) && /(not tested|not found|auth_failed|scope_failed|isn't|missing)/i.test(msg);
      if (looksLikeConnectionProblem) {
        toast.push({ kind: "error", title: "Cloud connection unusable", body: msg });
        setConnectionModalOpen(true);
      } else {
        toast.push({ kind: "error", title: "Deploy failed", body: msg });
      }
    } finally {
      setPublishingViaAgent(false);
    }
  };

  const onDeployClick = () => {
    if (publishingViaAgent) return;
    if (!project) return;
    if (refuseIfConfigErrors()) return;
    // Always open the modal — even when a connection is already pinned.
    // The modal is the user's one chance to review state-backend + runner
    // choices for THIS deploy; skipping straight to runDeploy() hides
    // both pickers and bypasses the pre-flight confirm. The modal renders
    // the existing connection collapsed (one-line summary with a "use"
    // affordance) so the flow is one click longer at most.
    setConnectionModalOpen(true);
  };

  // Default branch suggestion — keyed off project slug + env so each
  // push has a stable, reviewable name. Operator can edit before
  // confirming. Backend refuses an empty branch.
  const suggestBranch = (): string => {
    const slug = (project?.name ?? "matrix").toLowerCase().replace(/[^a-z0-9-]+/g, "-").replace(/^-+|-+$/g, "") || "matrix";
    return `matrix/${slug}/${new Date().toISOString().slice(0, 10)}`;
  };

  const onPushClick = () => {
    if (pushing) return;
    if (refuseIfConfigErrors()) return;
    setPushPickerOpen(true);
  };

  const onPickProvider = (provider: PushGitProvider) => {
    setPushPickerOpen(false);
    setPushProvider(provider);
    // Initialise the branch input with a sensible default before
    // opening the branch modal so the user can hit Confirm if it's
    // fine, or edit if they want a different name.
    setPushBranch(suggestBranch());
    setBranchModalOpen(true);
  };

  const runPush = async (provider: PushGitProvider, branch: string, baseBranch: string) => {
    if (!project) return;
    setPushing(true);
    try {
      const res = await publishArchitectureToGit(arch, {
        provider,
        branch,
        baseBranch,
        projectId: project.id,
        architectureId: sel?.architecture.id,
        iacFiles: iacTfFiles,
      });
      const inboxHref = pp("approvals");
      toast.push({
        kind: "success",
        title: `Push queued for approval (${res.provider})`,
        body: `Approval ${res.approval_id.slice(0, 8)}… is pending. Approve it to push branch ${res.branch}.`,
      });
      pushNotification({
        channel: "gitops",
        title: `Push to ${res.provider} — pending approval`,
        body: `Branch ${res.branch} will open against ${project.name}.`,
        link: inboxHref,
      });
      navigate(inboxHref);
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      if (/not configured/i.test(msg) || /isn't configured/i.test(msg)) {
        toast.push({ kind: "info", title: "Connect provider first", body: msg });
        setGitModalOpen(true);
      } else if (/branch/i.test(msg) && /invalid|required/i.test(msg)) {
        toast.push({ kind: "error", title: "Branch name invalid", body: msg });
        setBranchModalOpen(true);
      } else {
        toast.push({ kind: "error", title: "Push failed", body: msg });
      }
    } finally {
      setPushing(false);
    }
  };

  // Regenerate the TF — walks through the 6 stages, then stamps the
  // architecture record with the new hash + timestamp. The bundle
  // itself is already live (derived from arch), so the only thing
  // that 'moves' is the state. Clearing the staged bundle too so
  // the live arch wins from here on.
  const [regenerating, setRegenerating] = useState(false);
  const [regenStage, setRegenStage] = useState<number>(-1);
  const onRegenerateTf = async () => {
    if (regenerating || !sel) return;
    setRegenerating(true);
    setRegenStage(0);
    // Walk through the visible stages so the user has something to
    // watch. Each stage gets a small dwell time — fast enough that
    // it doesn't feel like padding, slow enough to read.
    const stageCount = REGEN_STAGES.length;
    for (let i = 0; i < stageCount; i++) {
      setRegenStage(i);
      // eslint-disable-next-line no-await-in-loop
      await new Promise((r) => setTimeout(r, 420));
    }
    updateArchitecture(sel.project.id, sel.environment.id, sel.architecture.id, {
      iacGeneratedAt: new Date().toISOString(),
      iacArchHash: currentArchHash,
    });
    if (staged) clearStagedIacBundle();
    setRegenerating(false);
    setRegenStage(-1);
    toast.push({
      kind: "success",
      title: "Terraform regenerated",
      body: `${bundle.files.length} file${bundle.files.length === 1 ? "" : "s"} · ${analysis.resourceCount} resource${analysis.resourceCount === 1 ? "" : "s"} · in sync with the canvas.`,
    });
  };

  // v3 sidebar — five visible sections. The Studio answers most
  // questions; the rest are catalogs / operational drilldowns the
  // user can ignore by default. Terraform editor is intentionally
  // missing from the sidebar (reached via the Studio's "Open editor"
  // button) so the user isn't tempted to bypass the unified view.
  const sections: ShellSection[] = [
    { id: "studio", label: "Studio", icon: Gauge, group: "Overview" },
    { id: "modules", label: "Module Registry", icon: Package, badge: MODULE_CATALOG.length, group: "Catalog" },
    { id: "environments", label: "Environments", icon: Layers, group: "Catalog" },
    { id: "landing-zones", label: "Landing Zones", icon: Building2, group: "Catalog" },
    { id: "drift", label: "Drift", icon: AlertTriangle, badge: DRIFT.length, group: "Operations" },
  ];

  return (
    <ModuleShell
      title="Infra Studio"
      icon={Boxes}
      sections={sections}
      active={active}
      onSelect={(s) => setActive(s as Section)}
      hero={{
        eyebrow: "BUILD · INFRA STUDIO",
        title: "Simulate, validate, and ship the architecture",
        description:
          "The architecture is auto-loaded as Terraform. Simulate it locally, fix what the AI flags, then pick one of two destinations — Push to Git, or Deploy via the Infra Agent. One surface for the whole infra lifecycle.",
        icon: Boxes,
        accent: "var(--color-agent-infra)",
      }}
    >
      {/* Section breadcrumb — small + muted so it doesn't compete with
          the ModuleShell hero strip above. Reads "section · context"
          like every other surface in the product. */}
      <div className="mb-4 flex items-center gap-2 text-[12px] text-muted-foreground">
        <span className="text-foreground font-medium">{sections.find((s) => s.id === active)?.label}</span>
        {sel ? (
          <>
            <span aria-hidden>·</span>
            <span className="truncate">{sel.project.name} / {sel.architecture.name}</span>
            <span aria-hidden>·</span>
            <span>{CLOUD_META[cloud].label}</span>
            <span aria-hidden>·</span>
            <span>{IAC_META[format].label}</span>
          </>
        ) : (
          <>
            <span aria-hidden>·</span>
            <span>Sample stack — <Link to="/" className="underline hover:text-foreground">open a project</Link>.</span>
          </>
        )}
      </div>

      {staged && (
        <div
          className="mb-4 flex items-center gap-3 rounded-lg border bg-card px-4 py-2.5"
          style={{
            borderColor: `color-mix(in oklab, var(--color-agent-infra) 36%, transparent)`,
            background: `color-mix(in oklab, var(--color-agent-infra) 5%, var(--color-card))`,
          }}
        >
          <span
            className="inline-flex h-7 w-7 items-center justify-center rounded-md ring-1 shrink-0"
            style={{
              background: `color-mix(in oklab, var(--color-agent-infra) 14%, transparent)`,
              borderColor: `color-mix(in oklab, var(--color-agent-infra) 30%, transparent)`,
              color: "var(--color-agent-infra)",
            }}
          >
            <Sparkles className="h-3.5 w-3.5" />
          </span>
          <div className="flex-1 min-w-0 text-[12.5px]">
            <span className="font-semibold text-foreground">Scripts staged from Architecture Studio</span>
            <span className="text-muted-foreground"> · {staged.archRef.projectName} / {staged.archRef.architectureName} · {staged.files.length} {IAC_META[staged.format].label} file{staged.files.length === 1 ? "" : "s"}</span>
          </div>
          <button onClick={openInStudio} className="text-[11.5px] font-medium inline-flex items-center gap-1.5 rounded-md border border-border bg-background px-2.5 py-1 hover:border-foreground/30 transition-colors">
            <ExternalLink className="h-3 w-3" /> Open in Studio
          </button>
          <button onClick={() => { clearStagedIacBundle(); toast.push({ kind: "info", title: "Staging cleared", body: "Composer is back on live project state." }); }} title="Clear staged bundle" className="p-1.5 rounded-md text-muted-foreground hover:bg-secondary hover:text-foreground">
            <X className="h-3.5 w-3.5" />
          </button>
        </div>
      )}

      {active === "studio" && (
        <Studio
          arch={arch}
          analysis={analysis}
          bundle={bundle}
          ai={ai}
          cloud={cloud}
          format={format}
          dirtyCount={dirtyCount}
          openEditor={() => setActive("terraform")}
          tfState={tfState}
          lastGenAt={lastGenAt ?? null}
          onRegenerateTf={onRegenerateTf}
          regenerating={regenerating}
          onDeployClick={onDeployClick}
          onPushClick={onPushClick}
          deployBusy={publishingViaAgent}
          pushBusy={pushing}
          cloudConnectionId={cloudConnectionId}
        />
      )}
      {/* Regeneration modal — top-level so it overlays everything,
          independent of the active tab. */}
      <RegenerationModal
        open={regenerating}
        stage={regenStage}
      />

      {/* Deploy + Push modals — moved here from ArchitectureStudio so
          the entire deploy lifecycle (Generate → Validate → Deploy /
          Push) lives in one place. */}
      <CloudConnectionModal
        open={connectionModalOpen}
        onClose={() => setConnectionModalOpen(false)}
        requiredCloud={project?.cloud === "azure" || project?.cloud === "aws" ? project.cloud : undefined}
        onPick={(conn) => {
          if (project) updateProject(project.id, { cloudConnectionId: conn.id });
          setConnectionModalOpen(false);
          void runDeploy(conn.id);
        }}
        // ── State-backend props ──
        // When projectId is set, the modal renders its State Backend
        // section below the connection picker. The user can pick
        // existing / create new / AI-suggest; the choice persists on
        // the project via /api/projects/{id}/state-backend, and every
        // subsequent deploy auto-loads it server-side (see agent.py).
        projectId={project?.id}
        projectSlug={projectSlug}
        workload={workload}
        env={envName}
        region={deployRegion}
        initialStateBackend={stateBackendConfig}
        onStateBackendChange={setStateBackendConfig}
        // ── Runner props ──
        // Sister to State Backend — picks WHERE terraform runs.
        // localStorage-persisted client-side until backend lands
        // (ADR 007 Slice 12.A). The default "matrix-managed" mode
        // matches today's executor behaviour, so users who skip the
        // section ship with the same shape they always had.
        initialRunner={runnerConfig}
        onRunnerChange={setRunnerConfig}
        initialConnectionId={cloudConnectionId ?? undefined}
      />
      <PushProviderPicker
        open={pushPickerOpen}
        onClose={() => setPushPickerOpen(false)}
        onPick={onPickProvider}
        onConfigure={(p) => { setPushProvider(p); setPushPickerOpen(false); setGitModalOpen(true); }}
      />
      <GitProviderConnectModal
        open={gitModalOpen}
        onClose={() => setGitModalOpen(false)}
        provider={pushProvider}
        onConnected={() => {
          // Connection saved — re-open the branch picker so the user
          // can confirm + fire the push.
          setPushBranch(suggestBranch());
          setBranchModalOpen(true);
        }}
      />
      <BranchPickerModal
        open={branchModalOpen}
        provider={pushProvider}
        initialBranch={pushBranch}
        busy={pushing}
        onClose={() => setBranchModalOpen(false)}
        onConfirm={(branch, base) => {
          setBranchModalOpen(false);
          setPushBranch(branch);
          void runPush(pushProvider, branch, base);
        }}
      />
      {active === "terraform" && (
        <>
          {/* Back-to-Studio breadcrumb — keeps the unified view as
              the anchor so users don't get lost in the editor. */}
          <button
            onClick={() => setActive("studio")}
            className="mb-3 inline-flex items-center gap-1.5 text-[12px] font-medium text-muted-foreground hover:text-foreground"
          >
            ← Back to Studio
          </button>
          <TerraformCenter
            bundle={bundle}
            canonicalBundle={canonicalBundle}
            archId={archId}
            edits={edits}
            addedFiles={addedFiles}
            deletedPaths={deletedPaths}
          />
        </>
      )}
      {active === "modules" && <ModuleRegistry />}
      {active === "environments" && <Environments />}
      {active === "drift" && <Drift />}
      {active === "landing-zones" && <LandingZones />}
    </ModuleShell>
  );
}

/** Unified Infrastructure Studio — the single primary surface that
 *  replaces the old Dashboard / Visual Composer / Terraform / Validation /
 *  GitOps / AI Assistant tab cluster. Top-to-bottom flow:
 *
 *    1. Overview KPIs (cloud · resources · cost · governance · security)
 *    2. Architecture preview (collapsible service list + canvas link)
 *    3. Terraform section (smart summary + 'View files' / 'Open editor')
 *    4. Inline AI Assistant (prompt input → Matrix AI hand-off)
 *    5. Simulation (deterministic checks from analyzeArchitecture)
 *    6. Action strip (Deploy via Infra Agent / Push to Git / Refine)
 *
 *  Everything the user routinely needs is on this page. The Modules /
 *  Environments / Drift / Landing-Zones tabs stay as secondary
 *  catalogs; the Terraform Monaco editor stays as a hidden section
 *  reached via the Studio's "Open editor" button. */
function Studio({
  arch, analysis, bundle, ai, cloud, format, dirtyCount, openEditor,
  tfState, lastGenAt, onRegenerateTf, regenerating,
  onDeployClick, onPushClick, deployBusy, pushBusy, cloudConnectionId,
}: {
  arch: ReturnType<typeof buildSampleArchitecture>;
  analysis: ReturnType<typeof analyzeArchitecture>;
  bundle: ReturnType<typeof generateIacBundle>;
  ai: ReturnType<typeof aiReview>;
  cloud: Cloud;
  format: ReturnType<typeof resolveIacFormat>;
  dirtyCount: number;
  openEditor: () => void;
  /** Tri-state for the Terraform section's status pill. */
  tfState: TfLifecycleState;
  /** ISO timestamp of the last explicit regeneration, or null. */
  lastGenAt: string | null;
  /** Kicked off by the Generate / Regenerate primary CTA. Walks
   *  through REGEN_STAGES then stamps the architecture record. */
  onRegenerateTf: () => Promise<void>;
  regenerating: boolean;
  /** "Deploy via Infra Agent" handler. Opens the cloud-connection
   *  modal when no SP is pinned; otherwise stages the approval. */
  onDeployClick: () => void;
  /** "Push to Git" handler. Opens the provider picker → branch
   *  modal sequence. */
  onPushClick: () => void;
  /** Drives the Deploy card label when a request is in flight. */
  deployBusy: boolean;
  /** Drives the Push card label when a request is in flight. */
  pushBusy: boolean;
  /** Drives the Deploy card's CTA text — "Stage approval" when a
   *  connection is pinned, "Connect cloud" when not. */
  cloudConnectionId: string | null;
}) {
  const pp = useProjectPath();
  const navigate = useNavigate();
  const govTone = analysis.complianceScore >= 85 ? "pass" : "warning";
  const secTone = analysis.securityScore >= 85 ? "pass" : "warning";

  // Local state — controls in-page expansions so the unified view
  // stays the anchor instead of bouncing the user between surfaces.
  const [archExpanded, setArchExpanded] = useState(false);
  const [filesExpanded, setFilesExpanded] = useState(false);

  // Service inventory grouped by category — drives the architecture
  // preview's default (collapsed) state. Pulls every service.name
  // from every subnet of every VNet and buckets by kind.
  const inventory = useMemo(() => {
    const groups: Record<string, string[]> = {};
    for (const vnet of arch.vnets) {
      for (const sub of vnet.subnets) {
        for (const svc of sub.services) {
          const k = svc.kind ?? "compute";
          if (!groups[k]) groups[k] = [];
          groups[k].push(svc.name);
        }
      }
    }
    return groups;
  }, [arch]);
  const serviceTotal = Object.values(inventory).reduce((a, b) => a + b.length, 0);

  // Simulation status — deterministic for now (derived from
  // analyzeArchitecture's findings). The "Re-run" button just
  // forces a memo refresh; real `terraform validate` lives in the
  // backend slice tracked in the hand-off notes.
  const simErrors   = analysis.findings.filter((f) => f.severity === "high").length;
  const simWarnings = analysis.findings.filter((f) => f.severity === "medium").length;
  const simInfos    = analysis.findings.filter((f) => f.severity === "low").length;
  const simState: "pass" | "warn" | "fail" =
    simErrors > 0 ? "fail"
    : simWarnings > 0 ? "warn"
    : "pass";

  // Inline AI Assistant — prompt + sample buttons. v1 hands off to
  // the global Matrix AI launcher (dispatches an event the launcher
  // listens for); a future slice will run the mutations inline.
  const [aiPrompt, setAiPrompt] = useState("");
  const askMatrixAi = (text: string) => {
    if (!text.trim()) return;
    // Persist via custom event so the floating Matrix AI orb picks
    // it up regardless of where we are in the project shell.
    window.dispatchEvent(new CustomEvent("matrix-ai:open", { detail: { prompt: text.trim() } }));
    setAiPrompt("");
  };

  return (
    <div className="flex flex-col gap-5">
      {/* 1. Overview KPIs ─────────────────────────────────────── */}
      <div className="grid grid-cols-2 md:grid-cols-3 lg:grid-cols-5 gap-3">
        <Tile
          label="CLOUD · REGION"
          value={CLOUD_META[cloud].label}
          accent="var(--color-agent-infra)"
          delta={analysis.regions[0] ?? "—"}
        />
        <Tile
          label="RESOURCES"
          value={String(analysis.resourceCount)}
          accent="var(--color-agent-infra)"
          delta={`${serviceTotal} service${serviceTotal === 1 ? "" : "s"}`}
        />
        <Tile
          label="EST. COST / MO"
          value={`~$${analysis.monthlyUsd.toLocaleString()}`}
          accent="var(--color-agent-finops)"
          delta={costDelta(analysis)}
          tooltip={costBreakdownTooltip(analysis)}
        />
        <Tile
          label="GOVERNANCE"
          value={`${analysis.complianceScore}%`}
          tone={govTone}
          delta={govTone === "pass" ? "CAF baseline met" : "Below 85% baseline"}
        />
        <Tile
          label="SECURITY"
          value={`${analysis.securityScore}%`}
          tone={secTone}
          delta={`${analysis.findings.length} finding${analysis.findings.length === 1 ? "" : "s"}`}
        />
      </div>

      {/* 2. Architecture preview ─────────────────────────────── */}
      <div className="rounded-lg border border-border bg-card overflow-hidden">
        <header className="flex items-center justify-between px-4 py-3 border-b border-border">
          <div className="flex items-center gap-2">
            <SectionLabel accent="var(--color-agent-infra)">ARCHITECTURE</SectionLabel>
            <span className="text-[11.5px] text-muted-foreground">· {serviceTotal} services across {arch.vnets.length} network{arch.vnets.length === 1 ? "" : "s"}</span>
          </div>
          <div className="flex items-center gap-2">
            <button
              onClick={() => setArchExpanded((v) => !v)}
              className="text-[11.5px] font-medium text-muted-foreground hover:text-foreground inline-flex items-center gap-1"
            >
              {archExpanded ? "Collapse" : "Expand"}
              <ArrowRight className={`h-3 w-3 transition-transform ${archExpanded ? "rotate-90" : ""}`} />
            </button>
            <Link
              to={pp("architecture")}
              className="text-[11.5px] font-medium inline-flex items-center gap-1 px-2 py-1 rounded border border-border hover:border-foreground/30 hover:bg-accent transition-colors"
            >
              View on canvas <ArrowRight className="h-3 w-3" />
            </Link>
          </div>
        </header>
        <div className="p-4">
          {serviceTotal === 0 ? (
            <div className="flex items-center gap-2 text-[12.5px] text-muted-foreground py-2">
              <CheckCircle2 className="h-4 w-4 text-muted-foreground" />
              No services on the canvas yet — open the canvas to add some.
            </div>
          ) : (
            <div className="flex flex-col gap-3">
              {Object.entries(inventory).map(([kind, names]) => (
                <div key={kind} className="flex items-start gap-3">
                  <span className="w-20 shrink-0 text-[10px] font-bold uppercase tracking-[0.16em] text-muted-foreground pt-1">{kind}</span>
                  <div className="flex flex-wrap gap-1.5 flex-1 min-w-0">
                    {(archExpanded ? names : names.slice(0, 5)).map((n, i) => (
                      <Badge key={`${kind}-${i}`} variant="outline" className="text-[10.5px]">{n}</Badge>
                    ))}
                    {!archExpanded && names.length > 5 && (
                      <span className="text-[10.5px] text-muted-foreground self-center">+{names.length - 5} more</span>
                    )}
                  </div>
                </div>
              ))}
              {archExpanded && (
                <div className="mt-2 pt-3 border-t border-border">
                  <SectionLabel>TOPOLOGY</SectionLabel>
                  <div className="flex flex-col gap-1.5 mt-2">
                    {arch.vnets.map((v) => (
                      <div key={v.name} className="text-[12px]">
                        <span className="font-semibold">{v.name}</span>
                        <span className="text-muted-foreground"> · {v.region} · {v.cidr} · {v.role}</span>
                      </div>
                    ))}
                  </div>
                </div>
              )}
            </div>
          )}
        </div>
      </div>

      {/* 3. Terraform section ────────────────────────────────── */}
      <TerraformSection
        bundle={bundle}
        format={format}
        dirtyCount={dirtyCount}
        analysis={analysis}
        archEmpty={serviceTotal === 0}
        tfState={tfState}
        lastGenAt={lastGenAt}
        filesExpanded={filesExpanded}
        setFilesExpanded={setFilesExpanded}
        openEditor={openEditor}
        onRegenerateTf={onRegenerateTf}
        regenerating={regenerating}
      />

      {/* 4. Inline AI Assistant ──────────────────────────────── */}
      <div
        className="relative overflow-hidden rounded-lg border bg-card p-4"
        style={{
          borderColor: `color-mix(in oklab, var(--color-status-purple) 30%, transparent)`,
          background: `color-mix(in oklab, var(--color-status-purple) 4%, var(--color-card))`,
        }}
      >
        <div className="flex items-center gap-2 mb-3">
          <span
            className="inline-flex h-7 w-7 items-center justify-center rounded-md ring-1"
            style={{
              background: `color-mix(in oklab, var(--color-status-purple) 14%, transparent)`,
              borderColor: `color-mix(in oklab, var(--color-status-purple) 30%, transparent)`,
              color: "var(--color-status-purple)",
            }}
          >
            <Sparkles className="h-3.5 w-3.5" />
          </span>
          <div>
            <SectionLabel accent="var(--color-status-purple)">AI ASSISTANT</SectionLabel>
            <div className="text-[11px] text-muted-foreground">Modify the architecture, optimize cost, fix findings — the agent applies changes back to the canvas + Terraform.</div>
          </div>
        </div>
        <div className="flex items-center gap-2">
          <input
            value={aiPrompt}
            onChange={(e) => setAiPrompt(e.target.value)}
            onKeyDown={(e) => { if (e.key === "Enter") askMatrixAi(aiPrompt); }}
            placeholder='e.g. "Remove networking for POC" · "Add a storage account" · "Reduce cost for non-prod"'
            className="flex-1 h-9 rounded-md border border-border bg-background px-3 text-[13px] focus:outline-none focus:ring-2 focus:ring-status-purple/40"
          />
          <Button onClick={() => askMatrixAi(aiPrompt)} disabled={!aiPrompt.trim()}>
            <Sparkles className="h-3.5 w-3.5" /> Ask
          </Button>
        </div>
        <div className="mt-2 flex flex-wrap gap-1.5">
          {[
            "Remove networking for POC",
            "Add a storage account",
            "Optimize cost for non-prod",
            "Fix high-severity findings",
          ].map((sample) => (
            <button
              key={sample}
              onClick={() => askMatrixAi(sample)}
              className="text-[10.5px] font-medium rounded-full border border-border bg-background px-2 py-0.5 hover:border-status-purple/40 hover:text-status-purple transition-colors"
            >
              {sample}
            </button>
          ))}
        </div>
        {ai.length > 0 && (
          <div className="mt-3 pt-3 border-t border-border">
            <div className="text-[10.5px] font-bold uppercase tracking-[0.18em] text-muted-foreground mb-1.5">Suggestions ({ai.length})</div>
            <div className="flex flex-col gap-1.5">
              {ai.slice(0, 3).map((a) => {
                const c =
                  a.severity === "critical" || a.severity === "high" ? "var(--color-status-fail)"
                  : a.severity === "medium" ? "var(--color-status-warning)"
                  : "var(--color-status-info)";
                return (
                  <div key={a.id} className="flex items-start gap-2.5">
                    <span aria-hidden className="h-1.5 w-1.5 rounded-full mt-[7px] shrink-0" style={{ background: c }} />
                    <div className="text-[12px] leading-snug">{a.title}</div>
                  </div>
                );
              })}
            </div>
          </div>
        )}
      </div>

      {/* 5. Simulation ───────────────────────────────────────── */}
      <div className="rounded-lg border border-border bg-card overflow-hidden">
        <header className="flex items-center justify-between px-4 py-3 border-b border-border">
          <div className="flex items-center gap-2">
            <SectionLabel accent={
              simState === "pass" ? "var(--color-status-pass)"
              : simState === "warn" ? "var(--color-status-warning)"
              : "var(--color-status-fail)"
            }>SIMULATION</SectionLabel>
            <span className="text-[11.5px] text-muted-foreground">· Terraform syntax · dependency · cost · security</span>
          </div>
          <div className="flex items-center gap-2">
            <span
              className="inline-flex items-center gap-1.5 text-[10.5px] font-bold uppercase tracking-[0.14em] px-1.5 py-0.5 rounded"
              style={{
                background: `color-mix(in oklab, ${simState === "pass" ? "var(--color-status-pass)" : simState === "warn" ? "var(--color-status-warning)" : "var(--color-status-fail)"} 14%, transparent)`,
                color: simState === "pass" ? "var(--color-status-pass)" : simState === "warn" ? "var(--color-status-warning)" : "var(--color-status-fail)",
              }}
            >
              {simState === "pass" ? "✓ passed" : simState === "warn" ? "⚠ warnings" : "✕ errors"}
            </span>
          </div>
        </header>
        <div className="p-4 grid sm:grid-cols-3 gap-3">
          <SmallStat label="Errors" value={String(simErrors)} tone={simErrors > 0 ? "fail" : "pass"} />
          <SmallStat label="Warnings" value={String(simWarnings)} tone={simWarnings > 0 ? "warning" : "pass"} />
          <SmallStat label="Info" value={String(simInfos)} />
        </div>
        {analysis.findings.length > 0 && (
          <div className="border-t border-border divide-y divide-border max-h-48 overflow-y-auto">
            {analysis.findings.slice(0, 6).map((f) => {
              const c =
                f.severity === "high" ? "var(--color-status-fail)"
                : f.severity === "medium" ? "var(--color-status-warning)"
                : "var(--color-status-info)";
              return (
                <div key={f.id} className="flex items-center gap-3 px-4 py-2.5">
                  <span aria-hidden className="h-2 w-2 rounded-full shrink-0" style={{ background: c }} />
                  <div className="min-w-0 flex-1">
                    <div className="text-[12.5px] leading-snug">{f.message}</div>
                    <div className="text-[10.5px] text-muted-foreground mt-0.5">
                      {f.framework}{f.where ? ` · ${f.where}` : ""}
                    </div>
                  </div>
                  <span
                    className="text-[10px] font-bold uppercase tracking-[0.14em] px-1.5 py-0.5 rounded"
                    style={{ background: `color-mix(in oklab, ${c} 14%, transparent)`, color: c }}
                  >
                    {f.severity}
                  </span>
                </div>
              );
            })}
          </div>
        )}
      </div>

      {/* 6. Actions ─────────────────────────────────────────── */}
      {/* Sync gate — when Terraform is outdated (canvas edited after
          last regenerate) we warn loudly above the Deploy strip and
          soft-disable the two deploy paths so the user can't ship a
          stale plan. 'Refine the canvas' stays clickable since it's
          the path BACK to editing. */}
      {tfState === "outdated" && (
        <div
          className="rounded-lg border bg-card p-3 flex items-center gap-3"
          style={{
            borderColor: `color-mix(in oklab, var(--color-status-warning) 50%, transparent)`,
            background: `color-mix(in oklab, var(--color-status-warning) 6%, var(--color-card))`,
          }}
        >
          <span
            className="inline-flex h-8 w-8 items-center justify-center rounded-md ring-1 shrink-0"
            style={{
              background: `color-mix(in oklab, var(--color-status-warning) 14%, transparent)`,
              borderColor: `color-mix(in oklab, var(--color-status-warning) 30%, transparent)`,
              color: "var(--color-status-warning)",
            }}
          >
            <AlertTriangle className="h-4 w-4" />
          </span>
          <div className="flex-1 min-w-0">
            <div className="text-[13px] font-semibold">Architecture changed since the last Terraform generation</div>
            <div className="text-[11.5px] text-muted-foreground mt-0.5">
              Regenerate Terraform before deploying — the live canvas doesn't match what would be applied otherwise.
            </div>
          </div>
          <Button onClick={onRegenerateTf} disabled={regenerating}>
            <RotateCcw className={`h-3.5 w-3.5 ${regenerating ? "animate-spin" : ""}`} />
            Regenerate now
          </Button>
        </div>
      )}
      <div className="rounded-lg border border-border bg-card p-4">
        <div className="flex items-center justify-between mb-3">
          <SectionLabel accent="var(--color-status-purple)">DEPLOY</SectionLabel>
          <span className="text-[10.5px] text-muted-foreground">
            {tfState === "outdated"
              ? "Outdated — regenerate before Deploy / Push."
              : tfState === "not-generated"
                ? "Generate Terraform first to enable Deploy / Push."
                : "Pick one — reversible until you Approve"}
          </span>
        </div>
        <div className="grid sm:grid-cols-3 gap-2.5">
          <NextStepCard
            accent="var(--color-agent-infra)"
            icon={Boxes}
            label="Deploy via Infra Agent"
            blurb="Collect Azure SP credentials, stage an approval row. Real terraform init/plan/apply runs only after you approve."
            cta={deployBusy ? "Queuing…" : cloudConnectionId ? "Stage approval →" : "Connect cloud →"}
            onClick={onDeployClick}
            disabled={tfState !== "in-sync" || deployBusy}
            disabledReason={tfState === "outdated" ? "Regenerate Terraform first" : "Generate Terraform first"}
          />
          <NextStepCard
            accent="var(--color-agent-cicd)"
            icon={GitBranch}
            label="Push to Git"
            blurb="Pick a provider (GitHub / Azure DevOps), pick a branch, stage an approval. The push fires only after you approve."
            cta={pushBusy ? "Queuing…" : "Pick provider →"}
            onClick={onPushClick}
            disabled={tfState !== "in-sync" || pushBusy}
            disabledReason={tfState === "outdated" ? "Regenerate Terraform first" : "Generate Terraform first"}
          />
          <NextStepCard
            accent="var(--color-status-purple)"
            icon={Network}
            label="Refine the canvas"
            blurb="Back to the Architecture Studio — add/remove services, modify configs, lock changes."
            cta="Open Studio"
            href={pp("architecture")}
          />
        </div>
      </div>

      {/* Footer hint — keeps secondary surfaces discoverable
          without dragging them into the primary view. */}
      <div className="text-[11px] text-muted-foreground text-center pt-2">
        Need Modules, Environments, Drift, or Landing Zones? Pick them in the sidebar. · Need the raw editor? <button onClick={openEditor} className="underline hover:text-foreground">Open editor</button>{" "}· Want a deeper review? <button onClick={() => navigate(pp("approvals"))} className="underline hover:text-foreground">Open Approvals</button>.
      </div>
    </div>
  );
}


// ─────────────────────────────────────────────────────────────────────
//   BranchPickerModal — explicit branch entry before push-to-git
// ─────────────────────────────────────────────────────────────────────
//
// Backend refuses an empty branch (commit 5849d87). This modal makes
// the choice explicit: a pre-filled suggestion the user can accept,
// edit, or replace. Light client-side validation mirrors the server's
// regex (no spaces / `..` / Git-ref invalid chars) so the user sees
// the problem before submit instead of bouncing off a 400.

function BranchPickerModal({
  open, provider, initialBranch, busy, onClose, onConfirm,
}: {
  open: boolean;
  provider: PushGitProvider;
  initialBranch: string;
  busy: boolean;
  onClose: () => void;
  onConfirm: (branch: string, base: string) => void;
}) {
  type Mode = "existing" | "new";
  const [mode, setMode] = useState<Mode>("new");
  const [pickedExisting, setPickedExisting] = useState<string>("");
  const [newBranch, setNewBranch] = useState(initialBranch);
  // Base branch — what the PR opens against. Defaults to the repo's
  // default branch (e.g. `main` or `master`) once the list lands.
  const [baseBranch, setBaseBranch] = useState<string>("main");
  const [branches, setBranches] = useState<string[]>([]);
  const [loadingBranches, setLoadingBranches] = useState(false);
  const [fetchError, setFetchError] = useState<string>("");

  // Reset + fetch when the modal opens (or provider changes).
  useEffect(() => {
    if (!open) return;
    setNewBranch(initialBranch);
    setPickedExisting("");
    setBranches([]);
    setFetchError("");
    setLoadingBranches(true);
    listBranches(provider)
      .then((r) => {
        setBranches(r.branches);
        setBaseBranch(r.default_branch || "main");
        if (!r.ok && r.detail) setFetchError(r.detail);
        // If we successfully got branches, default the picker to
        // "create new" mode — operators usually push to a fresh
        // branch. Toggle to existing if they want to overwrite one.
        if (r.ok && r.branches.length > 0) setMode("new");
      })
      .catch((e) => setFetchError(e instanceof Error ? e.message : String(e)))
      .finally(() => setLoadingBranches(false));
  }, [open, provider, initialBranch]);

  const effectiveBranch = mode === "existing" ? pickedExisting : newBranch.trim();
  const bad = !effectiveBranch
    ? "Branch is required."
    : mode === "new" && /[ ~^:?*[\\\t]/.test(effectiveBranch)
      ? "Branch name has invalid characters (no spaces, ~, ^, :, ?, *, [, \\)."
      : mode === "new" && effectiveBranch.includes("..")
        ? "Branch name can't contain '..'."
        : null;

  if (!open) return null;
  const providerLabel = provider === "github" ? "GitHub" : "Azure DevOps";
  return (
    <AnimatedModal open={open} onClose={onClose}>
      <div className="w-full max-w-lg bg-card border border-border rounded-lg shadow-2xl overflow-hidden">
        <div className="px-5 py-4 border-b border-border">
          <div className="text-[10px] uppercase tracking-wider text-muted-foreground">GitOps · {providerLabel}</div>
          <h2 className="text-base font-semibold">Pick a branch</h2>
          <p className="text-xs text-muted-foreground mt-0.5">
            The PR opens against the base branch. Pick from existing branches the repo has today, or create a new one.
          </p>
        </div>

        {/* Mode toggle — Existing vs New branch */}
        <div className="px-5 pt-4 flex items-center gap-1.5">
          <button
            type="button"
            onClick={() => setMode("existing")}
            disabled={branches.length === 0}
            className={`text-xs px-2.5 py-1 rounded-md border transition-colors ${
              mode === "existing"
                ? "border-status-purple/50 bg-status-purple/10 text-status-purple"
                : "border-border text-muted-foreground hover:text-foreground hover:bg-accent"
            } ${branches.length === 0 ? "opacity-50 cursor-not-allowed" : ""}`}
          >
            Push to existing
          </button>
          <button
            type="button"
            onClick={() => setMode("new")}
            className={`text-xs px-2.5 py-1 rounded-md border transition-colors ${
              mode === "new"
                ? "border-status-purple/50 bg-status-purple/10 text-status-purple"
                : "border-border text-muted-foreground hover:text-foreground hover:bg-accent"
            }`}
          >
            Create new branch
          </button>
        </div>

        <div className="p-5 space-y-3">
          {/* Base branch — always shown; defaults to repo default */}
          <label className="block space-y-1">
            <span className="text-xs font-medium text-foreground/80">Base branch (PR target)</span>
            {loadingBranches ? (
              <div className="text-[11px] text-muted-foreground inline-flex items-center gap-1">
                <Loader2Spinner small /> Fetching branches…
              </div>
            ) : branches.length > 0 ? (
              <select
                value={baseBranch}
                onChange={(e) => setBaseBranch(e.target.value)}
                className="w-full h-9 px-2 text-xs bg-background border border-border rounded-md font-mono focus:outline-none focus:ring-2 focus:ring-status-purple/40"
              >
                {branches.map((b) => <option key={b} value={b}>{b}</option>)}
              </select>
            ) : (
              <Input value={baseBranch} onChange={(e) => setBaseBranch(e.target.value)} placeholder="main" className="font-mono" />
            )}
          </label>

          {/* Source branch — existing dropdown OR new input */}
          {mode === "existing" ? (
            <label className="block space-y-1">
              <span className="text-xs font-medium text-foreground/80">Source branch</span>
              <select
                value={pickedExisting}
                onChange={(e) => setPickedExisting(e.target.value)}
                className="w-full h-9 px-2 text-xs bg-background border border-border rounded-md font-mono focus:outline-none focus:ring-2 focus:ring-status-purple/40"
              >
                <option value="" disabled>Pick a branch…</option>
                {branches.filter((b) => b !== baseBranch).map((b) => <option key={b} value={b}>{b}</option>)}
              </select>
              <span className="block text-[11px] text-muted-foreground">
                Overwrites the chosen branch with the generated TF files. Use for re-pushing to an in-flight feature branch.
              </span>
            </label>
          ) : (
            <label className="block space-y-1">
              <span className="text-xs font-medium text-foreground/80">New branch name</span>
              <Input
                value={newBranch}
                onChange={(e) => setNewBranch(e.target.value)}
                placeholder="matrix/<project>/<yyyy-mm-dd>"
                autoFocus
                className="font-mono"
              />
              {bad && <span className="block text-[11px] text-status-fail">{bad}</span>}
              {!bad && (
                <span className="block text-[11px] text-muted-foreground">
                  Tip: use a /-separated prefix so PR reviewers can filter — e.g. matrix/payments/2026-06-20.
                </span>
              )}
            </label>
          )}

          {fetchError && (
            <div className="text-[11px] text-status-warning leading-relaxed">
              Couldn't list branches: {fetchError}. You can still type a new branch name above.
            </div>
          )}
        </div>

        <div className="border-t border-border p-4 flex items-center justify-end gap-2">
          <Button variant="ghost" size="sm" onClick={onClose} disabled={busy}>Cancel</Button>
          <Button
            size="sm"
            onClick={() => bad ? undefined : onConfirm(effectiveBranch, baseBranch)}
            disabled={busy || !!bad}
            className="gap-1.5"
          >
            <GitBranch className="h-3.5 w-3.5" />
            {busy ? "Queuing…" : "Stage approval"}
          </Button>
        </div>
      </div>
    </AnimatedModal>
  );
}


function SmallStat({
  label, value, hint, tone,
}: { label: string; value: string; hint?: string; tone?: "pass" | "warning" | "fail" }) {
  const valueColor =
    tone === "pass"    ? "text-status-pass"
    : tone === "warning" ? "text-status-warning"
    : tone === "fail"    ? "text-status-fail"
    : "";
  return (
    <div className="rounded-md border border-border bg-background p-2.5">
      <div className="text-[10px] font-bold uppercase tracking-[0.18em] text-muted-foreground">{label}</div>
      <div className={`mt-1 text-[16px] font-bold tabular-nums leading-none ${valueColor}`}>{value}</div>
      {hint && <div className="mt-1 text-[10.5px] text-muted-foreground">{hint}</div>}
    </div>
  );
}

function NextStepCard({
  accent, icon: Icon, label, blurb, cta, href, onClick, disabled, disabledReason,
}: {
  accent: string;
  icon: ComponentType<{ className?: string }>;
  label: string;
  blurb: string;
  cta: string;
  /** Navigate to this href when clicked. Ignored if `onClick` is set. */
  href?: string;
  /** Fire this handler when clicked. Used for Deploy / Push cards
   *  that need to open a modal (cloud connection, provider picker,
   *  branch selection) before the action. */
  onClick?: () => void;
  /** Soft-block — when true the card renders as a non-link with a
   *  reduced opacity + tooltip explaining why. The user can still
   *  see the destination but can't navigate until the underlying
   *  gate (TF outdated / not generated) is resolved. */
  disabled?: boolean;
  disabledReason?: string;
}) {
  const body = (
    <>
      <span
        aria-hidden
        className="pointer-events-none absolute -top-8 -left-8 h-20 w-20 rounded-full blur-2xl opacity-20 group-hover:opacity-35 transition-opacity"
        style={{ background: accent }}
      />
      <span
        className="relative inline-flex h-7 w-7 items-center justify-center rounded-md ring-1"
        style={{
          background: `color-mix(in oklab, ${accent} 14%, transparent)`,
          borderColor: `color-mix(in oklab, ${accent} 30%, transparent)`,
          color: accent,
        }}
      >
        <Icon className="h-3.5 w-3.5" />
      </span>
      <div className="relative text-[13px] font-semibold tracking-tight">{label}</div>
      <div className="relative text-[11.5px] text-muted-foreground leading-relaxed">{blurb}</div>
      <div
        className="relative mt-1 text-[11px] font-medium inline-flex items-center gap-1"
        style={{ color: disabled ? "var(--color-muted-foreground)" : accent }}
      >
        {disabled ? `${cta} (gated)` : cta}
        <ArrowRight className={`h-3 w-3 transition-transform ${disabled ? "" : "group-hover:translate-x-0.5"}`} />
      </div>
    </>
  );
  if (disabled) {
    return (
      <div
        title={disabledReason ?? "Disabled"}
        aria-disabled="true"
        className="group relative overflow-hidden rounded-lg border border-border bg-card p-3 opacity-55 cursor-not-allowed flex flex-col gap-1.5"
      >
        {body}
      </div>
    );
  }
  // Action-firing variant (Deploy / Push) — render a button so the
  // onClick opens a modal instead of navigating away. Link variant
  // stays the default for navigation-only cards.
  if (onClick) {
    return (
      <button
        type="button"
        onClick={onClick}
        className="group relative overflow-hidden rounded-lg border border-border bg-card p-3 hover:border-foreground/30 transition-colors flex flex-col gap-1.5 text-left w-full"
      >
        {body}
      </button>
    );
  }
  return (
    <Link
      to={href ?? "#"}
      className="group relative overflow-hidden rounded-lg border border-border bg-card p-3 hover:border-foreground/30 transition-colors flex flex-col gap-1.5"
    >
      {body}
    </Link>
  );
}


// ── Terraform section (Studio · Section 3) ────────────────────────
function TerraformSection({
  bundle, format, dirtyCount, analysis, archEmpty,
  tfState, lastGenAt, filesExpanded, setFilesExpanded,
  openEditor, onRegenerateTf, regenerating,
}: {
  bundle: ReturnType<typeof generateIacBundle>;
  format: ReturnType<typeof resolveIacFormat>;
  dirtyCount: number;
  analysis: ReturnType<typeof analyzeArchitecture>;
  archEmpty: boolean;
  tfState: TfLifecycleState;
  lastGenAt: string | null;
  filesExpanded: boolean;
  setFilesExpanded: (b: boolean) => void;
  openEditor: () => void;
  onRegenerateTf: () => void;
  regenerating: boolean;
}) {
  // Tri-state pill colour + label.
  const pill = tfState === "in-sync"
    ? { color: "var(--color-status-pass)",    label: "✓ in sync" }
    : tfState === "outdated"
      ? { color: "var(--color-status-warning)", label: "⚠ outdated" }
      : { color: "var(--color-muted-foreground)", label: "✕ not generated" };

  // Friendly relative timestamp for the last regeneration. Mirrors
  // the formatRelative helper used elsewhere but stays inline so
  // the section is self-contained.
  const lastGenText = (() => {
    if (!lastGenAt) return "Never generated";
    try {
      const diff = Date.now() - new Date(lastGenAt).getTime();
      const min = Math.floor(diff / 60000);
      if (min < 1) return "just now";
      if (min < 60) return `${min}m ago`;
      const hr = Math.floor(min / 60);
      if (hr < 24) return `${hr}h ago`;
      const day = Math.floor(hr / 24);
      return `${day}d ago`;
    } catch {
      return "—";
    }
  })();

  const primaryLabel =
    tfState === "not-generated" ? "Generate Terraform"
    : tfState === "outdated"    ? "Regenerate Terraform"
    : "Re-run generation";

  // Section-level border tint to reinforce the state.
  const sectionBorder =
    tfState === "outdated"
      ? `color-mix(in oklab, var(--color-status-warning) 36%, transparent)`
      : "var(--color-border)";
  const sectionTint =
    tfState === "outdated"
      ? `color-mix(in oklab, var(--color-status-warning) 4%, var(--color-card))`
      : "var(--color-card)";

  return (
    <div
      className="rounded-lg border overflow-hidden"
      style={{ borderColor: sectionBorder, background: sectionTint }}
    >
      <header className="flex items-center justify-between gap-3 px-4 py-3 border-b border-border flex-wrap">
        <div className="flex items-center gap-2 flex-wrap">
          <SectionLabel accent="var(--color-agent-cicd)">TERRAFORM</SectionLabel>
          <span className="text-[11.5px] text-muted-foreground">
            · {bundle.files.length} {IAC_META[format].label} file{bundle.files.length === 1 ? "" : "s"}{dirtyCount > 0 && ` · ${dirtyCount} edited`}
          </span>
          <span
            className="inline-flex items-center gap-1.5 text-[10.5px] font-bold uppercase tracking-[0.14em] px-1.5 py-0.5 rounded"
            style={{
              background: `color-mix(in oklab, ${pill.color} 14%, transparent)`,
              color: pill.color,
            }}
          >
            {pill.label}
          </span>
          <span className="text-[10.5px] text-muted-foreground">
            · Last generated: <span className="font-medium text-foreground">{lastGenText}</span>
          </span>
        </div>
        <div className="flex items-center gap-2">
          <button
            onClick={() => setFilesExpanded(!filesExpanded)}
            disabled={bundle.files.length === 0}
            className="text-[11.5px] font-medium text-muted-foreground hover:text-foreground inline-flex items-center gap-1 disabled:opacity-50 disabled:cursor-not-allowed"
          >
            {filesExpanded ? "Hide files" : "View files"}
            <ArrowRight className={`h-3 w-3 transition-transform ${filesExpanded ? "rotate-90" : ""}`} />
          </button>
          <button
            onClick={openEditor}
            disabled={bundle.files.length === 0}
            className="text-[11.5px] font-medium inline-flex items-center gap-1 px-2 py-1 rounded border border-border hover:border-foreground/30 hover:bg-accent transition-colors disabled:opacity-50 disabled:cursor-not-allowed"
          >
            Open editor <ArrowRight className="h-3 w-3" />
          </button>
          <Button
            onClick={onRegenerateTf}
            disabled={regenerating || archEmpty}
            title={archEmpty
              ? "Add services to the canvas first."
              : tfState === "not-generated"
                ? "Generate Terraform for the first time."
                : tfState === "outdated"
                  ? "The canvas changed since the last generation — regenerate."
                  : "Re-run the generator with the current canvas."}
          >
            {regenerating
              ? <><Loader2Spinner /> Generating…</>
              : <><Sparkles className="h-3.5 w-3.5" /> {primaryLabel}</>}
          </Button>
        </div>
      </header>
      <div className="p-4">
        {archEmpty ? (
          <div className="flex items-center gap-2 text-[12.5px] text-muted-foreground">
            <CheckCircle2 className="h-4 w-4 text-muted-foreground" />
            No services on the canvas — add resources first, then Generate Terraform.
          </div>
        ) : (
          <>
            <div className="grid sm:grid-cols-3 gap-3">
              <SmallStat label="Files" value={String(bundle.files.length)} />
              <SmallStat label="Resources" value={String(analysis.resourceCount)} />
              <SmallStat label="Modules" value="1" hint="single root module" />
            </div>
            {tfState === "outdated" && (
              <div
                className="mt-3 px-3 py-2 rounded-md border text-[11.5px] flex items-center gap-2"
                style={{
                  borderColor: `color-mix(in oklab, var(--color-status-warning) 36%, transparent)`,
                  background: `color-mix(in oklab, var(--color-status-warning) 6%, transparent)`,
                  color: "var(--color-status-warning)",
                }}
              >
                <AlertTriangle className="h-3.5 w-3.5 shrink-0" />
                <span className="font-medium">Architecture changed.</span>
                <span className="opacity-90">Regenerate Terraform to continue.</span>
              </div>
            )}
            {filesExpanded && (
              <div className="mt-3 border-t border-border pt-3 max-h-64 overflow-y-auto">
                <SectionLabel>FILES</SectionLabel>
                <ul className="mt-2 flex flex-col gap-0.5">
                  {bundle.files.map((f) => (
                    <li key={f.path} className="flex items-center gap-2 text-[11.5px] font-mono">
                      <FileText className="h-3 w-3 text-muted-foreground" />
                      <span className="truncate">{f.path}</span>
                      <span className="ml-auto text-muted-foreground/70">{f.language}</span>
                    </li>
                  ))}
                </ul>
              </div>
            )}
          </>
        )}
      </div>
    </div>
  );
}


// ── Regeneration progress modal ───────────────────────────────────
// Walks through the REGEN_STAGES list with a check mark per
// completed stage and a spinner on the in-flight one. Doesn't take
// any business inputs — the parent runs the regen async and just
// passes the current stage index.
function RegenerationModal({
  open, stage,
}: { open: boolean; stage: number }) {
  return (
    <AnimatedModal open={open} onClose={() => { /* non-dismissible while running */ }}>
      <div className="bg-card border border-border rounded-xl shadow-2xl overflow-hidden flex flex-col w-[min(96vw,520px)]">
        <header className="px-5 py-3 border-b border-border flex items-center gap-2 shrink-0">
          <span
            className="inline-flex h-7 w-7 items-center justify-center rounded-md ring-1"
            style={{
              background: `color-mix(in oklab, var(--color-agent-cicd) 14%, transparent)`,
              borderColor: `color-mix(in oklab, var(--color-agent-cicd) 30%, transparent)`,
              color: "var(--color-agent-cicd)",
            }}
          >
            <Sparkles className="h-3.5 w-3.5" />
          </span>
          <div>
            <div className="text-[14px] font-semibold tracking-tight">Generating Terraform</div>
            <div className="text-[11px] text-muted-foreground">Hold tight — six stages, ~3 seconds total.</div>
          </div>
        </header>
        <ol className="p-4 flex flex-col gap-2.5">
          {REGEN_STAGES.map((s, i) => {
            const done = i < stage;
            const active = i === stage;
            const future = i > stage;
            return (
              <li key={s.label} className="flex items-start gap-3">
                <span
                  className="inline-flex h-6 w-6 items-center justify-center rounded-full ring-1 shrink-0 mt-0.5"
                  style={{
                    background: done
                      ? `color-mix(in oklab, var(--color-status-pass) 14%, transparent)`
                      : active
                        ? `color-mix(in oklab, var(--color-status-purple) 14%, transparent)`
                        : "transparent",
                    borderColor: done
                      ? `color-mix(in oklab, var(--color-status-pass) 30%, transparent)`
                      : active
                        ? `color-mix(in oklab, var(--color-status-purple) 30%, transparent)`
                        : "var(--color-border)",
                    color: done
                      ? "var(--color-status-pass)"
                      : active
                        ? "var(--color-status-purple)"
                        : "var(--color-muted-foreground)",
                  }}
                >
                  {done
                    ? <CheckCircle2 className="h-3.5 w-3.5" />
                    : active
                      ? <Loader2Spinner small />
                      : <span className="text-[10px] font-bold">{i + 1}</span>}
                </span>
                <div className={`min-w-0 flex-1 ${future ? "opacity-50" : ""}`}>
                  <div className="text-[12.5px] font-semibold">{s.label}</div>
                  <div className="text-[11px] text-muted-foreground leading-relaxed">{s.detail}</div>
                </div>
              </li>
            );
          })}
        </ol>
      </div>
    </AnimatedModal>
  );
}


function Loader2Spinner({ small }: { small?: boolean }) {
  return (
    <svg
      className={`animate-spin ${small ? "h-3 w-3" : "h-3.5 w-3.5"}`}
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="3"
      strokeLinecap="round"
    >
      <path d="M21 12a9 9 0 0 1-9 9" />
    </svg>
  );
}

// Composer + Validation + GitOps components removed in v3 — their
// content folded into the unified Studio view above. The Studio's
// architecture-preview card covers Composer; its simulation section
// covers Validation; its action strip covers the GitOps pointer.

function TerraformCenter({ bundle, canonicalBundle, archId, edits, addedFiles, deletedPaths }: {
  bundle: ReturnType<typeof generateIacBundle>;
  canonicalBundle: ReturnType<typeof generateIacBundle>;
  archId: string;
  edits: Record<string, string>;
  addedFiles: AddedFile[];
  deletedPaths: Set<string>;
}) {
  const toast = useToast();
  const [selected, setSelected] = useState(bundle.primary);
  const [editing, setEditing] = useState(false);
  // Draft is the unsaved buffer the editor binds to. Switching files commits
  // the buffer back to local state keyed by path so partial edits don't get
  // lost when the user clicks around the file tree before saving.
  const [draft, setDraft] = useState<Record<string, string>>({});
  // File-tree dialog state — controls New / Rename modals. New = open
  // an empty filename prompt; Rename = open the prompt pre-filled with
  // the selected path.
  const [dialog, setDialog] = useState<{ mode: "new" | "rename"; initial: string } | null>(null);

  // The canonical lookup must check the un-deleted canonical set, not
  // the displayed bundle — a rename creates an added file with new
  // content and tombstones the original; we still want the diff to
  // compare against the original generated content.
  const file = bundle.files.find((f) => f.path === selected) ?? bundle.files[0];
  const isAddedFile = !!(file && addedFiles.some((a) => a.path === file.path));
  const canonical = canonicalBundle.files.find((f) => f.path === file?.path);
  const canonicalContent = canonical?.content ?? "";
  const savedContent = file?.content ?? "";
  const draftContent = draft[file?.path ?? ""];
  const liveContent = draftContent ?? savedContent;
  const dirtyDraft = draftContent != null && draftContent !== savedContent;
  const dirtyVsCanonical = !isAddedFile && liveContent !== canonicalContent;
  const dirtyFiles = useMemo(
    () => new Set(canonicalBundle.files.filter((f) => (edits[f.path] ?? f.content) !== f.content).map((f) => f.path)),
    [canonicalBundle, edits],
  );

  // Whenever the underlying bundle changes (file added/removed/renamed),
  // ensure the selected file still points at something visible.
  useEffect(() => {
    if (!bundle.files.some((f) => f.path === selected)) {
      setSelected(bundle.files[0]?.path ?? bundle.primary);
    }
  }, [bundle, selected]);

  const dl = (f: IacFile) => downloadText(f.path.replace(/\//g, "__"), f.content, "text/plain");
  const save = () => {
    if (!file || draftContent == null) return;
    // Added (user-created) files persist content via the iac-files
    // store; canonical files use the iac-edits overlay. Same UX, two
    // backing stores — the choice is invisible to the user.
    if (isAddedFile) {
      updateAddedFileContent(archId, file.path, draftContent);
    } else {
      saveIacEdit(archId, file.path, draftContent);
    }
    setDraft((d) => { const n = { ...d }; delete n[file.path]; return n; });
    toast.push({ kind: "success", title: "Saved", body: `${file.path} — edits persisted.` });
  };
  const revert = () => {
    if (!file) return;
    discardIacEdit(archId, file.path);
    setDraft((d) => { const n = { ...d }; delete n[file.path]; return n; });
    toast.push({ kind: "info", title: "Reverted", body: `${file.path} — back to generated content.` });
  };
  const revertAll = () => {
    discardAllIacEdits(archId);
    setDraft({});
    toast.push({ kind: "info", title: "All edits reverted", body: "Every file is back to the generated content." });
  };

  // ── File-tree mutations ───────────────────────────────────────
  const allPaths = useMemo(
    () => new Set(bundle.files.map((f) => f.path)),
    [bundle],
  );

  const createFile = (path: string, content: string) => {
    addFile(archId, { path, content, language: languageFromPath(path) });
    setSelected(path);
    setEditing(true);
    toast.push({ kind: "success", title: "File created", body: path });
  };

  const renameFile = (oldPath: string, newPath: string) => {
    if (oldPath === newPath) return;
    // Renaming an added file: drop old + add new with same content.
    // Renaming a canonical file: tombstone old + add new with current
    // content (so any saved edits travel with the rename).
    const cur = bundle.files.find((f) => f.path === oldPath);
    const content = cur?.content ?? "";
    if (addedFiles.some((a) => a.path === oldPath)) {
      removeAddedFile(archId, oldPath);
    } else {
      markPathDeleted(archId, oldPath);
      discardIacEdit(archId, oldPath);
    }
    addFile(archId, { path: newPath, content, language: languageFromPath(newPath) });
    setSelected(newPath);
    toast.push({ kind: "success", title: "Renamed", body: `${oldPath} → ${newPath}` });
  };

  const deleteFile = (path: string) => {
    if (!confirm(`Delete ${path}?`)) return;
    if (addedFiles.some((a) => a.path === path)) {
      removeAddedFile(archId, path);
    } else {
      markPathDeleted(archId, path);
      discardIacEdit(archId, path);
    }
    setDraft((d) => { const n = { ...d }; delete n[path]; return n; });
    toast.push({ kind: "info", title: "Deleted", body: path });
  };

  const restoreDeleted = (path: string) => {
    unmarkPathDeleted(archId, path);
    setSelected(path);
    toast.push({ kind: "info", title: "Restored", body: `${path} — back in the file tree.` });
  };

  // ── Inline linting + diff view ────────────────────────────────
  // HCL-only for now: the lint pass only catches HCL-shaped issues
  // (unbalanced braces, unterminated strings, hardcoded secrets).
  // Future yaml/json validators slot in here on a per-language switch.
  const lintMarkers = useMemo(
    () => {
      if (!file || file.language !== "hcl") return [];
      return lintHcl(liveContent).map((m) => ({
        startLineNumber: m.startLineNumber,
        startColumn: m.startColumn,
        endLineNumber: m.endLineNumber,
        endColumn: m.endColumn,
        message: m.message,
        severity: toMonacoSeverity(m.severity),
      }));
    },
    [file, liveContent],
  );
  const lintSummary = useMemo(() => summarizeMarkers(
    file?.language === "hcl" ? lintHcl(liveContent) : [],
  ), [file, liveContent]);

  // Diff mode swaps the editor for the side-by-side DiffEditor showing
  // canonical (generated) vs current content. Only meaningful for
  // canonical files — user-added files have no "generated" baseline.
  const [diffMode, setDiffMode] = useState(false);
  const canShowDiff = !isAddedFile && !!canonical;
  useEffect(() => {
    // Auto-close diff when switching to a file that doesn't have a
    // canonical baseline (user-added file).
    if (diffMode && !canShowDiff) setDiffMode(false);
  }, [diffMode, canShowDiff]);

  return (
    <Card><CardContent className="p-0"><div className="flex min-h-[460px]">
      <div className="w-60 shrink-0 border-r border-border py-2 overflow-y-auto">
        <div className="px-3 py-1.5 flex items-center justify-between">
          <span className="text-[10px] uppercase tracking-wider text-muted-foreground inline-flex items-center gap-1"><Folder className="h-3 w-3" /> {bundle.files.length} files</span>
          <div className="flex items-center gap-2">
            <button
              onClick={() => setDialog({ mode: "new", initial: "" })}
              title="New file"
              className="text-[10px] text-muted-foreground hover:text-foreground inline-flex items-center gap-1"
            >
              <Plus className="h-3 w-3" /> new
            </button>
            {dirtyFiles.size > 0 && (
              <button onClick={revertAll} title="Revert every edit" className="text-[10px] text-status-warning hover:underline inline-flex items-center gap-1">
                <RotateCcw className="h-3 w-3" /> revert all
              </button>
            )}
            <button onClick={() => { bundle.files.forEach((f, i) => setTimeout(() => dl(f), i * 200)); toast.push({ kind: "success", title: "Downloading", body: `${bundle.files.length} files.` }); }} className="text-[10px] text-muted-foreground hover:text-foreground inline-flex items-center gap-1">
              <Download className="h-3 w-3" /> all
            </button>
          </div>
        </div>
        {bundle.files.map((f) => {
          const isDirty = dirtyFiles.has(f.path);
          const hasDraft = draft[f.path] != null;
          const isAdded = addedFiles.some((a) => a.path === f.path);
          return (
            <div
              key={f.path}
              className={`group w-full text-left px-3 py-1 text-[11px] font-mono flex items-center gap-1.5 ${f.path === selected ? "bg-secondary text-foreground" : "text-muted-foreground hover:text-foreground"}`}
              title={isAdded ? "User-created" : isDirty ? "Modified vs generated" : undefined}
            >
              <button onClick={() => setSelected(f.path)} className="flex items-center gap-1.5 flex-1 min-w-0 text-left">
                <FileText className={`h-3 w-3 shrink-0 ${isAdded ? "text-status-pass" : "opacity-60"}`} />
                <span className="truncate flex-1">{f.path}</span>
                {(isDirty || hasDraft) && (
                  <span className={`h-1.5 w-1.5 rounded-full shrink-0 ${hasDraft ? "bg-status-warning" : "bg-status-purple"}`} />
                )}
              </button>
              {/* Per-file controls — visible on hover only so the list
                  stays clean. Rename + delete cover the file-mutation
                  basics; no need for cut/copy since the IaC bundle is
                  small enough to manage by direct edit. */}
              <span className="hidden group-hover:flex items-center gap-0.5 shrink-0">
                <button
                  onClick={(e) => { e.stopPropagation(); setDialog({ mode: "rename", initial: f.path }); setSelected(f.path); }}
                  title="Rename"
                  className="p-0.5 rounded text-muted-foreground hover:bg-background hover:text-foreground"
                >
                  <Pencil className="h-3 w-3" />
                </button>
                <button
                  onClick={(e) => { e.stopPropagation(); deleteFile(f.path); }}
                  title="Delete"
                  className="p-0.5 rounded text-muted-foreground hover:bg-background hover:text-status-fail"
                >
                  <X className="h-3 w-3" />
                </button>
              </span>
            </div>
          );
        })}

        {/* Hidden (tombstoned) canonical files — surfaced under a small
            footer so the user can restore them. Only visible when at
            least one path is tombstoned. */}
        {deletedPaths.size > 0 && (
          <div className="mt-3 border-t border-border pt-2">
            <div className="px-3 pb-1 text-[10px] uppercase tracking-wider text-muted-foreground">Hidden ({deletedPaths.size})</div>
            {Array.from(deletedPaths).map((p) => (
              <button
                key={p}
                onClick={() => restoreDeleted(p)}
                className="w-full text-left px-3 py-1 text-[11px] font-mono text-muted-foreground/70 hover:text-foreground flex items-center gap-1.5"
                title={`Restore ${p}`}
              >
                <RotateCcw className="h-3 w-3 shrink-0 opacity-60" />
                <span className="truncate flex-1 line-through">{p}</span>
              </button>
            ))}
          </div>
        )}
      </div>
      <div className="flex-1 min-w-0 p-3 flex flex-col gap-2">
        {/* Toolbar */}
        <div className="flex items-center justify-between gap-2 flex-wrap">
          <div className="flex items-center gap-2 min-w-0">
            <span className="font-mono text-xs truncate">{file?.path}</span>
            {file?.language && <span className="text-[10px] uppercase tracking-wider text-muted-foreground shrink-0">{file.language}</span>}
            {dirtyVsCanonical && (
              <span className="text-[10px] text-status-purple shrink-0 inline-flex items-center gap-1">
                <span className="h-1.5 w-1.5 rounded-full bg-status-purple" /> modified
              </span>
            )}
            {dirtyDraft && (
              <span className="text-[10px] text-status-warning shrink-0 inline-flex items-center gap-1">
                <span className="h-1.5 w-1.5 rounded-full bg-status-warning" /> unsaved
              </span>
            )}
          </div>
          <div className="flex items-center gap-1.5 shrink-0">
            {/* Lint summary badge — only shown for HCL files with at
                least one finding. Click to focus the issues panel
                below the editor. */}
            {file?.language === "hcl" && (lintSummary.errors + lintSummary.warnings + lintSummary.infos) > 0 && (
              <span
                className="inline-flex items-center gap-1.5 text-[10px] px-1.5 py-1 rounded border border-border bg-card"
                title="Inline HCL diagnostics — see editor underlines or the panel below."
              >
                {lintSummary.errors > 0 && <span className="text-status-fail font-semibold">●{lintSummary.errors}</span>}
                {lintSummary.warnings > 0 && <span className="text-status-warning font-semibold">●{lintSummary.warnings}</span>}
                {lintSummary.infos > 0 && <span className="text-status-info font-semibold">●{lintSummary.infos}</span>}
              </span>
            )}
            {canShowDiff && (
              <Button
                size="sm"
                variant={diffMode ? "primary" : "ghost"}
                onClick={() => setDiffMode((m) => !m)}
                title="Compare current content against the generated baseline"
              >
                <GitBranch className="h-3.5 w-3.5" /> Diff
              </Button>
            )}
            {!editing ? (
              <Button size="sm" variant="outline" onClick={() => setEditing(true)} disabled={diffMode}>
                <Pencil className="h-3.5 w-3.5" /> Edit
              </Button>
            ) : (
              <>
                <Button size="sm" variant="ghost" onClick={() => { setEditing(false); setDraft((d) => { if (!file) return d; const n = { ...d }; delete n[file.path]; return n; }); }}>
                  <Eye className="h-3.5 w-3.5" /> View
                </Button>
                {dirtyVsCanonical && (
                  <Button size="sm" variant="ghost" onClick={revert}>
                    <RotateCcw className="h-3.5 w-3.5" /> Revert
                  </Button>
                )}
                <Button size="sm" onClick={save} disabled={!dirtyDraft}>
                  <Save className="h-3.5 w-3.5" /> Save
                </Button>
              </>
            )}
          </div>
        </div>
        {/* Body — Diff view wins when active, else Monaco editor (when
            in edit mode) else read-only viewer. */}
        {file && (
          diffMode && canonical
            ? <MonacoDiffViewer
                original={canonicalContent}
                modified={liveContent}
                language={file.language}
                height={420}
              />
            : editing
              ? <MonacoEditor
                  value={liveContent}
                  language={file.language}
                  onChange={(v) => setDraft((d) => ({ ...d, [file.path]: v }))}
                  markers={lintMarkers}
                  height={420}
                />
              : <CodeViewer code={savedContent} language={file.language} maxHeight={420} />
        )}
        <p className="text-[10px] text-muted-foreground">
          {diffMode
            ? "Side-by-side diff: generated baseline on the left, your current content on the right. Click Diff again to return."
            : editing
              ? "Edits persist locally per architecture. Save commits to this browser; Revert restores the generated content. HCL files lint live — squigglies surface unbalanced braces, hardcoded secrets, unterminated strings."
              : "Read-only view. Click Edit to open Monaco — full editor with HCL highlighting, multi-cursor, find/replace."}
        </p>
      </div>
    </div></CardContent>

      {/* New / Rename modal — single component for both modes because
          they share the validate-then-commit shape. */}
      {dialog && (
        <FilenameDialog
          mode={dialog.mode}
          initial={dialog.initial}
          existing={dialog.mode === "rename"
            ? new Set(Array.from(allPaths).filter((p) => p !== dialog.initial))
            : allPaths}
          onCancel={() => setDialog(null)}
          onSubmit={(newName) => {
            if (dialog.mode === "new") createFile(newName, "");
            else renameFile(dialog.initial, newName);
            setDialog(null);
          }}
        />
      )}
    </Card>
  );
}

// ── Filename prompt ────────────────────────────────────────────────
function FilenameDialog({ mode, initial, existing, onSubmit, onCancel }: {
  mode: "new" | "rename";
  initial: string;
  existing: Set<string>;
  onSubmit: (name: string) => void;
  onCancel: () => void;
}) {
  const [value, setValue] = useState(initial);
  const error = validateFilename(value, existing);
  return (
    <AnimatedModal open onClose={onCancel}>
      <div className="bg-card border border-border rounded-lg shadow-xl overflow-hidden">
        <header className="px-4 py-3 border-b border-border flex items-center gap-2">
          <FileText className="h-4 w-4 text-status-purple" />
          <div className="text-sm font-semibold">{mode === "new" ? "New file" : "Rename file"}</div>
        </header>
        <div className="p-4 flex flex-col gap-3 min-w-[28rem]">
          <label className="text-[11px] uppercase tracking-wider text-muted-foreground">Filename</label>
          <Input
            value={value}
            onChange={(e) => setValue(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === "Enter" && !error && value.trim()) onSubmit(value.trim());
              if (e.key === "Escape") onCancel();
            }}
            placeholder="e.g. modules/network.tf"
            className="font-mono text-sm"
            autoFocus
          />
          {error
            ? <div className="text-[11px] text-status-fail inline-flex items-center gap-1.5"><AlertTriangle className="h-3 w-3" /> {error}</div>
            : <div className="text-[11px] text-muted-foreground">Use forward slashes for folders. Extension picks the syntax (.tf, .yaml, .json, .md).</div>}
        </div>
        <footer className="px-4 py-3 border-t border-border flex items-center justify-end gap-2">
          <Button size="sm" variant="ghost" onClick={onCancel}>Cancel</Button>
          <Button size="sm" onClick={() => !error && value.trim() && onSubmit(value.trim())} disabled={!!error || !value.trim()}>
            {mode === "new" ? "Create" : "Rename"}
          </Button>
        </footer>
      </div>
    </AnimatedModal>
  );
}

function ModuleRegistry() {
  const toast = useToast();
  // Map category tag → agent identity colour so cards read at a
  // glance (network = infra blue, security = security red, etc.).
  const tagAccent = (tags: string[]): string => {
    if (tags.includes("security")) return "var(--color-agent-security)";
    if (tags.includes("network") || tags.includes("edge") || tags.includes("landing-zone")) return "var(--color-agent-infra)";
    if (tags.includes("data")) return "var(--color-agent-quality)";
    if (tags.includes("compute") || tags.includes("containers")) return "var(--color-agent-cicd)";
    if (tags.includes("monitoring")) return "var(--color-agent-l1ops)";
    return "var(--color-status-purple)";
  };
  return (
    <div className="flex flex-col gap-3">
      <div className="flex items-center justify-between">
        <SectionLabel>REUSABLE MODULES · {MODULE_CATALOG.length}</SectionLabel>
        <Button variant="ghost" size="sm" onClick={() => toast.push({ kind: "info", title: "Publish module", body: "Save a canvas selection as a reusable module (coming soon)." })}>
          <Plus className="h-3.5 w-3.5" /> Publish module
        </Button>
      </div>
      <div className="grid sm:grid-cols-2 lg:grid-cols-3 gap-3">
        {MODULE_CATALOG.map((m) => {
          const accent = tagAccent(m.tags);
          return (
            <div
              key={m.name}
              className="group relative overflow-hidden rounded-lg border border-border bg-card p-4 hover:border-foreground/30 transition-colors"
            >
              <span
                aria-hidden
                className="pointer-events-none absolute -top-10 -left-10 h-20 w-20 rounded-full blur-2xl opacity-20 group-hover:opacity-35 transition-opacity"
                style={{ background: accent }}
              />
              <div className="relative flex items-center gap-2">
                <span
                  className="inline-flex h-7 w-7 items-center justify-center rounded-md ring-1 shrink-0"
                  style={{
                    background: `color-mix(in oklab, ${accent} 14%, transparent)`,
                    borderColor: `color-mix(in oklab, ${accent} 30%, transparent)`,
                    color: accent,
                  }}
                >
                  <Package className="h-3.5 w-3.5" />
                </span>
                <span className="font-mono text-[12.5px] font-semibold truncate">{m.name}</span>
              </div>
              <div className="relative text-[12px] text-muted-foreground leading-snug mt-2">{m.desc}</div>
              <div className="relative flex items-center gap-1.5 flex-wrap mt-2">
                {m.tags.map((t) => <Badge key={t} variant="outline" className="text-[10px]">{t}</Badge>)}
              </div>
              <div className="relative flex items-center justify-between text-[11px] text-muted-foreground mt-3 pt-2 border-t border-border">
                <span className="inline-flex items-center gap-1">
                  <GitBranch className="h-3 w-3" /> {m.uses.toLocaleString()} uses
                </span>
                <button
                  onClick={() => toast.push({ kind: "info", title: "Use module", body: `Compose ${m.name} (coming soon).` })}
                  className="font-medium inline-flex items-center gap-1"
                  style={{ color: accent }}
                >
                  Use <ArrowRight className="h-3 w-3" />
                </button>
              </div>
            </div>
          );
        })}
      </div>
    </div>
  );
}

function Environments() {
  // Per-env accent so the four cards aren't identical-looking neutrals.
  // Order maps DEV → blue, QA → cicd amber, UAT → quality green, PROD → fail red.
  const envAccent = (idx: number): string => {
    const palette = [
      "var(--color-agent-infra)",
      "var(--color-agent-cicd)",
      "var(--color-agent-quality)",
      "var(--color-status-fail)",
    ];
    return palette[idx % palette.length];
  };
  return (
    <div className="flex flex-col gap-3">
      <SectionLabel>ENVIRONMENTS · {ENVIRONMENTS.length}</SectionLabel>
      <div className="grid sm:grid-cols-2 lg:grid-cols-4 gap-3">
        {ENVIRONMENTS.map((e, i) => {
          const accent = envAccent(i);
          return (
            <div
              key={e.id}
              className="relative overflow-hidden rounded-lg border border-border bg-card p-4"
            >
              <span
                aria-hidden
                className="absolute left-0 top-3 bottom-3 w-[3px] rounded-r"
                style={{ background: accent, opacity: 0.8 }}
              />
              <div className="flex items-center justify-between">
                <span className="text-[14px] font-semibold tracking-tight">{e.label}</span>
                <Badge variant="outline" className="text-[10px]">×{e.costFactor}</Badge>
              </div>
              <div className="mt-2">
                <Row k="Sizing" v={e.sizing} />
                <Row k="Replicas" v={e.replicas} />
              </div>
              <div className="mt-2 flex flex-wrap gap-1">
                {e.policies.map((p) => <Badge key={p} variant="outline" className="text-[10px]">{p}</Badge>)}
              </div>
            </div>
          );
        })}
      </div>
    </div>
  );
}

function Drift() {
  const toast = useToast();
  return (
    <div className="flex flex-col gap-3">
      <SectionLabel>OUT-OF-BAND CHANGES · {DRIFT.length}</SectionLabel>
      <div className="rounded-lg border border-border bg-card overflow-hidden">
        <div className="divide-y divide-border">
          {DRIFT.map((d, i) => {
            const sevColor =
              d.severity === "high" ? "var(--color-status-fail)"
              : "var(--color-status-warning)";
            return (
              <div key={i} className="flex items-center gap-3 px-4 py-3">
                <span
                  className="inline-flex h-7 w-7 items-center justify-center rounded-md ring-1 shrink-0"
                  style={{
                    background: `color-mix(in oklab, ${sevColor} 14%, transparent)`,
                    borderColor: `color-mix(in oklab, ${sevColor} 30%, transparent)`,
                    color: sevColor,
                  }}
                >
                  <AlertTriangle className="h-3.5 w-3.5" />
                </span>
                <div className="min-w-0 flex-1">
                  <div className="text-[13px] font-semibold truncate">{d.resource}</div>
                  <div className="text-[11.5px] text-muted-foreground">{d.detail}</div>
                </div>
                <span
                  className="text-[10px] font-bold uppercase tracking-[0.14em] px-1.5 py-0.5 rounded"
                  style={{
                    background: `color-mix(in oklab, ${sevColor} 14%, transparent)`,
                    color: sevColor,
                  }}
                >
                  {d.severity}
                </span>
                <Button
                  size="sm"
                  variant="outline"
                  onClick={() => toast.push({ kind: "info", title: "Reconcile", body: "Opening a PR to bring live back in line with IaC." })}
                >
                  Reconcile
                </Button>
              </div>
            );
          })}
        </div>
      </div>
    </div>
  );
}

function LandingZones() {
  const toast = useToast();
  // Map each LZ to an accent so they don't all read identical.
  const lzAccent = (name: string): string => {
    if (name.includes("Banking") || name.includes("Security")) return "var(--color-agent-security)";
    if (name.includes("AWS") || name.includes("Azure")) return "var(--color-agent-infra)";
    if (name.includes("AI")) return "var(--color-status-purple)";
    if (name.includes("Kubernetes")) return "var(--color-agent-cicd)";
    return "var(--color-agent-infra)";
  };
  return (
    <div className="flex flex-col gap-3">
      <SectionLabel>BLUEPRINTS · {LANDING_ZONES.length}</SectionLabel>
      <div className="grid sm:grid-cols-2 gap-3">
        {LANDING_ZONES.map((z) => {
          const accent = lzAccent(z.name);
          return (
            <div
              key={z.name}
              className="group relative overflow-hidden rounded-lg border border-border bg-card p-4 hover:border-foreground/30 transition-colors flex items-start gap-3"
            >
              <span
                aria-hidden
                className="pointer-events-none absolute -top-10 -right-10 h-24 w-24 rounded-full blur-2xl opacity-20 group-hover:opacity-35 transition-opacity"
                style={{ background: accent }}
              />
              <span
                className="relative inline-flex h-9 w-9 items-center justify-center rounded-md ring-1 shrink-0"
                style={{
                  background: `color-mix(in oklab, ${accent} 14%, transparent)`,
                  borderColor: `color-mix(in oklab, ${accent} 30%, transparent)`,
                  color: accent,
                }}
              >
                <z.icon className="h-4 w-4" />
              </span>
              <div className="relative min-w-0 flex-1">
                <div className="text-[13.5px] font-semibold tracking-tight">{z.name}</div>
                <div className="text-[12px] text-muted-foreground mt-1 leading-relaxed">{z.desc}</div>
                <button
                  onClick={() => toast.push({ kind: "success", title: "Landing zone", body: `Generating ${z.name} (networking, IAM, logging, monitoring, baseline).` })}
                  className="text-[11px] font-medium mt-2 inline-flex items-center gap-1"
                  style={{ color: accent }}
                >
                  Generate <ArrowRight className="h-3 w-3" />
                </button>
              </div>
            </div>
          );
        })}
      </div>
    </div>
  );
}

// AiAssistant component removed — the AI tab now renders the richer
// IacAssistantPanel directly (wired at active === "ai" above). The
// deterministic aiReview list still feeds the Dashboard's optimization
// rail; nothing else depends on this component.

// shared bits
//
// v2 dense KPI tile — left accent stripe, 1px border, 22px figure,
// optional delta line. Pairs with the kpisForMode pattern from the
// Command Center so every module reads as one product.
function Tile({
  label, value, tone, accent, delta, tooltip,
}: {
  label: string;
  value: string;
  tone?: "pass" | "warning" | "fail";
  /** CSS color/var for the left accent. Defaults to brand purple. */
  accent?: string;
  /** Optional secondary line (delta, sub-label). */
  delta?: string;
  /** Optional native tooltip (title attribute). Used by the cost
   *  tile to expose the per-SKU breakdown — see costBreakdownTooltip. */
  tooltip?: string;
}) {
  const accentVar =
    accent ??
    (tone === "pass"    ? "var(--color-status-pass)"
    : tone === "warning" ? "var(--color-status-warning)"
    : tone === "fail"    ? "var(--color-status-fail)"
    : "var(--color-agent-infra)");
  const valueColor =
    tone === "pass"    ? "text-status-pass"
    : tone === "warning" ? "text-status-warning"
    : tone === "fail"    ? "text-status-fail"
    : "";
  return (
    <div
      title={tooltip}
      className={`relative overflow-hidden rounded-lg border border-border bg-card p-3.5 ${tooltip ? "cursor-help" : ""}`}
    >
      <span
        aria-hidden
        className="absolute left-0 top-3 bottom-3 w-[3px] rounded-r"
        style={{ background: accentVar, opacity: 0.75 }}
      />
      <div className="text-[10px] font-bold uppercase tracking-[0.18em] text-muted-foreground">
        {label}
      </div>
      <div className={`mt-1 text-[22px] font-bold tracking-tight tabular-nums leading-none ${valueColor}`}>
        {typeof value === "string" && value.endsWith("%")
          ? <><NumberTicker value={parseInt(value)} />%</>
          : value}
      </div>
      {delta && (
        <div className="mt-2 text-[11px] text-muted-foreground font-medium">{delta}</div>
      )}
    </div>
  );
}

/** Build the cost tile's tooltip — top 5 cost lines + total. Shown
 *  on hover so the user knows which SKUs drove the number and where
 *  the per-service estimates came from. */
function costBreakdownTooltip(analysis: ReturnType<typeof analyzeArchitecture>): string {
  if (analysis.costLines.length === 0) {
    return "No services on the canvas yet — add resources to see a cost estimate.";
  }
  const sorted = [...analysis.costLines].sort((a, b) => b.monthlyUsd - a.monthlyUsd);
  const top = sorted.slice(0, 5).map((l) => `· $${l.monthlyUsd}/mo  ${l.label} — ${l.basis}`).join("\n");
  const more = sorted.length > 5 ? `\n· +${sorted.length - 5} more` : "";
  return `Estimated monthly cost (list price, region-agnostic):\n${top}${more}\n\nEstimates are from per-SKU rules in cost.ts — not a live Azure / AWS / GCP billing API.`;
}

/** Sub-line for the cost tile. Counts how many of the cost lines are
 *  usage-based (Functions, Lambda, BigQuery, Cosmos serverless, etc)
 *  so the user knows roughly how much of the number is a guess. */
function costDelta(analysis: ReturnType<typeof analyzeArchitecture>): string {
  const usage = analysis.costLines.filter((l) => /usage-based|POC baseline/i.test(l.basis)).length;
  const total = analysis.costLines.length;
  if (total === 0) return `DR ${analysis.drReadiness} · no services`;
  if (usage === 0) return `DR ${analysis.drReadiness} · list price`;
  return `DR ${analysis.drReadiness} · ${usage}/${total} usage-based`;
}
function Row({ k, v }: { k: string; v: string }) { return <div className="flex items-center justify-between gap-3 py-1"><span className="text-[12px] text-muted-foreground">{k}</span><span className="text-[12.5px] font-medium text-right truncate capitalize">{v}</span></div>; }
// Empty primitive removed — Validation's no-findings case was the
// only call site, and the Studio's simulation section renders its
// own zero-state inline.

/** Section label used at the top of body blocks (replaces ad-hoc
 *  div.text-xs.uppercase patterns scattered through this file). */
function SectionLabel({ children, accent }: { children: ReactNode; accent?: string }) {
  return (
    <div
      className="text-[10px] font-bold uppercase tracking-[0.18em]"
      style={{ color: accent ?? "var(--color-muted-foreground)" }}
    >
      {children}
    </div>
  );
}
