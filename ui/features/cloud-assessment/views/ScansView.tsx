// Scans view — kick off a new scan + browse history.
//
// Phase 2 is sync: clicking "Run scan" blocks for a moment, the
// backend (Azure SDK in `live` mode, mock fixture in `mock` mode)
// produces the inventory, and we hand the user a "Open in Studio"
// link to immediately see the projected NetworkArchitecture.
import { useEffect, useState } from "react";
import { useNavigate } from "react-router-dom";
import {
  ScanLine, Play, RefreshCw, ExternalLink, Loader2, AlertTriangle, CheckCircle2,
  Boxes, Network, ArrowRight,
} from "lucide-react";
import { Card, CardContent } from "../../../components/ui/card";
import { Button } from "../../../components/ui/button";
import { Badge } from "../../../components/ui/badge";
import { useToast } from "../../../components/ui/toast";
import {
  listConnections, createScan, listScans, getInventory,
} from "../../../lib/api/cloud-connect";
import {
  useActiveProject, useProjectPath, addArchitecture, setActiveArch,
  type Project,
} from "../../../lib/projects";
import { pushNotification } from "../../notifications/notifications-store";
import { projectScanToArchitecture } from "../scan-to-arch";
import type { ConnectionInfo, ScanStatusInfo } from "../cloud-assessment-types";
import { EmptyState } from "../../../components/ui/empty-state";

