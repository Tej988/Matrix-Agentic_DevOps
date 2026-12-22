// Project planning — guided three-step flow used by the project
// workspace's Planning tab. v3 brief-first rewrite (replaces the
// dropdown-heavy v2.1):
//
//   • The objective IS the source of truth. The LLM extractor reads
//     the brief on every change and infers env / scope / networking /
//     multi-env / region — no more competing dropdowns.
//   • Strict mode is the default. The brief IS the spec. Best-
//     practice baselines (Key Vault + Log Analytics) are an
//     explicit opt-in toggle, not a hidden side-effect of a "scope"
//     pick.
//   • DR is a region property, not an env. The LLM extracts
//     `dr_region` when the brief mentions DR; the canvas mirrors the
//     primary hub-spoke into that region. No more "Enterprise scope
//     adds DR" surprise behavior.
//   • Only THREE controls remain visible: Region, Compliance, Cloud
//     (read-only). Everything else (Env / Scope / Networking /
//     Multi-env / Workload class) collapses under "Advanced overrides"
//     and only opens when the operator wants to override the LLM's
//     reading of the brief.
import { useEffect, useMemo, useState } from "react";
import {
  Sparkles, Wand2, Lock, FileText, Loader2, RotateCcw, ListChecks,
  ArrowRight, Check, Zap, ShieldCheck, ShieldOff, Globe2, Boxes,
  Network as NetworkIcon, Layers, ChevronDown, ChevronUp, Plus,
} from "lucide-react";
import type { LucideIcon } from "lucide-react";
import { Card, CardContent } from "../../components/ui/card";
import { Button } from "../../components/ui/button";
import { Textarea } from "../../components/ui/input";
import { useToast } from "../../components/ui/toast";
import {
  updatePlan, updateProject, CLOUD_META, type PlanRequirements, type Project,
  type EnvType, type ServiceScope, type NetworkingScope, type PlanMode,
} from "../../lib/projects";
import { buildProjectArchitecture } from "../architecture-studio/sample-arch";
import {
  inferRequirements, generatePlanContent, planToPrompt, suggestDropdowns,
} from "./plan-gen";
import { REGION_BY_CLOUD, COMPLIANCE_OPTIONS } from "./project-rules";

const EMPTY_REQ: PlanRequirements = {
  workloads: "", compliance: "", regions: "", scale: "", constraints: "",
};

// ── Dropdown catalogs ───────────────────────────────────────────────
const ENV_TYPES: { value: EnvType; label: string; sub: string }[] = [
  { value: "poc",        label: "PoC",         sub: "Minimal setup, no extras" },
  { value: "dev",        label: "Development", sub: "Working environment, iterate fast" },
  { value: "staging",    label: "Staging",     sub: "Pre-prod gating, prod-like" },
  { value: "production", label: "Production",  sub: "Customer-facing, HA + DR" },
];

// SCOPES dropdown removed in v3 — service scope was the biggest source
// of "what just changed?" confusion (picking Enterprise silently added
// DR + Key Vault + Log Analytics). The brief now drives that signal
// via the LLM extractor; the `wantsBaselines` checkbox is the explicit
// opt-in for the rare vague-brief case. `scope` field stays in
// PlanRequirements for backward compat — pinned to "minimal".

const NETWORKINGS: { value: NetworkingScope; label: string; sub: string }[] = [
  { value: "none",     label: "None",     sub: "Public / default managed" },
  { value: "basic",    label: "Basic",    sub: "Single VNet" },
  { value: "advanced", label: "Advanced", sub: "Hub-spoke + private endpoints" },
];

const WORKLOADS = [
  "AI/ML inference + training workloads",
  "Data platform / lakehouse + analytics",
  "Containerized microservices on managed Kubernetes",
  "Web application + API services",
  "Event-driven / serverless",
  "SAP on cloud",
  "Other (see objective)",
];


