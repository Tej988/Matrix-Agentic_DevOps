// Auto-generated deployment report — one comprehensive doc per
// deploy, pinned to its architecture. Renders inline in the
// expanded Deployments row and downloadable as Markdown.
//
// What's in it (in order):
//   1. Summary card        — id, status, when, who, duration
//   2. Architecture context — project, env, cloud, target, region
//   3. Resources affected   — extracted from plan diff + apply log
//   4. Quality gate         — Code Quality scan score at view time
//                              (architecture + TF strings + CI/CD)
//   5. Governance           — framework posture summary
//   6. Approval audit       — created/approved/applied timeline
//                              + decided-by + comment
//   7. Outcome              — error info if failed
//   8. Past deploys         — other deployments for the same
//                              architecture (project), for context
//   9. Markdown export      — same content, downloadable as .md
//
// Honest data caveats:
//   • Quality gate is "as of view time", not "as of deploy time".
//     A deploy from yesterday will show today's scan. This is
//     called out in the report header. Wiring scan capture into
//     the approval row would make it time-of-deploy — slated for
//     a follow-up backend pass.
//   • Resource list parses the plan diff + apply log heuristically;
//     it shows what the deploy TOUCHED, not a full Terraform state.

import { useEffect, useMemo, useState } from "react";
import { Link } from "react-router-dom";
import {
  FileText, Download, Loader2, CheckCircle2, XCircle, Clock,
  Building2, Layers, ShieldCheck, Scale, History, ChevronRight,
  ExternalLink, Trash2, AlertTriangle, Activity, DollarSign, TrendingDown, BookOpen,
} from "lucide-react";
import { Card, CardContent } from "../../components/ui/card";
import { Button } from "../../components/ui/button";
import { Badge } from "../../components/ui/badge";
import { useToast } from "../../components/ui/toast";
import type { Deployment, DeploymentStatus } from "../../lib/api/deployments";
import { listDeployments } from "../../lib/api/deployments";
import type { Approval } from "../../lib/api/approvals";
import { destroyApproval } from "../../lib/api/approvals";
import { useProjects } from "../../lib/projects";
import { buildIacContext, buildCicdContext, scan, type ScanResult } from "../code-quality/scan";
import { generateTerraformFiles } from "../architecture-studio/terraform-gen";
import { estimateCost, buildRecommendations } from "../cost-optimization";
import { downloadDocumentationPack } from "../documentation/zip-pack";

interface Props {
  deployment: Deployment;
  approval: Approval | null;
  /** Extracted from the apply log + plan diff in the parent row. The
   *  parent today extracts `{type, name}` only; `action` is optional
   *  and falls back to "update" in the report when missing. */
  resources: Array<{ action?: string; type: string; name: string }>;
}

