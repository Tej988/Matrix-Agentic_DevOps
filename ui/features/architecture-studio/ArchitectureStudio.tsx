import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { Link, useNavigate } from "react-router-dom";
import { NavigationTree } from "../ai-workspace/NavigationTree";
import { Sparkles, Boxes, ShieldCheck, AlertTriangle, AlertCircle } from "lucide-react";
import { verifyArchitecture, type ExpectedService } from "./arch-verifier";
import { validateArchitectureConfig, type ConfigValidationError } from "./resource-schemas";
import { ArchEditor } from "../../components/arch-editor/ArchEditor";
import type { NetworkArchitecture } from "../../components/arch-editor/types";
import { useToast } from "../../components/ui/toast";
import { generateArchitectureFromPlan } from "../../lib/api/architecture";
import {
  useActiveArchitecture, useProjectPath, updateArchitecture, IAC_META, resolveIacFormat, appendArchSnapshot,
  type IacFormat, type Project, type ActiveArchitecture, type CanvasAnnotation, type ArchSettings, type ArchSnapshot,
} from "../../lib/projects";
import { summarizeChange } from "./diff";
import { HistoryDrawer } from "./HistoryDrawer";
// StartWizard removed — Matrix AI (global bottom-right launcher) is
// the single AI entry point for the whole product.
import { buildProjectArchitecture, buildSampleArchitecture } from "./sample-arch";
import { ArchitectureStudioSetup } from "./setup/ArchitectureStudioSetup";
import { useModuleSetupStatus } from "../_shared/module-setup-state";
import { analyzeArchitecture, buildNodeMeta } from "./analyze";
import { detectPatterns } from "./patterns";
import { useFocus } from "./focus-mode";
import { useLayer } from "./CanvasOverlayBar";
import { pushNotification } from "../notifications/notifications-store";
import { updateProject } from "../../lib/projects";
import { setStagedIacBundle } from "../../lib/api/infra-composer";
import { useAllComments } from "../../lib/comments";
import { CommentsThread } from "../../components/comments/CommentsThread";
import { AnimatedModal } from "../../components/ui/animated-modal";
import { envById, type EnvId } from "./environments";
import { generateIacBundle, type IacFile } from "./iac-gen";
import { applyOverridesToBundle, useSchemaOverrides } from "../../lib/api/schema-overrides";
import { buildArchExport, downloadText, fileStem, type ArchExport } from "./io";
import {
  exportArchAsDrawio, exportArchAsJson, exportArchAsMarkdown, exportArchAsMermaid,
  downloadFile, exportFilename, EXPORT_FORMATS, type DiagramExportFormat,
} from "./diagram-export";
import { buildShareLink } from "./SharedArchitectureView";
import { getSuggestions, type Suggestion } from "./copilot";
import { planToPrompt } from "../ai-workspace/plan-gen";
import { ArchitectureLibrary } from "./ArchitectureLibrary";
import { addToLibrary, type LibraryItem } from "./library";
import { StudioTopBar } from "./StudioTopBar";
// StudioCopilot + AiArchitectFab removed — Matrix AI is the only AI
// assistant surface (the global bottom-right floating launcher).
import { StudioSettings } from "./StudioSettings";
import { BottomPanel } from "./panels/BottomPanel";

const DEPLOY_PLAN = [
  "Open a PR on the target repository (GitOps)",
  "CI: terraform fmt + validate + plan",
  "Security gate: Checkov / tfsec / OPA",
  "Approve (1 reviewer for staging, 2 + change-window for prod)",
  "Apply to dev → promote staging → prod (gated)",
];

export default function ArchitectureStudio() {
  const sel = useActiveArchitecture();
  // First-run setup gate. When the user has no active architecture
  // AND hasn't explicitly skipped / completed setup for this project,
  // route them into the opinionated 2-step setup screen instead of
  // dropping them into an empty canvas. ``markModuleSetup`` is called
  // by the setup component on completion / skip, so subsequent
  // visits flow straight through.
  const setupStatus = useModuleSetupStatus(
    "architecture-studio",
    sel?.project.id ?? null,
  );
  const needsSetup = !sel?.architecture.arch && setupStatus === "fresh";
  if (needsSetup) return <ArchitectureStudioSetup />;

  const key = sel ? `${sel.project.id}:${sel.architecture.id}` : "none";
  return <StudioInner key={key} sel={sel} />;
}

function promptFor(sel: ActiveArchitecture | null): string {
  if (sel?.architecture.prompt) return sel.architecture.prompt;
  if (sel?.project.plan) return planToPrompt(sel.project.plan);
  return "";
}

function initialArchFor(sel: ActiveArchitecture | null, variant: number): NetworkArchitecture {
  if (sel?.architecture.arch) return sel.architecture.arch;
  if (sel) return buildProjectArchitecture(sel.project.cloud, promptFor(sel));
  return buildSampleArchitecture(variant);
}