export function ProjectPlan({ project }: { project: Project }) {
  const toast = useToast();
  const cloudLabel = CLOUD_META[project.cloud].label;
  const regionCatalog = useMemo(() => REGION_BY_CLOUD[project.cloud], [project.cloud]);

  // Resolve initial state from the persisted plan, falling back to a
  // one-shot inference for brand-new projects so the first paint
  // isn't empty.
  const seed = useMemo(() => {
    const persisted = project.plan?.requirements;
    if (persisted && (persisted.envType || persisted.scope || persisted.networking || persisted.mode)) {
      return persisted;
    }
    const objective0 = project.plan?.objective || project.prompt || "";
    if (objective0.trim()) {
      return inferRequirements(objective0, project.cloud);
    }
    const dd = suggestDropdowns("", project.cloud, regionCatalog);
    return {
      ...EMPTY_REQ,
      compliance: "CAF baseline (no specific framework)",
      regions: `Single region — ${dd.region}`,
      scale: "POC (single environment, minimal)",
      constraints: "Quick mode (POC scope)",
      envType: dd.envType, scope: dd.scope, networking: dd.networking,
      mode: dd.mode, multiEnv: dd.multiEnv, strictMode: dd.strictMode,
      region: dd.region,
    } satisfies PlanRequirements;
  }, [project, regionCatalog]);

  const [objective, setObjective] = useState(project.plan?.objective || project.prompt || "");
  const [content, setContent] = useState(project.plan?.content || "");
  const [generating, setGenerating] = useState(false);

  // Advanced-overrides collapse — defaulted CLOSED. The brief is the
  // source of truth; the dropdowns are escape hatches when the LLM's
  // reading needs correction.
  const [advancedOpen, setAdvancedOpen] = useState(false);

  // Controlled dropdown state. Each setter persists via updatePlan.
  // Defaults are the "minimal-friction" picks; auto-detect-from-brief
  // runs on objective change and overwrites these unless the operator
  // is mid-edit (advancedOpen guards the overwrite — when the panel
  // is OPEN the operator has explicitly taken control).
  const [envType, setEnvType] = useState<EnvType>(seed.envType ?? "poc");
  // Phase 2: Service Scope dropdown dropped from the UI but the field
  // stays in liveReq so legacy plan markdowns + planToPrompt still
  // resolve. Pinned to "minimal" so the planner never injects extras
  // behind the user's back. Best-practice baselines are opt-in via
  // the `wantsBaselines` checkbox below.
  const [scope, setScope] = useState<ServiceScope>("minimal");
  const [networking, setNetworking] = useState<NetworkingScope>(seed.networking ?? "none");
  const [multiEnv, setMultiEnv] = useState<boolean>(!!seed.multiEnv);
  const [mode, setMode] = useState<PlanMode>(seed.mode ?? "quick");
  // Phase 3: strict mode is the DEFAULT. Brief is the spec.
  // Best-practice baselines are an explicit opt-in.
  const [strictMode, setStrictMode] = useState<boolean>(seed.strictMode ?? true);
  const [wantsBaselines, setWantsBaselines] = useState<boolean>(!(seed.strictMode ?? true));
  const [region, setRegion] = useState<string>(seed.region ?? regionCatalog[0]);
  const [compliance, setCompliance] = useState<string>(
    seed.compliance || "CAF baseline (no specific framework)",
  );
  const [workloads, setWorkloads] = useState<string>(
    seed.workloads || WORKLOADS[0],
  );

  // Re-clamp region when the cloud changes (shouldn't happen after
  // project creation but keeps the dropdown valid if it ever does).
  useEffect(() => {
    if (!regionCatalog.includes(region)) setRegion(regionCatalog[0]);
  }, [regionCatalog, region]);

  // Auto-detect dropdowns from the brief — runs on every objective
  // change with a 500ms debounce. When the operator has opened the
  // Advanced overrides panel they've taken manual control, so we
  // STOP overwriting their picks. Closes-then-reopens lets them
  // reset to AI-inferred values.
  useEffect(() => {
    if (advancedOpen) return;
    if (!objective.trim()) return;
    const id = setTimeout(() => {
      const dd = suggestDropdowns(objective, project.cloud, regionCatalog);
      setEnvType(dd.envType);
      setNetworking(dd.networking);
      setMode(dd.mode);
      setMultiEnv(dd.multiEnv);
      setRegion(dd.region);
      // Don't clobber strictMode — it's the user's primary intent
      // signal in v3. Same for wantsBaselines, scope (pinned), and
      // compliance (rarely in the brief).
    }, 500);
    return () => clearTimeout(id);
  }, [objective, project.cloud, regionCatalog, advancedOpen]);

  // Compose the live requirements object from the dropdowns. This is
  // the SINGLE source of truth the planner reads — no more text
  // inference overriding user choices.
  const liveReq: PlanRequirements = useMemo(() => {
    const regionsStr = multiEnv && envType === "production"
      ? `Multi-region — ${region} (primary) + DR pair`
      : `Single region — ${region}`;
    const scale =
      envType === "production" ? "Production / HA with autoscaling"
      : envType === "poc"      ? "POC (single environment, minimal)"
      :                          "Standard (single environment scale)";
    const constraintParts: string[] = [];
    constraintParts.push(mode === "quick" ? "Quick mode (POC scope)" : "Best Practice (CAF / Well-Architected)");
    if (scope === "minimal")        constraintParts.push("Strict scope — only explicitly requested services");
    if (networking === "none")      constraintParts.push("No networking (default managed)");
    else if (networking === "advanced") constraintParts.push("Private networking only (hub-spoke + PE)");
    if (strictMode)                 constraintParts.push("Strict mode (no auto-added services)");
    return {
      workloads, compliance, regions: regionsStr, scale,
      constraints: constraintParts.join(". "),
      envType, scope, networking, mode, multiEnv, strictMode, region,
    };
  }, [workloads, compliance, region, envType, scope, networking, mode, multiEnv, strictMode]);

  // Persist on each dropdown change so a refresh + revisit shows the
  // exact same configuration. Debounced via React's batching.
  useEffect(() => {
    updatePlan(project.id, { objective: objective.trim(), requirements: liveReq });
  }, [project.id, objective, liveReq]);

  const hasObjective = objective.trim().length > 0;
  const hasContent = content.trim().length > 0;
  const isLocked = !!project.plan?.locked;
  const currentStep: 1 | 2 | 3 = isLocked ? 3 : hasContent ? 2 : 1;

  // Auto-detect button removed in v3 — auto-detect runs on every
  // objective change inside the useEffect above. The "Advanced
  // overrides" collapse pauses auto-detect when the operator wants
  // manual control.

  const generate = async () => {
    if (!hasObjective) return;
    setGenerating(true);
    try {
      // Prefer the LLM extractor — handles aliases (acr / keyvault /
      // waf / apim), hub-vs-spoke placement, and per-env mapping the
      // regex detector can't do. Falls back to regex when Foundry is
      // unreachable; either way `draft` is the rendered markdown.
      const { generatePlanContentWithAi } = await import("./plan-gen");
      const { content: draft, source, extraction } = await generatePlanContentWithAi(
        project, objective.trim(), liveReq,
      );
      setContent(draft);
      updatePlan(project.id, {
        objective: objective.trim(),
        requirements: liveReq,
        content: draft,
        // Persist the extraction on the plan so planToPrompt can
        // re-emit it as a [extraction=…] tag for the canvas. Null
        // when the regex path ran (no LLM result to store).
        extraction: extraction ?? undefined,
      });
      if (source === "regex") {
        toast.push({
          kind: "info",
          title: "Plan generated (regex fallback)",
          body: "AI extractor was unavailable — used the deterministic keyword detector. Section 4 of the plan shows what was found.",
        });
      }
    } catch (err) {
      toast.push({
        kind: "error",
        title: "Plan generation failed",
        body: err instanceof Error ? err.message : String(err),
      });
    } finally {
      setGenerating(false);
    }
  };

  const lock = () => {
    // Carry the LLM extraction (saved by generate() on the
    // persisted plan) into the finalPlan we hand to planToPrompt.
    // Without this, planToPrompt re-emits the prompt WITHOUT the
    // [extraction=…] tag → buildProjectArchitecture falls back to
    // keyword regex → the first canvas render shows the old
    // enterpriseArch boilerplate (Firewall / Gateway / Bastion /
    // Shared / Log Analytics) instead of what the LLM actually
    // extracted. "Regenerate from plan" in the Studio worked
    // because it re-read the persisted plan (which DOES have the
    // extraction); the first render didn't. Fixed.
    const extraction = project.plan?.extraction;
    const finalPlan = {
      objective: objective.trim(), requirements: liveReq, content,
      locked: true, lockedAt: new Date().toISOString(),
      extraction,
    };
    updatePlan(project.id, finalPlan);
    const prompt = planToPrompt({ ...finalPlan, updatedAt: new Date().toISOString() });
    updateProject(project.id, { prompt: objective.trim(), arch: buildProjectArchitecture(project.cloud, prompt), status: "ready" });
    toast.push({
      kind: "success",
      title: "Plan locked",
      body: extraction
        ? `Architecture generated from AI extraction (${extraction.services.length} services). Opening the Studio next.`
        : "Architecture generated. (Regenerate the plan first to use the AI extractor — the canvas just rendered via the regex fallback.) Opening the Studio next.",
    });
  };

  const persistContent = () => {
    if (content !== (project.plan?.content || "")) updatePlan(project.id, { content });
  };

  const assistant = smartAssistantHint({ currentStep, mode, hasObjective, strictMode, scope });

  return (
    <div className="flex flex-col gap-5">
      {/* Header */}
      <div>
        <div className="flex items-center gap-2 text-[10.5px] font-bold uppercase tracking-[0.18em] text-status-purple mb-1">
          <Sparkles className="h-3.5 w-3.5" /> Project Plan
        </div>
        <h1 className="text-2xl font-semibold tracking-tight">Plan before you build</h1>
        <p className="text-muted-foreground text-[13px] mt-1 leading-relaxed">
          Describe your objective, set the dropdowns to match your intent, then generate the plan.
          The agent <span className="font-medium text-foreground">follows your dropdowns</span> — it doesn't add services you didn't ask for.
        </p>
      </div>

      {/* Sticky stepper */}
      <div className="sticky top-0 z-10 -mx-6 lg:-mx-8 px-6 lg:px-8 py-3 bg-background/85 backdrop-blur supports-[backdrop-filter]:bg-background/60 border-b border-border">
        <Stepper currentStep={currentStep} hasContent={hasContent} isLocked={isLocked} />
      </div>

      {/* Mode toggle (cards) + Smart Assistant hint */}
      <div className="grid lg:grid-cols-[1fr_minmax(0,360px)] gap-4">
        <ModeToggle mode={mode} setMode={setMode} disabled={isLocked} />
        <SmartAssistant hint={assistant} />
      </div>

      {/* Strict Mode banner */}
      <StrictModeBanner
        strictMode={strictMode}
        setStrictMode={setStrictMode}
        disabled={isLocked}
      />

      {/* Step 1 — objective + dropdowns */}
      <StepCard index={1} active={currentStep === 1} done={currentStep > 1} title="Objective & requirements">
        {/* Objective — the source of truth. */}
        <div>
          <div className="flex items-center justify-between mb-1.5">
            <label className="text-[10.5px] font-bold uppercase tracking-[0.18em] text-muted-foreground">Objective</label>
            <span className="text-[10.5px] text-muted-foreground inline-flex items-center gap-1">
              <Wand2 className="h-3 w-3" /> Read by the AI extractor on every change
            </span>
          </div>
          <Textarea
            value={objective}
            onChange={(e) => setObjective(e.target.value)}
            placeholder={`e.g. 1 Azure Databricks workspace + Azure OpenAI (GPT-4o) for a retail POC. No networking required. Region: Central India.`}
            className="min-h-[92px] text-sm"
            disabled={isLocked}
          />
          <div className="mt-1.5 text-[11px] text-muted-foreground leading-relaxed">
            The AI extractor reads aliases (acr / keyvault / waf / apim), hub-vs-spoke placement, per-env mapping, and DR region directly from your brief. You only need the dropdowns below when you want to override what it inferred.
          </div>
        </div>

        {/* Primary controls — the three things the AI can't reliably
            extract from a free-text brief. Cloud is locked at project
            creation; Region defaults to the brief mention; Compliance
            is contractual. */}
        <div className="grid sm:grid-cols-2 lg:grid-cols-3 gap-3">
          <Dropdown
            label="Region"
            icon={Globe2}
            value={region}
            options={regionCatalog.map((r) => ({ value: r, label: r }))}
            onChange={setRegion}
            disabled={isLocked}
          />
          <Dropdown
            label="Compliance"
            icon={ShieldCheck}
            value={compliance}
            options={COMPLIANCE_OPTIONS.map((c) => ({ value: c, label: c }))}
            onChange={setCompliance}
            disabled={isLocked}
          />
          <div className="rounded-md border border-border bg-card/40 p-2.5 opacity-90">
            <div className="text-[10.5px] font-bold uppercase tracking-[0.18em] text-muted-foreground inline-flex items-center gap-1">
              <Globe2 className="h-3 w-3" /> Cloud
            </div>
            <div className="text-[13px] font-semibold mt-1">{cloudLabel}</div>
            <div className="text-[10.5px] text-muted-foreground mt-0.5">Set at project creation</div>
          </div>
        </div>

        {/* Baselines opt-in — replaces the old "Service scope = Enterprise"
            hidden side-effect. Default is OFF (strict mode ON) so the
            brief IS the spec. */}
        <label className="flex items-start gap-3 rounded-md border border-border bg-card/40 p-3 cursor-pointer hover:bg-accent/30 transition-colors">
          <input
            type="checkbox"
            checked={wantsBaselines}
            onChange={(e) => { setWantsBaselines(e.target.checked); setStrictMode(!e.target.checked); }}
            disabled={isLocked}
            className="mt-0.5 h-4 w-4 accent-status-purple"
          />
          <div className="flex-1 min-w-0">
            <div className="text-[13px] font-semibold inline-flex items-center gap-2">
              <Plus className="h-3.5 w-3.5 text-status-purple" />
              Add best-practice baselines if not mentioned
            </div>
            <div className="text-[11px] text-muted-foreground mt-0.5 leading-relaxed">
              When ON: planner backfills Key Vault + Log Analytics + a Storage Account for data workloads if your brief didn't already name them. When OFF (default): the brief is the spec — no extras, ever.
            </div>
          </div>
        </label>

        {/* Advanced overrides — collapsed by default. Opening this
            panel STOPS the auto-detect-from-brief overwrite so the
            operator stays in control. */}
        <div className="rounded-md border border-border bg-card/40">
          <button
            type="button"
            onClick={() => setAdvancedOpen((o) => !o)}
            className="w-full px-3 py-2 flex items-center gap-2 text-left text-[12px] hover:bg-accent/30 transition-colors"
            disabled={isLocked}
          >
            {advancedOpen ? <ChevronUp className="h-3.5 w-3.5" /> : <ChevronDown className="h-3.5 w-3.5" />}
            <span className="font-medium">Advanced overrides</span>
            <span className="text-muted-foreground">
              {advancedOpen
                ? "Operator-controlled — auto-detect paused while open."
                : "AI-detected from your brief — open only to override."}
            </span>
          </button>
          {advancedOpen && (
            <div className="grid sm:grid-cols-2 lg:grid-cols-3 gap-3 p-3 border-t border-border">
              <Dropdown
                label="Environment"
                icon={Layers}
                value={envType}
                options={ENV_TYPES.map((e) => ({ value: e.value, label: e.label, sub: e.sub }))}
                onChange={(v) => setEnvType(v as EnvType)}
                disabled={isLocked}
              />
              <Dropdown
                label="Networking"
                icon={NetworkIcon}
                value={networking}
                options={NETWORKINGS.map((n) => ({ value: n.value, label: n.label, sub: n.sub }))}
                onChange={(v) => setNetworking(v as NetworkingScope)}
                disabled={isLocked}
              />
              <Dropdown
                label="Environment setup"
                icon={Layers}
                value={multiEnv ? "multi" : "single"}
                options={[
                  { value: "single", label: "Single environment", sub: "PoC / quick testing" },
                  { value: "multi",  label: "Multi environment",  sub: "Dev / QA / UAT / Prod" },
                ]}
                onChange={(v) => setMultiEnv(v === "multi")}
                disabled={isLocked}
              />
              <Dropdown
                label="Workload class"
                icon={ListChecks}
                value={workloads}
                options={WORKLOADS.map((w) => ({ value: w, label: w }))}
                onChange={setWorkloads}
                disabled={isLocked}
              />
            </div>
          )}
        </div>

        {/* Generate row */}
        <div className="flex items-center justify-between border-t border-border pt-3 gap-3 flex-wrap">
          <span className="text-[11px] text-muted-foreground">
            <span className="font-medium text-foreground">{mode === "quick" ? "Quick mode" : "Best Practice mode"}</span>
            {" · "}
            <span className="font-medium text-foreground">{scope}</span> scope
            {" · "}
            <span className="font-medium text-foreground">{networking}</span> networking
            {strictMode && <> · <span className="text-status-purple font-semibold">STRICT</span></>}
          </span>
          <Button onClick={generate} disabled={!hasObjective || generating || isLocked}>
            {generating
              ? <><Loader2 className="h-4 w-4 animate-spin" /> Drafting plan…</>
              : <><Sparkles className="h-4 w-4" /> {hasContent ? "Regenerate plan" : "Generate plan with AI"}</>}
          </Button>
        </div>
      </StepCard>

      {/* Step 2 — detailed editable plan */}
      {hasContent && (
        <StepCard index={2} active={currentStep === 2} done={currentStep > 2} title="Detailed plan">
          <div className="flex items-center justify-between">
            <div className="flex items-center gap-2 text-[10.5px] font-bold uppercase tracking-[0.18em] text-muted-foreground">
              <FileText className="h-3.5 w-3.5" /> Markdown · edit freely
            </div>
            <Button variant="ghost" size="sm" onClick={generate} disabled={generating || isLocked}>
              <RotateCcw className="h-3.5 w-3.5" /> Regenerate
            </Button>
          </div>
          <Textarea
            value={content}
            onChange={(e) => setContent(e.target.value)}
            onBlur={persistContent}
            disabled={isLocked}
            className="min-h-[340px] font-mono text-[12px] leading-relaxed"
          />
          <div className="flex items-center justify-between border-t border-border pt-3">
            <span className="text-[11px] text-muted-foreground">
              {isLocked
                ? "Plan locked. Unlock from the banner below to edit."
                : "Locking generates the architecture and unlocks the Studio."}
            </span>
            {!isLocked && (
              <Button onClick={lock}><Lock className="h-4 w-4" /> Lock plan & continue <ArrowRight className="h-4 w-4" /></Button>
            )}
          </div>
        </StepCard>
      )}
    </div>
  );
}


