// Cloud Connection modal — capture an Azure Service Principal (or
// AWS access key) and validate it against the cloud before the
// portal lets the user fire a real `terraform apply`.
//
// Two views:
//   • Empty / list view  — shows existing connections + their test
//                          status. Pick one to use, or hit 'New' to
//                          enter the form.
//   • Form view          — Azure: tenant / client / client_secret /
//                          subscription. AWS: access_key_id / secret /
//                          region. Submitting creates the connection
//                          then runs Test automatically so the row
//                          lands either 'connected' or 'auth_failed'.
//
// Used as a gate before 'Deploy via Infra Agent' fires — InfraStudio
// passes a `requiredCloud` so the user only picks from connections
// that match the project's cloud.
import { useEffect, useState } from "react";
import { CheckCircle2, AlertTriangle, Loader2, Plus, Trash2, Lock, X, Sparkles } from "lucide-react";

import { AnimatedModal } from "../../components/ui/animated-modal";
import { Button } from "../../components/ui/button";
import { Input } from "../../components/ui/input";
import { useToast } from "../../components/ui/toast";
import {
  createConnection, deleteConnection, getConnectionPrefill, listConnections, testConnection,
  type CloudKind, type ConnectionInfo,
} from "../../lib/api/cloud-connections";
import { StateBackendSection } from "./StateBackendSection";
import type { StateBackendConfig } from "../../lib/api/state-backend";
import { RunnerSection, type RunnerConfig } from "./RunnerSection";


export interface CloudConnectionModalProps {
  open: boolean;
  onClose: () => void;
  /** Pre-filter the list + lock the cloud picker to this value. */
  requiredCloud?: CloudKind;
  /** Fires when the user picks (or just created + tested) a
   *  connection. The id is what 'Deploy via Infra Agent' carries
   *  through to the backend. */
  onPick: (info: ConnectionInfo) => void;
  // Optional state-backend plumbing. When `projectId` is set the modal
  // also surfaces the StateBackendSection so the user wires Terraform
  // remote state in the same flow. Other callers (Settings →
  // Integrations) leave these undefined to skip the section.
  projectId?: string;
  projectSlug?: string;
  workload?: string;
  env?: string;
  region?: string;
  initialStateBackend?: StateBackendConfig | null;
  onStateBackendChange?: (cfg: StateBackendConfig | null) => void;
  // Optional runner-config plumbing. Active when `projectId` is set —
  // sits below State Backend in the modal. Default mode is "matrix"
  // so users who never open the section still ship with a sane choice.
  initialRunner?: RunnerConfig | null;
  onRunnerChange?: (cfg: RunnerConfig | null) => void;
  // Already-saved connection on the project — when set, the modal
  // auto-picks the matching row once the connections list loads so
  // the State Backend + Runner sections render immediately and the
  // user can confirm in one click instead of re-selecting.
  initialConnectionId?: string;
}


