// Agentic runner — drives a Workflow through a sequence of reasoning
// + tool-call + output phases per agent step, surfacing the trace
// live to the UI.
//
// This is the seam between "frontend mock" and "real backend agent
// org". Each agent contributes a tiny script of thoughts + tool calls
// + an output, parameterised by the shared context that flows through
// the workflow. The shape mirrors what a real Claude / gpt-4.1 agent
// run would emit (`thinking` + `tool_use` + `text`), so when the
// backend agent runtime ships we replace the synth functions with
// streaming reads from /api/orchestration/run without changing the
// visualisation.
//
// Context lifecycle:
//   • Caller seeds the context (incident description, service-request
//     params, change target, security finding) before the runner
//     starts.
//   • Each agent step mutates the context — adds the RCA, the
//     generated Terraform, the impact analysis, etc.
//   • A post-completion callback receives the final context so the
//     caller can persist the right record (ticket / request / change).
import type { Workflow, WorkflowStep } from "../agent-control-tower/workflows-store";

export interface RunPhase {
  /** "thinking" = chain-of-thought; "tool" = a synthesized tool call;
   *  "output" = the agent's final result for this step. */
  kind: "thinking" | "tool" | "output";
  /** Free-form text shown in the live trace. */
  text: string;
  /** Optional structured tool detail (name + arg summary + result).
   *  Only present for kind === "tool". */
  tool?: { name: string; args: string; result: string };
  /** ISO timestamp when the phase landed. */
  ts: string;
}

export interface RunStepState {
  step: WorkflowStep;
  status: "queued" | "thinking" | "running" | "completed" | "failed";
  phases: RunPhase[];
  startedAt?: string;
  finishedAt?: string;
  /** Compact output line shown after this step closes. */
  summary?: string;
  costUsd: number;
}

export interface RunSnapshot {
  workflowId: string;
  status: "idle" | "running" | "completed" | "failed";
  steps: RunStepState[];
  totalCostUsd: number;
  startedAt?: string;
  finishedAt?: string;
}

/** Free-form context that travels through every step. Each agent
 *  reads + writes against this dict. */
export type RunContext = Record<string, unknown>;

export interface RunHandle {
  /** Subscribe to live snapshot updates. Returns an unsubscribe fn. */
  subscribe(fn: (snap: RunSnapshot) => void): () => void;
  /** Final context after all steps complete. Resolves with the
   *  finished snapshot too. */
  done: Promise<{ snapshot: RunSnapshot; context: RunContext }>;
  /** Cancel mid-flight. Currently best-effort: in-flight phase finishes
   *  but no further steps start. */
  cancel(): void;
}

const STEP_THINK_MS = 600;
const STEP_TOOL_MS = 900;
const STEP_OUTPUT_MS = 700;

/** Start a run. Returns a handle the caller subscribes to so the
 *  modal animates each phase as it happens. */
export function startRun(workflow: Workflow, initialContext: RunContext = {}): RunHandle {
  const listeners = new Set<(s: RunSnapshot) => void>();
  let cancelled = false;
  const ctx: RunContext = { ...initialContext };
  const startedAt = new Date().toISOString();

  const snap: RunSnapshot = {
    workflowId: workflow.id,
    status: "running",
    steps: workflow.steps.map((s) => ({
      step: s,
      status: "queued",
      phases: [],
      costUsd: 0,
    })),
    totalCostUsd: 0,
    startedAt,
  };
  const emit = () => { for (const l of listeners) l(structuredCloneCompat(snap)); };

  const done = (async (): Promise<{ snapshot: RunSnapshot; context: RunContext }> => {
    for (let i = 0; i < snap.steps.length; i++) {
      if (cancelled) break;
      const s = snap.steps[i];
      s.status = "thinking";
      s.startedAt = new Date().toISOString();
      emit();

      // Phase 1 — thinking. Synthesize a short cot for the agent.
      const thoughts = synthesizeThinking(s.step, ctx);
      for (const t of thoughts) {
        await sleep(STEP_THINK_MS / Math.max(1, thoughts.length));
        if (cancelled) break;
        s.phases.push({ kind: "thinking", text: t, ts: new Date().toISOString() });
        emit();
      }

      // Phase 2 — tool calls. Some agents make 1-3 calls; the bank
      // tailors the call shape per agent so the trace reads natural.
      if (!cancelled) {
        s.status = "running";
        emit();
        const tools = synthesizeTools(s.step, ctx);
        for (const t of tools) {
          await sleep(STEP_TOOL_MS / Math.max(1, tools.length));
          if (cancelled) break;
          s.phases.push({ kind: "tool", text: t.text, tool: t.tool, ts: new Date().toISOString() });
          emit();
        }
      }

      // Phase 3 — output + context mutation.
      if (!cancelled) {
        await sleep(STEP_OUTPUT_MS);
        const { summary, mutate, costUsd } = synthesizeOutput(s.step, ctx);
        if (mutate) Object.assign(ctx, mutate);
        s.phases.push({ kind: "output", text: summary, ts: new Date().toISOString() });
        s.summary = summary;
        s.costUsd = costUsd;
        s.finishedAt = new Date().toISOString();
        s.status = "completed";
        snap.totalCostUsd = +(snap.totalCostUsd + costUsd).toFixed(2);
        emit();
      }
    }
    snap.status = cancelled ? "failed" : "completed";
    snap.finishedAt = new Date().toISOString();
    emit();
    return { snapshot: snap, context: ctx };
  })();

  return {
    subscribe(fn) {
      listeners.add(fn);
      fn(structuredCloneCompat(snap));
      return () => { listeners.delete(fn); };
    },
    done,
    cancel() { cancelled = true; },
  };
}