// ── Stepper ────────────────────────────────────────────────────────
function Stepper({
  currentStep, hasContent, isLocked,
}: { currentStep: 1 | 2 | 3; hasContent: boolean; isLocked: boolean }) {
  const steps: { label: string; icon: LucideIcon }[] = [
    { label: "Objective & requirements", icon: ListChecks },
    { label: "Detailed plan", icon: FileText },
    { label: "Lock & build", icon: Lock },
  ];
  const stepDone = (i: number) => {
    const s = i + 1;
    if (s === 1) return currentStep > 1 || hasContent;
    if (s === 2) return currentStep > 2 || isLocked;
    return isLocked;
  };
  return (
    <ol className="flex items-center gap-2 text-xs">
      {steps.map((s, i) => {
        const stepNum = i + 1;
        const done = stepDone(i);
        const active = stepNum === currentStep;
        const Icon = s.icon;
        const stateClass = active
          ? "border-status-purple bg-status-purple/8 text-status-purple ring-1 ring-status-purple/30 shadow-[0_0_0_4px_color-mix(in_oklab,var(--color-status-purple)_10%,transparent)]"
          : done
            ? "border-status-pass/50 bg-status-pass/8 text-status-pass"
            : "border-border text-muted-foreground/80";
        return (
          <li key={s.label} className="flex items-center gap-2">
            <span className={`inline-flex items-center gap-1.5 px-2.5 py-1 rounded-full border text-[11.5px] font-semibold tracking-[0.02em] transition-colors ${stateClass}`}>
              {done && !active
                ? <Check className="h-3.5 w-3.5" />
                : <Icon className={`h-3.5 w-3.5 ${active ? "animate-pulse" : ""}`} />}
              {s.label}
              {active && (
                <span aria-hidden className="ml-1 inline-flex items-center text-[9px] font-bold uppercase tracking-[0.16em] px-1 py-px rounded bg-status-purple/15">
                  here
                </span>
              )}
            </span>
            {i < steps.length - 1 && (
              <ArrowRight className={`h-3.5 w-3.5 ${done ? "text-status-pass" : "text-muted-foreground/40"}`} />
            )}
          </li>
        );
      })}
    </ol>
  );
}


