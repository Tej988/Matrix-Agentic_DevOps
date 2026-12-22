// State backend configuration block — embedded inside the cloud
// connection modal once a connection is picked, and on the project
// settings page later. Three mutually-exclusive modes:
//
//   • Use existing — cascade dropdowns (RG → SA → container) then
//                    auto-probe versioning + soft-delete posture.
//   • Create new   — pre-fills suggested CAF-compliant names; the
//                    "Bootstrap & save" button kicks the backend to
//                    create the RG + SA + container, then bubbles
//                    the resolved config up.
//   • AI suggest   — calls /suggest immediately, shows a read-only
//                    preview + a single "Accept & bootstrap" button.
//
// `initialConfig` collapses the section to a one-line summary so the
// modal doesn't shout at users who already have state wired.
import { useEffect, useRef, useState } from "react";
import {
  Cloud, Plus, Sparkles, Check, RefreshCw, ChevronDown,
  CheckCircle2, AlertTriangle, XCircle, Loader2,
} from "lucide-react";

import { Button } from "../../components/ui/button";
import { Input } from "../../components/ui/input";
import { useToast } from "../../components/ui/toast";
import { MatrixCat } from "../../components/ui/matrix-cat";
import {
  listResourceGroups, listStorageAccounts, listContainers,
  probeStateBackend, suggestStateBackend, bootstrapStateBackend,
  saveProjectStateBackend, clearProjectStateBackend,
  type StateBackendConfig, type ProbeResult, type RgInfo, type SaInfo,
} from "../../lib/api/state-backend";


type Mode = "existing" | "create" | "ai";


export interface StateBackendSectionProps {
  connectionId: string | null;
  subscriptionId: string | null;
  projectId: string;
  workload: string;
  env: string;
  region: string;
  projectSlug: string;
  initialConfig?: StateBackendConfig | null;
  onConfigChange: (cfg: StateBackendConfig | null) => void;
}


const BOOTSTRAP_STEPS = [
  "Creating resource group…",
  "Creating storage account…",
  "Configuring versioning…",
  "Creating container…",
];