// ── Per-agent reasoning + tool banks ──────────────────────────────
//
// Each function returns a tiny script keyed off the step's agent id.
// Adding a new agent = drop a clause; everything else stays.

function synthesizeThinking(step: WorkflowStep, ctx: RunContext): string[] {
  const desc = step.description || "";
  switch (step.agentId) {
    case "incident-resolver":
      if (!ctx.rca) {
        return [
          `Reading ticket "${ctx.incidentTitle ?? ctx.title ?? "INC"}" + description.`,
          `Looking for the impacted service in the description: ${asOneLine(ctx.incidentDescription ?? ctx.description ?? "")}.`,
          `Routing to SRE triage with the affected service hint.`,
        ];
      }
      return [
        `RCA + mitigation are in. Synthesising the ticket update.`,
        `Picking a resolution status: low-risk fixes auto-resolve; high-risk land in 'awaiting human approval'.`,
      ];
    case "sre-triage":
      return [
        `Classifying severity from the description's signals.`,
        `Mapping affected components against the project's catalog entries.`,
        `Estimating blast radius — same VNet? Multi-region?`,
      ];
    case "sre-rca":
      return [
        `Loading the architecture graph for ${ctx.projectName ?? "this project"}.`,
        `Pulling logs + recent deployments + infra changes for the affected service.`,
        `Ranking root-cause hypotheses against the evidence.`,
      ];
    case "sre-mitigate":
      return [
        `Picking the top hypothesis from the RCA: ${(ctx.topHypothesis as string | undefined) ?? "(none)"}.`,
        `Composing the runbook: immediate steps, verification, rollback.`,
      ];
    case "ansible":
      return [
        `Selecting playbook from the runbook: ${(ctx.playbook as string | undefined) ?? "auto-pick"}.`,
        `Building inventory from the affected nodes.`,
      ];
    case "infra-request":
      if (!ctx.terraform) {
        return [
          `Validating request schema: ${ctx.requestKind ?? ""}.`,
          `Checking budget + policy: instance class + region allowed?`,
        ];
      }
      return [
        `Terraform + policy verdict are in. Composing CMDB update.`,
        `Recording deployed resources against the project CMDB.`,
      ];
    case "iac":
      return [
        `Generating modular Terraform from the request parameters.`,
        `Adding tags, encryption defaults, and tfvars file.`,
      ];
    case "gitops":
      return [
        `Opening PR against ${ctx.repo ?? "the project's infra repo"}.`,
        `Waiting for plan + reviewer approval (auto-approve for dev-class changes).`,
      ];
    case "validation":
      return [
        `Loading policy bundle: CAF + PCI + project overrides.`,
        `Diff-checking the change against the bundle.`,
      ];
    case "change-planner":
      if (!ctx.impact) {
        return [
          `Reading change target: ${ctx.target ?? "unspecified"}.`,
          `Walking the catalog dependency graph for direct + downstream impact.`,
          `Scoring risk based on production scope + reversal-difficulty.`,
        ];
      }
      return [
        `Impact + risk are computed. Composing the change-plan summary.`,
        `Picking the rollback strategy per step.`,
      ];
    case "change-executor":
      return [
        `Confirming the approval window is open.`,
        `Walking the change plan step-by-step; each step gets a verification gate.`,
      ];
    case "security":
      return [
        `Scoring the finding against the org's threat model.`,
        `Checking whether auto-remediation is safe — production scope? Customer data?`,
      ];
    case "security-remediator":
      return [
        `Selecting the codified fix for ${ctx.findingType ?? "the finding"}.`,
        `Applying via Terraform + IAM API as appropriate.`,
        `Documenting actions for the audit trail.`,
      ];
    case "finops":
      return [
        `Loading current cost summary for the affected resources.`,
        `Identifying right-sizing / spot / RI candidates.`,
      ];
    case "architect":
      return [
        `Generating the architecture from the requirements.`,
        `Picking topology + connectivity defaults.`,
      ];
    default:
      return [`Working on: ${desc || step.agentId}.`];
  }
}