export default function DeployReport({ deployment: d, approval, resources }: Props) {
  const projects = useProjects();
  const toast = useToast();
  const [destroyConfirm, setDestroyConfirm] = useState(false);
  const [destroying, setDestroying] = useState(false);
  const [destroyResult, setDestroyResult] = useState<{ id: string; status: string } | null>(null);

  // Resolve project + architecture from the deployment's hints.
  // Architectures live nested under project.environments[].architectures[].
  const project = useMemo(() => d.projectId ? projects.find((p) => p.id === d.projectId) ?? null : null, [d.projectId, projects]);
  const architecture = useMemo(() => {
    if (!d.architectureId) return null;
    for (const p of projects) {
      for (const env of p.environments) {
        const a = env.architectures.find((x) => x.id === d.architectureId);
        if (a) return a;
      }
    }
    return null;
  }, [d.architectureId, projects]);

  // Live scan against the current architecture state. Marked as
  // "view-time" in the report header so the operator knows the
  // freshness story. `arch` is nullable on the Architecture model
  // (some rows are stubs), so we early-return when it's missing.
  const scanResult = useMemo<ScanResult | null>(() => {
    if (!architecture || !project || !architecture.arch) return null;
    try {
      const arch = architecture.arch;
      const tfFiles = generateTerraformFiles(arch, project.cloud, "PROD");
      return scan(buildIacContext(arch, project.cloud), buildCicdContext(project.cloud), tfFiles);
    } catch { return null; }
  }, [architecture, project]);

  // Past deploys for the SAME project so the report becomes a real
  // change log for the architecture, not just a single-row snapshot.
  const [siblingDeploys, setSiblingDeploys] = useState<Deployment[]>([]);
  useEffect(() => {
    if (!d.projectId) return;
    let alive = true;
    listDeployments({ projectId: d.projectId })
      .then((rows) => { if (alive) setSiblingDeploys(rows.filter((r) => r.id !== d.id).slice(0, 10)); })
      .catch(() => { if (alive) setSiblingDeploys([]); });
    return () => { alive = false; };
  }, [d.projectId, d.id]);

  const download = () => {
    const md = renderMarkdown({
      d, approval, resources, scanResult, siblingDeploys,
      project: project ? { name: project.name, cloud: project.cloud } : null,
      architecture: architecture && architecture.arch
        ? { name: architecture.name, arch: architecture.arch }
        : null,
    });
    const blob = new Blob([md], { type: "text/markdown;charset=utf-8" });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = `deploy-${d.id.slice(0, 8)}-${d.architectureId ?? "report"}.md`;
    document.body.appendChild(a); a.click(); a.remove();
    URL.revokeObjectURL(url);
    toast.push({ kind: "success", title: "Report downloaded", body: `${a.download} — paste into your change-management ticket.` });
  };

  return (
    <div className="flex flex-col gap-4">
      {/* Header strip — title + download */}
      <div className="flex items-start justify-between gap-3 flex-wrap">
        <div>
          <div className="flex items-center gap-2 mb-0.5">
            <FileText className="h-4 w-4 text-status-purple" />
            <h3 className="text-sm font-semibold">Deployment report</h3>
            <Badge variant="outline" className="text-[10px]">auto-generated</Badge>
          </div>
          <div className="text-[11px] text-muted-foreground">
            Generated {formatNow()} · pinned to architecture <span className="font-mono">{d.architectureId ?? "—"}</span>
          </div>
        </div>
        <Button size="sm" variant="outline" onClick={download}>
          <Download className="h-3.5 w-3.5" /> Download .md
        </Button>
      </div>

      {/* Section 1 — Summary */}
      <Section icon={CheckCircle2} title="Summary">
        <Grid>
          <KV label="Deploy ID" value={<code className="font-mono text-[11.5px]">{d.id}</code>} />
          <KV label="Status" value={<StatusPill status={d.status} />} />
          <KV label="Action" value={d.actionType} />
          <KV label="Target" value={<code className="font-mono text-[11.5px] break-all">{d.target}</code>} mono />
          <KV label="Severity" value={d.severity} />
          <KV label="Duration" value={d.durationMs ? formatDuration(d.durationMs) : "—"} />
        </Grid>
      </Section>

      {/* Section 2 — Architecture context */}
      <Section icon={Building2} title="Architecture context">
        {!project && !architecture ? (
          <div className="text-xs text-muted-foreground">Project/architecture not resolved — this deploy may be from a sample run or a different workspace.</div>
        ) : (
          <Grid>
            <KV label="Project" value={project?.name ?? "—"} />
            <KV label="Architecture" value={architecture?.name ?? "—"} />
            <KV label="Cloud" value={(project?.cloud ?? "—").toUpperCase()} />
            <KV label="Regions" value={architecture?.arch ? regionList(architecture.arch) : "—"} />
            <KV label="VNets" value={architecture?.arch ? String(architecture.arch.vnets.length) : "—"} />
            <KV label="Services" value={architecture?.arch ? String(architecture.arch.vnets.flatMap((v) => v.subnets.flatMap((s) => s.services)).length) : "—"} />
          </Grid>
        )}
      </Section>

      {/* Section 3 — Live Resources (was: Resources affected)
          Now also surfaces an assumed lifecycle state per resource:
          ALIVE when the source deploy succeeded, GONE when this report
          is for a destroy run that succeeded. Azure portal deep-links
          fall back to a resource-group search when we don't have the
          subscription id on the approval response. */}
      <Section icon={Activity} title={`Live resources (${resources.length})`}>
        {resources.length === 0 ? (
          <div className="text-xs text-muted-foreground italic">No plan-diff resources captured. Run terraform plan + apply through Matrix to populate.</div>
        ) : (
          <>
            <div className="text-[10px] text-muted-foreground mb-1.5 flex items-center gap-1.5">
              {d.status === "SUCCESS" && !/destroy/i.test(d.actionType) && <><span className="h-1.5 w-1.5 rounded-full bg-status-pass" /> Assumed alive — the apply that created them succeeded. For real-time state, refresh from the cloud via a re-apply.</>}
              {d.status === "SUCCESS" && /destroy/i.test(d.actionType) && <><span className="h-1.5 w-1.5 rounded-full bg-muted-foreground" /> Gone — destroy completed successfully.</>}
              {(d.status === "FAILED" || d.status === "TIMEOUT") && <><span className="h-1.5 w-1.5 rounded-full bg-status-warning" /> Partial — some resources may have been created before the failure. Re-fire to reconcile.</>}
            </div>
            <ul className="rounded-md border border-border overflow-hidden">
              {resources.slice(0, 25).map((r, i) => {
                const action = r.action ?? "update";
                const isAlive = d.status === "SUCCESS" && !/destroy/i.test(d.actionType);
                const isGone = d.status === "SUCCESS" && /destroy/i.test(d.actionType);
                const portalUrl = azurePortalSearchUrl(d.target, r.name);
                return (
                  <li key={i} className="flex items-center gap-3 px-3 py-1.5 border-t border-border/60 first:border-t-0 text-xs">
                    <span className={`h-1.5 w-1.5 rounded-full shrink-0 ${isAlive ? "bg-status-pass" : isGone ? "bg-muted-foreground/60" : "bg-status-warning"}`} title={isAlive ? "alive" : isGone ? "destroyed" : "uncertain"} />
                    <Badge variant={(action === "create" ? "pass" : action === "destroy" ? "fail" : "warning") as "pass" | "fail" | "warning"} className="text-[10px] uppercase shrink-0">
                      {action}
                    </Badge>
                    <span className="font-mono text-[11.5px]">{r.type}</span>
                    <span className="text-muted-foreground">·</span>
                    <span className="font-mono text-[11.5px] text-foreground/80 truncate flex-1">{r.name}</span>
                    {portalUrl && (
                      <a href={portalUrl} target="_blank" rel="noreferrer" className="text-[10px] text-status-purple hover:underline inline-flex items-center gap-0.5 shrink-0" title="Open in Azure Portal">
                        <ExternalLink className="h-3 w-3" />
                      </a>
                    )}
                  </li>
                );
              })}
              {resources.length > 25 && (
                <li className="px-3 py-1.5 border-t border-border/60 text-[11px] text-muted-foreground">
                  + {resources.length - 25} more
                </li>
              )}
            </ul>
          </>
        )}
      </Section>

      {/* Section 3b — Lifecycle (Matrix-side controls) */}
      {(d.status === "SUCCESS" || d.status === "FAILED" || d.status === "TIMEOUT") && !/destroy/i.test(d.actionType) && (
        <Section icon={Trash2} title="Lifecycle — manage this deployment">
          <div className="flex items-start gap-3 flex-wrap">
            <div className="flex-1 min-w-0 text-xs text-muted-foreground leading-relaxed">
              <span className="text-foreground font-medium">Owned by Matrix.</span> Need to tear this stack down? Spawn a destroy approval — same Inbox gate, same service principal, same .tf bundle. Operator clicks Approve, executor runs <code className="text-[11px]">terraform destroy</code>.
            </div>
            <div className="flex items-center gap-2 shrink-0">
              {azurePortalRgUrl(d.target) && (
                <a href={azurePortalRgUrl(d.target)!} target="_blank" rel="noreferrer">
                  <Button variant="outline" size="sm">
                    <ExternalLink className="h-3.5 w-3.5" /> Resource group in Azure
                  </Button>
                </a>
              )}
              <Button
                variant="outline"
                size="sm"
                onClick={() => setDestroyConfirm(true)}
                className="border-status-fail/40 text-status-fail hover:bg-status-fail/10"
              >
                <Trash2 className="h-3.5 w-3.5" /> Destroy this deployment
              </Button>
            </div>
          </div>
          {destroyResult && (
            <div className="mt-3 rounded-md border border-status-warning/30 bg-status-warning/5 p-2.5 text-xs">
              <div className="font-medium text-status-warning">Destroy approval created — id <code className="font-mono">{destroyResult.id.slice(0, 12)}</code></div>
              <div className="text-muted-foreground mt-1">Status: <span className="font-mono">{destroyResult.status}</span>. Open the Approval Inbox to review and click Approve — the executor runs <code>terraform destroy</code> only after that.</div>
            </div>
          )}
        </Section>
      )}

      {/* Destroy confirmation modal — minimum 2-click safeguard so the
          button can't be accidentally triggered. The destroy itself is
          ALSO Inbox-gated (the new approval lands as `pending`), so
          even if this modal is bypassed nothing nukes without a human
          decision. Two gates is deliberate — destroy is irreversible. */}
      {destroyConfirm && (
        <DestroyConfirmModal
          target={d.target}
          resourceCount={resources.length}
          busy={destroying}
          onCancel={() => setDestroyConfirm(false)}
          onConfirm={async () => {
            setDestroying(true);
            try {
              const newApproval = await destroyApproval(d.approvalId);
              setDestroyResult({ id: newApproval.id, status: newApproval.status });
              setDestroyConfirm(false);
              toast.push({
                kind: "success",
                title: "Destroy queued",
                body: `Approval ${newApproval.id.slice(0, 8)} pending — review in the Inbox to execute.`,
              });
            } catch (e) {
              const msg = e instanceof Error ? e.message : String(e);
              toast.push({ kind: "error", title: "Couldn't queue destroy", body: msg });
            } finally {
              setDestroying(false);
            }
          }}
        />
      )}

      {/* Section 4 — Quality gate */}
      <Section icon={ShieldCheck} title="Quality gate (view-time scan)">
        {!scanResult ? (
          <div className="text-xs text-muted-foreground italic">Can't recompute — architecture not loaded.</div>
        ) : (
          <>
            <Grid>
              <KV label="Overall" value={<ScorePill v={scanResult.score} />} />
              <KV label="Architecture" value={<ScorePill v={scanResult.iacScore} />} />
              <KV label="Terraform" value={<ScorePill v={scanResult.tfScore} />} />
              <KV label="CI/CD" value={<ScorePill v={scanResult.cicdScore} />} />
              <KV label="Findings" value={`${scanResult.findings.length + scanResult.tfFindings.length}`} />
              <KV label="Blockers" value={`${[...scanResult.findings, ...scanResult.tfFindings].filter((f) => f.severity === "critical" || f.severity === "high").length}`} />
            </Grid>
            <div className="text-[10px] text-muted-foreground mt-2 italic">
              Note: scan runs on the CURRENT architecture state, not the state at deploy time. Capturing the scan into the approval row is a follow-up.
            </div>
          </>
        )}
      </Section>

      {/* Section 4b — Cost summary (Stage 7 auto-estimate) */}
      {architecture?.arch && project && <CostSummarySection arch={architecture.arch} cloud={project.cloud} projectId={project.id} />}

      {/* Section 5 — Governance posture */}
      {scanResult && (
        <Section icon={Scale} title="Compliance posture">
          <ul className="flex flex-col gap-1.5">
            {framworkSummary(scanResult).map((f) => (
              <li key={f.label} className="flex items-center justify-between gap-3 rounded-md border border-border px-2.5 py-1.5">
                <span className="text-xs"><span className="font-medium">{f.label}</span> <span className="text-muted-foreground">· {f.passing}/{f.total} rules</span></span>
                <Badge variant={(f.score >= 85 ? "pass" : f.score >= 70 ? "warning" : "fail") as "pass" | "warning" | "fail"} className="text-[10px]">{f.score}%</Badge>
              </li>
            ))}
          </ul>
        </Section>
      )}

      {/* Section 6 — Approval audit */}
      <Section icon={Clock} title="Approval audit">
        <Timeline d={d} approval={approval} />
      </Section>

      {/* Section 7 — Outcome */}
      {(d.status === "FAILED" || d.status === "TIMEOUT" || d.error) && (
        <Section icon={XCircle} title="Outcome">
          <div className="rounded-md border border-status-fail/30 bg-status-fail/5 p-3 text-xs">
            <div className="text-status-fail font-medium">{d.error?.reason ?? "Deploy did not succeed."}</div>
            {d.error?.fix_action && (
              <div className="text-muted-foreground mt-1"><span className="text-foreground/70 font-medium">Fix:</span> {d.error.fix_action}</div>
            )}
            <div className="text-[10px] text-muted-foreground mt-1.5">Kind: <span className="font-mono">{d.error?.kind ?? "unknown"}</span> · Retryable: {d.error?.retryable === false ? "no" : "yes"}</div>
          </div>
        </Section>
      )}

      {/* Section 8 — Sibling deploys (history for this architecture) */}
      {siblingDeploys.length > 0 && (
        <Section icon={History} title={`Past deploys in this project (${siblingDeploys.length})`}>
          <ul className="rounded-md border border-border overflow-hidden">
            {siblingDeploys.map((s) => (
              <li key={s.id} className="flex items-center gap-3 px-3 py-1.5 border-t border-border/60 first:border-t-0 text-xs">
                <StatusPill status={s.status} />
                <span className="font-mono text-[11.5px] truncate">{s.target}</span>
                <span className="ml-auto text-[10px] text-muted-foreground tabular-nums shrink-0">{formatWhen(s.createdAt)}</span>
              </li>
            ))}
          </ul>
        </Section>
      )}

      {/* Section 9 — Documentation pack (Stage 8 auto-docs) */}
      {project && architecture?.arch && (
        <Section icon={BookOpen} title="Documentation pack">
          <DocPackSection
            projectId={project.id}
            projectName={project.name}
            archName={architecture.name}
            arch={architecture.arch}
            cloud={project.cloud}
            onDownloaded={() => toast.push({ kind: "success", title: "Documentation pack", body: "Combined markdown download started." })}
          />
        </Section>
      )}
    </div>
  );
}