// ── Mode toggle (cards) ────────────────────────────────────────────
function ModeToggle({
  mode, setMode, disabled,
}: { mode: PlanMode; setMode: (m: PlanMode) => void; disabled?: boolean }) {
  return (
    <div className="rounded-lg border border-border bg-card p-3">
      <div className="text-[10.5px] font-bold uppercase tracking-[0.18em] text-muted-foreground mb-2">Planning mode</div>
      <div className="grid grid-cols-2 gap-2">
        <ModeChoice
          icon={Zap}
          label="Quick"
          tagline="POC scope, fast"
          accent="var(--color-agent-cicd)"
          active={mode === "quick"}
          onClick={() => !disabled && setMode("quick")}
          disabled={disabled}
        />
        <ModeChoice
          icon={ShieldCheck}
          label="Best Practice"
          tagline="Enterprise, secure"
          accent="var(--color-agent-security)"
          active={mode === "best-practice"}
          onClick={() => !disabled && setMode("best-practice")}
          disabled={disabled}
        />
      </div>
    </div>
  );
}

function ModeChoice({
  icon: Icon, label, tagline, accent, active, onClick, disabled,
}: {
  icon: LucideIcon; label: string; tagline: string;
  accent: string; active: boolean; onClick: () => void; disabled?: boolean;
}) {
  return (
    <button
      type="button"
      onClick={onClick}
      disabled={disabled}
      className="group relative overflow-hidden rounded-md border bg-card p-2.5 text-left transition-colors disabled:opacity-50 disabled:cursor-not-allowed"
      style={{
        borderColor: active ? accent : "var(--color-border)",
        background: active ? `color-mix(in oklab, ${accent} 6%, var(--color-card))` : undefined,
      }}
    >
      <div className="flex items-center gap-2">
        <span
          className="inline-flex h-6 w-6 items-center justify-center rounded ring-1 shrink-0"
          style={{
            background: `color-mix(in oklab, ${accent} 14%, transparent)`,
            borderColor: `color-mix(in oklab, ${accent} 30%, transparent)`,
            color: accent,
          }}
        >
          <Icon className="h-3.5 w-3.5" />
        </span>
        <span className="text-[12.5px] font-semibold tracking-tight">{label}</span>
        {active && <Check className="h-3.5 w-3.5 ml-auto" style={{ color: accent }} />}
      </div>
      <div className="text-[11px] text-muted-foreground mt-1 leading-snug">{tagline}</div>
    </button>
  );
}


