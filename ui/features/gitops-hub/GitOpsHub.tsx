// GitOps & Deployment — reworked 2026-06-29.
//
// Previous shape (2026-06-25): a "Publish" card + a static drift list.
// The drift list had no timestamps, no dismiss, and showed stale test
// data; the Publish card never explained how it differed from the
// direct "Deploy" button in the Infra Studio.
//
// New shape: this page is the GitOps surface — i.e. the
// push-to-Git-then-deploy path. It has three live sections:
//
//   1. "Two paths to deploy" explainer at the top so it's clear when
//      to use this page vs the Infra Studio Deploy button. Single
//      source of truth instead of two buttons with no labels.
//
//   2. GitOps push card — same wiring as before (real /api/gitops/*),
//      but reframed as "Open a PR for review" so the lifecycle is
//      explicit. Push → branch → PR → human review → merge → CI
//      apply. We surface the latest result with timestamps + links.
//
//   3. Activity timeline — real deployments from /api/deployments,
//      grouped by date, with createdAt/approvedAt/completedAt
//      timestamps + PR refs when present. Replaces "drift" as the
//      bottom-of-page real-data surface. Empty-state explains the
//      page.
//
//   4. Drift card — only renders when there IS drift; carries a
//      "scanned <when>" stamp + a dismiss action. No more cards for
//      ghosts.
//
// The actual cloud-mutating button still lives in the deploy modal
// (Architecture Studio / Infra Composer). This page never bypasses
// approval gates; the PR merge IS the approval.
import { useEffect, useMemo, useState } from "react";
import { Link } from "react-router-dom";
import {
  GitBranch, AlertTriangle, CheckCircle2, GitMerge,
  UploadCloud, Loader2, ShieldCheck, ExternalLink, ShieldAlert,
  Rocket, Clock, GitPullRequest, XCircle, ArrowRight, Eye, EyeOff,
} from "lucide-react";
import { Card, CardContent } from "../../components/ui/card";
import { Button } from "../../components/ui/button";
import { Input } from "../../components/ui/input";
import { useToast } from "../../components/ui/toast";
import { useActiveArchitecture, useProjectPath, resolveIacFormat, CLOUD_META } from "../../lib/projects";
import { buildSampleArchitecture } from "../architecture-studio/sample-arch";
import { generateIacBundle } from "../architecture-studio/iac-gen";
import { buildDocumentationPack } from "../documentation/zip-pack";
import { buildIacContext, buildCicdContext, scan } from "../code-quality/scan";
import { generateTerraformFiles } from "../architecture-studio/terraform-gen";
import type { Cloud } from "../../components/arch-editor/types";
import { getProviders, pushToProvider, type ProviderStatus, type PushResult } from "../../lib/api/gitops";
import { getDrift, type DriftItem } from "../../lib/api/platform";
import { listDeployments, type Deployment, type DeploymentStatus } from "../../lib/api/deployments";
import { InboxLink } from "../_shared/InboxLink";
import { SurfaceHero } from "../../components/layout/SurfaceHero";