// ── Cost summary section (Stage 7) ─────────────────────────────────
// Lifted into a small component so the IIFE pattern stays out of the
// main JSX. Pure render — the estimator + recs are cheap and run on
// every open of the report (same behaviour as the existing scan).
function CostSummarySection({ arch, cloud, projectId }: { arch: import("../../components/arch-editor/types").NetworkArchitecture; cloud: import("../../components/arch-editor/types").Cloud; projectId: string }) {
  const estimate = useMemo(() => estimateCost(arch, cloud), [arch, cloud]);
  const recs = useMemo(() => buildRecommendations(arch, cloud, estimate), [arch, cloud, estimate]);
  const totalSavings = recs.reduce((s, r) => s + r.monthlySavingsUsd, 0);
  const usd = (n: number) => new Intl.NumberFormat("en-US", { style: "currency", currency: "USD", maximumFractionDigits: 0 }).format(n);
  const byName = new Map<string, { name: string; type: string; total: number }>();
  for (const r of estimate.perResource) {
    const agg = byName.get(r.name) ?? { name: r.name, type: r.type, total: 0 };
    agg.total += r.monthlyUsd;
    byName.set(r.name, agg);
  }
  const top3 = [...byName.values()].sort((a, b) => b.total - a.total).slice(0, 3);
  return (
    <Section icon={DollarSign} title="Cost summary">
      <Grid>
        <KV label="Monthly" value={<span className="font-semibold">{usd(estimate.totalMonthlyUsd)}</span>} />
        <KV label="Annual" value={usd(estimate.totalAnnualUsd)} />
        <KV label="5y TCO" value={usd(estimate.fiveYearTcoUsd)} />
        <KV label="Recommendations" value={`${recs.length}`} />
        <KV label="Potential savings" value={<span className="text-status-pass font-semibold">{usd(totalSavings)}/mo</span>} />
        <KV label="Cloud" value={cloud.toUpperCase()} />
      </Grid>
      {top3.length > 0 && (
        <div className="mt-3">
          <div className="text-[10px] uppercase tracking-wider text-muted-foreground mb-1.5">Top 3 expensive resources</div>
          <ul className="rounded-md border border-border overflow-hidden">
            {top3.map((r) => (
              <li key={r.name} className="flex items-center gap-3 px-3 py-1.5 border-t border-border/60 first:border-t-0 text-xs">
                <TrendingDown className="h-3 w-3 text-status-purple shrink-0" />
                <span className="font-mono text-[11.5px] truncate flex-1">{r.name}</span>
                <span className="text-muted-foreground text-[10.5px] truncate">{r.type}</span>
                <span className="tabular-nums shrink-0">{usd(r.total)}/mo</span>
              </li>
            ))}
          </ul>
        </div>
      )}
      <div className="mt-3 text-[11px]">
        <Link to={`/p/${projectId}/cost`} className="text-status-purple hover:underline inline-flex items-center gap-1">
          Open Cost Optimization <ChevronRight className="h-3 w-3" />
        </Link>
      </div>
    </Section>
  );
}

