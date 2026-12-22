// New service-request composer. Two-step:
//   1. Pick a kind (EC2, RDS, S3, ...).
//   2. Fill the parameter form.
//   3. Frontend policy-pass + Terraform preview rendered inline.
//   4. "Submit" fires the Infrastructure Request workflow live; on
//      completion, the ServiceRequest is persisted with status
//      'deployed' (or 'rejected' if policy failed).
import { useMemo, useState } from "react";
import { Boxes, X, Sparkles, AlertTriangle, FileCode, Shield, ArrowLeft } from "lucide-react";
import { Button } from "../../components/ui/button";
import { Input } from "../../components/ui/input";
import { Badge } from "../../components/ui/badge";
import { AnimatedModal } from "../../components/ui/animated-modal";
import { useToast } from "../../components/ui/toast";
import { CodeViewer } from "../../components/ui/code-viewer";
import { useActiveProject } from "../../lib/projects";
import { useWorkflows } from "../agent-control-tower/workflows-store";
import { pushNotification } from "../notifications/notifications-store";
import { AgenticRunnerModal } from "./AgenticRunnerModal";
import {
  REQUEST_KINDS, createRequest, advanceStatus, generateTerraform,
  runPolicyCheck, type ServiceRequest, type RequestKind, type RequestKindMeta,
} from "./service-requests-store";
import { useSession } from "../auth/auth-store";
import type { RunContext } from "./agentic-runner";

type ParamValue = string | number | boolean;

