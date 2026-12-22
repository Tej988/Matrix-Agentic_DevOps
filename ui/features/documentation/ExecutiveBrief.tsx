// Executive Brief — ONE professional document combining everything we
// know about the active project: the user's brief, the AI-generated
// plan, the architecture (rendered Mermaid, not raw text), the
// network topology, code quality posture, cost estimate, recent
// deployments, compliance posture, and DR readiness.
//
// This is the leadership-facing surface. The six individual docs
// (Knowledge Transfer / Diagram / Topology / Security / Ops / DR)
// remain available as deep-dive tabs, but the Brief is now the
// default landing — it's what the customer would actually share with
// a CIO / a steering committee / an auditor.
//
// Print CSS lets the user save as PDF via the browser's native
// "Print → Save as PDF" flow. A future pass adds real PDF / PPT
// export (jsPDF / pptxgenjs); for tomorrow's leadership demo the
// browser print path is honest and works.
import { useEffect, useMemo, useState } from "react";
import { Download, Loader2 } from "lucide-react";
import { Button } from "../../components/ui/button";
import { useToast } from "../../components/ui/toast";
import { useActiveArchitecture } from "../../lib/projects";
import { listDeployments, type Deployment } from "../../lib/api/deployments";
import { buildIacContext, buildCicdContext, scan, type ScanResult } from "../code-quality/scan";
import { generateTerraformFiles } from "../architecture-studio/terraform-gen";
import { estimateCost, buildRecommendations, type CostEstimate, type Recommendation } from "../cost-optimization";
import { loadPolicyOverrides } from "../governance/policy-store";
import type { NetworkArchitecture, Cloud } from "../../components/arch-editor/types";
import { downloadDocumentationPack } from "./zip-pack";
import {
  buildBriefHtml,
  openPdfWindow,
  writePdfToWindow,
  downloadHtmlReport,
  briefFilename,
} from "./printable-brief";
import { archToSvgDataUrl } from "./arch-to-svg";
import { snapshotCanvasSvg } from "./canvas-snapshot";
import CanvasPreview from "./CanvasPreview";

interface Props {
  arch: NetworkArchitecture;
  cloud: Cloud;
  projectName: string;
  archName: string;
}