// ── Documentation pack section (Stage 8) ───────────────────────────
function DocPackSection({ projectId, projectName, archName, arch, cloud, onDownloaded }: {
  projectId: string;
  projectName: string;
  archName: string;
  arch: import("../../components/arch-editor/types").NetworkArchitecture;
  cloud: import("../../components/arch-editor/types").Cloud;
  onDownloaded: () => void;
}) {
  const docTitles = [
    "Knowledge Transfer", "Architecture Diagram", "Network Topology",
    "Security Design", "Operational Runbook", "DR Runbook",
  ];
  return (
    <div className="flex flex-col gap-2">
      <div className="text-xs text-muted-foreground">
        Six auto-generated docs for this architecture. Pack ships as a single combined markdown today; multi-file zip lands when JSZip is wired.
      </div>
      <ul className="rounded-md border border-border overflow-hidden text-xs">
        {docTitles.map((label) => (
          <li key={label} className="flex items-center gap-3 px-3 py-1.5 border-t border-border/60 first:border-t-0">
            <FileText className="h-3 w-3 text-muted-foreground shrink-0" />
            <span className="flex-1 truncate">{label}</span>
          </li>
        ))}
      </ul>
      <div className="flex items-center gap-2 mt-1">
        <Link to={`/p/${projectId}/docs`} className="text-[11px] text-status-purple hover:underline inline-flex items-center gap-1">
          Open Documentation <ChevronRight className="h-3 w-3" />
        </Link>
        <Button
          size="sm"
          variant="outline"
          className="ml-auto shrink-0"
          onClick={() => {
            downloadDocumentationPack({ arch, cloud, projectName, archName });
            onDownloaded();
          }}
        >
          <Download className="h-3.5 w-3.5" /> Download pack
        </Button>
      </div>
    </div>
  );
}

