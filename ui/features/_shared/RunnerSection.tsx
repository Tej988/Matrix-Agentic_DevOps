// Runner / Agent configuration block — embedded inside the cloud
// connection modal once a connection is picked, sibling to the State
// Backend section. Two mutually-exclusive top-level modes:
//
//   • Matrix-managed — terraform runs inside MATRIX's backend (default,
//                      zero customer setup). Matches today's behaviour.
//
//   • Self-hosted   — terraform runs on a customer-owned VM. Two sub-
//                      modes parallel to state backend's "Use existing /
//                      Create new":
//                        ↳ Use existing — pick an already-registered
//                          runner VM (matrix-runner agent installed).
//                        ↳ Provision new — auto-create the VM and
//                          install the agent in one click (4-step
//                          progress simulator; backend wiring pending
//                          ADR 007 Slice 12.D).
//
// Persistence: client-side via localStorage keyed by projectId — the
// backend `RunnerConfig` model lands with ADR 007 Slice 12.A. This UI
// matches the final shape so wire-up is a search-replace later.
//
// Shape mirrors StateBackendSection.tsx so the deploy modal reads as a
// single coherent "Configure deploy" form (cloud → backend → runner).
import { useEffect, useState } from "react";
import { Server, Plus, Sparkles, Check, CheckCircle2, Loader2, Box, AlertTriangle } from "lucide-react";

import { Button } from "../../components/ui/button";
import { Input } from "../../components/ui/input";
import { useToast } from "../../components/ui/toast";
import {
  listResourceGroups, suggestRg, provisionAndWait,
  type ProvisionStatus, type ResourceGroupInfo,
} from "../../lib/api/runners";

export type RunnerMode = "matrix" | "self-hosted";
export type SelfHostedSubMode = "existing" | "create";

export type RgMode = "existing" | "create" | "ai";

export interface RunnerConfig {
  mode: RunnerMode;
  // Self-hosted only — identifies the registered runner VM. For the
  // demo we accept a free-form label; the real registry lands with
  // ADR 007 Slice 12.A.
  runner_id?: string;
  runner_label?: string;
  // Self-hosted "create" mode — captures the provisioning input so
  // the backend can reproduce it after the UI roundtrip lands.
  vm_size?: string;
  vm_region?: string;
  // Resource group choice — persisted across provisions so the
  // operator's pick (existing RG / new name / AI suggest) is
  // remembered. `rg_name` is the actual RG sent to the backend.
  rg_mode?: RgMode;
  rg_name?: string;
}

export interface RunnerSectionProps {
  projectId: string;
  /** Required for self-hosted provisioning — Matrix uses this SP to
   *  create the VM in the customer's sub. When null/undefined, the
   *  "Provision new VM" path is disabled with a clear message. */
  cloudConnectionId?: string | null;
  initialConfig?: RunnerConfig | null;
  onConfigChange: (cfg: RunnerConfig | null) => void;
}

function storageKey(projectId: string): string {
  return `matrix.runner.${projectId}`;
}

function loadConfig(projectId: string): RunnerConfig | null {
  try {
    const raw = localStorage.getItem(storageKey(projectId));
    return raw ? (JSON.parse(raw) as RunnerConfig) : null;
  } catch {
    return null;
  }
}

function saveConfig(projectId: string, cfg: RunnerConfig | null): void {
  try {
    if (cfg) localStorage.setItem(storageKey(projectId), JSON.stringify(cfg));
    else localStorage.removeItem(storageKey(projectId));
  } catch {
    // ignore — localStorage may be unavailable in private mode
  }
}