// ── Strict Mode banner ─────────────────────────────────────────────
// Killer feature per the brief: a single switch that locks the agent
// to user inputs. Distinct from Quick mode because Strict ON also
// disables supporting-service auto-adds even when scope=recommended.
function StrictModeBanner({
  strictMode, setStrictMode, disabled,
}: { strictMode: boolean; setStrictMode: (b: boolean) => void; disabled?: boolean }) {
  // Token classes replace the old inline color-mix palette. Strict-mode
  // ON = purple accent (brand intensity); OFF = neutral border only.
  return (
    <div className={`rounded-lg border p-3 flex items-center gap-3 ${
      strictMode ? "border-status-purple/40 bg-status-purple/5" : "border-border bg-card"
    }`}>
      <span className={`inline-flex h-9 w-9 items-center justify-center rounded-md ring-1 shrink-0 ${
        strictMode
          ? "ring-status-purple/30 bg-status-purple/15 text-status-purple"
          : "ring-border bg-secondary/40 text-muted-foreground"
      }`}>
        {strictMode ? <Lock className="h-4 w-4" /> : <ShieldOff className="h-4 w-4" />}
      </span>
      <div className="flex-1 min-w-0">
        <div className="text-[13px] font-semibold tracking-tight">
          Strict mode {strictMode ? "ON" : "OFF"}
        </div>
        <div className="text-[11.5px] text-muted-foreground mt-0.5 leading-relaxed">
          {strictMode
            ? "Agent emits ONLY the services you named in the objective. No auto-added Key Vault, Log Analytics, hub-spoke, Defender, etc. Best for POCs."
            : "Agent can add supporting services based on Scope (Recommended adds storage / runtime deps; Enterprise adds full CAF baseline). Each addition is labeled with 'Added because: …'."}
        </div>
      </div>
      <button
        type="button"
        role="switch"
        aria-checked={strictMode}
        disabled={disabled}
        onClick={() => setStrictMode(!strictMode)}
        className={`inline-flex h-6 w-11 items-center rounded-full transition-colors disabled:opacity-50 disabled:cursor-not-allowed shrink-0 ${
          strictMode ? "bg-status-purple" : "bg-border"
        }`}
      >
        <span
          aria-hidden
          className="h-5 w-5 rounded-full bg-white shadow transition-transform"
          style={{ transform: strictMode ? "translateX(22px)" : "translateX(2px)" }}
        />
      </button>
    </div>
  );
}