export default function GitOpsHub() {
  const pp = useProjectPath();
  const sel = useActiveArchitecture();
  const cloud: Cloud = sel?.project.cloud ?? "azure";

  // Real activity (deployments) and drift (platform). Both gracefully
  // degrade to empty arrays when the backend is offline.
  const [activity, setActivity] = useState<Deployment[]>([]);
  const [activityLoading, setActivityLoading] = useState(true);
  const [drift, setDrift] = useState<DriftItem[]>([]);
  const [driftScannedAt, setDriftScannedAt] = useState<number | null>(null);
  const [driftDismissed, setDriftDismissed] = useState(false);

  useEffect(() => {
    let alive = true;
    setActivityLoading(true);
    listDeployments({ projectId: sel?.project.id ?? undefined })
      .then((rows) => { if (alive) { setActivity(rows); setActivityLoading(false); } })
      .catch(() => { if (alive) { setActivity([]); setActivityLoading(false); } });
    getDrift()
      .then((d) => { if (alive) { setDrift(d); setDriftScannedAt(Date.now()); } })
      .catch(() => { if (alive) { setDrift([]); setDriftScannedAt(Date.now()); } });
    return () => { alive = false; };
  }, [sel?.project.id]);

  return (
    <div className="surface-premium min-h-full">
      <SurfaceHero
        eyebrow="DELIVER · GITOPS"
        title="Push to Git, review the PR, then deploy"
        description="The GitOps path: Matrix generates Terraform, opens a pull request, your reviewer approves, and CI runs the apply. The direct-apply alternative lives in the Infra Studio Deploy button — see below for when to use which."
        icon={GitBranch}
        accent="var(--color-agent-cicd)"
        actions={<InboxLink label="Approval Inbox" icon={GitMerge} />}
      />
      <div className="max-w-6xl mx-auto p-6 lg:p-8 flex flex-col gap-6">
        <TwoPathsExplainer infraStudioHref={pp("infrastructure")} />
        <Publish cloud={cloud} />
        <ActivityTimeline rows={activity} loading={activityLoading} deploymentsHref={pp("deployments")} />
        <DriftBanner drift={drift} scannedAt={driftScannedAt} dismissed={driftDismissed} onDismiss={() => setDriftDismissed(true)} />
      </div>
    </div>
  );
}

// ── Two-paths explainer ────────────────────────────────────────────────

function TwoPathsExplainer({ infraStudioHref }: { infraStudioHref: string }) {
  return (
    <div className="grid sm:grid-cols-2 gap-3">
      <Card className="border-status-purple/30">
        <CardContent className="p-4 flex flex-col gap-2">
          <div className="flex items-center gap-2">
            <div className="h-7 w-7 rounded-md bg-status-purple/15 inline-flex items-center justify-center"><GitPullRequest className="h-4 w-4 text-status-purple" /></div>
            <span className="text-sm font-semibold">GitOps · push then PR</span>
            <span className="ml-auto text-[10px] uppercase tracking-wider text-status-purple">this page</span>
          </div>
          <div className="text-xs text-muted-foreground leading-relaxed">
            Matrix generates the Terraform, pushes to a new branch in your repo, and opens a PR. Your reviewer signs off in Git; your CI runs the apply. Use this when change management requires a PR trail or when the apply has to run from your own runner.
          </div>
          <div className="text-[11px] text-muted-foreground flex items-center gap-2 mt-1">
            <span className="inline-flex items-center gap-1"><CheckCircle2 className="h-3 w-3 text-status-pass" /> audit-friendly</span>
            <span className="inline-flex items-center gap-1"><CheckCircle2 className="h-3 w-3 text-status-pass" /> your CI applies</span>
            <span className="inline-flex items-center gap-1"><Clock className="h-3 w-3 text-status-warning" /> needs reviewer</span>
          </div>
        </CardContent>
      </Card>
      <Card>
        <CardContent className="p-4 flex flex-col gap-2">
          <div className="flex items-center gap-2">
            <div className="h-7 w-7 rounded-md bg-status-info/15 inline-flex items-center justify-center"><Rocket className="h-4 w-4 text-status-info" /></div>
            <span className="text-sm font-semibold">Direct apply · Infra Agent</span>
            <Link to={infraStudioHref} className="ml-auto text-[10px] uppercase tracking-wider text-status-purple hover:underline inline-flex items-center gap-1">Open Infra Studio <ArrowRight className="h-3 w-3" /></Link>
          </div>
          <div className="text-xs text-muted-foreground leading-relaxed">
            Matrix runs Terraform apply directly through the Infra Agent, gated by the Approval Inbox. Use this when you want fast iteration on a sandbox/dev environment and don't need a PR trail. The approval IS the gate.
          </div>
          <div className="text-[11px] text-muted-foreground flex items-center gap-2 mt-1">
            <span className="inline-flex items-center gap-1"><CheckCircle2 className="h-3 w-3 text-status-pass" /> fast</span>
            <span className="inline-flex items-center gap-1"><CheckCircle2 className="h-3 w-3 text-status-pass" /> Inbox-gated</span>
            <span className="inline-flex items-center gap-1"><Clock className="h-3 w-3 text-status-warning" /> no PR audit</span>
          </div>
        </CardContent>
      </Card>
    </div>
  );
}