export function StateBackendSection(props: StateBackendSectionProps) {
  const {
    connectionId, subscriptionId, projectId,
    workload, env, region, projectSlug,
    initialConfig, onConfigChange,
  } = props;

  const [collapsed, setCollapsed] = useState<boolean>(!!initialConfig);
  const [mode, setMode] = useState<Mode>("existing");
  const [activeConfig, setActiveConfig] = useState<StateBackendConfig | null>(initialConfig ?? null);
  // Reachability probe for the collapsed summary — surfaces "SA no
  // longer exists in Azure" (the common "I deleted it manually" case)
  // without waiting for the deploy to fail.
  const [collapsedProbe, setCollapsedProbe] = useState<ProbeResult | null>(null);
  const [clearing, setClearing] = useState(false);
  const toast = useToast();

  // Keep `collapsed` honest when an initialConfig arrives async (e.g.
  // the project record loads after the section first mounts).
  useEffect(() => {
    if (initialConfig) {
      setActiveConfig(initialConfig);
      setCollapsed(true);
    }
  }, [initialConfig]);

  // Probe the saved config against the actual cloud whenever the
  // collapsed summary is visible + we have a connection. Cheap: hits
  // `/probe` which is a HEAD-style container read.
  useEffect(() => {
    if (!collapsed || !activeConfig || !connectionId) {
      setCollapsedProbe(null);
      return;
    }
    let alive = true;
    probeStateBackend(connectionId, activeConfig)
      .then((r) => { if (alive) setCollapsedProbe(r); })
      .catch(() => { if (alive) setCollapsedProbe(null); });
    return () => { alive = false; };
  }, [collapsed, activeConfig, connectionId]);

  const clearSavedBackend = async () => {
    setClearing(true);
    try {
      await clearProjectStateBackend(projectId);
      setActiveConfig(null);
      setCollapsed(false);
      setMode("existing");
      onConfigChange(null);
      toast.push({
        kind: "success",
        title: "Cleared saved backend",
        body: "Pick a new one below, or leave blank to auto-bootstrap on the next deploy.",
      });
    } catch (e) {
      toast.push({
        kind: "error",
        title: "Couldn't clear",
        body: e instanceof Error ? e.message : String(e),
      });
    } finally {
      setClearing(false);
    }
  };

  if (!connectionId) {
    return (
      <div className="rounded-xl border border-border bg-card/40 p-4">
        <Header />
        <div className="text-[11.5px] text-muted-foreground mt-2">
          Pick a cloud connection above to configure state backend.
        </div>
      </div>
    );
  }

  if (collapsed && activeConfig) {
    // Reachability banner — three states:
    //   • probing: neutral "checking…"
    //   • reachable: green tick, no banner
    //   • unreachable: amber warning + hint to Clear
    const probeState: "checking" | "reachable" | "unreachable" =
      collapsedProbe === null ? "checking"
        : collapsedProbe.reachable ? "reachable"
        : "unreachable";
    return (
      <div className="rounded-xl border border-border bg-card/40 p-4 flex flex-col gap-2.5">
        <div className="flex items-center gap-2">
          <Cloud className="h-4 w-4 text-status-info shrink-0" />
          <div className="flex-1 min-w-0 text-[12px]">
            <span className="text-muted-foreground">State:</span>{" "}
            <span className="font-mono text-foreground truncate">
              {activeConfig.storage_account_name}/{activeConfig.container_name}/{activeConfig.key}
            </span>
          </div>
          {probeState === "checking" && (
            <Loader2 className="h-3.5 w-3.5 text-muted-foreground animate-spin shrink-0" />
          )}
          {probeState === "reachable" && (
            <CheckCircle2 className="h-3.5 w-3.5 text-status-pass shrink-0" />
          )}
          {probeState === "unreachable" && (
            <AlertTriangle className="h-3.5 w-3.5 text-status-warning shrink-0" />
          )}
          <button
            type="button"
            onClick={() => setCollapsed(false)}
            className="text-[11px] font-medium text-status-info hover:underline"
          >
            change
          </button>
          <button
            type="button"
            onClick={clearSavedBackend}
            disabled={clearing}
            title="Forget the saved backend so the next deploy auto-bootstraps a new one."
            className="text-[11px] font-medium text-status-fail hover:underline disabled:opacity-50"
          >
            {clearing ? "clearing…" : "clear"}
          </button>
        </div>
        {probeState === "unreachable" && (
          <div className="text-[11px] text-status-warning bg-status-warning/10 border border-status-warning/30 rounded-md px-2.5 py-1.5 leading-relaxed">
            <strong>This backend isn't reachable</strong> — the SA or container may have been deleted in Azure. Deploy will fail. Click <em>clear</em> to forget it and let the next deploy auto-bootstrap a fresh one.
            {collapsedProbe?.detail ? <> <span className="text-muted-foreground">·</span> <span className="font-mono">{collapsedProbe.detail.slice(0, 120)}</span></> : null}
          </div>
        )}
      </div>
    );
  }

  return (
    <div className="rounded-xl border border-border bg-card/40 p-4">
      <Header />

      <div className="mt-3 inline-flex rounded-md border border-border p-0.5 bg-background/50">
        <ModeTab active={mode === "existing"} onClick={() => setMode("existing")} icon={<Cloud className="h-3.5 w-3.5" />}>
          Use existing
        </ModeTab>
        <ModeTab active={mode === "create"} onClick={() => setMode("create")} icon={<Plus className="h-3.5 w-3.5" />}>
          Create new
        </ModeTab>
        <ModeTab active={mode === "ai"} onClick={() => setMode("ai")} icon={<Sparkles className="h-3.5 w-3.5" />}>
          AI suggest
        </ModeTab>
      </div>

      <div className="mt-4">
        {mode === "existing" && (
          <UseExisting
            connectionId={connectionId}
            subscriptionId={subscriptionId}
            projectId={projectId}
            env={env}
            projectSlug={projectSlug}
            onConfirm={(cfg) => {
              setActiveConfig(cfg);
              onConfigChange(cfg);
              setCollapsed(true);
            }}
          />
        )}
        {mode === "create" && (
          <CreateNew
            connectionId={connectionId}
            subscriptionId={subscriptionId}
            projectId={projectId}
            workload={workload}
            env={env}
            region={region}
            projectSlug={projectSlug}
            onConfirm={(cfg) => {
              setActiveConfig(cfg);
              onConfigChange(cfg);
              setCollapsed(true);
            }}
          />
        )}
        {mode === "ai" && (
          <AiSuggest
            connectionId={connectionId}
            projectId={projectId}
            workload={workload}
            env={env}
            region={region}
            projectSlug={projectSlug}
            onConfirm={(cfg) => {
              setActiveConfig(cfg);
              onConfigChange(cfg);
              setCollapsed(true);
            }}
          />
        )}
      </div>
    </div>
  );
}