// ── Generic Dropdown (controlled) ──────────────────────────────────
function Dropdown({
  label, icon: Icon, value, options, onChange, disabled,
}: {
  label: string;
  icon: LucideIcon;
  value: string;
  options: { value: string; label: string; sub?: string }[];
  onChange: (v: string) => void;
  disabled?: boolean;
}) {
  return (
    <div>
      <label className="text-[10.5px] font-bold uppercase tracking-[0.18em] text-muted-foreground inline-flex items-center gap-1">
        <Icon className="h-3 w-3" /> {label}
      </label>
      <div className="mt-1 relative">
        <select
          value={value}
          onChange={(e) => onChange(e.target.value)}
          disabled={disabled}
          className="w-full h-9 rounded-md border border-border bg-background px-2.5 pr-8 text-[13px] focus:outline-none focus:ring-2 focus:ring-status-purple/40 disabled:opacity-60 disabled:cursor-not-allowed appearance-none"
        >
          {options.map((o) => (
            <option key={o.value} value={o.value}>
              {o.label}{o.sub ? ` — ${o.sub}` : ""}
            </option>
          ))}
        </select>
        <span aria-hidden className="pointer-events-none absolute right-2.5 top-1/2 -translate-y-1/2 text-muted-foreground text-[10px]">▾</span>
      </div>
    </div>
  );
}