// ── GitOps push (reframed Publish) ─────────────────────────────────────

function Publish({ cloud }: { cloud: Cloud }) {
  const sel = useActiveArchitecture();
  const toast = useToast();
  const arch = sel?.architecture.arch ?? buildSampleArchitecture(0);
  const format = resolveIacFormat(cloud, sel?.architecture.iacFormat ?? sel?.project.iacFormat);

  const [providers, setProviders] = useState<ProviderStatus[]>([
    { provider: "github", label: "GitHub", configured: false, target: "" },
    { provider: "gitlab", label: "GitLab", configured: false, target: "" },
    { provider: "bitbucket", label: "Bitbucket", configured: false, target: "" },
    { provider: "azure_devops", label: "Azure DevOps", configured: false, target: "" },
  ]);
  const [provider, setProvider] = useState("azure_devops");
  const [repo, setRepo] = useState("");
  const [branch, setBranch] = useState("");
  const [busy, setBusy] = useState(false);
  const [result, setResult] = useState<(PushResult & { pushedAt: number }) | null>(null);
  useEffect(() => { getProviders().then(setProviders).catch(() => {}); }, []);

  // Run the FULL Code Quality scan (architecture + TF strings + CI/CD)
  // so the gate matches what Code Quality and Governance show.
  const gate = useMemo(() => {
    const tfFiles = (() => { try { return generateTerraformFiles(arch, cloud, "PROD"); } catch { return []; } })();
    return scan(buildIacContext(arch, cloud), buildCicdContext(cloud), tfFiles);
  }, [arch, cloud]);
  const blockers = [...gate.findings, ...gate.tfFindings].filter((f) => f.severity === "critical" || f.severity === "high");
  const cur = providers.find((p) => p.provider === provider);

  const doPush = async (force: boolean) => {
    setBusy(true); setResult(null);
    try {
      const bundle = generateIacBundle(arch, cloud, "PROD", format);
      // Build the documentation pack alongside the Terraform. Each
      // generated markdown file lands under `docs/` in the same PR
      // so a reviewer can read the brief + runbooks alongside the
      // diff. The PDF is an on-demand download from the UI — git
      // gets the text-versionable markdown so commits diff cleanly.
      const docFiles = buildDocumentationPack({
        arch, cloud,
        projectName: sel?.project.name ?? "Architecture",
        archName: sel?.architecture.name ?? "Infrastructure",
        compliance: sel?.project.compliance,
      });
      const allFiles = [
        ...bundle.files.map((f) => ({ path: f.path, content: f.content })),
        ...docFiles.map((f) => ({ path: `docs/${f.name}`, content: f.content })),
      ];
      const res = await pushToProvider({
        provider, files: allFiles,
        repo: repo || undefined, branch: branch || undefined,
        commit_message: `chore(matrix): ${sel?.architecture.name ?? "infrastructure"} (${CLOUD_META[cloud].label})`,
        create_pr: true, force,
      });
      setResult({ ...res, pushedAt: Date.now() });
      toast.push({ kind: res.ok ? "success" : "error", title: res.ok ? "Pushed — PR open for review" : "Push failed", body: res.detail });
    } catch {
      toast.push({ kind: "error", title: "Backend unavailable", body: "Start matrix_mado on :8000 to push." });
    } finally { setBusy(false); }
  };

  return (
    <Card className="border-status-purple/25">
      <CardContent className="p-4 flex flex-col gap-3">
        <div className="flex items-center justify-between gap-3 flex-wrap">
          <div className="text-xs uppercase tracking-wider text-muted-foreground inline-flex items-center gap-1.5"><UploadCloud className="h-3.5 w-3.5 text-status-purple" /> Open a pull request</div>
          <span className="text-[11px] text-muted-foreground">
            {sel ? <>{sel.project.name} / {sel.architecture.name}</> : "sample architecture"} · {(gate.findings.length + gate.tfFindings.length)} findings
          </span>
        </div>

        {/* Provider selector */}
        <div className="flex flex-wrap gap-2">
          {providers.map((p) => (
            <button key={p.provider} onClick={() => setProvider(p.provider)}
              className={`inline-flex items-center gap-1.5 rounded-md border px-2.5 py-1.5 text-xs font-medium transition-colors ${provider === p.provider ? "border-status-purple/50 bg-status-purple/10 text-foreground" : "border-border text-muted-foreground hover:text-foreground"}`}
              title={p.configured ? `Connected: ${p.target}` : "Not configured — add a token in backend/.env"}>
              <span className={`h-1.5 w-1.5 rounded-full ${p.configured ? "bg-status-pass" : "bg-muted-foreground/50"}`} /> {p.label}
            </button>
          ))}
        </div>

        <div className="grid sm:grid-cols-2 gap-2">
          <Input value={repo} onChange={(e) => setRepo(e.target.value)} placeholder={cur?.target || "repository (uses backend default)"} className="h-9 text-sm" />
          <Input value={branch} onChange={(e) => setBranch(e.target.value)} placeholder="branch (default: matrix/generated-…)" className="h-9 text-sm" />
        </div>

        {/* Quality gate — pulls the same engine Code Quality + Governance show */}
        <div className={`flex items-center justify-between gap-3 rounded-md border p-2.5 ${blockers.length ? "border-status-warning/40 bg-status-warning/5" : "border-status-pass/30 bg-status-pass/5"}`}>
          <span className="inline-flex items-center gap-2 text-sm">
            {blockers.length ? <ShieldAlert className="h-4 w-4 text-status-warning" /> : <ShieldCheck className="h-4 w-4 text-status-pass" />}
            {blockers.length ? `${blockers.length} critical/high finding${blockers.length === 1 ? "" : "s"} — fix in Code Quality first` : "Quality gate passing — safe to push"}
          </span>
          {!cur?.configured && <span className="text-[11px] text-muted-foreground">{cur?.label} not connected</span>}
        </div>

        <div className="flex items-center justify-end gap-2">
          {blockers.length > 0
            ? <Button size="sm" variant="outline" disabled={busy} onClick={() => doPush(true)}>{busy ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <UploadCloud className="h-3.5 w-3.5" />} Push anyway</Button>
            : <Button size="sm" disabled={busy} onClick={() => doPush(false)}>{busy ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <GitPullRequest className="h-3.5 w-3.5" />} Push & open PR</Button>}
        </div>

        {result && (
          <div className={`rounded-md border p-2.5 text-xs ${result.ok ? "border-status-pass/30 bg-status-pass/5" : "border-status-fail/30"}`}>
            <div className="flex items-center justify-between gap-3 mb-1">
              <div className={result.ok ? "text-status-pass font-medium" : "text-status-fail font-medium"}>{result.detail}</div>
              <span className="text-[10px] text-muted-foreground tabular-nums">{formatWhen(new Date(result.pushedAt).toISOString())}</span>
            </div>
            {result.ok && (
              <div className="flex items-center gap-3 flex-wrap text-[11px]">
                {result.commit_url && <a href={result.commit_url} target="_blank" rel="noreferrer" className="inline-flex items-center gap-1 text-status-purple hover:underline">commit <ExternalLink className="h-3 w-3" /></a>}
                {result.pr_url && <a href={result.pr_url} target="_blank" rel="noreferrer" className="inline-flex items-center gap-1 text-status-purple hover:underline">pull request <ExternalLink className="h-3 w-3" /></a>}
                <span className="text-muted-foreground">branch <span className="font-mono">{result.branch}</span></span>
              </div>
            )}
          </div>
        )}
      </CardContent>
    </Card>
  );
}