function synthesizeTools(step: WorkflowStep, ctx: RunContext): { text: string; tool: { name: string; args: string; result: string } }[] {
  switch (step.agentId) {
    case "incident-resolver":
      if (!ctx.rca) return [{
        text: "Reading ticket from the inbox.",
        tool: { name: "tickets.read", args: ctx.incidentTitle as string ?? "(new)", result: "OK — service hint extracted." },
      }];
      return [];
    case "sre-rca":
      return [
        { text: "Querying CloudWatch for elevated metrics.", tool: { name: "cloudwatch.metrics", args: `service=${ctx.service ?? "payments-api"}, window=30m`, result: "3 anomalies surfaced: p99 latency, error rate, pod restarts" } },
        { text: "Tailing application logs for stack traces.", tool: { name: "logs.search", args: `level=ERROR, last=10m`, result: "12 OOMKilled events — node memory exhaustion" } },
        { text: "Listing recent deployments.", tool: { name: "deploys.list", args: "last=1h", result: "deploy 14:02 — image tag bumped, no resource limits changed" } },
      ];
    case "sre-mitigate":
      return [{
        text: "Looking up the runbook template for the top hypothesis.",
        tool: { name: "runbooks.match", args: `${ctx.topHypothesis ?? "memory-exhaustion"}`, result: "matched runbook: scale-node-group + apply memory limits" },
      }];
    case "ansible":
      return [
        { text: "Launching playbook.", tool: { name: "ansible.run", args: `playbook=scale-eks-nodegroup.yml, hosts=eks-prod`, result: "PLAY RECAP — ok=8, changed=2, failed=0" } },
      ];
    case "iac":
      return [{
        text: "Writing main.tf from the request template.",
        tool: { name: "terraform.write", args: `kind=${ctx.requestKind ?? "ec2"}`, result: `${ctx.terraformLineCount ?? 14} lines written` },
      }];
    case "gitops":
      return [
        { text: "Opening PR.", tool: { name: "gh.pr.create", args: "title=infra-request, branch=matrix/auto-1234", result: "PR #1247 opened" } },
        { text: "Running terraform plan.", tool: { name: "terraform.plan", args: "PR #1247", result: "Plan: 1 to add, 0 to change, 0 to destroy" } },
        { text: "Auto-approving (dev-class change).", tool: { name: "gh.pr.approve", args: "PR #1247", result: "approved" } },
        { text: "Applying.", tool: { name: "terraform.apply", args: "PR #1247", result: "Apply complete! 1 added, 0 changed, 0 destroyed" } },
      ];
    case "validation":
      return [{
        text: "Running policy check.",
        tool: { name: "opa.check", args: "bundle=org-baseline", result: ctx.policyOk === false ? "FAIL — see reasons" : "PASS — no violations" },
      }];
    case "change-planner":
      if (!ctx.impact) return [
        { text: "Walking dependency graph.", tool: { name: "catalog.deps", args: `target=${ctx.target ?? ""}`, result: "12 direct + 38 downstream services" } },
        { text: "Querying SLO catalog for affected services.", tool: { name: "slos.list", args: "for=affected", result: "5 active SLOs in scope" } },
      ];
      return [];
    case "change-executor":
      return [
        { text: "Snapshot current state.", tool: { name: "snapshot.take", args: ctx.target as string ?? "target", result: "snapshot snap-2026-05-29-1402 captured" } },
        { text: "Applying change.", tool: { name: "terraform.apply", args: "change-plan", result: "1 modified" } },
        { text: "Running health checks.", tool: { name: "healthcheck.run", args: "post-change", result: "all green" } },
      ];
    case "security":
      return [{
        text: "Scoring against threat model.",
        tool: { name: "security.score", args: ctx.findingType as string ?? "finding", result: "severity=high, auto-remediate=safe" },
      }];
    case "security-remediator":
      return [
        { text: "Applying codified fix.", tool: { name: "aws.s3.block-public", args: ctx.resourceId as string ?? "bucket", result: "applied: BlockPublicAcls + BlockPublicPolicy + IgnorePublicAcls + RestrictPublicBuckets" } },
        { text: "Posting back to ServiceNow.", tool: { name: "servicenow.update", args: ctx.findingId as string ?? "INC", result: "INC updated, state=resolved" } },
      ];
    case "infra-request":
      if (ctx.terraform && ctx.policyOk) return [
        { text: "Writing CMDB entry.", tool: { name: "cmdb.upsert", args: `kind=${ctx.requestKind ?? ""}`, result: "CMDB record created" } },
      ];
      return [];
    default:
      return [];
  }
}