export default function ExecutiveBrief({ arch, cloud, projectName, archName }: Props) {
  const sel = useActiveArchitecture();
  const toast = useToast();

  const project = sel?.project;
  const objective = project?.plan?.objective?.trim() || sel?.architecture.prompt?.trim() || "";

  // Live data — all the modules' engines, called directly. The Brief
  // is a read-aggregator; it doesn't fetch from a "report" endpoint.
  // These same numbers get piped into buildBriefHtml below so the
  // in-page iframe preview and the exported PDF show identical data.
  const tfFiles = useMemo(() => {
    try { return generateTerraformFiles(arch, cloud, "PROD", project?.id ?? null); } catch { return []; }
  }, [arch, cloud, project?.id]);
  const scanResult: ScanResult = useMemo(
    () => scan(buildIacContext(arch, cloud), buildCicdContext(cloud), tfFiles, project?.id ?? null),
    [arch, cloud, tfFiles, project?.id],
  );
  const costEstimate: CostEstimate = useMemo(() => estimateCost(arch, cloud), [arch, cloud]);
  const recommendations: Recommendation[] = useMemo(
    () => buildRecommendations(arch, cloud, costEstimate),
    [arch, cloud, costEstimate],
  );
  const overrides = useMemo(
    () => project?.id && (cloud === "azure" || cloud === "aws") ? loadPolicyOverrides(project.id, cloud) : null,
    [project?.id, cloud],
  );

  // Deployments — fired once per project change. Nothing consumes
  // `approvals` in the iframe brief, so we skip that call entirely.
  const [deployments, setDeployments] = useState<Deployment[]>([]);
  useEffect(() => {
    let alive = true;
    listDeployments({ projectId: project?.id })
      .then((d) => { if (alive) setDeployments(d); })
      .catch(() => { /* offline fallback = empty */ });
    return () => { alive = false; };
  }, [project?.id]);

  const [exportingPdf, setExportingPdf] = useState(false);
  const [pdfStage, setPdfStage] = useState<string>("");

  // ── On-screen preview HTML ──────────────────────────────────
  //
  // Render the SAME HTML the PDF uses inside an <iframe> so the
  // Executive Brief page looks identical to what the exported PDF
  // will look like — no drift between the on-screen preview and the
  // saved document. Rebuilds when the underlying data changes.
  //
  // We wait one render tick before generating so the off-screen
  // <CanvasPreview> (mounted below this component) has time to
  // render — then we snapshot it into the SVG. If the snapshot
  // isn't ready yet, we fall back to the data-model SVG, which is
  // instant. A useEffect re-fires once the snapshot succeeds and
  // upgrades the preview.
  const [previewHtml, setPreviewHtml] = useState<string>("");
  useEffect(() => {
    let cancelled = false;
    (async () => {
      // Try live canvas snapshot first (from the hidden off-screen
      // CanvasPreview at the bottom of this render). Fall back to
      // the deterministic data-model SVG when the snapshot fails
      // or the DOM isn't ready.
      let svg: string | null = null;
      try { svg = await snapshotCanvasSvg(); } catch { /* fine */ }
      if (!svg) svg = archToSvgDataUrl(arch, cloud, sel?.architecture.layout);
      if (cancelled) return;
      const html = buildBriefHtml({
        projectName, archName, cloud, arch,
        plan: project?.plan ?? null,
        prompt: objective,
        scanResult, costEstimate, recommendations,
        deployments,
        enabledFrameworks: overrides?.enabledFrameworks ?? [],
        architectureSvgDataUrl: svg,
      });
      setPreviewHtml(html);
    })();
    return () => { cancelled = true; };
  }, [
    projectName, archName, cloud, arch, objective, project?.plan,
    scanResult, costEstimate, recommendations, deployments,
    overrides?.enabledFrameworks, sel?.architecture.layout,
  ]);

  const onDownloadPack = () => {
    if (!sel) return;
    downloadDocumentationPack({
      arch, cloud, projectName, archName,
      compliance: sel.project.compliance,
    });
    toast.push({ kind: "success", title: "Markdown pack", body: "Combined markdown downloaded." });
  };

  // ── Browser-native PDF export (recommended path) ─────────────
  //
  // Opens a new tab with the brief rendered as HTML, then triggers
  // the browser's own print dialog. User clicks "Save as PDF" in
  // that dialog. Zero client-side rendering, zero fonts to load —
  // the browser's built-in PDF engine handles everything.
  //
  // window.open() MUST fire synchronously here — before any await
  // — or Chrome/Edge silently block the popup as "not user-initiated".
  const onPrintBrief = () => {
    const win = openPdfWindow();
    if (!win) {
      toast.push({
        kind: "error",
        title: "Popup blocked",
        body: "Allow popups for this site in your browser, then click again.",
      });
      return;
    }
    setExportingPdf(true);
    setPdfStage("Preparing brief…");
    (async () => {
      try {
        // Prefer a live snapshot of the react-flow canvas — same
        // icons, edges, and layout the user sees. Fall back to the
        // data-model SVG when the DOM isn't available (e.g. brief
        // rendered without the canvas mounted) or the snapshot fails.
        setPdfStage("Capturing canvas…");
        let svgDataUrl = await snapshotCanvasSvg();
        if (!svgDataUrl) {
          console.warn("[brief] canvas snapshot returned null — using data-model SVG");
          svgDataUrl = archToSvgDataUrl(arch, cloud, sel?.architecture.layout);
        }
        setPdfStage("Building brief…");
        const html = buildBriefHtml({
          projectName, archName, cloud, arch,
          plan: project?.plan ?? null,
          prompt: objective,
          scanResult, costEstimate, recommendations,
          deployments,
          enabledFrameworks: overrides?.enabledFrameworks ?? [],
          architectureSvgDataUrl: svgDataUrl,
        });
        writePdfToWindow(win, html, briefFilename(projectName, archName));
        toast.push({
          kind: "success",
          title: "Brief opened",
          body: "Print dialog appearing in the new tab — choose 'Save as PDF' as the destination.",
        });
      } catch (e) {
        win.close();
        const msg = e instanceof Error ? e.message : String(e);
        toast.push({ kind: "error", title: "Couldn't build brief", body: msg });
      } finally {
        setExportingPdf(false);
        setPdfStage("");
      }
    })();
  };

  const onDownloadHtml = () => {
    setExportingPdf(true);
    setPdfStage("Building HTML…");
    (async () => {
      try {
        setPdfStage("Capturing canvas…");
        let svgDataUrl = await snapshotCanvasSvg();
        if (!svgDataUrl) {
          console.warn("[brief] canvas snapshot returned null — using data-model SVG");
          svgDataUrl = archToSvgDataUrl(arch, cloud, sel?.architecture.layout);
        }
        setPdfStage("Building HTML…");
        const html = buildBriefHtml({
          projectName, archName, cloud, arch,
          plan: project?.plan ?? null,
          prompt: objective,
          scanResult, costEstimate, recommendations,
          deployments,
          enabledFrameworks: overrides?.enabledFrameworks ?? [],
          architectureSvgDataUrl: svgDataUrl,
        });
        downloadHtmlReport(html, briefFilename(projectName, archName));
        toast.push({ kind: "success", title: "HTML downloaded", body: "Open it in a browser and print to PDF if you need one." });
      } catch (e) {
        const msg = e instanceof Error ? e.message : String(e);
        toast.push({ kind: "error", title: "Couldn't build HTML", body: msg });
      } finally {
        setExportingPdf(false);
        setPdfStage("");
      }
    })();
  };
  return (
    <div className="exec-brief flex flex-col gap-6">
      {/* Action bar */}
      <div className="flex items-center justify-between gap-3 flex-wrap">
        <div className="text-xs text-muted-foreground">
          Generated {new Date().toLocaleString()} · live data from canvas, scan, cost, and deployment store
        </div>
        <div className="flex items-center gap-2">
          <Button size="sm" variant="ghost" onClick={onDownloadPack} disabled={exportingPdf}>
            <Download className="h-3.5 w-3.5" /> Markdown pack
          </Button>
          <Button size="sm" variant="ghost" onClick={onDownloadHtml} disabled={exportingPdf}>
            <Download className="h-3.5 w-3.5" /> HTML
          </Button>
          {/* Primary export — opens a print-ready tab and triggers
              the browser's own PDF engine. Same pattern as the
              Autobacs code-quality report. No pdfmake, no fontkit,
              no hangs. */}
          <Button size="sm" onClick={onPrintBrief} disabled={exportingPdf} className="min-w-[200px] justify-center">
            {exportingPdf ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <Download className="h-3.5 w-3.5" />}
            {exportingPdf ? (pdfStage || "Preparing…") : "Save as PDF"}
          </Button>
        </div>
      </div>


      {/* ── PDF-style preview ─────────────────────────────────────
          The Executive Brief displays the SAME HTML that the Save
          as PDF button exports, inside a scoped <iframe>. This
          guarantees the on-screen preview matches the PDF exactly —
          same cover, prompt, plan, arch, KPI tiles, tables. The
          iframe isolates the brief's CSS from the dashboard shell.
          The height is generous by default; the iframe reports its
          own scroll-height on load and we adjust to fit content. */}
      {previewHtml ? (
        <iframe
          title="Executive Brief preview"
          srcDoc={previewHtml}
          className="w-full border border-border rounded-lg bg-white"
          style={{ height: "calc(100vh - 220px)", minHeight: "800px" }}
          onLoad={(e) => {
            const iframe = e.currentTarget;
            try {
              const doc = iframe.contentDocument;
              if (doc && doc.body) {
                const h = Math.max(800, doc.body.scrollHeight + 24);
                iframe.style.height = `${h}px`;
              }
            } catch { /* cross-origin — leave default height */ }
          }}
        />
      ) : (
        <div className="text-sm text-muted-foreground italic p-8 text-center">
          Preparing brief preview…
        </div>
      )}

      {/* ── Off-screen canvas ─────────────────────────────────────
          Mounted but positioned far off the visible viewport so the
          Save-as-PDF snapshot pipeline (canvas-snapshot.ts) can find
          `.canvas-preview` in the DOM and capture the LIVE react-flow
          render with real icons + edges. Same width/height as a
          real canvas so react-flow's fitView produces a comparable
          layout. `aria-hidden` + `pointerEvents:none` keep it out of
          user interaction and screen-reader flow. */}
      <div
        aria-hidden="true"
        style={{
          position: "fixed",
          top: "-100000px",
          left: "-100000px",
          width: "1400px",
          height: "900px",
          pointerEvents: "none",
        }}
      >
        <CanvasPreview arch={arch} height={900} showGrid={false} />
      </div>
    </div>
  );
}

