// Terraform Imports view — Phase 5.
//
// Picks a scan + (optional) resource subset → POST /imports → renders
// the generated bundle inline → "Open in Composer" stages it through
// the existing Studio-publish bridge so the user lands in the Monaco
// editor with the import blocks + resource stubs ready to edit.
//
// Same staged-bundle store the Studio publishes into, so the Composer
// renders this bundle identically to a Publish-from-Studio run.
import { useEffect, useMemo, useState } from "react";
import { useNavigate, useParams } from "react-router-dom";
import {
  FileCode, RefreshCw, Loader2, CheckSquare, Square, Sparkles,
  ExternalLink, AlertTriangle, FileText, Folder, Download,
} from "lucide-react";
import { Card, CardContent } from "../../../components/ui/card";
import { Badge } from "../../../components/ui/badge";
import { Button } from "../../../components/ui/button";
import { Input } from "../../../components/ui/input";
import { CodeViewer } from "../../../components/ui/code-viewer";
import { useToast } from "../../../components/ui/toast";
import { listScans, getInventory, generateImports } from "../../../lib/api/cloud-connect";
import { setStagedIacBundle } from "../../../lib/api/infra-composer";
import { useActiveProject, useProjectPath } from "../../../lib/projects";
import { pushNotification } from "../../notifications/notifications-store";
import type {
  ScanStatusInfo, DiscoveredResource, ImportBundle, ImportBundleFile,
} from "../cloud-assessment-types";