// ── Sub-components ──────────────────────────────────────────────────

function Section({ icon: Icon, title, children }: { icon: typeof FileText; title: string; children: React.ReactNode }) {
  return (
    <Card>
      <CardContent className="p-4 flex flex-col gap-2">
        <div className="flex items-center gap-1.5 text-[11px] uppercase tracking-wider text-muted-foreground">
          <Icon className="h-3.5 w-3.5" />
          {title}
        </div>
        <div>{children}</div>
      </CardContent>
    </Card>
  );
}

function Grid({ children }: { children: React.ReactNode }) {
  return <div className="grid sm:grid-cols-2 lg:grid-cols-3 gap-x-4 gap-y-2">{children}</div>;
}

function KV({ label, value, mono }: { label: string; value: React.ReactNode; mono?: boolean }) {
  return (
    <div>
      <div className="text-[10px] uppercase tracking-wider text-muted-foreground">{label}</div>
      <div className={`text-sm ${mono ? "font-mono text-[12px]" : ""}`}>{value}</div>
    </div>
  );
}

function StatusPill({ status }: { status: DeploymentStatus }) {
  const tone =
    status === "SUCCESS" ? "bg-status-pass/15 text-status-pass" :
    status === "FAILED" || status === "DENIED" ? "bg-status-fail/15 text-status-fail" :
    status === "TIMEOUT" ? "bg-status-warning/15 text-status-warning" :
    status === "RUNNING" || status === "APPROVED" ? "bg-status-info/15 text-status-info" :
    "bg-secondary text-muted-foreground";
  return <span className={`inline-flex items-center px-1.5 py-0.5 rounded text-[10px] uppercase tracking-wider ${tone}`}>{status}</span>;
}