function synthesizeOutput(step: WorkflowStep, ctx: RunContext): { summary: string; mutate?: RunContext; costUsd: number } {
  const cost = +(0.04 + Math.random() * 0.25).toFixed(2);
  switch (step.agentId) {
    case "incident-resolver":
      if (!ctx.rca) {
        return {
          summary: `Identified affected service: ${ctx.service ?? "payments-api"}. Routing to SRE.`,
          mutate: { service: ctx.service ?? "payments-api" },
          costUsd: cost,
        };
      }
      return {
        summary: `Ticket update composed: RCA + resolution + status='resolved' (auto).`,
        mutate: { ticketUpdate: `RCA: ${ctx.topHypothesis ?? "EKS node memory exhaustion"}. Resolution: scaled node group from 3 to 5 nodes.`, ticketAutoResolved: true },
        costUsd: cost,
      };
    case "sre-triage":
      return {
        summary: `SEV2 · 1 impacted service · blast radius 1 region.`,
        mutate: { severity: "SEV2" as const },
        costUsd: cost,
      };
    case "sre-rca":
      return {
        summary: `Top hypothesis: EKS node memory exhaustion under load spike (confidence 78%).`,
        mutate: { rca: "ranked", topHypothesis: "EKS node memory exhaustion" },
        costUsd: cost,
      };
    case "sre-mitigate":
      return {
        summary: `Runbook: scale node group from 3 → 5; add memory limits; verify p99.`,
        mutate: { playbook: "scale-eks-nodegroup.yml", runbook: "Scale node group 3 → 5; apply memory limits 1Gi; verify p99 < 200ms." },
        costUsd: cost,
      };
    case "ansible":
      return {
        summary: `Playbook applied — 2 changes, 0 failures. Node group now at 5 nodes.`,
        mutate: { remediationApplied: true },
        costUsd: cost,
      };
    case "infra-request": {
      if (!ctx.terraform) {
        return {
          summary: `Validation passed — kind ${ctx.requestKind ?? ""}, budget OK.`,
          mutate: { requestValidated: true },
          costUsd: cost,
        };
      }
      return {
        summary: `CMDB updated. Resources ledgered against ${ctx.projectName ?? "the project"}.`,
        mutate: { cmdbUpdated: true },
        costUsd: cost,
      };
    }
    case "iac":
      return {
        summary: `Wrote ${ctx.terraformLineCount ?? 14} lines of HCL — main.tf + outputs.tf.`,
        mutate: { terraform: ctx.terraform ?? "(synthesised)" },
        costUsd: cost,
      };
    case "gitops":
      return {
        summary: `PR #1247 merged + applied. 1 resource added.`,
        mutate: { deployed: true },
        costUsd: cost,
      };
    case "validation":
      return {
        summary: ctx.policyOk === false ? `FAIL — policy violations detected.` : `PASS — no policy violations.`,
        mutate: { policyChecked: true },
        costUsd: cost,
      };
    case "change-planner":
      if (!ctx.impact) {
        return {
          summary: `Risk: HIGH · 12 direct + 38 downstream · 4-step plan with per-step rollback.`,
          mutate: { impact: "computed" },
          costUsd: cost,
        };
      }
      return {
        summary: `Change plan summary composed. Awaiting approval.`,
        mutate: { changePlanReady: true },
        costUsd: cost,
      };
    case "change-executor":
      return {
        summary: `Change applied in window. All health checks green.`,
        mutate: { changeApplied: true },
        costUsd: cost,
      };
    case "security":
      return {
        summary: `Severity HIGH · auto-remediation safe.`,
        mutate: { severity: "high" },
        costUsd: cost,
      };
    case "security-remediator":
      return {
        summary: `Fix applied + ServiceNow updated. Finding closed.`,
        mutate: { remediated: true },
        costUsd: cost,
      };
    default:
      return { summary: `${step.description} — done.`, costUsd: cost };
  }
}

// ── Small helpers ─────────────────────────────────────────────────
function asOneLine(s: unknown): string {
  return String(s ?? "").replace(/\s+/g, " ").slice(0, 120);
}
function sleep(ms: number): Promise<void> {
  return new Promise((res) => setTimeout(res, ms));
}
function structuredCloneCompat<T>(v: T): T {
  if (typeof structuredClone === "function") return structuredClone(v);
  return JSON.parse(JSON.stringify(v)) as T;
}