export function NewRequestModal({ open, onClose, defaultKind }: {
  open: boolean;
  onClose: () => void;
  defaultKind?: RequestKind;
}) {
  const toast = useToast();
  const project = useActiveProject();
  const session = useSession();
  const workflows = useWorkflows();
  const infraWf = useMemo(() => workflows.find((w) => w.id === "seed_infra-request"), [workflows]);

  const [step, setStep] = useState<"pick" | "fill">(defaultKind ? "fill" : "pick");
  const [kind, setKind] = useState<RequestKindMeta | null>(
    defaultKind ? REQUEST_KINDS.find((k) => k.kind === defaultKind) ?? null : null,
  );
  const [params, setParams] = useState<Record<string, ParamValue>>({});
  const [running, setRunning] = useState(false);
  // Holds the persisted request id while the agent run is in flight,
  // so the onComplete callback can advance its status to 'deployed'.
  const [pendingRequestId, setPendingRequestId] = useState<string | null>(null);

  const pickKind = (k: RequestKindMeta) => {
    setKind(k);
    // Seed defaults from the kind's parameter schema.
    const init: Record<string, ParamValue> = {};
    for (const p of k.parameters) {
      if (p.default !== undefined) init[p.key] = p.default;
    }
    setParams(init);
    setStep("fill");
  };

  // Live policy verdict + Terraform preview from the same code-paths
  // the runner uses, so what the user sees is what the agent does.
  const terraformPreview = useMemo(() => kind ? generateTerraform({ kind: kind.kind, parameters: params }) : "", [kind, params]);
  const policyPreview = useMemo(() => {
    if (!kind || !project) return null;
    const draft: ServiceRequest = {
      id: "preview", projectId: project.id, kind: kind.kind, title: "preview",
      requestedBy: "preview", parameters: params, status: "submitted", history: [],
      createdAt: "", updatedAt: "",
    };
    return runPolicyCheck(draft);
  }, [kind, params, project]);

  const valid = !!kind && kind.parameters
    .filter((p) => p.required)
    .every((p) => params[p.key] !== undefined && String(params[p.key]).trim() !== "");

  const startRunner = () => {
    if (!valid || !project || !kind || !infraWf) return;
    const req = createRequest({
      projectId: project.id,
      kind: kind.kind,
      title: `${kind.label}: ${params.name ?? "request"}`,
      requestedBy: session?.name || session?.email || "you",
      parameters: params,
    });
    // Attach policy verdict + terraform up-front so the runner can read them.
    setPendingRequestId(req.id);
    setRunning(true);
  };

  const onRunComplete = (ctx: RunContext) => {
    if (!pendingRequestId) return;
    const policyOk = policyPreview?.ok ?? true;
    if (!policyOk) {
      advanceStatus(pendingRequestId, "rejected", "validation", policyPreview?.reasons.join("; "));
      toast.push({ kind: "info", title: "Request rejected", body: policyPreview?.reasons.join("; ") ?? "Policy failed." });
    } else {
      // Walk the status forward in order so the history reflects each
      // agent transition the runner just visualised.
      advanceStatus(pendingRequestId, "policy_check", "validation", "OPA bundle: org-baseline — PASS");
      advanceStatus(pendingRequestId, "approved", "validation", "Auto-approved (dev-class change)");
      advanceStatus(pendingRequestId, "deploying", "gitops", "terraform apply in flight");
      advanceStatus(pendingRequestId, "deployed", "infra-request", "CMDB updated · resources online");
      toast.push({
        kind: "success",
        title: "Request deployed",
        body: `${kind?.label ?? "Resource"} provisioned. CMDB updated.`,
      });
      pushNotification({
        channel: "deploy",
        title: `Service request deployed`,
        body: `${kind?.label}: ${params.name ?? ""}`,
      });
    }
    setRunning(false);
    setPendingRequestId(null);
    setStep(defaultKind ? "fill" : "pick");
    setKind(defaultKind ? REQUEST_KINDS.find((k) => k.kind === defaultKind) ?? null : null);
    setParams({});
    onClose();
  };

  return (
    <>
      <AnimatedModal open={open && !running} onClose={onClose}>
        <div className="bg-card border border-border rounded-xl shadow-2xl overflow-hidden flex flex-col max-h-[85vh] w-[720px] max-w-[calc(100vw-2rem)]">
          <header className="px-5 py-3 border-b border-border flex items-center gap-2 shrink-0">
            <Boxes className="h-4 w-4 text-status-purple" />
            <div>
              <div className="text-sm font-semibold">New service request</div>
              <div className="text-[11px] text-muted-foreground">A request becomes a deployed resource through the Infrastructure Request Pipeline — no cloud engineer in the loop.</div>
            </div>
            <button onClick={onClose} className="ml-auto p-1 rounded text-muted-foreground hover:bg-secondary hover:text-foreground"><X className="h-3.5 w-3.5" /></button>
          </header>

          {step === "pick" && (
            <div className="p-5 overflow-y-auto">
              <div className="text-[10px] uppercase tracking-wider text-muted-foreground mb-2">Pick a kind · {REQUEST_KINDS.length} available</div>
              <div className="grid sm:grid-cols-2 gap-2">
                {REQUEST_KINDS.map((k) => (
                  <button
                    key={k.kind}
                    onClick={() => pickKind(k)}
                    className="rounded-md border border-border bg-card p-3 text-left transition-colors hover:border-status-purple/40 hover:shadow-md"
                  >
                    <div className="flex items-center gap-2">
                      <span className="text-sm font-semibold">{k.label}</span>
                      <Badge variant="outline" className="text-[10px] uppercase tracking-wider">{k.cloud}</Badge>
                    </div>
                    <div className="text-[11px] text-muted-foreground mt-1 line-clamp-2">{k.description}</div>
                  </button>
                ))}
              </div>
            </div>
          )}

          {step === "fill" && kind && (
            <div className="flex-1 min-h-0 grid grid-cols-1 sm:grid-cols-[1fr_1fr] gap-0 overflow-hidden">
              {/* Left: parameter form */}
              <div className="p-5 overflow-y-auto border-r border-border">
                <div className="flex items-center gap-2 mb-3">
                  {!defaultKind && (
                    <button onClick={() => setStep("pick")} className="text-[11px] text-muted-foreground hover:text-foreground inline-flex items-center gap-1">
                      <ArrowLeft className="h-3 w-3" /> back
                    </button>
                  )}
                  <span className="text-sm font-semibold">{kind.label}</span>
                  <Badge variant="outline" className="text-[10px] uppercase">{kind.cloud}</Badge>
                </div>
                <div className="flex flex-col gap-3">
                  {kind.parameters.map((p) => (
                    <div key={p.key}>
                      <label className="text-[10px] uppercase tracking-wider text-muted-foreground inline-flex items-center gap-1.5">
                        {p.required && <span className="h-1.5 w-1.5 rounded-full bg-status-purple" />}
                        {p.label}
                      </label>
                      {p.type === "select" ? (
                        <select
                          value={String(params[p.key] ?? p.default ?? "")}
                          onChange={(e) => setParams((s) => ({ ...s, [p.key]: e.target.value }))}
                          className="mt-1 w-full h-9 rounded-md border border-border bg-background px-2.5 text-sm focus:outline-none focus:ring-2 focus:ring-status-purple/40"
                        >
                          {p.options?.map((o) => <option key={o} value={o}>{o}</option>)}
                        </select>
                      ) : p.type === "boolean" ? (
                        <label className="mt-1 inline-flex items-center gap-2 text-sm cursor-pointer">
                          <input
                            type="checkbox"
                            checked={!!params[p.key]}
                            onChange={(e) => setParams((s) => ({ ...s, [p.key]: e.target.checked }))}
                          />
                          <span className="text-muted-foreground">{params[p.key] ? "Enabled" : "Disabled"}</span>
                        </label>
                      ) : p.type === "number" ? (
                        <Input
                          type="number"
                          value={String(params[p.key] ?? "")}
                          onChange={(e) => setParams((s) => ({ ...s, [p.key]: e.target.value === "" ? "" : Number(e.target.value) }))}
                          className="mt-1 text-sm"
                        />
                      ) : (
                        <Input
                          value={String(params[p.key] ?? "")}
                          onChange={(e) => setParams((s) => ({ ...s, [p.key]: e.target.value }))}
                          className="mt-1 text-sm"
                        />
                      )}
                    </div>
                  ))}
                </div>
              </div>
              {/* Right: live policy + terraform preview */}
              <div className="overflow-y-auto bg-secondary/30">
                <div className="p-4 border-b border-border">
                  <div className="text-[10px] uppercase tracking-wider text-muted-foreground inline-flex items-center gap-1.5">
                    <Shield className="h-3 w-3" /> Policy pre-check
                  </div>
                  {!policyPreview ? null : policyPreview.ok ? (
                    <div className="mt-1.5 text-xs text-status-pass inline-flex items-center gap-1.5">
                      <Sparkles className="h-3 w-3" /> All baseline rules pass.
                    </div>
                  ) : (
                    <ul className="mt-1.5 flex flex-col gap-1">
                      {policyPreview.reasons.map((r, i) => (
                        <li key={i} className="text-xs text-status-fail inline-flex items-start gap-1.5">
                          <AlertTriangle className="h-3 w-3 mt-0.5 shrink-0" />
                          <span>{r}</span>
                        </li>
                      ))}
                    </ul>
                  )}
                </div>
                <div className="p-4">
                  <div className="text-[10px] uppercase tracking-wider text-muted-foreground inline-flex items-center gap-1.5 mb-1.5">
                    <FileCode className="h-3 w-3" /> Terraform that will run
                  </div>
                  <CodeViewer code={terraformPreview || "# Fill parameters to see the generated HCL."} language="hcl" maxHeight={320} />
                </div>
              </div>
            </div>
          )}

          {step === "fill" && (
            <footer className="px-5 py-3 border-t border-border flex items-center justify-end gap-2 shrink-0">
              <Button size="sm" variant="ghost" onClick={onClose}>Cancel</Button>
              <Button size="sm" onClick={startRunner} disabled={!valid || !infraWf}>
                <Sparkles className="h-3.5 w-3.5" /> Submit + run agents
              </Button>
            </footer>
          )}
        </div>
      </AnimatedModal>

      <AgenticRunnerModal
        open={running}
        onClose={() => { setRunning(false); setPendingRequestId(null); }}
        workflow={infraWf ?? null}
        title="Infrastructure Request Pipeline"
        subtitle={kind ? `${kind.label} · ${params.name ?? ""}` : undefined}
        initialContext={{
          requestKind: kind?.kind,
          requestParams: params,
          terraform: terraformPreview,
          terraformLineCount: terraformPreview.split("\n").length,
          policyOk: policyPreview?.ok ?? true,
          projectName: project?.name,
        }}
        onComplete={onRunComplete}
      />
    </>
  );
}