function ScorePill({ v }: { v: number }) {
  const tone = v >= 85 ? "text-status-pass" : v >= 70 ? "text-status-warning" : "text-status-fail";
  return <span className={`font-semibold tabular-nums ${tone}`}>{v}</span>;
}

function Timeline({ d, approval }: { d: Deployment; approval: Approval | null }) {
  const items = [
    { label: "Created",  at: d.createdAt,                    who: d.createdBy ?? approval?.createdBy },
    { label: "Approved", at: d.approvedAt ?? approval?.decidedAt,  who: d.approvedBy ?? approval?.decidedBy },
    { label: "Completed", at: d.completedAt,                 who: undefined as string | undefined },
  ].filter((x) => x.at);
  if (items.length === 0) return <div className="text-xs text-muted-foreground italic">No timeline events recorded.</div>;
  return (
    <ul className="flex flex-col gap-1.5">
      {items.map((x) => (
        <li key={x.label} className="flex items-center gap-3 text-xs">
          <ChevronRight className="h-3 w-3 text-muted-foreground shrink-0" />
          <span className="font-medium w-20 shrink-0">{x.label}</span>
          <span className="font-mono text-[11px] text-foreground/80 tabular-nums">{formatWhen(x.at)}</span>
          {x.who && <span className="text-muted-foreground text-[11px] truncate">by {x.who}</span>}
        </li>
      ))}
      {approval?.comment && (
        <li className="text-[11px] text-muted-foreground italic mt-1">"{approval.comment}"</li>
      )}
    </ul>
  );
}

// ── Markdown rendering ──────────────────────────────────────────────

interface RenderArgs {
  d: Deployment;
  approval: Approval | null;
  resources: Array<{ action?: string; type: string; name: string }>;
  project: { name: string; cloud: string } | null;
  architecture: { name: string; arch: { vnets: Array<{ region: string; subnets: Array<{ services: unknown[] }> }> } } | null;
  scanResult: ScanResult | null;
  siblingDeploys: Deployment[];
}