// ── Smart Assistant hint ───────────────────────────────────────────
interface AssistantHint { title: string; body: string }

function SmartAssistant({ hint }: { hint: AssistantHint }) {
  return (
    <div className="relative overflow-hidden rounded-lg border border-status-purple/30 bg-status-purple/5 p-3 flex items-start gap-2.5">
      <span className="inline-flex h-7 w-7 items-center justify-center rounded-md ring-1 ring-status-purple/30 bg-status-purple/15 text-status-purple shrink-0">
        <Sparkles className="h-3.5 w-3.5" />
      </span>
      <div className="min-w-0 flex-1">
        <div className="text-[10.5px] font-bold uppercase tracking-[0.18em] text-status-purple">Smart assistant</div>
        <div className="text-[12.5px] font-semibold mt-0.5">{hint.title}</div>
        <div className="text-[11.5px] text-muted-foreground mt-0.5 leading-relaxed">{hint.body}</div>
      </div>
    </div>
  );
}

function smartAssistantHint({
  currentStep, mode, hasObjective, strictMode, scope,
}: {
  currentStep: 1 | 2 | 3; mode: PlanMode; hasObjective: boolean;
  strictMode: boolean; scope: ServiceScope;
}): AssistantHint {
  if (currentStep === 3) {
    return {
      title: "Plan locked — head to the Studio",
      body: "Architecture Studio has a generated canvas. Switch via the sidebar to refine or jump to Generate TF.",
    };
  }
  if (currentStep === 2) {
    return {
      title: "Review and lock the plan",
      body: strictMode
        ? "Strict mode is ON — the plan contains only services you named. Locking seeds the canvas with exactly those."
        : `${scope === "enterprise" ? "Enterprise" : scope === "recommended" ? "Recommended" : "Minimal"} scope — supporting services (if any) are labeled with the reason. Lock to seed the canvas.`,
    };
  }
  if (!hasObjective) {
    return {
      title: "Start by describing what you want",
      body: "One sentence is enough. The dropdowns below control everything else — the agent will follow them exactly.",
    };
  }
  return {
    title: strictMode ? "Strict mode active" : mode === "quick" ? "POC scope active" : "Enterprise scope active",
    body: strictMode
      ? "The plan will contain ONLY the services in your objective. Turn Strict off if you want the agent to add supporting layers."
      : mode === "quick"
        ? "Quick mode + your scope dropdown decide how much the agent adds. Hit Auto-detect dropdowns if you want it to peek at the objective."
        : "Best Practice mode adds the CAF / Well-Architected scaffolding on top of what you named.",
  };
}