export function CloudConnectionModal({
  open, onClose, requiredCloud, onPick,
  projectId, projectSlug, workload, env, region,
  initialStateBackend, onStateBackendChange,
  initialRunner, onRunnerChange, initialConnectionId,
}: CloudConnectionModalProps) {
  const toast = useToast();
  const [loading, setLoading] = useState(false);
  const [connections, setConnections] = useState<ConnectionInfo[]>([]);
  const [view, setView] = useState<"list" | "form">("list");
  const [testing, setTesting] = useState<string | null>(null);
  // When the modal is opened in a deploy context (projectId set), we
  // keep the modal open after picking a connection so the user can
  // wire state backend in the same flow. The "Use" button selects the
  // connection instead of firing onPick + onClose immediately.
  const [picked, setPicked] = useState<ConnectionInfo | null>(null);
  const [pickedSubscriptionId, setPickedSubscriptionId] = useState<string | null>(null);
  const wantsStateBackend = !!projectId;

  // Pull the (non-secret) subscription_id from the prefill endpoint
  // whenever the user picks a connection — we need it to stamp the
  // saved StateBackendConfig.
  useEffect(() => {
    if (!picked || !wantsStateBackend) { setPickedSubscriptionId(null); return; }
    let cancelled = false;
    getConnectionPrefill(picked.id)
      .then((p) => { if (!cancelled) setPickedSubscriptionId(p.subscription_id ?? null); })
      .catch(() => { if (!cancelled) setPickedSubscriptionId(null); });
    return () => { cancelled = true; };
  }, [picked, wantsStateBackend]);

  // Form state — Azure SP fields. AWS form is intentionally hidden
  // behind a small toggle so the Azure-first flow stays focused.
  const [label, setLabel] = useState("");
  const [tenantId, setTenantId] = useState("");
  const [clientId, setClientId] = useState("");
  const [clientSecret, setClientSecret] = useState("");
  const [subscriptionId, setSubscriptionId] = useState("");
  const [submitting, setSubmitting] = useState(false);

  // Reload list when the modal opens.
  useEffect(() => {
    if (!open) return;
    let cancelled = false;
    setLoading(true);
    listConnections()
      .then((c) => {
        if (cancelled) return;
        setConnections(c);
        // Auto-pick the connection already saved on the project so the
        // State Backend + Runner sections render immediately. Skip if
        // the user has already picked one this session.
        if (wantsStateBackend && initialConnectionId && !picked) {
          const match = c.find((row) => row.id === initialConnectionId);
          if (match) setPicked(match);
        }
      })
      .catch((e) => toast.push({ kind: "error", title: "Couldn't load connections", body: e instanceof Error ? e.message : String(e) }))
      .finally(() => { if (!cancelled) setLoading(false); });
    return () => { cancelled = true; };
  }, [open, toast, wantsStateBackend, initialConnectionId, picked]);

  const filtered = connections.filter((c) => !requiredCloud || c.cloud === requiredCloud);

  const onTest = async (id: string) => {
    setTesting(id);
    try {
      const result = await testConnection(id);
      setConnections((prev) => prev.map((c) => c.id === id ? {
        ...c, status: result.status, scope_summary: result.scope_summary, detail: result.detail,
        last_tested_at: new Date().toISOString(),
      } : c));
      toast.push({
        kind: result.ok ? "success" : "error",
        title: result.ok ? "Connection OK" : "Auth failed",
        body: result.detail || result.scope_summary || "",
      });
    } catch (e) {
      toast.push({ kind: "error", title: "Test failed", body: e instanceof Error ? e.message : String(e) });
    } finally {
      setTesting(null);
    }
  };

  const onDelete = async (id: string) => {
    if (!confirm("Delete this cloud connection? Any pending deploys using it will fail.")) return;
    try {
      await deleteConnection(id);
      setConnections((prev) => prev.filter((c) => c.id !== id));
      toast.push({ kind: "info", title: "Connection deleted", body: "" });
    } catch (e) {
      toast.push({ kind: "error", title: "Delete failed", body: e instanceof Error ? e.message : String(e) });
    }
  };

  const resetForm = () => {
    setLabel(""); setTenantId(""); setClientId(""); setClientSecret(""); setSubscriptionId("");
  };

  const onSubmit = async () => {
    if (!label.trim() || !tenantId.trim() || !clientId.trim() || !clientSecret.trim() || !subscriptionId.trim()) {
      toast.push({ kind: "error", title: "Missing fields", body: "Fill every field before creating." });
      return;
    }
    setSubmitting(true);
    try {
      const created = await createConnection({
        label: label.trim(),
        cloud: "azure",
        auth: {
          kind: "azure_sp",
          tenant_id: tenantId.trim(),
          client_id: clientId.trim(),
          client_secret: clientSecret.trim(),
          subscription_id: subscriptionId.trim(),
        },
      });
      setConnections((prev) => [...prev, created]);
      toast.push({ kind: "success", title: "Connection created", body: "Running a test now…" });
      // Run test immediately so the row lands either connected or
      // auth_failed instead of staying as 'draft'.
      const result = await testConnection(created.id);
      setConnections((prev) => prev.map((c) => c.id === created.id ? {
        ...c, status: result.status, scope_summary: result.scope_summary, detail: result.detail,
        last_tested_at: new Date().toISOString(),
      } : c));
      toast.push({
        kind: result.ok ? "success" : "error",
        title: result.ok ? "Connection OK" : "Auth failed",
        body: result.detail || result.scope_summary || "",
      });
      if (result.ok) {
        const tested = { ...created, status: result.status, scope_summary: result.scope_summary, detail: result.detail };
        if (wantsStateBackend) {
          // In deploy mode, DON'T call onPick yet — that would fire the
          // caller's deploy + close the modal before the user gets a
          // chance to configure state backend. Just stage the picked
          // connection locally; the footer's "Deploy →" button fires
          // onPick after the user reviews / saves their backend choice.
          setPicked(tested);
          setView("list");
        } else {
          onPick(tested);
          onClose();
        }
      } else {
        // Stay in the form so the user can fix + retry.
        setView("list");
      }
      resetForm();
    } catch (e) {
      toast.push({ kind: "error", title: "Create failed", body: e instanceof Error ? e.message : String(e) });
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <AnimatedModal open={open} onClose={onClose}>
      <div className="bg-card border border-border rounded-xl shadow-2xl overflow-hidden flex flex-col w-[min(96vw,640px)] max-h-[90vh]">
        <header className="px-5 py-3 border-b border-border flex items-center gap-2 shrink-0">
          <span
            className="inline-flex h-8 w-8 items-center justify-center rounded-md ring-1"
            style={{
              background: `color-mix(in oklab, var(--color-agent-infra) 14%, transparent)`,
              borderColor: `color-mix(in oklab, var(--color-agent-infra) 30%, transparent)`,
              color: "var(--color-agent-infra)",
            }}
          >
            <Lock className="h-4 w-4" />
          </span>
          <div className="flex-1 min-w-0">
            <div className="text-[15px] font-semibold tracking-tight">
              {wantsStateBackend ? "Configure deploy" : "Cloud connection"}
            </div>
            <div className="text-[11.5px] text-muted-foreground">
              {wantsStateBackend
                ? (picked
                    ? "2 of 2 · Configure where Terraform state will be stored, then Deploy."
                    : `1 of 2 · Pick an ${(requiredCloud ?? "Azure").toUpperCase()} connection — state backend setup appears below.`)
                : (requiredCloud
                    ? `Pick or create an ${requiredCloud.toUpperCase()} connection for this deployment.`
                    : "Manage Service Principals + IAM access keys for real cloud deploys.")}
            </div>
          </div>
          <button onClick={onClose} className="p-1.5 rounded-md hover:bg-secondary text-muted-foreground hover:text-foreground">
            <X className="h-4 w-4" />
          </button>
        </header>

        {view === "list" ? (
          <>
            <div className="px-5 py-3 flex items-center justify-between border-b border-border">
              <div className="text-[10.5px] font-bold uppercase tracking-[0.18em] text-muted-foreground">
                {filtered.length} CONNECTION{filtered.length === 1 ? "" : "S"}{requiredCloud ? ` · ${requiredCloud.toUpperCase()}` : ""}
              </div>
              <Button size="sm" onClick={() => setView("form")}>
                <Plus className="h-3.5 w-3.5" /> New
              </Button>
            </div>
            <div className="overflow-y-auto flex-1">
              {loading ? (
                <div className="p-8 flex items-center justify-center text-[12px] text-muted-foreground">
                  <Loader2 className="h-4 w-4 animate-spin mr-2" /> Loading…
                </div>
              ) : filtered.length === 0 ? (
                <div className="p-8 text-center">
                  <div className="text-[13px] font-semibold">No {requiredCloud ? requiredCloud.toUpperCase() : "cloud"} connections yet</div>
                  <div className="text-[11.5px] text-muted-foreground mt-1">
                    Real deploys need a Service Principal. Run:
                  </div>
                  <div className="text-[11px] font-mono mt-2 mx-auto inline-block px-3 py-1.5 rounded bg-muted text-left">
                    az ad sp create-for-rbac --role Contributor \<br />
                    {"  "}--scopes /subscriptions/&lt;your-sub-id&gt;
                  </div>
                  <div className="mt-4">
                    <Button size="sm" onClick={() => setView("form")}>
                      <Plus className="h-3.5 w-3.5" /> Create connection
                    </Button>
                  </div>
                </div>
              ) : (
                <div className="divide-y divide-border">
                  {filtered.map((c) => (
                    <ConnectionRow
                      key={c.id}
                      info={c}
                      testing={testing === c.id}
                      picked={picked?.id === c.id}
                      onTest={() => onTest(c.id)}
                      onDelete={() => onDelete(c.id)}
                      onUse={() => {
                        // In state-backend mode, "Use" stages the
                        // connection locally and reveals the State
                        // Backend section. The caller's onPick (which
                        // typically closes the modal + fires deploy)
                        // doesn't run until the user clicks "Deploy →"
                        // in the footer below, giving them a chance to
                        // configure backend storage first.
                        if (wantsStateBackend) {
                          setPicked(c);
                        } else {
                          onPick(c);
                          onClose();
                        }
                      }}
                    />
                  ))}
                </div>
              )}
            </div>
            {wantsStateBackend && (
              <div className="px-5 py-3 border-t border-border space-y-3">
                <StateBackendSection
                  connectionId={picked?.id ?? null}
                  subscriptionId={pickedSubscriptionId}
                  projectId={projectId!}
                  workload={workload ?? projectSlug ?? "workload"}
                  env={env ?? "dev"}
                  region={region ?? ""}
                  projectSlug={projectSlug ?? "project"}
                  initialConfig={initialStateBackend ?? null}
                  onConfigChange={(cfg) => onStateBackendChange?.(cfg)}
                />
                <RunnerSection
                  projectId={projectId!}
                  cloudConnectionId={picked?.id ?? null}
                  initialConfig={initialRunner ?? null}
                  onConfigChange={(cfg) => onRunnerChange?.(cfg)}
                />
              </div>
            )}
            <footer className="px-5 py-3 border-t border-border flex items-center justify-between gap-3">
              <div className="text-[11px] text-muted-foreground flex-1">
                {wantsStateBackend && picked ? (
                  <>Configured: <span className="font-medium text-foreground">{picked.label}</span> · click Deploy when ready.</>
                ) : (
                  <>Secrets are stored encrypted server-side and never returned to the browser.</>
                )}
              </div>
              {wantsStateBackend && (
                <Button
                  size="sm"
                  disabled={!picked}
                  onClick={() => {
                    if (!picked) return;
                    // Pre-flight check — surface what's about to happen
                    // and confirm. Three lines: connection / target sub
                    // / state backend. If no backend is configured,
                    // explicitly warn that state will be local (lost
                    // across runs).
                    const hasBackend = !!initialStateBackend;
                    // When no backend is explicitly picked, the backend
                    // (agent.py) auto-bootstraps a CAF-named state RG +
                    // SA + container in the customer's sub on this
                    // deploy and persists it for future runs. So the
                    // "NO REMOTE BACKEND" warning is wrong — surface
                    // what's actually about to happen instead.
                    const backendLine = hasBackend
                      ? `Remote state in ${initialStateBackend!.storage_account_name}/${initialStateBackend!.container_name}/${initialStateBackend!.key}`
                      : `Remote state will be auto-bootstrapped (CAF-named RG + SA in this sub) and saved to the project. Re-fires reuse it.`;
                    const runnerLine = initialRunner?.mode === "self-hosted"
                      ? `Runner: self-hosted (${initialRunner.runner_label ?? initialRunner.runner_id ?? "?"})`
                      : "Runner: Matrix-managed (default — terraform runs inside MATRIX)";
                    const message =
                      `Pre-flight check — ready to deploy?\n\n` +
                      `• Connection: ${picked.label} (${picked.cloud})\n` +
                      `• Subscription: ${pickedSubscriptionId ?? "(loading)"}\n` +
                      `• ${backendLine}\n` +
                      `• ${runnerLine}\n\n` +
                      `Click OK to fire the deploy. The approval still requires a human in the Inbox before any cloud writes happen.`;
                    if (!confirm(message)) return;
                    onPick(picked);
                    onClose();
                  }}
                  title={picked ? "Fire the deploy after confirming the state backend" : "Pick a connection first"}
                >
                  Deploy →
                </Button>
              )}
            </footer>
          </>
        ) : (
          <>
            <div className="overflow-y-auto flex-1 p-5 flex flex-col gap-3">
              <div className="text-[11.5px] text-muted-foreground leading-relaxed">
                Paste the four values from <span className="font-mono">az ad sp create-for-rbac</span>. The secret is encrypted server-side and never returned to the browser after submit.
              </div>
              <Field label="Connection name" placeholder="payments-prod-deployer" value={label} onChange={setLabel} />
              <Field label="Tenant ID"        placeholder="00000000-0000-0000-0000-000000000000" value={tenantId} onChange={setTenantId} mono />
              <Field label="Client ID"        placeholder="00000000-0000-0000-0000-000000000000" value={clientId} onChange={setClientId} mono />
              <Field label="Client Secret"    placeholder="••••••••" value={clientSecret} onChange={setClientSecret} mono secret />
              <Field label="Subscription ID"  placeholder="00000000-0000-0000-0000-000000000000" value={subscriptionId} onChange={setSubscriptionId} mono />
              <div
                className="rounded-md border p-2.5 text-[11.5px] leading-relaxed mt-1"
                style={{
                  borderColor: `color-mix(in oklab, var(--color-status-info) 30%, transparent)`,
                  background: `color-mix(in oklab, var(--color-status-info) 4%, var(--color-card))`,
                }}
              >
                <Sparkles className="inline h-3 w-3 mr-1 -mt-px text-status-info" />
                On submit, MATRIX runs an auth probe via the Azure SDK. Connection only becomes usable for deploys when the probe returns <span className="text-status-pass font-semibold">connected</span>.
              </div>
            </div>
            <footer className="px-5 py-3 border-t border-border flex items-center justify-end gap-2">
              <Button size="sm" variant="ghost" onClick={() => { setView("list"); resetForm(); }}>Cancel</Button>
              <Button size="sm" onClick={onSubmit} disabled={submitting}>
                {submitting ? <><Loader2 className="h-3.5 w-3.5 animate-spin" /> Creating + testing…</> : <><Plus className="h-3.5 w-3.5" /> Create + test</>}
              </Button>
            </footer>
          </>
        )}
      </div>
    </AnimatedModal>
  );
}


function ConnectionRow({
  info, testing, picked, onTest, onDelete, onUse,
}: {
  info: ConnectionInfo;
  testing: boolean;
  picked?: boolean;
  onTest: () => void;
  onDelete: () => void;
  onUse: () => void;
}) {
  const statusColor =
    info.status === "connected" || info.status === "ready" ? "var(--color-status-pass)"
    : info.status === "auth_failed" ? "var(--color-status-fail)"
    : "var(--color-status-warning)";
  return (
    <div className="px-5 py-3 flex items-center gap-3">
      <span
        className="inline-flex h-7 w-7 items-center justify-center rounded-md ring-1 shrink-0"
        style={{
          background: `color-mix(in oklab, ${statusColor} 14%, transparent)`,
          borderColor: `color-mix(in oklab, ${statusColor} 30%, transparent)`,
          color: statusColor,
        }}
      >
        {info.status === "connected" || info.status === "ready"
          ? <CheckCircle2 className="h-3.5 w-3.5" />
          : info.status === "auth_failed"
            ? <AlertTriangle className="h-3.5 w-3.5" />
            : <Lock className="h-3.5 w-3.5" />}
      </span>
      <div className="min-w-0 flex-1">
        <div className="flex items-center gap-2">
          <span className="text-[13px] font-semibold truncate">{info.label}</span>
          <span
            className="text-[9.5px] font-bold uppercase tracking-[0.16em] px-1 py-px rounded"
            style={{ background: `color-mix(in oklab, ${statusColor} 14%, transparent)`, color: statusColor }}
          >
            {info.status}
          </span>
          <span className="text-[10.5px] uppercase tracking-wider text-muted-foreground">{info.cloud}</span>
        </div>
        <div className="text-[11px] text-muted-foreground truncate mt-0.5">
          {info.scope_summary || info.detail || "Not tested yet — click Test to validate."}
        </div>
      </div>
      <button
        onClick={onTest}
        disabled={testing}
        className="text-[11px] font-medium px-2 py-1 rounded border border-border hover:bg-accent disabled:opacity-50"
        title="Re-run the auth probe."
      >
        {testing ? <Loader2 className="h-3 w-3 animate-spin inline" /> : "Test"}
      </button>
      <button
        onClick={onUse}
        disabled={info.status !== "connected" && info.status !== "ready"}
        className={
          "text-[11px] font-medium px-2 py-1 rounded text-white hover:brightness-110 disabled:opacity-40 disabled:cursor-not-allowed " +
          (picked ? "bg-status-pass" : "bg-status-purple")
        }
        title={info.status === "connected" || info.status === "ready"
          ? "Use this connection for the current deploy."
          : "Connection isn't connected — Test it first."}
      >
        {picked ? "In use" : "Use"}
      </button>
      <button
        onClick={onDelete}
        className="p-1 rounded text-muted-foreground hover:text-status-fail hover:bg-status-fail/10"
        title="Delete this connection."
      >
        <Trash2 className="h-3.5 w-3.5" />
      </button>
    </div>
  );
}


function Field({
  label, placeholder, value, onChange, mono, secret,
}: {
  label: string;
  placeholder: string;
  value: string;
  onChange: (v: string) => void;
  mono?: boolean;
  secret?: boolean;
}) {
  return (
    <div>
      <label className="text-[10.5px] font-bold uppercase tracking-[0.18em] text-muted-foreground">{label}</label>
      <Input
        type={secret ? "password" : "text"}
        value={value}
        onChange={(e) => onChange(e.target.value)}
        placeholder={placeholder}
        className={mono ? "mt-1 font-mono text-[12.5px]" : "mt-1 text-sm"}
      />
    </div>
  );
}