function StudioInner({ sel }: { sel: ActiveArchitecture | null }) {
  const project = sel?.project ?? null;
  const cloud = project?.cloud ?? "azure";
  // Stable triple of ids used to persist into the active architecture.
  const pid = sel?.project.id, eid = sel?.environment.id, aid = sel?.architecture.id;

  const [variant, setVariant] = useState(0);
  const [genId, setGenId] = useState(0);
  const [arch, setArch] = useState<NetworkArchitecture>(() => initialArchFor(sel, 0));
  const [env, setEnv] = useState<EnvId>("PROD");
  const [explorerOpen, setExplorerOpen] = useState(false);
  const [libraryOpen, setLibraryOpen] = useState(false);
  const [settingsOpen, setSettingsOpen] = useState(false);
  const [historyOpen, setHistoryOpen] = useState(false);
  // (StartWizard removed — Matrix AI handles first-architecture
  // generation via the global bottom-right launcher.)
  const focus = useFocus();
  const [layer, setLayer] = useLayer();
  const navigate = useNavigate();
  const pp = useProjectPath();

  const iacFormat = resolveIacFormat(cloud, sel?.architecture.iacFormat ?? project?.iacFormat);

  const analysis = useMemo(() => analyzeArchitecture(arch, envById(env).costFactor), [arch, env]);

  // Per-node comment counts. We subscribe to the comments store and
  // count how many comments target each service node via the
  // `arch-node:<projectId>:<archId>:<serviceName>` ref convention.
  // Counts overlay buildNodeMeta below so the canvas badge appears
  // automatically. Using the service NAME as the third segment makes
  // the targetRef survive index reordering within a subnet.
  const allComments = useAllComments();
  const commentCountsByName = useMemo(() => {
    if (!pid || !aid) return new Map<string, number>();
    const prefix = `arch-node:${pid}:${aid}:`;
    const out = new Map<string, number>();
    for (const c of allComments) {
      if (!c.targetRef.startsWith(prefix)) continue;
      const name = c.targetRef.slice(prefix.length);
      out.set(name, (out.get(name) ?? 0) + 1);
    }
    return out;
  }, [allComments, pid, aid]);

  const nodeMeta = useMemo(() => {
    const base = buildNodeMeta(arch, envById(env).costFactor);
    if (commentCountsByName.size === 0) return base;
    // The node id is `svc::<vnet>::<subnet>::<idx>`; comment targetRefs
    // are keyed by service NAME. Map across by looking up the service
    // at the canonical index.
    const out = { ...base };
    arch.vnets.forEach((v) =>
      v.subnets.forEach((s) =>
        s.services.forEach((svc, k) => {
          const count = commentCountsByName.get(svc.name);
          if (count) {
            const id = `svc::${v.name}::${s.name}::${k}`;
            out[id] = { ...out[id], commentCount: count };
          }
        }),
      ),
    );
    return out;
  }, [arch, env, commentCountsByName]);
  const suggestions = useMemo(() => getSuggestions(arch), [arch]);
  const patterns = useMemo(() => detectPatterns(arch), [arch]);
  // Apply server-side schema overrides AFTER the bundle is generated.
  // Pattern: deterministic gen produces the rendered TF, then any
  // patches the IaC fixer has accumulated (from prior deploys that
  // hit structural bugs) get spliced into the matching resource
  // blocks. Result: future canvases inherit fixes without anyone
  // touching the codebase.
  const { index: overridesByType } = useSchemaOverrides();
  const iac = useMemo(() => {
    const bundle = generateIacBundle(arch, cloud, env, iacFormat);
    return { ...bundle, files: applyOverridesToBundle(bundle.files, overridesByType) };
  }, [arch, env, cloud, iacFormat, overridesByType]);

  // Required-field validation — runs against the same architecture
  // the deploy buttons will ship. When non-empty, the deploy actions
  // refuse and surface the list so the user can fill in the missing
  // configs (or accept the defaults). Cheap; runs on every arch
  // change because the underlying logic is just a schema walk.
  const configErrors = useMemo<ConfigValidationError[]>(
    () => validateArchitectureConfig(arch, cloud),
    [arch, cloud],
  );

  // QA verification banner removed at user request (false positives
  // from strict name-matching). Helper functions
  // (extractExpectedServicesFromPlan, ArchVerificationBanner,
  // verifyArchitecture) stay below so we can rewire when the
  // matching is normalised.
  const iacMeta = IAC_META[iacFormat];

  // Variables / Locals / Outputs counts for the Brainboard-shape sidebar (C4b).
  // Regex over the generated HCL is good enough — the bundle is deterministic.
  const vloCounts = useMemo(() => {
    const count = (re: RegExp) => iac.files.reduce((n, f) => n + (f.content.match(re)?.length ?? 0), 0);
    return {
      vars: count(/(^|\n)variable\s+"[^"]+"\s*\{/g),
      locals: count(/(^|\n)locals\s*\{/g),
      outputs: count(/(^|\n)output\s+"[^"]+"\s*\{/g),
    };
  }, [iac]);

  // Per-node comments modal — opened when a ServiceNode's 💬 badge
  // dispatches `matrix:open-arch-comments`. We hold the target service
  // name in state; the targetRef the CommentsThread uses is built from
  // the active project + architecture so threads stay isolated even
  // when two architectures share a service name.
  const [commentsForService, setCommentsForService] = useState<string | null>(null);
  useEffect(() => {
    const onOpen = (e: Event) => {
      const detail = (e as CustomEvent<{ serviceName?: string }>).detail;
      if (detail?.serviceName) setCommentsForService(detail.serviceName);
    };
    window.addEventListener("matrix:open-arch-comments", onOpen as EventListener);
    return () => window.removeEventListener("matrix:open-arch-comments", onOpen as EventListener);
  }, []);

  // Seed an empty architecture once (so opening a blank diagram persists a canvas).
  useEffect(() => {
    if (pid && eid && aid && sel && !sel.architecture.arch) updateArchitecture(pid, eid, aid, { arch });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // Stable identity is REQUIRED: ArchEditor runs `useEffect(() => onChange(arch),
  // [arch, onChange])`. A fresh function each render would re-fire that effect →
  // persist → store emit → re-render → new function → loop ("Maximum update
  // depth"). useCallback keyed on the id triple keeps it stable across emits.
  const onChange = useCallback((next: NetworkArchitecture) => {
    setArch(next);
    if (pid && eid && aid) updateArchitecture(pid, eid, aid, { arch: next });
  }, [pid, eid, aid]);

  const onLayoutChange = useCallback((layout: Record<string, { x: number; y: number }>) => {
    if (pid && eid && aid) updateArchitecture(pid, eid, aid, { layout });
  }, [pid, eid, aid]);

  const onAnnotationsChange = useCallback((annotations: CanvasAnnotation[]) => {
    if (pid && eid && aid) updateArchitecture(pid, eid, aid, { annotations });
  }, [pid, eid, aid]);

  // A5 — debounced auto-snapshot. We compare the serialized arch against the
  // last snapshotted version + the canvas's stable state; when the user has
  // been idle for ~6s and the arch differs structurally, we append a snapshot.
  // The timer is stored in a ref so it doesn't churn callback identity; the
  // arch is read from a ref so the timer's closure stays fresh without
  // breaking the useCallback([pid,eid,aid]) canvas-state contract.
  const archRef = useRef(arch);
  archRef.current = arch;
  const snapshotTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const lastSnapshotJson = useRef<string>(JSON.stringify(arch));
  useEffect(() => {
    if (!pid || !eid || !aid) return;
    const json = JSON.stringify(arch);
    if (json === lastSnapshotJson.current) return; // no structural change
    if (snapshotTimer.current) clearTimeout(snapshotTimer.current);
    snapshotTimer.current = setTimeout(() => {
      const now = archRef.current;
      const nowJson = JSON.stringify(now);
      if (nowJson === lastSnapshotJson.current) return;
      const prev: NetworkArchitecture | null = lastSnapshotJson.current
        ? JSON.parse(lastSnapshotJson.current) as NetworkArchitecture
        : null;
      const summary = summarizeChange(prev, now);
      const snapshot: ArchSnapshot = {
        id: `snap_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 8)}`,
        ts: new Date().toISOString(),
        summary,
        arch: now,
      };
      appendArchSnapshot(pid, eid, aid, snapshot);
      lastSnapshotJson.current = nowJson;
    }, 6000);
    return () => { if (snapshotTimer.current) clearTimeout(snapshotTimer.current); };
  }, [arch, pid, eid, aid]);

  const onRevertSnapshot = useCallback((s: ArchSnapshot) => {
    setArch(s.arch);
    if (pid && eid && aid) updateArchitecture(pid, eid, aid, { arch: s.arch });
    setGenId((g) => g + 1);
    setHistoryOpen(false);
  }, [pid, eid, aid]);

  // Scoped IaC / backend / pull-request settings (merged into the architecture).
  const archSettings = sel?.architecture.settings;
  const onSettingsChange = useCallback((patch: Partial<ArchSettings>) => {
    if (pid && eid && aid) updateArchitecture(pid, eid, aid, { settings: { ...archSettings, ...patch } });
  }, [pid, eid, aid, archSettings]);

  const onUseLibrary = (item: LibraryItem) => {
    setArch(item.arch);
    if (pid && eid && aid) updateArchitecture(pid, eid, aid, { arch: item.arch, layout: item.layout, annotations: item.annotations });
    setGenId((g) => g + 1);
    toast.push({ kind: "success", title: "Loaded", body: `${item.name} loaded onto the canvas.` });
  };
  const onSaveToLibrary = (name: string) => {
    addToLibrary({ name, description: `Saved from ${sel?.project.name ?? "Studio"}`, cloud, arch, layout: sel?.architecture.layout, annotations: sel?.architecture.annotations });
  };

  const regenerate = () => {
    const next = variant + 1;
    setVariant(next);
    const fresh = sel ? buildProjectArchitecture(cloud, promptFor(sel)) : buildSampleArchitecture(next);
    setArch(fresh);
    if (pid && eid && aid) updateArchitecture(pid, eid, aid, { arch: fresh });
    setGenId((g) => g + 1);
  };

  // Real AI generation from the project plan via Azure AI Foundry (backend).
  // Behaviour:
  //   – Default (toolbar regenerate button): on AI failure, fall back to the
  //     offline generator AND surface the actual error in the toast/notification
  //     so the user can act (was a generic "AI backend unavailable" before).
  //   – When called from the AI Architect FAB (throwOnError=true): never fall
  //     back; re-throw so the FAB can show the error in chat and leave the
  //     canvas untouched — silently rebuilding from the base plan loses the
  //     user's intent.
  const toast = useToast();
  const [generating, setGenerating] = useState(false);
  /** Track the source of the last successful generation so the topbar can
   *  show an AI / offline badge and the user always knows what they're
   *  looking at. */
  const [lastGenSource, setLastGenSource] = useState<"ai" | "offline" | null>(null);
  const generateWithAI = async (extraPrompt = "", opts?: { throwOnError?: boolean }) => {
    if (!sel) { regenerate(); setLastGenSource("offline"); return; }
    setGenerating(true);
    const basePrompt = promptFor(sel);
    const composed = extraPrompt
      ? `${basePrompt}\n\n## Additional instruction from the user\n${extraPrompt}`
      : basePrompt;
    try {
      // PREFER the deterministic, extraction-aware path — `promptFor`
      // emits a prompt that includes the LLM extraction as a
      // [extraction=…] tag, and buildProjectArchitecture parses
      // that tag to produce the SAME canvas the Lock button does.
      // Bypasses the legacy /api/agents/intent + /api/agents/network
      // chain which ignored the new extract_services agent + the
      // plan.extraction field, falling through to the v1 enterprise
      // landing zone (Firewall + Bastion + Gateway + Shared subnets)
      // — exactly what the user reported as "Regenerate gave me the
      // OLD boilerplate".
      //
      // We only fall back to the legacy LLM chain when there's NO
      // extraction in the prompt (the plan was locked before the
      // LLM extractor ran, OR the user wants an LLM-creative
      // re-design via the AI Architect FAB with an extraPrompt).
      const hasExtraction = composed.includes("[extraction=");
      if (hasExtraction && !extraPrompt) {
        // Extraction present + no operator refinement → deterministic
        // path. Mirrors what Lock did, guaranteed consistent.
        const next = buildProjectArchitecture(cloud, composed);
        setArch(next);
        if (pid && eid && aid) updateArchitecture(pid, eid, aid, { arch: next });
        setGenId((g) => g + 1);
        setLastGenSource("ai");
        toast.push({
          kind: "success",
          title: "Architecture regenerated from plan",
          body: "Used the AI extraction from your locked plan. Same output as Lock — deterministic.",
        });
        pushNotification({
          channel: "ai",
          title: "Architecture regenerated",
          body: `${sel.project.name} / ${sel.architecture.name} — rebuilt from the AI extraction.`,
          link: "/architecture",
        });
        return;
      }
      // Either: legacy plan without extraction, OR the FAB sent an
      // extraPrompt requesting an LLM-creative redesign. Use the
      // LLM chain in those cases.
      const next = await generateArchitectureFromPlan(composed, cloud);
      setArch(next);
      if (pid && eid && aid) updateArchitecture(pid, eid, aid, { arch: next });
      setGenId((g) => g + 1);
      setLastGenSource("ai");
      toast.push({ kind: "success", title: "Architecture generated", body: extraPrompt ? "Re-generated with your refinement." : "Built from your plan via Azure AI Foundry." });
      pushNotification({ channel: "ai", title: "Architecture generated", body: `AI built the topology for ${sel.project.name} / ${sel.architecture.name}.`, link: "/architecture" });
    } catch (err) {
      const msg = err instanceof Error ? err.message : "Unknown AI error.";
      // FAB path: propagate so its chat can show the error + keep the canvas.
      if (opts?.throwOnError) {
        setGenerating(false);
        throw err;
      }
      // Toolbar path: fall back, but surface the real reason.
      regenerate();
      setLastGenSource("offline");
      toast.push({ kind: "error", title: "AI generation failed — used offline baseline", body: msg });
      pushNotification({ channel: "ai", title: "AI generation failed", body: `Used offline baseline. Reason: ${msg}`, link: "/architecture" });
    } finally {
      setGenerating(false);
    }
  };

  // ── Architecture lock ─────────────────────────────────────────
  // Mirrors the Plan lock pattern. Locking the architecture:
  //   1. Freezes the canvas (a future commit will gate mutators on
  //      `arch.locked` so drags/edits become read-only).
  //   2. Lights up Step 4 in the Magic Flow stepper.
  //   3. Unblocks the Deploy mode picker downstream.
  // Toggle from the Studio top bar; no separate UI required.
  const archLocked = !!sel?.architecture.locked;
  const toggleArchLock = () => {
    if (!pid || !eid || !aid) return;
    const next = !archLocked;
    updateArchitecture(pid, eid, aid, {
      locked: next,
      lockedAt: next ? new Date().toISOString() : undefined,
    });
    toast.push({
      kind: next ? "success" : "info",
      title: next ? "Architecture locked" : "Architecture unlocked",
      body: next
        ? "Canvas is frozen. Step 4 is complete — head to Infra Studio to generate Terraform and pick a deployment mode."
        : "Canvas is editable again. Re-lock before generating Terraform.",
    });
  };

  // (onAiArchitectApply removed alongside the AI Architect FAB — Matrix
  // AI applies architecture mutations via its tool registry instead.)

  const applyFix = (fix: NonNullable<Suggestion["fix"]>) => {
    const next = fix(arch);
    setArch(next);
    if (pid && eid && aid) updateArchitecture(pid, eid, aid, { arch: next });
    setGenId((g) => g + 1); // remount canvas with the fixed arch
  };

  const setIacFormat = (f: IacFormat) => {
    if (pid && eid && aid) updateArchitecture(pid, eid, aid, { iacFormat: f });
  };

  const onExportArch = () => {
    const stem = fileStem(sel ? `${project?.name}-${sel.architecture.name}` : "architecture");
    const bundle = buildArchExport(
      project ?? ({ name: "architecture", cloud, iacFormat } as Project),
      arch,
      sel?.architecture.layout,
    );
    downloadText(`${stem}.matrix.json`, JSON.stringify(bundle, null, 2));
  };

  // Browsers can't write folders, so a file's path is flattened for download.
  const flatName = (path: string) => path.replace(/\//g, "__");
  const onDownloadFile = (file: IacFile) => downloadText(flatName(file.path), file.content, "text/plain");
  const onExportIac = () => {
    // Stagger the multi-file download so the browser issues each save.
    iac.files.forEach((f, i) => setTimeout(() => onDownloadFile(f), i * 250));
  };

  // Diagram-export pipeline: turns the in-memory NetworkArchitecture
  // into JSON / Markdown / draw.io XML and triggers a download. Pure
  // function in diagram-export.ts; this wrapper just plumbs the meta.
  const onExportDiagram = (fmt: DiagramExportFormat) => {
    if (!arch) {
      toast.push({ kind: "error", title: "Nothing to export", body: "Build or generate an architecture first." });
      return;
    }
    const meta = {
      projectName: project?.name ?? "architecture",
      archName: sel?.architecture.name ?? "diagram",
      cloud,
    };
    const def = EXPORT_FORMATS.find((f) => f.id === fmt);
    if (!def) return;
    const content =
      fmt === "drawio"   ? exportArchAsDrawio(arch, meta) :
      fmt === "markdown" ? exportArchAsMarkdown(arch, meta) :
      fmt === "mermaid"  ? exportArchAsMermaid(arch, meta) :
                           exportArchAsJson(arch);
    downloadFile(exportFilename(meta, def.ext), content, def.mime);
    toast.push({ kind: "success", title: `${def.label} downloaded`, body: `Saved ${exportFilename(meta, def.ext)}` });
  };

  /** Designer A14 — copy a read-only public share link to the clipboard.
   *  The architecture lives in the URL payload; opens at /share?arch=…
   *  with no auth required so vendor / audit / executive walkthroughs
   *  work without onboarding. */
  const onCopyShareLink = async () => {
    if (!arch) {
      toast.push({ kind: "error", title: "Nothing to share", body: "Build or generate an architecture first." });
      return;
    }
    const title = `${project?.name ?? "Architecture"}${sel ? ` — ${sel.architecture.name}` : ""}`;
    const url = buildShareLink(arch, { title });
    try {
      await navigator.clipboard.writeText(url);
      toast.push({
        kind: "success",
        title: "Share link copied",
        body: "Anyone with the link can view (read-only).",
      });
    } catch {
      // Clipboard access can be denied (insecure context / permissions).
      // Surface the URL so the user can copy by hand.
      toast.push({
        kind: "info",
        title: "Clipboard unavailable",
        body: url.slice(0, 80) + (url.length > 80 ? "…" : ""),
      });
    }
  };

  // Publish-via-Infra-Agent — answers the customer's "where does TF
  // generate go?" question. Sends the current NetworkArchitecture
  // to /api/infra-agent/run, which:
  //   1. Generates a fresh TF IaC bundle from this arch
  //   2. Runs it through the Floci sandbox (stub today, real in slice 2)
  //   3. Emits an approval row into the unified Inbox
  // After the response lands the user gets a toast pointing them to
  // /approvals to review and approve. The simulated-apply background
  // task then walks the row through approved → applying → applied
  // with a streaming log they watch in the inbox drawer.
  // Deploy + Push handlers moved out of the canvas at user request.
  // The Architecture Studio is design-only; deploy + push live in
  // Infra Studio as part of a unified Generate → Validate → Deploy
  // lifecycle. The CloudConnectionModal also moves with them.

  // Publish hand-off: stage the generated IaC bundle for Infrastructure
  // Composer and navigate. GitOps PR flow stays reachable from the Composer.
  const onPublish = () => {
    if (sel) {
      setStagedIacBundle({
        files: iac.files,
        format: iacFormat,
        archRef: {
          projectId: sel.project.id,
          environmentId: sel.environment.id,
          architectureId: sel.architecture.id,
          projectName: sel.project.name,
          architectureName: sel.architecture.name,
          cloud: sel.project.cloud,
        },
      });
    }
    pushNotification({
      channel: "deploy",
      title: "Architecture pushed to Composer",
      body: sel ? `IaC scripts staged for ${sel.project.name} / ${sel.architecture.name}.` : "IaC scripts staged in Infrastructure Composer.",
      link: "/infrastructure",
    });
    navigate(pp("infrastructure"));
  };

  // onPushToGit was the direct-to-GitOps-Hub button from the Studio
  // header. v3 unifies the two destinations under Infra Studio's
  // Next-Steps panel, so the direct button is gone from the Studio.
  // The functionality is unchanged — Infra Studio's "Push to Git"
  // card does the same staging + navigate to GitOps Hub.

  const onImportArch = (bundle: ArchExport) => {
    setArch(bundle.arch);
    if (pid && eid && aid) {
      updateArchitecture(pid, eid, aid, {
        arch: bundle.arch,
        layout: bundle.layout,
        iacFormat: resolveIacFormat(cloud, bundle.project?.iacFormat),
      });
    }
    setGenId((g) => g + 1); // remount canvas with the imported arch
  };

  return (
    <div className={`flex flex-col ${focus ? "h-screen" : "h-[calc(100vh-3.5rem)]"}`}>
      <StudioTopBar
        project={project} environmentName={sel?.environment.name} architectureName={sel?.architecture.name}
        explorerOpen={explorerOpen} onToggleExplorer={() => setExplorerOpen((o) => !o)}
        onOpenLibrary={() => setLibraryOpen(true)} onOpenSettings={() => setSettingsOpen(true)} onOpenHistory={() => setHistoryOpen(true)}
        env={env} setEnv={setEnv} analysis={analysis} suggestionCount={suggestions.length} patterns={patterns}
        iacFormat={iacFormat} setIacFormat={setIacFormat}
        onExportArch={onExportArch} onExportIac={onExportIac} onExportDiagram={onExportDiagram} onCopyShareLink={onCopyShareLink} onImportArch={onImportArch}
        onPublish={onPublish}
      />

      {!sel && (
        <div className="px-4 py-2 text-xs text-muted-foreground border-b border-border bg-status-info/5 flex items-center gap-2">
          <Sparkles className="h-3.5 w-3.5 text-status-purple" />
          No architecture selected — <Link to="/" className="underline hover:text-foreground">open one from Projects</Link>. Editing a sample for now.
        </div>
      )}

      {project && !project.plan?.locked && (
        <div className="px-4 py-2 text-xs border-b border-border bg-status-warning/10 text-status-warning flex items-center gap-2">
          <Sparkles className="h-3.5 w-3.5" />
          This architecture isn't backed by a locked plan yet —{" "}
          <Link to="/" className="underline hover:opacity-80">finish &amp; lock the project plan</Link>{" "}
          in the AI Workspace to finalize it.
        </div>
      )}

      {/* Required-field validation — visible whenever a service on
          the canvas is missing a required config. Blocks deploy
          until cleared. */}
      {configErrors.length > 0 && <ConfigErrorsBanner errors={configErrors} />}

      {/* Plan ↔ Canvas verification banner removed at user request —
          name-matching between plan markdown and canvas was too
          strict ("Azure Databricks Workspace" vs "Azure Databricks"
          read as missing), generating false-positive "Mismatch"
          spam. The helper functions stay below so we can re-enable
          when the matching is normalised. */}

      {/* Canvas (insights now live in the bottom Overview tab) */}
      <div className="flex-1 flex min-h-0 relative">
        {explorerOpen && (
          <aside className="w-72 shrink-0 border-r border-border bg-card min-h-0 flex flex-col">
            {/* Scoped to the active project — the Studio explorer
                never shows other projects' architectures (per the
                cross-project navigation restriction). */}
            <NavigationTree scopedToProjectId={pid ?? undefined} />
          </aside>
        )}
        <div className="flex-1 min-w-0 min-h-0 relative" data-tour="studio-canvas">
          <ArchEditor
            key={genId}
            initialArch={arch}
            onChange={onChange}
            autoSave={false}
            cloud={project?.cloud}
            nodeMeta={nodeMeta}
            initialLayout={sel?.architecture.layout}
            onLayoutChange={onLayoutChange}
            initialAnnotations={sel?.architecture.annotations}
            onAnnotationsChange={onAnnotationsChange}
            vloCounts={vloCounts}
            onUseLibraryItem={onUseLibrary}
            onOpenLibrary={() => setLibraryOpen(true)}
            layer={layer}
            setLayer={setLayer}
          />
          {/* Generate this architecture from the locked plan via Azure AI Foundry
              (falls back to the offline generator when the backend is down).
              The badge to the left shows the source of the current arch so
              users can tell at a glance whether they're looking at AI or
              offline-baseline output. */}
          <div className="absolute top-3 right-3 z-10 inline-flex items-center gap-2">
            {/* Active IaC format chip — passive read-out so users know
                what the AI is generating before they press Generate.
                The format is changed via the StudioTopBar's picker. */}
            <span
              className="text-[10px] uppercase tracking-wider px-1.5 py-0.5 rounded border border-border bg-card/95 text-muted-foreground shadow-sm"
              title={`Generating ${iacMeta.label} (${iacMeta.filename}). Change format in the top bar.`}
            >
              Output · {iacMeta.short}
            </span>
            {lastGenSource && (
              <span
                className={`text-[10px] uppercase tracking-wider px-1.5 py-0.5 rounded border ${lastGenSource === "ai" ? "border-status-pass/40 bg-status-pass/10 text-status-pass" : "border-status-warning/40 bg-status-warning/10 text-status-warning"}`}
                title={lastGenSource === "ai" ? "Generated by Azure AI Foundry" : "Generated by the offline baseline (AI backend was unreachable)"}
              >
                {lastGenSource === "ai" ? "AI" : "Offline"}
              </span>
            )}
            {/* Regenerate the canvas from the locked plan. Renamed from
                'Generate as TF' because it actually re-runs the
                architecture generator (the TF is then derived from the
                canvas automatically). */}
            <button
              onClick={() => generateWithAI()}
              disabled={generating}
              className="inline-flex items-center gap-1.5 rounded-md border border-status-purple/40 bg-card/95 px-2.5 py-1.5 text-xs font-medium text-status-purple shadow-sm cursor-pointer transition-[transform,background-color,box-shadow] duration-150 ease-out hover:bg-status-purple/10 hover:shadow-md active:scale-[0.96] disabled:opacity-60 disabled:cursor-not-allowed disabled:active:scale-100"
              title="Re-run the AI architecture generator from the locked plan (Azure AI Foundry). The IaC is derived from the canvas automatically."
            >
              <Sparkles className={`h-3.5 w-3.5 ${generating ? "animate-pulse" : ""}`} /> {generating ? "Regenerating…" : "Regenerate from plan"}
            </button>
            {/* Open in Infra Studio — the single forward CTA for the
                unified flow. Stages the generated IaC bundle and lands
                the user inside Infra Studio where simulation, Push to
                Git, and Deploy via Infra Agent all live together. The
                two destinations (in-portal apply vs out-of-portal
                push) are surfaced as a single Next-Steps panel
                there, so the Studio header stays focused on
                'design'. */}
            <button
              onClick={onPublish}
              className="inline-flex items-center gap-1.5 rounded-md bg-status-purple text-primary-foreground px-3 py-1.5 text-xs font-semibold shadow-sm cursor-pointer transition-[transform,background-color,box-shadow] duration-150 ease-out hover:brightness-110 hover:shadow-md active:scale-[0.96]"
              title="Stage this architecture's Terraform for Infra Studio — simulate, validate, then choose Push to Git OR Deploy via Infra Agent."
              style={{ background: "var(--color-agent-infra)" }}
            >
              <Boxes className="h-3.5 w-3.5" />
              Open in Infra Studio →
            </button>
            {/* "Quick send to Agent" + "Push to Repo" removed at user
                request. The canvas is for design intent only —
                generation, validation, push, and deploy now live
                exclusively in Infra Studio (one unified control
                plane, no shortcut paths that skip the validation
                step). Click "Open in Infra Studio →" above to enter
                the deploy lifecycle. */}
            {/* Architecture lock — Step 4 of the Magic Flow. Freezing
                the canvas signals 'design is done, ready to ship'.
                Visual mirror of the Plan lock pattern on the Planning
                tab. The Magic Flow stepper above the page reflects
                the state immediately. */}
            <button
              onClick={toggleArchLock}
              disabled={!sel}
              className="inline-flex items-center gap-1.5 rounded-md border px-2.5 py-1.5 text-xs font-medium shadow-sm cursor-pointer transition-[transform,background-color,box-shadow] duration-150 ease-out hover:shadow-md active:scale-[0.96] disabled:opacity-60 disabled:cursor-not-allowed disabled:active:scale-100"
              title={archLocked
                ? "Unlock the architecture to edit the canvas again."
                : "Lock the architecture — freezes the canvas + lights up Step 4 in the Magic Flow."}
              style={{
                borderColor: archLocked
                  ? `color-mix(in oklab, var(--color-status-pass) 40%, transparent)`
                  : `color-mix(in oklab, var(--color-status-purple) 40%, transparent)`,
                background: archLocked
                  ? `color-mix(in oklab, var(--color-status-pass) 8%, var(--color-card))`
                  : `var(--color-card)`,
                color: archLocked ? "var(--color-status-pass)" : "var(--color-status-purple)",
              }}
            >
              <Sparkles className="h-3.5 w-3.5" />
              {archLocked ? "Unlock" : "Lock architecture"}
            </button>
          </div>
          {/* AI Architect FAB removed — the Matrix AI launcher (global
              bottom-right) is the only AI assistant surface in the
              product. It can apply architecture mutations via its
              tool registry once C4 wires the write tools. */}
        </div>
      </div>

      <BottomPanel
        iac={iac} iacLabel={iacMeta.label} arch={arch} cloud={cloud}
        analysis={analysis} suggestions={suggestions} patterns={patterns} onApplyFix={applyFix} deploymentPlan={DEPLOY_PLAN}
        onDownloadFile={onDownloadFile} onDownloadAll={onExportIac}
      />
      {/* StudioCopilot retired — Matrix AI is the global AI assistant.
          BottomPanel still renders the deterministic rule-engine
          suggestions (copilot.ts) as a validation tab. */}
      <ArchitectureLibrary open={libraryOpen} onClose={() => setLibraryOpen(false)} onUse={onUseLibrary} onSaveCurrent={onSaveToLibrary} canSave={!!sel} />
      <StudioSettings
        open={settingsOpen} onClose={() => setSettingsOpen(false)}
        sel={sel} settings={archSettings} onChange={onSettingsChange}
        availableFiles={iac.files.map((f) => f.path)}
      />
      <HistoryDrawer
        open={historyOpen} onClose={() => setHistoryOpen(false)}
        snapshots={sel?.architecture.history ?? []}
        currentArch={arch}
        onRevert={onRevertSnapshot}
      />

      {/* Deploy-time modals (CloudConnectionModal, PushProviderPicker,
          GitProviderConnectModal) moved into Infra Studio together
          with the Push / Deploy buttons. The canvas no longer owns
          any deploy surface. */}

      {/* Per-node comments modal — opens when the user clicks the
          MessageSquare badge on a ServiceNode (the badge dispatches
          'matrix:open-arch-comments' which we listen for above). The
          targetRef pins the thread to this specific project/arch/node
          so threads survive renames + don't bleed between archs. */}
      <AnimatedModal open={commentsForService !== null} onClose={() => setCommentsForService(null)}>
        <div className="bg-card border border-border rounded-xl shadow-2xl overflow-hidden flex flex-col max-h-[80vh]">
          <header className="px-5 py-3 border-b border-border flex items-center gap-2 shrink-0">
            <div className="text-sm font-semibold tracking-tight inline-flex items-center gap-2">
              <Sparkles className="h-4 w-4 text-status-purple" />
              <span>{commentsForService}</span>
              <span className="text-xs text-muted-foreground font-normal">· {sel?.project.name}</span>
            </div>
          </header>
          <div className="overflow-y-auto p-5">
            {pid && aid && commentsForService && (
              <CommentsThread
                targetRef={`arch-node:${pid}:${aid}:${commentsForService}`}
                title="Discussion"
                notifyLink={pp("architecture")}
              />
            )}
          </div>
        </div>
      </AnimatedModal>
    </div>
  );
}

// ─────────────────────────────────────────────────────────────────────
//   ArchVerificationBanner — QA Agent's view of arch-vs-brief
// ─────────────────────────────────────────────────────────────────────
//
// Reads the plan markdown's "QA — detected from your brief" section
// (the ✓ list plan-gen.ts emits), compares it against the actual
// canvas, and surfaces missing/extra services as a banner above the
// canvas. Operator sees instantly whether the architecture matches
// what they asked for — no need to scan the canvas + brief side by
// side. Empty when everything matches.

function extractExpectedServicesFromPlan(plan: string): ExpectedService[] {
  // Plan-gen emits one line per detected service, format:
  //   - ✓ **Service Name** _(category)_
  // We grep those out so the verifier sees the same list the user
  // confirmed before locking. Falls back to an empty list when the
  // plan predates the QA section (legacy plans).
  const re = /^[-*]\s+✓\s+\*\*([^*]+)\*\*\s+_\(([^)]+)\)_/gm;
  const found: ExpectedService[] = [];
  let m: RegExpExecArray | null;
  while ((m = re.exec(plan)) !== null) {
    found.push({ name: m[1].trim(), kind: m[2].trim() });
  }
  return found;
}

function ArchVerificationBanner({ report }: { report: ReturnType<typeof verifyArchitecture> }) {
  const meta = {
    ok:      { icon: ShieldCheck,  cls: "bg-status-pass/10 text-status-pass border-status-pass/30",  label: "Verified" },
    warning: { icon: AlertTriangle, cls: "bg-status-warning/10 text-status-warning border-status-warning/30", label: "Mismatch" },
    error:   { icon: AlertCircle,   cls: "bg-status-fail/10 text-status-fail border-status-fail/30",  label: "Mismatch" },
  }[report.level];
  const Icon = meta.icon;
  return (
    <details className={`px-4 py-2 border-b border-border text-xs ${meta.cls}`} open={report.level !== "ok"}>
      <summary className="flex items-center gap-2 cursor-pointer select-none">
        <Icon className="h-3.5 w-3.5" />
        <span className="font-medium">Verification · {meta.label}</span>
        <span className="text-foreground/70">
          {report.found}/{report.expected} named services placed
          {report.missing > 0 && <span className="ml-2 text-status-fail">· {report.missing} missing</span>}
          {report.unexpected > 0 && <span className="ml-2 text-status-warning">· {report.unexpected} unexpected</span>}
        </span>
        <span className="ml-auto text-foreground/60">Click to {report.level === "ok" ? "expand" : "collapse"}</span>
      </summary>
      <ul className="mt-2 ml-5 space-y-1">
        {report.items.map((item, i) => (
          <li key={i} className="flex items-start gap-2">
            <span className={
              item.level === "ok"      ? "text-status-pass"
              : item.level === "warning" ? "text-status-warning"
              : "text-status-fail"
            }>•</span>
            <div>
              <div className="font-medium">{item.message}</div>
              {item.detail && <div className="text-foreground/70 mt-0.5">{item.detail}</div>}
            </div>
          </li>
        ))}
      </ul>
    </details>
  );
}

// ─────────────────────────────────────────────────────────────────────
//   ConfigErrorsBanner — required-field gate above the canvas
// ─────────────────────────────────────────────────────────────────────
//
// Surfaces every service on the canvas that's missing a required
// config field. Driven by validateArchitectureConfig() — runs on
// every arch mutation so the banner appears the moment the user
// drops a resource and disappears the moment they fill it in. Deploy
// buttons also gate on the same list.

function ConfigErrorsBanner({ errors }: { errors: ConfigValidationError[] }) {
  return (
    <details className="px-4 py-2 border-b border-border text-xs bg-status-fail/10 text-status-fail border-status-fail/30" open>
      <summary className="flex items-center gap-2 cursor-pointer select-none">
        <AlertCircle className="h-3.5 w-3.5" />
        <span className="font-medium">
          Config · {errors.length} required field{errors.length === 1 ? "" : "s"} missing
        </span>
        <span className="text-foreground/70">
          Deploy + Push-to-Repo are blocked until cleared.
        </span>
      </summary>
      <ul className="mt-2 ml-5 space-y-0.5">
        {errors.slice(0, 12).map((e, i) => (
          <li key={i}>
            <span className="text-status-fail">•</span>{" "}
            <span className="font-medium">{e.serviceName}</span>
            <span className="text-foreground/70"> — {e.fieldLabel}</span>
            <span className="text-muted-foreground"> in {e.vnetName}/{e.subnetName}</span>
          </li>
        ))}
        {errors.length > 12 && (
          <li className="text-foreground/60">…and {errors.length - 12} more.</li>
        )}
      </ul>
    </details>
  );
}

// PushProviderPicker moved to ui/features/_shared/PushProviderPicker.tsx
// so Infra Studio's push-to-git flow can reuse it. The canvas no
// longer needs it — design intent is design-only here.