export function RunnerSection({ projectId, cloudConnectionId, initialConfig, onConfigChange }: RunnerSectionProps) {
  // Resolve initial state: explicit prop → localStorage → Matrix default.
  const seeded = initialConfig ?? loadConfig(projectId) ?? { mode: "matrix" as RunnerMode };
  const [config, setConfig] = useState<RunnerConfig>(seeded);
  const [collapsed, setCollapsed] = useState<boolean>(!!initialConfig || seeded.mode !== "matrix");

  // Stamp the initial config back up so the parent's pre-flight check
  // sees a runner choice even when the user accepts the default.
  useEffect(() => {
    onConfigChange(seeded);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const apply = (next: RunnerConfig) => {
    setConfig(next);
    saveConfig(projectId, next);
    onConfigChange(next);
  };

  // ── Collapsed summary view ─────────────────────────────────────
  if (collapsed) {
    const summary = config.mode === "matrix"
      ? "Matrix-managed agent (default)"
      : `Self-hosted · ${config.runner_label ?? config.runner_id ?? "(unconfigured)"}`;
    return (
      <div className="rounded-xl border border-border bg-card/40 p-4">
        <div className="flex items-center gap-2">
          <Server className="h-4 w-4 text-status-info" />
          <div className="flex-1 min-w-0 text-[12px]">
            <span className="text-muted-foreground">Runner:</span>{" "}
            <span className="font-medium text-foreground truncate">{summary}</span>
          </div>
          <button
            type="button"
            onClick={() => setCollapsed(false)}
            className="text-[11px] font-medium text-status-info hover:underline"
          >
            change
          </button>
        </div>
      </div>
    );
  }

  // ── Expanded picker ───────────────────────────────────────────
  return (
    <div className="rounded-xl border border-border bg-card/40 p-4">
      <div className="flex items-center gap-2">
        <Server className="h-4 w-4 text-status-info" />
        <div className="flex-1 min-w-0">
          <div className="text-[13px] font-semibold tracking-tight">Runner / Agent</div>
          <div className="text-[11.5px] text-muted-foreground">
            Where Terraform actually runs. Pick MATRIX-managed for the fastest path, or self-hosted to keep cloud creds inside your network.
          </div>
        </div>
      </div>

      <div className="mt-3 grid grid-cols-2 gap-2">
        <ModeCard
          active={config.mode === "matrix"}
          onClick={() => apply({ mode: "matrix" })}
          icon={<Sparkles className="h-3.5 w-3.5" />}
          title="Matrix-managed"
          blurb="Auto-detects the runtime: native terraform if present, otherwise spins up an ephemeral docker container. Zero setup."
        />
        <ModeCard
          active={config.mode === "self-hosted"}
          onClick={() => apply({ ...config, mode: "self-hosted" })}
          icon={<Server className="h-3.5 w-3.5" />}
          title="Self-hosted"
          blurb="Terraform runs on YOUR VM. Cloud creds never leave your network. Pick an existing runner or provision one."
        />
      </div>

      {config.mode === "self-hosted" && (
        <SelfHostedPicker
          projectId={projectId}
          cloudConnectionId={cloudConnectionId ?? null}
          config={config}
          onConfirm={(cfg) => {
            apply(cfg);
            setCollapsed(true);
          }}
        />
      )}

      {config.mode === "matrix" && (
        <div className="mt-3 flex justify-end">
          <Button
            size="sm"
            onClick={() => {
              apply({ mode: "matrix" });
              setCollapsed(true);
            }}
          >
            <Check className="h-3.5 w-3.5 mr-1" />
            Use Matrix-managed
          </Button>
        </div>
      )}
    </div>
  );
}

function ModeCard({
  active, onClick, icon, title, blurb,
}: {
  active: boolean;
  onClick: () => void;
  icon: React.ReactNode;
  title: string;
  blurb: string;
}) {
  return (
    <button
      type="button"
      onClick={onClick}
      className={`text-left rounded-lg border p-3 transition-all ${
        active
          ? "border-status-info bg-status-info/8 ring-1 ring-status-info/40"
          : "border-border bg-background/40 hover:border-status-info/40 hover:bg-status-info/4"
      }`}
    >
      <div className="flex items-center gap-1.5 text-[12px] font-semibold">
        <span className={active ? "text-status-info" : "text-muted-foreground"}>{icon}</span>
        {title}
      </div>
      <div className="mt-1 text-[11px] text-muted-foreground leading-snug">{blurb}</div>
    </button>
  );
}

function SelfHostedPicker({
  projectId, cloudConnectionId, config, onConfirm,
}: {
  projectId: string;
  cloudConnectionId: string | null;
  config: RunnerConfig;
  onConfirm: (cfg: RunnerConfig) => void;
}) {
  const toast = useToast();
  const [sub, setSub] = useState<SelfHostedSubMode>(config.runner_id ? "existing" : "create");
  const [existingLabel, setExistingLabel] = useState(config.runner_label ?? "");
  const [vmSize, setVmSize] = useState(config.vm_size ?? "Standard_B2s");
  const [vmRegion, setVmRegion] = useState(config.vm_region ?? "eastus");
  const [provisioning, setProvisioning] = useState(false);
  const [lastStep, setLastStep] = useState<string>("");
  const [provisionError, setProvisionError] = useState<string | null>(null);

  // ── Resource group picker (3-mode, mirrors StateBackendSection) ──
  const [rgMode, setRgMode] = useState<RgMode>(config.rg_mode ?? "ai");
  const [rgName, setRgName] = useState<string>(config.rg_name ?? `rg-matrix-runners-${vmRegion}`);
  const [existingRgs, setExistingRgs] = useState<ResourceGroupInfo[] | null>(null);
  const [rgsLoading, setRgsLoading] = useState(false);
  const [rgRationale, setRgRationale] = useState<string>("");

  // Load existing RGs when the user flips to that mode (or changes region/connection).
  useEffect(() => {
    if (rgMode !== "existing" || !cloudConnectionId) return;
    let cancelled = false;
    setRgsLoading(true);
    listResourceGroups(cloudConnectionId, vmRegion)
      .then((rgs) => { if (!cancelled) setExistingRgs(rgs); })
      .catch((e) => { if (!cancelled) toast.push({ kind: "error", title: "Couldn't list resource groups", body: e instanceof Error ? e.message : String(e) }); })
      .finally(() => { if (!cancelled) setRgsLoading(false); });
    return () => { cancelled = true; };
  }, [rgMode, cloudConnectionId, vmRegion, toast]);

  // AI-suggest mode: fetch a CAF-named suggestion whenever region changes.
  useEffect(() => {
    if (rgMode !== "ai") return;
    let cancelled = false;
    suggestRg(vmRegion)
      .then((s) => {
        if (cancelled) return;
        setRgName(s.name);
        setRgRationale(s.rationale);
      })
      .catch(() => {/* non-fatal; user can still type a name */});
    return () => { cancelled = true; };
  }, [rgMode, vmRegion]);

  // When the user types in "create" mode and hasn't customized yet,
  // keep the default in sync with the region.
  useEffect(() => {
    if (rgMode === "create" && (!config.rg_name || config.rg_name.startsWith("rg-matrix-runners-"))) {
      setRgName(`rg-matrix-runners-${vmRegion}`);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [vmRegion]);

  const provision = async () => {
    if (!cloudConnectionId) {
      toast.push({
        kind: "error",
        title: "Pick a cloud connection first",
        body: "Self-hosted provisioning uses your Azure SP to create the VM in your subscription.",
      });
      return;
    }
    const finalRg = rgName.trim();
    if (!finalRg) {
      toast.push({ kind: "error", title: "Pick a resource group", body: "Choose existing, create new, or accept the AI suggestion." });
      return;
    }
    setProvisioning(true);
    setLastStep("Queueing provision job…");
    setProvisionError(null);
    try {
      const final = await provisionAndWait(
        {
          cloud_connection_id: cloudConnectionId,
          project_id: projectId,
          vm_size: vmSize,
          region: vmRegion,
          resource_group: finalRg,
        },
        (status: ProvisionStatus) => {
          setLastStep(status.last_step || status.status);
        },
        { pollMs: 2000, timeoutMs: 8 * 60_000 },
      );
      if (final.status === "online") {
        toast.push({
          kind: "success",
          title: "Runner provisioned",
          body: `${final.label} · ${final.public_ip ?? "(no public IP)"} · ${final.resource_group ?? finalRg}`,
        });
        onConfirm({
          mode: "self-hosted",
          runner_id: final.runner_id,
          runner_label: final.label,
          vm_size: final.vm_size,
          vm_region: final.region,
          rg_mode: rgMode,
          rg_name: final.resource_group ?? finalRg,
        });
      } else {
        setProvisionError(final.error || "Provisioning failed — see backend logs.");
        toast.push({
          kind: "error",
          title: "Provision failed",
          body: final.error || final.last_step,
        });
      }
    } catch (e) {
      const msg = e instanceof Error ? e.message : String(e);
      setProvisionError(msg);
      toast.push({ kind: "error", title: "Provision failed", body: msg });
    } finally {
      setProvisioning(false);
    }
  };

  return (
    <div className="mt-3 rounded-lg border border-border bg-background/40 p-3">
      <div className="inline-flex rounded-md border border-border p-0.5 bg-background/50 text-[11px]">
        <SubTab active={sub === "existing"} onClick={() => setSub("existing")} icon={<Box className="h-3 w-3" />}>
          Use existing VM
        </SubTab>
        <SubTab active={sub === "create"} onClick={() => setSub("create")} icon={<Plus className="h-3 w-3" />}>
          Provision new VM
        </SubTab>
      </div>

      {sub === "existing" && (
        <div className="mt-3 space-y-2">
          <div className="text-[11.5px] text-muted-foreground">
            Pick a runner you've already registered. Don't see one? Switch to <span className="font-medium">Provision new VM</span> to create + register one in a click.
          </div>
          <Input
            placeholder="e.g. acme-runner-prod"
            value={existingLabel}
            onChange={(e) => setExistingLabel(e.target.value)}
          />
          <div className="flex justify-end">
            <Button
              size="sm"
              disabled={!existingLabel.trim()}
              onClick={() => onConfirm({
                mode: "self-hosted",
                runner_id: `runner-${existingLabel.trim().toLowerCase().replace(/[^a-z0-9]+/g, "-")}`,
                runner_label: existingLabel.trim(),
              })}
            >
              <Check className="h-3.5 w-3.5 mr-1" />
              Use this runner
            </Button>
          </div>
        </div>
      )}

      {sub === "create" && (
        <div className="mt-3 space-y-3">
          <div className="text-[11.5px] text-muted-foreground">
            One click → Matrix uses your Azure SP to create a real VM in your sub, installs terraform via cloud-init, and registers it. ~60–120s.
            {!cloudConnectionId && (
              <div className="mt-1 inline-flex items-center gap-1 text-status-warning">
                <AlertTriangle className="h-3 w-3" /> Pick a cloud connection above first.
              </div>
            )}
          </div>

          {/* Resource group picker — 3-mode, mirrors the State Backend
              picker so operators have one mental model for "where does
              MATRIX create stuff in my sub". */}
          <div className="rounded-md border border-border bg-background/60 p-2.5">
            <div className="flex items-center justify-between">
              <div className="text-[11.5px] font-medium">Resource group</div>
              <div className="inline-flex rounded-md border border-border p-0.5 bg-background/50 text-[10.5px]">
                <SubTab active={rgMode === "existing"} onClick={() => setRgMode("existing")} icon={<Box className="h-3 w-3" />}>Use existing</SubTab>
                <SubTab active={rgMode === "create"} onClick={() => { setRgMode("create"); setRgName(`rg-matrix-runners-${vmRegion}`); }} icon={<Plus className="h-3 w-3" />}>Create new</SubTab>
                <SubTab active={rgMode === "ai"} onClick={() => setRgMode("ai")} icon={<Sparkles className="h-3 w-3" />}>AI suggest</SubTab>
              </div>
            </div>
            <div className="mt-2">
              {rgMode === "existing" && (
                <div className="space-y-1">
                  {rgsLoading ? (
                    <div className="inline-flex items-center gap-1.5 text-[11px] text-muted-foreground">
                      <Loader2 className="h-3 w-3 animate-spin" /> Loading resource groups in {vmRegion}…
                    </div>
                  ) : (existingRgs && existingRgs.length === 0) ? (
                    <div className="text-[11px] text-muted-foreground">
                      No resource groups in {vmRegion}. Switch to <span className="font-medium">Create new</span> or <span className="font-medium">AI suggest</span>.
                    </div>
                  ) : (
                    <select
                      className="w-full rounded-md border border-border bg-background px-2 py-1.5 text-[12px]"
                      value={rgName}
                      onChange={(e) => setRgName(e.target.value)}
                    >
                      <option value="">— pick a resource group —</option>
                      {(existingRgs ?? []).map((r) => (
                        <option key={r.name} value={r.name}>{r.name} · {r.location}</option>
                      ))}
                    </select>
                  )}
                </div>
              )}
              {rgMode === "create" && (
                <div className="space-y-1">
                  <Input
                    placeholder="rg-matrix-runners-eastus"
                    value={rgName}
                    onChange={(e) => setRgName(e.target.value)}
                  />
                  <div className="text-[10.5px] text-muted-foreground">Will be created in {vmRegion} if it doesn't exist yet.</div>
                </div>
              )}
              {rgMode === "ai" && (
                <div className="space-y-1">
                  <div className="rounded border border-status-info/30 bg-status-info/8 px-2 py-1.5 text-[11.5px]">
                    <span className="font-mono font-medium">{rgName}</span>
                  </div>
                  {rgRationale && (
                    <div className="text-[10.5px] text-muted-foreground leading-snug">{rgRationale}</div>
                  )}
                </div>
              )}
            </div>
          </div>

          <div className="grid grid-cols-2 gap-2">
            <div>
              <label className="text-[10.5px] text-muted-foreground uppercase tracking-wider">VM size</label>
              <select
                className="mt-1 w-full rounded-md border border-border bg-background px-2 py-1.5 text-[12px]"
                value={vmSize}
                onChange={(e) => setVmSize(e.target.value)}
              >
                <option value="Standard_B2s">Standard_B2s (burstable, $30/mo)</option>
                <option value="Standard_D2s_v5">Standard_D2s_v5 ($70/mo)</option>
                <option value="Standard_D4s_v5">Standard_D4s_v5 ($140/mo)</option>
              </select>
            </div>
            <div>
              <label className="text-[10.5px] text-muted-foreground uppercase tracking-wider">Region</label>
              <select
                className="mt-1 w-full rounded-md border border-border bg-background px-2 py-1.5 text-[12px]"
                value={vmRegion}
                onChange={(e) => setVmRegion(e.target.value)}
              >
                <option value="eastus">East US</option>
                <option value="westus2">West US 2</option>
                <option value="northeurope">North Europe</option>
                <option value="centralindia">Central India</option>
              </select>
            </div>
          </div>
          {(provisioning || lastStep) && (
            <div className="mt-2 rounded-md border border-border bg-background/60 px-2.5 py-1.5 text-[11px]">
              <div className="flex items-center gap-2">
                {provisioning
                  ? <Loader2 className="h-3 w-3 animate-spin text-status-info shrink-0" />
                  : provisionError
                    ? <AlertTriangle className="h-3 w-3 text-status-fail shrink-0" />
                    : <CheckCircle2 className="h-3 w-3 text-status-success shrink-0" />}
                <span className="truncate text-foreground">{lastStep || (provisioning ? "Working…" : "Done")}</span>
              </div>
              {provisionError && (
                <div className="mt-1 text-[10.5px] text-status-fail break-all">{provisionError}</div>
              )}
            </div>
          )}
          <div className="flex justify-end">
            <Button size="sm" disabled={provisioning || !cloudConnectionId} onClick={provision}>
              {provisioning ? (
                <><Loader2 className="h-3.5 w-3.5 mr-1 animate-spin" /> Provisioning…</>
              ) : (
                <><Plus className="h-3.5 w-3.5 mr-1" /> Provision & register</>
              )}
            </Button>
          </div>
        </div>
      )}
    </div>
  );
}

function SubTab({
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
      className={`inline-flex items-center gap-1 rounded px-2 py-1 transition-colors ${
        active ? "bg-status-info/15 text-status-info font-medium" : "text-muted-foreground hover:text-foreground"
      }`}
    >
      {icon}
      {children}
    </button>
  );
}

export function loadRunnerConfig(projectId: string): RunnerConfig | null {
  return loadConfig(projectId);
}