export function ImportsView() {
  const navigate = useNavigate();
  const toast = useToast();
  const pp = useProjectPath();
  const activeProject = useActiveProject();
  const { projectId = "" } = useParams<{ projectId: string }>();
  const [scans, setScans] = useState<ScanStatusInfo[]>([]);
  const [activeScanId, setActiveScanId] = useState<string | null>(null);
  const [inventory, setInventory] = useState<DiscoveredResource[]>([]);
  const [picked, setPicked] = useState<Set<string>>(new Set());
  const [bundle, setBundle] = useState<ImportBundle | null>(null);
  const [activeFile, setActiveFile] = useState<string | null>(null);
  const [query, setQuery] = useState("");
  const [loading, setLoading] = useState(true);
  const [generating, setGenerating] = useState(false);

  useEffect(() => {
    if (!projectId) return;
    let cancelled = false;
    (async () => {
      setLoading(true);
      try {
        const ss = await listScans(projectId);
        if (cancelled) return;
        setScans(ss);
        const auto = ss[0];
        if (auto) {
          setActiveScanId(auto.id);
          const inv = await getInventory(projectId, auto.id);
          if (!cancelled) {
            setInventory(inv.resources);
            setPicked(new Set(inv.resources.map((r) => r.id)));
          }
        }
      } finally {
        if (!cancelled) setLoading(false);
      }
    })();
    return () => { cancelled = true; };
  }, [projectId]);

  const pickScan = async (id: string) => {
    setActiveScanId(id);
    setBundle(null);
    setActiveFile(null);
    setLoading(true);
    try {
      const inv = await getInventory(projectId, id);
      setInventory(inv.resources);
      setPicked(new Set(inv.resources.map((r) => r.id)));
    } finally {
      setLoading(false);
    }
  };

  const filtered = useMemo(() => {
    if (!query.trim()) return inventory;
    const q = query.toLowerCase();
    return inventory.filter((r) => r.name.toLowerCase().includes(q) || r.kind.toLowerCase().includes(q));
  }, [inventory, query]);

  const toggleOne = (id: string) =>
    setPicked((cur) => {
      const next = new Set(cur);
      next.has(id) ? next.delete(id) : next.add(id);
      return next;
    });

  const toggleAll = () => {
    if (picked.size === filtered.length) setPicked(new Set());
    else setPicked(new Set(filtered.map((r) => r.id)));
  };

  const onGenerate = async () => {
    if (!activeScanId || picked.size === 0) {
      toast.push({ kind: "info", title: "Pick at least one resource", body: "Tick the resources you want to codify." });
      return;
    }
    setGenerating(true);
    try {
      const b = await generateImports(projectId, activeScanId, Array.from(picked));
      setBundle(b);
      setActiveFile(b.primary);
      toast.push({ kind: "success", title: "Bundle generated", body: `${b.resource_count} resources across ${b.files.length} file${b.files.length === 1 ? "" : "s"}.` });
    } catch (err) {
      toast.push({ kind: "error", title: "Generate failed", body: err instanceof Error ? err.message : "Unknown error." });
    } finally {
      setGenerating(false);
    }
  };

  const onOpenInComposer = () => {
    if (!bundle) return;
    if (!activeProject) {
      toast.push({ kind: "info", title: "Pick a project first", body: "The Composer stages bundles under the active project." });
      return;
    }
    const env = activeProject.environments[0];
    if (!env) {
      toast.push({ kind: "error", title: "No environment", body: "The active project has no environments yet." });
      return;
    }
    // Same staged-bundle shape the Studio publish flow uses; the
    // Composer reads it directly.
    setStagedIacBundle({
      files: bundle.files.map((f) => ({ path: f.path, content: f.content, language: f.language })),
      format: "terraform",
      archRef: {
        projectId: activeProject.id,
        environmentId: env.id,
        architectureId: "from-cloud-scan",
        projectName: activeProject.name,
        architectureName: `Cloud-import ${new Date().toLocaleDateString()}`,
        cloud: activeProject.cloud,
      },
    });
    pushNotification({
      channel: "ai",
      title: "Terraform import bundle staged",
      body: `${bundle.resource_count} resources codified — open in Composer to review.`,
      link: "/infrastructure",
    });
    toast.push({ kind: "success", title: "Bundle staged", body: "Composer will pick it up on landing." });
    navigate(pp("infrastructure"));
  };

  const downloadAll = () => {
    if (!bundle) return;
    for (const [i, f] of bundle.files.entries()) {
      setTimeout(() => {
        const blob = new Blob([f.content], { type: "text/plain" });
        const url = URL.createObjectURL(blob);
        const a = document.createElement("a");
        a.href = url;
        a.download = f.path.replace(/\//g, "__");
        a.click();
        URL.revokeObjectURL(url);
      }, i * 100);
    }
  };

  const active = activeScanId ? scans.find((s) => s.id === activeScanId) : null;
  const file = bundle?.files.find((f) => f.path === activeFile) ?? bundle?.files[0];

  return (
    <div className="flex flex-col gap-5 max-w-6xl">
      {/* Header */}
      <div className="flex items-start gap-3">
        <div className="h-10 w-10 rounded-md bg-status-purple/10 text-status-purple flex items-center justify-center shrink-0">
          <FileCode className="h-5 w-5" />
        </div>
        <div className="flex-1 min-w-0">
          <h1 className="text-xl font-semibold tracking-tight">ClickOps → Terraform imports</h1>
          <p className="text-xs text-muted-foreground mt-0.5">
            Pick the discovered resources you want to codify. MATRIX emits modern <code className="font-mono">import {`{ to = ..., id = ... }`}</code> blocks + matching resource stubs grouped into network / compute / data / security modules. One-click handoff to the Infrastructure Composer's Monaco editor — same staged-bundle bridge the Studio uses.
          </p>
        </div>
      </div>

      {/* Scan picker */}
      <Card><CardContent className="p-3 flex items-center gap-3 flex-wrap">
        <span className="text-[10px] uppercase tracking-wider text-muted-foreground">Scan</span>
        {loading && !active ? (
          <Loader2 className="h-3 w-3 animate-spin text-muted-foreground" />
        ) : scans.length === 0 ? (
          <span className="text-xs text-muted-foreground">No scans yet — run one in the <span className="font-medium">Scans</span> tab.</span>
        ) : (
          <select
            value={activeScanId ?? ""}
            onChange={(e) => void pickScan(e.target.value)}
            className="rounded-md border border-border bg-background px-2 py-1 text-xs font-mono"
          >
            {scans.map((s) => (
              <option key={s.id} value={s.id}>{s.id} · {new Date(s.started_at).toLocaleString()} · {s.resource_count} resources</option>
            ))}
          </select>
        )}
        <div className="flex-1" />
        {active && <Badge variant="outline" className="text-[10px]">{picked.size} of {inventory.length} picked</Badge>}
      </CardContent></Card>

      {!active ? null : (
        <div className="grid lg:grid-cols-[360px,1fr] gap-4 min-h-0">
          {/* Resource picker */}
          <div className="flex flex-col gap-2 min-h-0">
            <div className="flex items-center gap-2">
              <div className="relative flex-1">
                <Input value={query} onChange={(e) => setQuery(e.target.value)} placeholder="Search resources…" className="text-sm" />
              </div>
              <Button size="sm" variant="ghost" onClick={toggleAll} title="Toggle all">
                {picked.size === filtered.length && filtered.length > 0 ? <CheckSquare className="h-3.5 w-3.5" /> : <Square className="h-3.5 w-3.5" />}
              </Button>
            </div>
            <Card className="flex-1 min-h-0"><CardContent className="p-0 max-h-[60vh] overflow-y-auto">
              {filtered.length === 0 && <div className="p-4 text-xs text-muted-foreground text-center">No resources match.</div>}
              {filtered.map((r) => {
                const on = picked.has(r.id);
                return (
                  <button key={r.id} onClick={() => toggleOne(r.id)} className="w-full text-left px-3 py-2 border-b border-border/60 hover:bg-secondary/30 flex items-center gap-2.5">
                    {on ? <CheckSquare className="h-3.5 w-3.5 text-status-purple shrink-0" /> : <Square className="h-3.5 w-3.5 text-muted-foreground shrink-0" />}
                    <div className="min-w-0 flex-1">
                      <div className="text-xs font-medium truncate">{r.name}</div>
                      <div className="text-[10px] font-mono text-muted-foreground truncate">{r.kind}</div>
                    </div>
                    <Badge variant="outline" className="text-[10px]">{r.cloud}</Badge>
                  </button>
                );
              })}
            </CardContent></Card>
            <Button onClick={onGenerate} disabled={generating || picked.size === 0} className="bg-status-purple hover:bg-status-purple/90 text-white">
              {generating
                ? <><Loader2 className="h-3.5 w-3.5 mr-2 animate-spin" /> Generating…</>
                : <><Sparkles className="h-3.5 w-3.5 mr-2" /> Generate {picked.size} resource{picked.size === 1 ? "" : "s"}</>}
            </Button>
          </div>

          {/* Bundle preview */}
          <div className="flex flex-col gap-3 min-h-0">
            {!bundle ? (
              <Card><CardContent className="p-6 flex flex-col items-center text-center gap-2">
                <FileCode className="h-8 w-8 text-muted-foreground" />
                <div className="font-medium text-sm">Bundle preview</div>
                <p className="text-xs text-muted-foreground max-w-md">Pick resources on the left and click <span className="font-medium">Generate</span>. We'll show the full Terraform bundle here before you stage it into the Composer.</p>
              </CardContent></Card>
            ) : (
              <>
                {/* Toolbar */}
                <div className="flex items-center gap-2 flex-wrap">
                  <Badge variant="pass" className="text-[10px]">{bundle.resource_count} codified</Badge>
                  <Badge variant="outline" className="text-[10px]">{bundle.files.length} files</Badge>
                  <div className="flex-1" />
                  <Button size="sm" variant="outline" onClick={downloadAll}><Download className="h-3 w-3" /> Download all</Button>
                  <Button size="sm" onClick={onOpenInComposer}><ExternalLink className="h-3 w-3" /> Open in Composer</Button>
                </div>
                {bundle.notes && (
                  <div className="rounded-md border border-status-warning/40 bg-status-warning/5 p-2.5 text-[11px] inline-flex items-start gap-1.5">
                    <AlertTriangle className="h-3.5 w-3.5 text-status-warning shrink-0 mt-0.5" />
                    <div>{bundle.notes}</div>
                  </div>
                )}
                {/* File browser + content */}
                <Card className="flex-1 min-h-0"><CardContent className="p-0 flex min-h-0 h-full">
                  <div className="w-48 shrink-0 border-r border-border py-2 overflow-y-auto">
                    <div className="px-3 py-1.5 text-[10px] uppercase tracking-wider text-muted-foreground inline-flex items-center gap-1"><Folder className="h-3 w-3" /> Bundle</div>
                    {bundle.files.map((f) => (
                      <button
                        key={f.path}
                        onClick={() => setActiveFile(f.path)}
                        className={`w-full text-left px-3 py-1 text-[11px] font-mono flex items-center gap-1.5 ${f.path === (file?.path ?? "") ? "bg-secondary text-foreground" : "text-muted-foreground hover:text-foreground"}`}
                      >
                        <FileText className="h-3 w-3 shrink-0 opacity-60" />
                        <span className="truncate">{f.path}</span>
                      </button>
                    ))}
                  </div>
                  <div className="flex-1 min-w-0 p-3">
                    {file && <CodeViewer code={file.content} language={file.language} filename={file.path} maxHeight={520} />}
                  </div>
                </CardContent></Card>
              </>
            )}
          </div>
        </div>
      )}
    </div>
  );
}