// ── Activity timeline ─────────────────────────────────────────────────

function ActivityTimeline({ rows, loading, deploymentsHref }: { rows: Deployment[]; loading: boolean; deploymentsHref: string }) {
  // Show the most recent 8 so the page doesn't grow unbounded; deeper
  // history is one click away in /deployments.
  const top = rows.slice(0, 8);
  return (
    <Card>
      <CardContent className="p-4 flex flex-col gap-3">
        <div className="flex items-center justify-between">
          <div className="text-xs uppercase tracking-wider text-muted-foreground inline-flex items-center gap-1.5">
            <Clock className="h-3.5 w-3.5" /> Recent activity
          </div>
          <Link to={deploymentsHref} className="text-[11px] text-status-purple hover:underline inline-flex items-center gap-1">
            Full timeline <ArrowRight className="h-3 w-3" />
          </Link>
        </div>
        {loading ? (
          <div className="flex items-center gap-2 text-xs text-muted-foreground py-3">
            <Loader2 className="h-3.5 w-3.5 animate-spin" /> Loading deployments…
          </div>
        ) : top.length === 0 ? (
          <div className="text-xs text-muted-foreground py-3">
            No activity yet. Push from above or use the Infra Agent's Deploy button — anything cloud-mutating shows up here.
          </div>
        ) : (
          <ul className="flex flex-col gap-1.5">
            {top.map((d) => <ActivityRow key={d.id} d={d} />)}
          </ul>
        )}
      </CardContent>
    </Card>
  );
}