function Header() {
  return (
    <div className="flex items-center gap-2">
      <div className="flex-1 min-w-0">
        <div className="text-[13px] font-semibold tracking-tight">State backend</div>
        <div className="text-[11px] text-muted-foreground">
          Where Terraform stores <span className="font-mono">.tfstate</span> for this project.
        </div>
      </div>
      <MatrixCat mood="idle" size={28} />
    </div>
  );
}


function ModeTab({
  active, onClick, icon, children,
}: {
  active: boolean;
  onClick: () => void;
  icon: React.ReactNode;
  children: React.ReactNode;
}) {
  return (
    <button
      type="button"
      onClick={onClick}
      className={
        "inline-flex items-center gap-1.5 px-2.5 py-1 rounded text-[11.5px] font-medium transition-colors " +
        (active ? "bg-secondary text-secondary-foreground" : "text-muted-foreground hover:text-foreground")
      }
    >
      {icon}{children}
    </button>
  );
}


// ─────────────────────────────────────────────────────────── Use existing ───

function UseExisting({
  connectionId, subscriptionId, projectId, env, projectSlug, onConfirm,
}: {
  connectionId: string;
  subscriptionId: string | null;
  projectId: string;
  env: string;
  projectSlug: string;
  onConfirm: (cfg: StateBackendConfig) => void;
}) {
  const toast = useToast();
  const [rgs, setRgs] = useState<RgInfo[] | null>(null);
  const [sas, setSas] = useState<SaInfo[] | null>(null);
  const [containers, setContainers] = useState<string[] | null>(null);

  const [rg, setRg] = useState<string>("");
  const [sa, setSa] = useState<string>("");
  const [container, setContainer] = useState<string>("");
  const [key, setKey] = useState<string>(`${projectSlug}/${env.toLowerCase()}.terraform.tfstate`);

  const [probe, setProbe] = useState<ProbeResult | null>(null);
  const [probing, setProbing] = useState(false);
  const [saving, setSaving] = useState(false);

  // Load resource groups when mode (re-)enters.
  useEffect(() => {
    let cancelled = false;
    setRgs(null);
    listResourceGroups(connectionId)
      .then((r) => { if (!cancelled) setRgs(r); })
      .catch((e) => toast.push({ kind: "error", title: "Couldn't load resource groups", body: e instanceof Error ? e.message : String(e) }));
    return () => { cancelled = true; };
  }, [connectionId, toast]);

  // Cascade: load SAs when RG changes.
  useEffect(() => {
    if (!rg) { setSas(null); setSa(""); return; }
    let cancelled = false;
    setSas(null); setSa(""); setContainers(null); setContainer(""); setProbe(null);
    listStorageAccounts(connectionId, rg)
      .then((r) => { if (!cancelled) setSas(r); })
      .catch((e) => toast.push({ kind: "error", title: "Couldn't load storage accounts", body: e instanceof Error ? e.message : String(e) }));
    return () => { cancelled = true; };
  }, [connectionId, rg, toast]);

  // Cascade: load containers when SA changes.
  useEffect(() => {
    if (!sa) { setContainers(null); setContainer(""); return; }
    let cancelled = false;
    setContainers(null); setContainer(""); setProbe(null);
    listContainers(connectionId, sa)
      .then((r) => { if (!cancelled) setContainers(r); })
      .catch((e) => toast.push({ kind: "error", title: "Couldn't load containers", body: e instanceof Error ? e.message : String(e) }));
    return () => { cancelled = true; };
  }, [connectionId, sa, toast]);

  // Auto-probe once all three are picked.
  useEffect(() => {
    if (!rg || !sa || !container) { setProbe(null); return; }
    let cancelled = false;
    setProbing(true);
    setProbe(null);
    probeStateBackend(connectionId, {
      subscription_id: subscriptionId ?? "",
      resource_group_name: rg,
      storage_account_name: sa,
      container_name: container,
      key,
    })
      .then((r) => { if (!cancelled) setProbe(r); })
      .catch((e) => {
        if (cancelled) return;
        setProbe({
          ok: false, reachable: false, versioning_enabled: false,
          soft_delete_enabled: false, soft_delete_days: 0,
          detail: e instanceof Error ? e.message : String(e),
        });
      })
      .finally(() => { if (!cancelled) setProbing(false); });
    return () => { cancelled = true; };
    // `key` deliberately excluded — re-probing on every keystroke is
    // wasteful; the probe is a posture check on the container itself.
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [connectionId, subscriptionId, rg, sa, container]);

  const canConfirm = rg && sa && container && key && (probe?.ok ?? false);

  const onUse = async () => {
    if (!canConfirm) return;
    const cfg: StateBackendConfig = {
      subscription_id: subscriptionId ?? "",
      resource_group_name: rg,
      storage_account_name: sa,
      container_name: container,
      key,
    };
    setSaving(true);
    try {
      await saveProjectStateBackend(projectId, cfg, { name: projectSlug, cloud: "azure" });
      toast.push({ kind: "success", title: "State backend saved", body: `${cfg.storage_account_name}/${cfg.container_name}` });
      onConfirm(cfg);
    } catch (e) {
      toast.push({ kind: "error", title: "Save failed", body: e instanceof Error ? e.message : String(e) });
    } finally {
      setSaving(false);
    }
  };

  return (
    <div className="flex flex-col gap-3">
      <Select
        label="Resource group"
        value={rg}
        onChange={setRg}
        options={(rgs ?? []).map((r) => ({ value: r.name, label: `${r.name} · ${r.location}` }))}
        loading={rgs === null}
        placeholder="Pick a resource group"
      />
      <Select
        label="Storage account"
        value={sa}
        onChange={setSa}
        options={(sas ?? []).map((s) => ({
          value: s.name,
          label: `${s.name}${s.has_versioning ? " · versioning ON" : ""}`,
        }))}
        loading={rg !== "" && sas === null}
        disabled={!rg}
        placeholder={rg ? "Pick a storage account" : "Pick a resource group first"}
      />
      <Select
        label="Container"
        value={container}
        onChange={setContainer}
        options={(containers ?? []).map((c) => ({ value: c, label: c }))}
        loading={sa !== "" && containers === null}
        disabled={!sa}
        placeholder={sa ? "Pick a container" : "Pick a storage account first"}
      />
      <FieldLabel label="State key">
        <Input
          value={key}
          onChange={(e) => setKey(e.target.value)}
          placeholder="my-project/prod.terraform.tfstate"
          className="font-mono text-[12.5px]"
        />
      </FieldLabel>

      <ProbeChip probing={probing} probe={probe} />

      <div className="flex justify-end">
        <Button size="sm" onClick={onUse} disabled={!canConfirm || saving}>
          {saving ? <><Loader2 className="h-3.5 w-3.5 animate-spin" /> Saving…</> : <><Check className="h-3.5 w-3.5" /> Use this backend</>}
        </Button>
      </div>
    </div>
  );
}


function ProbeChip({ probing, probe }: { probing: boolean; probe: ProbeResult | null }) {
  if (probing) {
    return (
      <div className="inline-flex items-center gap-1.5 text-[11.5px] text-muted-foreground">
        <Loader2 className="h-3.5 w-3.5 animate-spin" /> Probing backend…
      </div>
    );
  }
  if (!probe) return null;
  if (!probe.reachable) {
    return (
      <div className="inline-flex items-center gap-1.5 text-[11.5px] text-status-fail">
        <XCircle className="h-3.5 w-3.5" />
        <span>Unreachable: {probe.detail}</span>
      </div>
    );
  }
  if (!probe.versioning_enabled) {
    return (
      <div className="inline-flex items-center gap-1.5 text-[11.5px] text-status-warning">
        <AlertTriangle className="h-3.5 w-3.5" />
        <span>
          Versioning OFF — state-file recovery on accidental overwrite is limited.
          You can still save + deploy; enable versioning on the SA in the Azure portal when convenient.
        </span>
      </div>
    );
  }
  return (
    <div className="inline-flex items-center gap-1.5 text-[11.5px] text-status-pass">
      <CheckCircle2 className="h-3.5 w-3.5" />
      <span>
        Backend reachable · versioning ON
        {probe.soft_delete_enabled ? ` · soft-delete ${probe.soft_delete_days}d` : ""}
      </span>
    </div>
  );
}


// ─────────────────────────────────────────────────────────── Create new ───

function CreateNew({
  connectionId, subscriptionId, projectId, workload, env, region, projectSlug, onConfirm,
}: {
  connectionId: string;
  subscriptionId: string | null;
  projectId: string;
  workload: string;
  env: string;
  region: string;
  projectSlug: string;
  onConfirm: (cfg: StateBackendConfig) => void;
}) {
  const toast = useToast();
  const [loading, setLoading] = useState(true);
  const [rgName, setRgName] = useState("");
  const [saName, setSaName] = useState("");
  const [containerName, setContainerName] = useState("tfstate");
  const [key, setKey] = useState(`${projectSlug}/${env.toLowerCase()}.terraform.tfstate`);

  const [bootstrapping, setBootstrapping] = useState(false);
  const [stepIdx, setStepIdx] = useState(0);
  const stepTimer = useRef<ReturnType<typeof setInterval> | null>(null);

  // Pull suggested CAF-compliant names on mount.
  useEffect(() => {
    let cancelled = false;
    setLoading(true);
    suggestStateBackend(connectionId, { workload, env, region, project_slug: projectSlug })
      .then((cfg) => {
        if (cancelled) return;
        setRgName(cfg.resource_group_name);
        setSaName(cfg.storage_account_name);
        setContainerName(cfg.container_name);
        setKey(cfg.key);
      })
      .catch((e) => toast.push({ kind: "error", title: "Couldn't load suggestions", body: e instanceof Error ? e.message : String(e) }))
      .finally(() => { if (!cancelled) setLoading(false); });
    return () => { cancelled = true; };
  }, [connectionId, workload, env, region, projectSlug, toast]);

  const stopTicker = () => {
    if (stepTimer.current) { clearInterval(stepTimer.current); stepTimer.current = null; }
  };

  useEffect(() => stopTicker, []);

  const onBootstrap = async () => {
    if (!rgName || !saName || !containerName || !key) {
      toast.push({ kind: "error", title: "Missing fields", body: "Fill every field before bootstrapping." });
      return;
    }
    setBootstrapping(true);
    setStepIdx(0);
    stepTimer.current = setInterval(() => {
      setStepIdx((i) => (i + 1) % BOOTSTRAP_STEPS.length);
    }, 1500);

    try {
      const resolved = await bootstrapStateBackend(connectionId, {
        subscription_id: subscriptionId ?? "",
        resource_group_name: rgName,
        storage_account_name: saName,
        container_name: containerName,
        key,
      }, region);
      await saveProjectStateBackend(projectId, resolved, { name: projectSlug, cloud: "azure" });
      toast.push({ kind: "success", title: "State backend bootstrapped", body: `${resolved.storage_account_name}/${resolved.container_name}` });
      onConfirm(resolved);
    } catch (e) {
      toast.push({ kind: "error", title: "Bootstrap failed", body: e instanceof Error ? e.message : String(e) });
    } finally {
      stopTicker();
      setBootstrapping(false);
    }
  };

  return (
    <div className="flex flex-col gap-3">
      {loading ? (
        <div className="inline-flex items-center gap-1.5 text-[11.5px] text-muted-foreground">
          <Loader2 className="h-3.5 w-3.5 animate-spin" /> Generating defaults…
        </div>
      ) : null}
      <FieldLabel label="Resource group name">
        <Input value={rgName} onChange={(e) => setRgName(e.target.value)} className="font-mono text-[12.5px]" />
      </FieldLabel>
      <FieldLabel label="Storage account name" hint="3–24 chars, lowercase alphanumeric only, globally unique.">
        <Input value={saName} onChange={(e) => setSaName(e.target.value)} className="font-mono text-[12.5px]" />
      </FieldLabel>
      <FieldLabel label="Container name">
        <Input value={containerName} onChange={(e) => setContainerName(e.target.value)} className="font-mono text-[12.5px]" />
      </FieldLabel>
      <FieldLabel label="Region">
        <div className="inline-flex items-center gap-1.5 mt-1 px-2 py-1 rounded bg-muted text-[12px] font-mono">
          <Cloud className="h-3 w-3 text-muted-foreground" /> {region || "—"}
        </div>
      </FieldLabel>
      <FieldLabel label="State key">
        <Input value={key} onChange={(e) => setKey(e.target.value)} className="font-mono text-[12.5px]" />
      </FieldLabel>

      {bootstrapping && (
        <div className="inline-flex items-center gap-1.5 text-[11.5px] text-status-info">
          <Loader2 className="h-3.5 w-3.5 animate-spin" /> {BOOTSTRAP_STEPS[stepIdx]}
        </div>
      )}

      <div className="flex justify-end">
        <Button size="sm" onClick={onBootstrap} disabled={bootstrapping || loading}>
          {bootstrapping ? <><RefreshCw className="h-3.5 w-3.5 animate-spin" /> Bootstrapping…</> : <><Plus className="h-3.5 w-3.5" /> Bootstrap & save</>}
        </Button>
      </div>
    </div>
  );
}


// ─────────────────────────────────────────────────────────── AI suggest ───

function AiSuggest({
  connectionId, projectId, workload, env, region, projectSlug, onConfirm,
}: {
  connectionId: string;
  projectId: string;
  workload: string;
  env: string;
  region: string;
  projectSlug: string;
  onConfirm: (cfg: StateBackendConfig) => void;
}) {
  const toast = useToast();
  const [loading, setLoading] = useState(true);
  const [suggested, setSuggested] = useState<StateBackendConfig | null>(null);
  const [accepting, setAccepting] = useState(false);
  const [stepIdx, setStepIdx] = useState(0);
  const stepTimer = useRef<ReturnType<typeof setInterval> | null>(null);

  useEffect(() => {
    let cancelled = false;
    setLoading(true);
    suggestStateBackend(connectionId, { workload, env, region, project_slug: projectSlug })
      .then((cfg) => { if (!cancelled) setSuggested(cfg); })
      .catch((e) => toast.push({ kind: "error", title: "AI suggest failed", body: e instanceof Error ? e.message : String(e) }))
      .finally(() => { if (!cancelled) setLoading(false); });
    return () => { cancelled = true; };
  }, [connectionId, workload, env, region, projectSlug, toast]);

  useEffect(() => () => {
    if (stepTimer.current) clearInterval(stepTimer.current);
  }, []);

  const onAccept = async () => {
    if (!suggested) return;
    setAccepting(true);
    setStepIdx(0);
    stepTimer.current = setInterval(() => {
      setStepIdx((i) => (i + 1) % BOOTSTRAP_STEPS.length);
    }, 1500);
    try {
      const resolved = await bootstrapStateBackend(connectionId, suggested, region);
      await saveProjectStateBackend(projectId, resolved, { name: projectSlug, cloud: "azure" });
      toast.push({ kind: "success", title: "State backend ready", body: `${resolved.storage_account_name}/${resolved.container_name}` });
      onConfirm(resolved);
    } catch (e) {
      toast.push({ kind: "error", title: "Bootstrap failed", body: e instanceof Error ? e.message : String(e) });
    } finally {
      if (stepTimer.current) { clearInterval(stepTimer.current); stepTimer.current = null; }
      setAccepting(false);
    }
  };

  if (loading) {
    return (
      <div className="inline-flex items-center gap-1.5 text-[11.5px] text-muted-foreground">
        <Loader2 className="h-3.5 w-3.5 animate-spin" /> Asking Matrix AI for CAF-compliant names…
      </div>
    );
  }
  if (!suggested) return null;

  return (
    <div className="flex gap-4 items-start">
      <div className="flex-1 grid grid-cols-2 gap-3">
        <Readonly label="Resource group" value={suggested.resource_group_name} />
        <Readonly label="Storage account" value={suggested.storage_account_name} />
        <Readonly label="Container" value={suggested.container_name} />
        <Readonly label="State key" value={suggested.key} />
        {accepting && (
          <div className="col-span-2 inline-flex items-center gap-1.5 text-[11.5px] text-status-info">
            <Loader2 className="h-3.5 w-3.5 animate-spin" /> {BOOTSTRAP_STEPS[stepIdx]}
          </div>
        )}
        <div className="col-span-2 flex justify-end">
          <Button size="sm" onClick={onAccept} disabled={accepting}>
            {accepting ? <><RefreshCw className="h-3.5 w-3.5 animate-spin" /> Bootstrapping…</> : <><Sparkles className="h-3.5 w-3.5" /> Accept & bootstrap</>}
          </Button>
        </div>
      </div>
      <div className="shrink-0">
        <MatrixCat mood="happy" size={48} caption="Suggested with CAF naming conventions" />
      </div>
    </div>
  );
}


// ─────────────────────────────────────────────────────────── Primitives ───

function FieldLabel({ label, hint, children }: { label: string; hint?: string; children: React.ReactNode }) {
  return (
    <div>
      <label className="text-[10.5px] font-bold uppercase tracking-[0.18em] text-muted-foreground">{label}</label>
      <div className="mt-1">{children}</div>
      {hint && <div className="text-[10.5px] text-muted-foreground mt-1">{hint}</div>}
    </div>
  );
}


function Readonly({ label, value }: { label: string; value: string }) {
  return (
    <div>
      <label className="text-[10.5px] font-bold uppercase tracking-[0.18em] text-muted-foreground">{label}</label>
      <div className="mt-1 text-[12.5px] font-mono px-2 py-1 rounded bg-muted truncate" title={value}>{value}</div>
    </div>
  );
}


function Select({
  label, value, onChange, options, placeholder, loading, disabled,
}: {
  label: string;
  value: string;
  onChange: (v: string) => void;
  options: { value: string; label: string }[];
  placeholder?: string;
  loading?: boolean;
  disabled?: boolean;
}) {
  return (
    <FieldLabel label={label}>
      <div className="relative">
        <select
          value={value}
          onChange={(e) => onChange(e.target.value)}
          disabled={disabled || loading}
          className={
            "flex h-9 w-full appearance-none rounded-md border border-input bg-background pl-3 pr-8 py-1 text-sm shadow-sm " +
            "transition-colors focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-ring " +
            "disabled:cursor-not-allowed disabled:opacity-50"
          }
        >
          <option value="" disabled>
            {loading ? "Loading…" : (placeholder ?? "Select…")}
          </option>
          {options.map((o) => (
            <option key={o.value} value={o.value}>{o.label}</option>
          ))}
        </select>
        <ChevronDown className="h-3.5 w-3.5 absolute right-2.5 top-1/2 -translate-y-1/2 text-muted-foreground pointer-events-none" />
      </div>
    </FieldLabel>
  );
}