function renderMarkdown({ d, approval, resources, project, architecture, scanResult, siblingDeploys }: RenderArgs): string {
  const lines: string[] = [];
  const push = (s: string) => lines.push(s);
  push(`# Deployment Report — ${d.actionType}`);
  push("");
  push(`> Auto-generated by Matrix Agentic DevOps on ${new Date().toISOString()}.`);
  push(`> Pinned to architecture \`${d.architectureId ?? "—"}\` in project \`${d.projectId ?? "—"}\`.`);
  push("");
  push("## Summary");
  push("");
  push(`| Field | Value |`);
  push(`|---|---|`);
  push(`| Deploy ID | \`${d.id}\` |`);
  push(`| Status | **${d.status}** |`);
  push(`| Action | ${d.actionType} |`);
  push(`| Target | \`${d.target}\` |`);
  push(`| Severity | ${d.severity} |`);
  push(`| Duration | ${d.durationMs ? formatDuration(d.durationMs) : "—"} |`);
  push("");
  if (project || architecture) {
    push("## Architecture context");
    push("");
    push(`- Project: **${project?.name ?? "—"}**`);
    push(`- Architecture: **${architecture?.name ?? "—"}**`);
    push(`- Cloud: ${(project?.cloud ?? "—").toUpperCase()}`);
    if (architecture) {
      push(`- VNets: ${architecture.arch.vnets.length}`);
      push(`- Regions: ${regionList(architecture.arch)}`);
      push(`- Services: ${architecture.arch.vnets.flatMap((v) => v.subnets.flatMap((s) => s.services)).length}`);
    }
    push("");
  }
  push(`## Resources affected (${resources.length})`);
  push("");
  if (resources.length === 0) {
    push("_No plan-diff resources captured._");
  } else {
    push(`| Action | Type | Name |`);
    push(`|---|---|---|`);
    for (const r of resources.slice(0, 50)) {
      push(`| ${r.action ?? "update"} | \`${r.type}\` | \`${r.name}\` |`);
    }
    if (resources.length > 50) push(`| … | … | + ${resources.length - 50} more |`);
  }
  push("");
  if (scanResult) {
    push("## Quality gate (view-time scan)");
    push("");
    push(`- Overall: **${scanResult.score}** / 100  (grade ${scanResult.grade})`);
    push(`- Architecture: ${scanResult.iacScore}`);
    push(`- Terraform: ${scanResult.tfScore}`);
    push(`- CI/CD: ${scanResult.cicdScore}`);
    push(`- Findings: ${scanResult.findings.length + scanResult.tfFindings.length}`);
    const blockers = [...scanResult.findings, ...scanResult.tfFindings].filter((f) => f.severity === "critical" || f.severity === "high");
    push(`- Blockers (critical/high): ${blockers.length}`);
    push("");
    if (blockers.length > 0) {
      push("### Blocking findings");
      push("");
      for (const f of blockers.slice(0, 20)) {
        push(`- **[${f.severity.toUpperCase()}]** \`${f.ruleId}\` — ${f.title}`);
        const fileBearing = f as Partial<{ file: string; line: number }>;
        if (fileBearing.file && fileBearing.line) push(`  - ${fileBearing.file}:${fileBearing.line}`);
      }
      push("");
    }
    push("> Note: scan runs on the CURRENT architecture state, not the state at deploy time.");
    push("");
    push("## Compliance posture");
    push("");
    for (const fp of framworkSummary(scanResult)) {
      push(`- ${fp.label}: **${fp.score}%** (${fp.passing}/${fp.total} rules)`);
    }
    push("");
  }
  push("## Approval audit");
  push("");
  push(`- Created: ${formatWhen(d.createdAt)} by ${d.createdBy ?? approval?.createdBy ?? "—"}`);
  if (d.approvedAt) push(`- Approved: ${formatWhen(d.approvedAt)} by ${d.approvedBy ?? approval?.decidedBy ?? "—"}`);
  if (d.completedAt) push(`- Completed: ${formatWhen(d.completedAt)}`);
  if (approval?.comment) push(`- Comment: _"${approval.comment}"_`);
  push("");
  if (d.error) {
    push("## Outcome");
    push("");
    push(`- **${d.error.reason}**`);
    push(`- Fix: ${d.error.fix_action}`);
    push(`- Kind: \`${d.error.kind}\` · Retryable: ${d.error.retryable === false ? "no" : "yes"}`);
    push("");
  }
  if (approval?.execution?.lines && approval.execution.lines.length > 0) {
    push("## Apply log (last 50 lines)");
    push("");
    push("```");
    for (const ln of approval.execution.lines.slice(-50)) push(ln);
    push("```");
    push("");
  }
  if (siblingDeploys.length > 0) {
    push(`## Past deploys in this project (${siblingDeploys.length})`);
    push("");
    push(`| Status | Target | When |`);
    push(`|---|---|---|`);
    for (const s of siblingDeploys) {
      push(`| ${s.status} | \`${s.target}\` | ${formatWhen(s.createdAt)} |`);
    }
    push("");
  }
  push("---");
  push("");
  push("_Generated by Matrix Agentic DevOps · save this report alongside your change-management ticket for audit._");
  return lines.join("\n");
}

// ── Helpers ─────────────────────────────────────────────────────────

function regionList(arch: { vnets: Array<{ region: string }> }): string {
  const set = new Set(arch.vnets.map((v) => v.region).filter(Boolean));
  return set.size === 0 ? "—" : [...set].join(", ");
}

const FRAMEWORK_BUCKETS = [
  { label: "CIS", match: /\bCIS\b/i },
  { label: "PCI-DSS", match: /PCI/i },
  { label: "SOC 2", match: /SOC|Change Management|Operational Excellence/i },
  { label: "Azure CAF", match: /CAF|Well-Architected/i },
  { label: "Supply chain", match: /SLSA|Supply Chain|Terraform.*Best/i },
  { label: "FinOps", match: /FinOps/i },
];

function framworkSummary(result: ScanResult): Array<{ label: string; passing: number; total: number; score: number }> {
  const allFindings = [...result.findings, ...result.tfFindings, ...result.passes];
  return FRAMEWORK_BUCKETS.map((b) => {
    const matched = allFindings.filter((f) => b.match.test(f.framework));
    const total = matched.length;
    if (total === 0) return { label: b.label, passing: 0, total: 0, score: 100 };
    const passing = matched.filter((f) => f.status === "pass").length;
    return { label: b.label, passing, total, score: Math.round((passing / total) * 100) };
  }).filter((f) => f.total > 0);
}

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

function formatNow(): string {
  return new Date().toLocaleString();
}