// ── Step card ──────────────────────────────────────────────────────
function StepCard({
  index, active, done, title, children,
}: {
  index: number;
  active: boolean;
  done: boolean;
  title: string;
  children: React.ReactNode;
}) {
  const stripe = active
    ? "var(--color-status-purple)"
    : done
      ? "var(--color-status-pass)"
      : "var(--color-border)";
  return (
    <Card
      className="relative overflow-hidden"
      style={
        active
          ? {
              boxShadow:
                "0 0 0 1px color-mix(in oklab, var(--color-status-purple) 20%, transparent), 0 4px 16px -8px color-mix(in oklab, var(--color-status-purple) 30%, transparent)",
            }
          : undefined
      }
    >
      <span
        aria-hidden
        className="absolute left-0 top-3 bottom-3 w-[3px] rounded-r"
        style={{ background: stripe, opacity: active ? 0.95 : done ? 0.85 : 0.5 }}
      />
      <CardContent className="p-4 pl-5 flex flex-col gap-4">
        <div className="flex items-center gap-2">
          <span
            className="text-[10.5px] font-bold uppercase tracking-[0.18em]"
            style={{ color: active ? "var(--color-status-purple)" : done ? "var(--color-status-pass)" : "var(--color-muted-foreground)" }}
          >
            Step {index}
          </span>
          <span className="text-[12.5px] font-semibold">· {title}</span>
          {done && !active && <Check className="h-3.5 w-3.5 text-status-pass ml-1" />}
        </div>
        {children}
      </CardContent>
    </Card>
  );
}