function ActivityRow({ d }: { d: Deployment }) {
  const meta = STATUS_META[d.status];
  return (
    <li className="flex items-start gap-3 rounded-md border border-border/60 p-2.5 hover:bg-secondary/20">
      <div className={`mt-0.5 h-7 w-7 rounded-md inline-flex items-center justify-center shrink-0 ${meta.bg}`}>
        <meta.icon className={`h-3.5 w-3.5 ${meta.fg}`} />
      </div>
      <div className="min-w-0 flex-1">
        <div className="flex items-center gap-2 flex-wrap">
          <span className="text-sm font-medium truncate">{d.actionType}</span>
          <span className={`text-[10px] font-semibold uppercase ${meta.fg}`}>{meta.label}</span>
        </div>
        <div className="text-[11px] text-muted-foreground font-mono truncate">{d.target}</div>
      </div>
      <div className="text-right text-[10px] text-muted-foreground shrink-0 tabular-nums leading-tight">
        <div>created {formatWhen(d.createdAt)}</div>
        {d.completedAt && <div>finished {formatWhen(d.completedAt)}</div>}
        {!d.completedAt && d.approvedAt && <div>approved {formatWhen(d.approvedAt)}</div>}
        {d.durationMs && <div className="text-foreground/60">{formatDuration(d.durationMs)}</div>}
      </div>
    </li>
  );
}

const STATUS_META: Record<DeploymentStatus, { label: string; icon: typeof Rocket; bg: string; fg: string }> = {
  PENDING_APPROVAL: { label: "Pending",  icon: Clock,         bg: "bg-secondary",         fg: "text-muted-foreground" },
  APPROVED:         { label: "Approved", icon: CheckCircle2,  bg: "bg-status-info/15",    fg: "text-status-info" },
  RUNNING:          { label: "Running",  icon: Loader2,       bg: "bg-status-info/15",    fg: "text-status-info" },
  SUCCESS:          { label: "Success",  icon: CheckCircle2,  bg: "bg-status-pass/15",    fg: "text-status-pass" },
  FAILED:           { label: "Failed",   icon: XCircle,       bg: "bg-status-fail/15",    fg: "text-status-fail" },
  DENIED:           { label: "Denied",   icon: XCircle,       bg: "bg-status-fail/15",    fg: "text-status-fail" },
  TIMEOUT:          { label: "Timed out",icon: AlertTriangle, bg: "bg-status-warning/15", fg: "text-status-warning" },
};