export function ScansView() {
  const navigate = useNavigate();
  const toast = useToast();
  const pp = useProjectPath();
  const activeProject = useActiveProject();
  // Per-project cloud-connect scope — URL is the source of truth.
  const projectId = activeProject?.id ?? "";
  const [connections, setConnections] = useState<ConnectionInfo[]>([]);
  const [scans, setScans] = useState<ScanStatusInfo[]>([]);
  const [loading, setLoading] = useState(true);
  const [selected, setSelected] = useState<Set<string>>(new Set());
  const [running, setRunning] = useState(false);
  const [openingScan, setOpeningScan] = useState<string | null>(null);

  const refresh = async () => {
    if (!projectId) return;
    setLoading(true);
    try {
      const [cs, ss] = await Promise.all([listConnections(projectId), listScans(projectId)]);
      setConnections(cs.connections);
      setScans(ss);
      // Auto-select all "connected" connections so the user can
      // run a scan with one click.
      setSelected((cur) => {
        if (cur.size > 0) return cur;
        const next = new Set<string>();
        for (const c of cs.connections) if (c.status === "connected") next.add(c.id);
        return next;
      });
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => { void refresh(); }, [projectId]); // eslint-disable-line react-hooks/exhaustive-deps

  const toggle = (id: string) => {
    setSelected((cur) => {
      const next = new Set(cur);
      next.has(id) ? next.delete(id) : next.add(id);
      return next;
    });
  };

  const onRun = async () => {
    if (selected.size === 0) {
      toast.push({ kind: "info", title: "Pick at least one connection", body: "Select the cloud accounts to include in the scan." });
      return;
    }
    setRunning(true);
    try {
      const status = await createScan(projectId, { connection_ids: Array.from(selected) });
      setScans((cur) => [status, ...cur]);
      pushNotification({
        channel: "ai",
        title: "Cloud scan complete",
        body: `${status.resource_count} resources from ${status.connection_ids.length} connection${status.connection_ids.length === 1 ? "" : "s"}.`,
        link: "/cloud-assessment",
      });
      toast.push({ kind: "success", title: "Scan complete", body: `${status.resource_count} resources discovered. Open the Inventory tab or click 'Open in Studio'.` });
    } catch (err) {
      toast.push({ kind: "error", title: "Scan failed", body: err instanceof Error ? err.message : "Unknown error." });
    } finally {
      setRunning(false);
    }
  };

  const onOpenInStudio = async (scan: ScanStatusInfo) => {
    if (!activeProject) {
      toast.push({ kind: "info", title: "Pick a project first", body: "Architectures live under a project. Set the active project in the topbar." });
      return;
    }
    setOpeningScan(scan.id);
    try {
      const inv = await getInventory(projectId, scan.id);
      const arch = projectScanToArchitecture(inv.resources);
      const env = activeProject.environments[0];
      if (!env) throw new Error("Active project has no environments yet.");
      const created = addArchitecture(activeProject.id, env.id, archNameForScan(scan, activeProject), {
        arch,
        prompt: `Discovered from cloud scan ${scan.id} on ${new Date(scan.started_at).toLocaleString()}.`,
      });
      setActiveArch(activeProject.id, env.id, created.id);
      toast.push({ kind: "success", title: "Opened in Studio", body: `Architecture "${created.name}" created on ${activeProject.name} / ${env.name}.` });
      navigate(pp("architecture"));
    } catch (err) {
      toast.push({ kind: "error", title: "Couldn't open in Studio", body: err instanceof Error ? err.message : "Unknown error." });
    } finally {
      setOpeningScan(null);
    }
  };

  return (
    <div className="flex flex-col gap-5 max-w-5xl">
      {/* Header */}
      <div className="flex items-start gap-3">
        <div className="h-10 w-10 rounded-md bg-status-purple/10 text-status-purple flex items-center justify-center shrink-0">
          <ScanLine className="h-5 w-5" />
        </div>
        <div className="flex-1 min-w-0">
          <h1 className="text-xl font-semibold tracking-tight">Cloud scans</h1>
          <p className="text-xs text-muted-foreground mt-0.5">
            Run a read-only inventory scan across your connected clouds. Phase 2 ships the Azure scanner; AWS lands Phase 3.
          </p>
        </div>
        <Button size="sm" variant="outline" onClick={() => void refresh()} title="Refresh"><RefreshCw className="h-3 w-3" /></Button>
      </div>

      {/* Run-a-scan card */}
      <Card><CardContent className="p-4 flex flex-col gap-3">
        <div className="flex items-center gap-2">
          <Play className="h-4 w-4 text-status-purple" />
          <h2 className="text-sm font-semibold flex-1">Run a new scan</h2>
        </div>
        {loading && <div className="text-xs text-muted-foreground inline-flex items-center gap-1.5"><Loader2 className="h-3 w-3 animate-spin" /> Loading connections…</div>}
        {!loading && connections.length === 0 && (
          <div className="text-xs text-muted-foreground inline-flex items-center gap-1.5">
            <AlertTriangle className="h-3 w-3 text-status-warning" /> Connect at least one cloud first — see the <span className="font-medium">Connections</span> tab.
          </div>
        )}
        {!loading && connections.length > 0 && (
          <>
            <div className="grid sm:grid-cols-2 gap-2">
              {connections.map((c) => {
                const on = selected.has(c.id);
                const disabled = c.status !== "connected";
                return (
                  <button
                    key={c.id}
                    onClick={() => !disabled && toggle(c.id)}
                    disabled={disabled}
                    title={disabled ? "Test the connection first" : ""}
                    className={`text-left rounded-md border px-3 py-2 text-xs flex items-center gap-2 transition-colors ${disabled ? "opacity-50 cursor-not-allowed border-border" : on ? "border-status-purple bg-status-purple/10" : "border-border hover:border-status-purple/40"}`}
                  >
                    <input type="checkbox" checked={on} disabled={disabled} readOnly className="shrink-0" />
                    <span className="font-medium truncate flex-1">{c.label}</span>
                    <Badge variant={c.status === "connected" ? "pass" : "warning"} className="text-[10px]">{c.cloud}</Badge>
                  </button>
                );
              })}
            </div>
            <div className="flex items-center gap-2">
              <Button onClick={onRun} disabled={running || selected.size === 0} className="bg-status-purple hover:bg-status-purple/90 text-white">
                {running ? <><Loader2 className="h-3.5 w-3.5 mr-2 animate-spin" /> Scanning…</> : <><ScanLine className="h-3.5 w-3.5 mr-2" /> Scan {selected.size} connection{selected.size === 1 ? "" : "s"}</>}
              </Button>
              <span className="text-[11px] text-muted-foreground">Read-only · synchronous in v1 · scope is the connection's full subscription/account.</span>
            </div>
          </>
        )}
      </CardContent></Card>

      {/* History */}
      <div>
        <h2 className="text-[10px] uppercase tracking-wider text-muted-foreground mb-2">Scan history · {scans.length}</h2>
        {scans.length === 0 ? (
          <Card>
            <CardContent>
              <EmptyState
                icon={ScanLine}
                title="No scans yet"
                description="Pick a connection above and run a scan — we'll inventory the live cloud + grade risk, cost, and compliance."
                compact
              />
            </CardContent>
          </Card>
        ) : (
          <div className="flex flex-col gap-2">
            {scans.map((s) => (
              <Card key={s.id}><CardContent className="p-3 flex items-start gap-3">
                <div className="h-8 w-8 rounded-md bg-status-pass/10 text-status-pass flex items-center justify-center shrink-0">
                  <CheckCircle2 className="h-4 w-4" />
                </div>
                <div className="flex-1 min-w-0">
                  <div className="flex items-center gap-2 flex-wrap">
                    <span className="font-medium text-sm font-mono">{s.id}</span>
                    <Badge variant={s.status === "done" ? "pass" : s.status === "failed" ? "fail" : "warning"} className="text-[10px]">{s.status}</Badge>
                    <span className="text-[11px] text-muted-foreground inline-flex items-center gap-1"><Boxes className="h-3 w-3" /> {s.resource_count} resources</span>
                    <span className="text-[11px] text-muted-foreground">·</span>
                    <span className="text-[11px] text-muted-foreground">{new Date(s.started_at).toLocaleString()}</span>
                  </div>
                  {s.detail && <div className="text-[11px] text-muted-foreground mt-0.5 italic">{s.detail}</div>}
                </div>
                <div className="shrink-0 flex items-center gap-1">
                  <Button size="sm" variant="outline" onClick={() => void onOpenInStudio(s)} disabled={openingScan === s.id || s.resource_count === 0}>
                    {openingScan === s.id ? <Loader2 className="h-3 w-3 animate-spin" /> : <Network className="h-3 w-3" />}
                    Open in Studio
                  </Button>
                </div>
              </CardContent></Card>
            ))}
          </div>
        )}
      </div>

      {/* Cross-link */}
      <Card><CardContent className="p-3 flex items-center gap-3">
        <Boxes className="h-4 w-4 text-status-purple shrink-0" />
        <div className="text-xs flex-1">Every scan's inventory is browsable in the <span className="font-medium">Inventory</span> tab — grouped by cloud → region → kind.</div>
        <Button size="sm" variant="ghost" onClick={() => navigate(`/cloud-assessment?tab=inventory`)} className="inline-flex items-center gap-1">
          View inventory <ArrowRight className="h-3 w-3" />
        </Button>
      </CardContent></Card>
    </div>
  );
}

function archNameForScan(scan: ScanStatusInfo, project: Project): string {
  const base = `Cloud scan ${new Date(scan.started_at).toLocaleDateString()}`;
  const existing = project.environments.flatMap((e) => e.architectures.map((a) => a.name));
  if (!existing.includes(base)) return base;
  let n = 2;
  while (existing.includes(`${base} (${n})`)) n++;
  return `${base} (${n})`;
}