function formatDuration(ms: number): string {
  if (ms < 1000) return `${ms}ms`;
  const s = Math.round(ms / 1000);
  if (s < 60) return `${s}s`;
  const m = Math.floor(s / 60);
  const rs = s % 60;
  return `${m}m ${rs}s`;
}

// ── Azure Portal URL helpers ─────────────────────────────────────────
//
// We don't have the subscription id on the approval response yet (it's
// in raw_args.sp_credentials but not exposed on /api/approvals). So
// these helpers do the best they can with just the `target` field —
// usually the resource group name. The fallback is Azure's global
// search, which lands the operator on the right RG in one click.

function extractRgName(target: string): string | null {
  if (!target) return null;
  // Common patterns:
  //   "rg-prod-data" → "rg-prod-data"
  //   "<sub>/rg-prod-data" → "rg-prod-data"
  //   "eastus / rg-prod-data" → "rg-prod-data"
  const parts = target.split(/[\/\s·]+/).map((s) => s.trim()).filter(Boolean);
  // Pick the segment that looks like a resource group name
  // (Azure RG names: 1-90 chars, alnum + hyphen/underscore/period).
  const rg = parts.reverse().find((p) => /^[a-zA-Z][\w.-]{0,89}$/.test(p));
  return rg ?? null;
}

function azurePortalRgUrl(target: string): string | null {
  const rg = extractRgName(target);
  if (!rg) return null;
  // Search-by-name URL — lands on the resource group when there's a
  // unique match across the operator's subscriptions. No sub id needed.
  return `https://portal.azure.com/#blade/HubsExtension/BrowseResourceGroups/searchText/${encodeURIComponent(rg)}`;
}

function azurePortalSearchUrl(target: string, resourceName: string): string | null {
  if (!resourceName) return null;
  // Per-resource search — same idea as the RG link. Lands the
  // operator on the matching resource in their portal.
  return `https://portal.azure.com/#blade/Microsoft_Azure_Resources/AllResourcesBladeV2/searchText/${encodeURIComponent(resourceName)}`;
}

// ── Destroy confirmation modal ──────────────────────────────────────

function DestroyConfirmModal({
  target, resourceCount, busy, onCancel, onConfirm,
}: {
  target: string;
  resourceCount: number;
  busy: boolean;
  onCancel: () => void;
  onConfirm: () => void;
}) {
  const [typed, setTyped] = useState("");
  const expected = "destroy";
  const matches = typed.trim().toLowerCase() === expected;
  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/50 backdrop-blur-sm p-4" onClick={onCancel}>
      <div
        className="bg-card border border-status-fail/40 rounded-xl max-w-md w-full p-5 shadow-2xl flex flex-col gap-4"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="flex items-start gap-3">
          <div className="h-10 w-10 rounded-md bg-status-fail/15 inline-flex items-center justify-center shrink-0">
            <AlertTriangle className="h-5 w-5 text-status-fail" />
          </div>
          <div className="min-w-0">
            <h3 className="text-sm font-semibold">Destroy this deployment?</h3>
            <p className="text-xs text-muted-foreground mt-1 leading-relaxed">
              Matrix will spawn a destroy-only approval. After you approve it in the inbox, the executor runs <code className="text-[11px] font-mono">terraform destroy -auto-approve</code> against the same .tf bundle and service principal. <span className="text-status-fail font-medium">This deletes ~{resourceCount} resource{resourceCount === 1 ? "" : "s"} in Azure.</span>
            </p>
          </div>
        </div>
        <div className="rounded-md bg-secondary/40 p-2.5">
          <div className="text-[10px] uppercase tracking-wider text-muted-foreground">Target</div>
          <div className="font-mono text-xs mt-0.5 break-all">{target}</div>
        </div>
        <div>
          <label className="text-[11px] text-muted-foreground">
            Type <code className="font-mono text-foreground">destroy</code> to confirm:
          </label>
          <input
            type="text"
            value={typed}
            onChange={(e) => setTyped(e.target.value)}
            autoFocus
            className="mt-1 w-full bg-background border border-border rounded-md px-2.5 py-1.5 text-sm font-mono focus:outline-none focus:border-status-fail/60"
            placeholder="destroy"
          />
        </div>
        <div className="text-[10px] text-muted-foreground italic">
          Two gates protect you: this confirmation, and the Approval Inbox decision after. Even if this modal is bypassed, the destroy waits for a human Approve click.
        </div>
        <div className="flex items-center justify-end gap-2">
          <Button variant="ghost" size="sm" onClick={onCancel} disabled={busy}>Cancel</Button>
          <Button
            size="sm"
            onClick={onConfirm}
            disabled={!matches || busy}
            className="bg-status-fail text-white hover:bg-status-fail/90 disabled:opacity-50"
          >
            {busy ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <Trash2 className="h-3.5 w-3.5" />}
            Queue destroy
          </Button>
        </div>
      </div>
    </div>
  );
}