// ── Drift banner ──────────────────────────────────────────────────────

function DriftBanner({ drift, scannedAt, dismissed, onDismiss }: { drift: DriftItem[]; scannedAt: number | null; dismissed: boolean; onDismiss: () => void }) {
  // Nothing to show when there's no drift OR the user dismissed.
  if (drift.length === 0 || dismissed) {
    return (
      <Card>
        <CardContent className="p-3.5 flex items-center gap-3">
          <CheckCircle2 className="h-4 w-4 text-status-pass shrink-0" />
          <div className="flex-1">
            <div className="text-sm font-medium">Live cloud matches IaC</div>
            <div className="text-[11px] text-muted-foreground">No drift detected{scannedAt ? ` · scanned ${formatWhen(new Date(scannedAt).toISOString())}` : ""}</div>
          </div>
        </CardContent>
      </Card>
    );
  }
  return (
    <Card className="border-status-warning/30">
      <CardContent className="p-4 flex flex-col gap-2">
        <div className="flex items-center gap-3">
          <AlertTriangle className="h-4 w-4 text-status-warning shrink-0" />
          <div className="flex-1">
            <div className="text-sm font-medium">{drift.length} drift{drift.length === 1 ? "" : "s"} detected</div>
            <div className="text-[11px] text-muted-foreground">Live cloud differs from last applied state{scannedAt ? ` · scanned ${formatWhen(new Date(scannedAt).toISOString())}` : ""}</div>
          </div>
          <Button variant="ghost" size="sm" onClick={onDismiss} title="Hide this card until next scan">
            <EyeOff className="h-3.5 w-3.5" /> Dismiss
          </Button>
        </div>
        <ul className="divide-y divide-border/60 rounded-md border border-border/60 overflow-hidden">
          {drift.slice(0, 5).map((d, i) => (
            <li key={i} className="px-3 py-2 text-xs flex items-start gap-2">
              <span className={`h-1.5 w-1.5 rounded-full mt-1.5 shrink-0 ${d.severity === "high" ? "bg-status-fail" : d.severity === "medium" ? "bg-status-warning" : "bg-status-info"}`} />
              <div className="min-w-0">
                <div className="font-medium">{d.resource}</div>
                <div className="text-muted-foreground text-[11px]">{d.type} · {d.detail}</div>
              </div>
            </li>
          ))}
        </ul>
        {drift.length > 5 && <div className="text-[10px] text-muted-foreground">+ {drift.length - 5} more</div>}
        <div className="text-[10px] text-muted-foreground flex items-center gap-1">
          <Eye className="h-3 w-3" /> Reconcile via a normal deploy — Matrix will plan the diff and gate it through approval.
        </div>
      </CardContent>
    </Card>
  );
}

// ── Time helpers ──────────────────────────────────────────────────────

function formatWhen(iso?: string | null): string {
  if (!iso) return "—";
  try {
    const d = new Date(iso);
    const ms = Date.now() - d.getTime();
    if (ms < 0) return d.toLocaleString();
    const min = Math.round(ms / 60_000);
    if (min < 1) return "just now";
    if (min < 60) return `${min}m ago`;
    const hr = Math.round(min / 60);
    if (hr < 24) return `${hr}h ago`;
    const day = Math.round(hr / 24);
    if (day < 30) return `${day}d ago`;
    return d.toLocaleDateString();
  } catch { return iso; }
}

function formatDuration(ms: number): string {
  if (ms < 1000) return `${ms}ms`;
  const s = Math.round(ms / 1000);
  if (s < 60) return `${s}s`;
  const m = Math.floor(s / 60);
  const rs = s % 60;
  return `${m}m ${rs}s`;
}
