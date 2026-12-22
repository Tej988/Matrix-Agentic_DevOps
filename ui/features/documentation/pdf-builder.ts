// Branded PDF generator — "Wave 4" report style. Emits a multi-page,
// professional PDF document modeled on the reference: clean
// typography, KPI cards with green accent borders, status pills,
// stable header + footer with a Matrix logo glyph, paginated tables.
//
// Built on pdfmake's declarative docDefinition schema. The docDef
// shape mirrors the markdown pack's content but renders to a real
// PDF that the customer can attach to a steering-committee deck or
// commit to a Git repo alongside the Terraform bundle.

// pdfmake is heavy (~600KB raw / ~200KB gzip). Lazy-loaded on first
// use so the main bundle doesn't carry it for users who never export.
// The cached promise also lets us amortise the parse cost across
// multiple PDF downloads in the same session.
import type { TDocumentDefinitions, Content, TableCell, CanvasElement } from "pdfmake/interfaces";

interface PdfMakeFontFamily {
  normal: string;
  bold?: string;
  italics?: string;
  bolditalics?: string;
}

interface PdfMakeModule {
  createPdf: (def: TDocumentDefinitions) => { getBlob: (cb: (b: Blob) => void) => void };
  vfs: Record<string, string>;
  fonts?: Record<string, PdfMakeFontFamily>;
}

let pdfMakeP: Promise<PdfMakeModule> | null = null;
function getPdfMake(): Promise<PdfMakeModule> {
  if (pdfMakeP) return pdfMakeP;
  pdfMakeP = (async () => {
    // pdfmake 0.3.x ships vfs_fonts.js as a plain script that registers
    // its font map via `window.pdfMake.addVirtualFileSystem(vfs)` at
    // load time — but only if `window.pdfMake` is defined *before*
    // the script runs. In a Vite / ESM context that's never true by
    // default, so the fonts silently fail to register and pdfmake
    // then hangs looking for Roboto-Regular.ttf during encode.
    //
    // Fix: import pdfmake first, pin its instance on `window`, THEN
    // import vfs_fonts so its self-registration branch fires. Same
    // pattern pdfmake's own docs recommend for bundler ESM setups.
    const pdfMakeMod = await import("pdfmake/build/pdfmake");
    const pdfMake = (pdfMakeMod.default ?? pdfMakeMod) as unknown as PdfMakeModule & {
      addVirtualFileSystem?: (vfs: Record<string, string>) => void;
    };
    (window as unknown as { pdfMake: unknown }).pdfMake = pdfMake;
    await import("pdfmake/build/vfs_fonts");
    // Fallback belt-and-braces: if the self-registration path didn't
    // fire (e.g. because pdfmake exposes addVirtualFileSystem under
    // a different key on this build), also try grabbing the module's
    // default export and setting `.vfs` directly.
    if (!pdfMake.vfs || Object.keys(pdfMake.vfs).length === 0) {
      try {
        const vfsMod = await import("pdfmake/build/vfs_fonts");
        const anyMod = vfsMod as unknown as {
          default?: Record<string, string>;
          pdfMake?: { vfs?: Record<string, string> };
        };
        const vfs = anyMod.pdfMake?.vfs ?? anyMod.default ?? (vfsMod as unknown as Record<string, string>);
        if (vfs && typeof vfs === "object" && "Roboto-Regular.ttf" in vfs) {
          pdfMake.vfs = vfs;
        }
      } catch (e) {
        console.warn("[pdf] vfs fallback failed:", e);
      }
    }
    const fontCount = pdfMake.vfs ? Object.keys(pdfMake.vfs).length : 0;
    if (fontCount === 0 || !pdfMake.vfs?.["Roboto-Regular.ttf"]) {
      throw new Error(
        "pdfmake VFS didn't load Roboto fonts — vfs_fonts.js self-registration " +
        "failed. Check that `window.pdfMake` is set before vfs_fonts imports.",
      );
    }
    // ── Font family map ──────────────────────────────────────────
    //
    // pdfmake 0.3.x REMOVED the browser build's hardcoded font map
    // (the old 0.2.x builds baked Roboto in). Without this, every
    // reference to font "Roboto" in a docDef fails during text
    // measurement — silently, with pdfmake hanging in an internal
    // loop looking up font styles that don't exist. Setting it
    // explicitly is now mandatory in browsers.
    //
    // Reference file names below must match the keys pdfmake's
    // vfs_fonts.js registers — verified against 0.3.x above.
    pdfMake.fonts = {
      Roboto: {
        normal: "Roboto-Regular.ttf",
        bold: "Roboto-Medium.ttf",
        italics: "Roboto-Italic.ttf",
        bolditalics: "Roboto-MediumItalic.ttf",
      },
    };
    console.warn(`[pdf] pdfmake ready · ${fontCount} font files in VFS · font map: Roboto`);
    return pdfMake;
  })();
  return pdfMakeP;
}
import type { NetworkArchitecture, Cloud } from "../../components/arch-editor/types";
import type { ScanResult } from "../code-quality/scan";
import type { CostEstimate, Recommendation } from "../cost-optimization";
import type { Deployment } from "../../lib/api/deployments";
import type { ProjectPlan } from "../../lib/projects";

// ── Brand palette — mapped to the Wave-4 reference ─────────────
const COLOR = {
  text: "#0f172a",        // slate-900
  textMuted: "#64748b",   // slate-500
  textFaint: "#94a3b8",   // slate-400
  border: "#e2e8f0",      // slate-200
  brand: "#7c3aed",       // violet-600
  pass: "#16a34a",        // green-600 (Wave-4's KPI accent)
  fail: "#dc2626",
  warning: "#d97706",
  info: "#2563eb",
  card: "#ffffff",
  rowAlt: "#f8fafc",
};

export interface BrandedPdfInput {
  projectName: string;
  archName: string;
  cloud: Cloud;
  arch: NetworkArchitecture;
  plan?: ProjectPlan | null;
  /** The original brief / prompt — falls back to plan.objective. */
  prompt?: string;
  scanResult: ScanResult;
  costEstimate: CostEstimate;
  recommendations: Recommendation[];
  deployments: Deployment[];
  /** Active compliance framework IDs (from policy-store). */
  enabledFrameworks?: string[];
  /** Optional PNG/JPEG data-URI of the canvas — embedded as the
   *  Architecture page's hero image when present. */
  architectureImageDataUrl?: string | null;
  /** Safe mode: skip the sections most likely to poison pdfmake —
   *  plan text (which can contain markdown / bad chars), the top
   *  resources table, and any custom rich-text blocks. Emits a
   *  stripped brief so we can isolate which section is the culprit
   *  when the full doc hangs. */
  safeMode?: boolean;
}

export interface BuiltPdf {
  blob: Blob;
  filename: string;
}

const usd = (n: number) =>
  new Intl.NumberFormat("en-US", { style: "currency", currency: "USD", maximumFractionDigits: 0 }).format(n);

const today = () => {
  const d = new Date();
  return d.toLocaleDateString("en-US", { year: "numeric", month: "short", day: "2-digit" });
};
const nowStamp = () => {
  const d = new Date();
  return `${d.toLocaleDateString("en-US", { year: "numeric", month: "short", day: "2-digit" })}, ${d.toLocaleTimeString("en-US", { hour: "2-digit", minute: "2-digit" })}`;
};

// ── Public API ─────────────────────────────────────────────────

/** Pre-warm pdfmake so the first user click feels instant. Call this
 *  from a useEffect when the Documentation tab mounts; safe to call
 *  multiple times (the promise is cached). */
export function warmPdfBuilder(): Promise<void> {
  return getPdfMake().then(() => undefined).catch(() => undefined);
}

export interface BuildProgress {
  stage: "loading" | "rendering" | "encoding";
  message: string;
}

/** Bare-minimum PDF for engine sanity check. If THIS hangs, pdfmake
 *  itself is broken (fonts / bundler / worker issue). If it succeeds,
 *  the hang is inside one of the section builders. Wired to the
 *  "Bare PDF" debug button on the Executive Brief action bar. */
export async function buildBarePdf(): Promise<BuiltPdf> {
  const pdfMake = await getPdfMake();
  const docDef: TDocumentDefinitions = {
    content: [
      { text: "Bare PDF — pdfmake engine sanity check", fontSize: 20, bold: true, margin: [0, 40, 0, 12] },
      { text: `Generated ${new Date().toLocaleString()}` },
      { text: "If you can read this, pdfmake, its fonts, and the encode path all work. The hang on the full/safe brief is inside a specific section builder — the diff between this and the full doc is the bug." },
    ],
    defaultStyle: { font: "Roboto" },
  };
  return new Promise((resolve, reject) => {
    const timer = window.setTimeout(() => reject(new Error("Bare PDF timed out at 20s — pdfmake engine is broken.")), 20000);
    try {
      pdfMake.createPdf(docDef).getBlob((blob: Blob) => {
        window.clearTimeout(timer);
        resolve({ blob, filename: "matrix-bare-test.pdf" });
      });
    } catch (e) {
      window.clearTimeout(timer);
      reject(e);
    }
  });
}

export function downloadBarePdf(): Promise<void> {
  return buildBarePdf().then(({ blob, filename }) => {
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url; a.download = filename;
    document.body.appendChild(a); a.click(); a.remove();
    URL.revokeObjectURL(url);
  });
}

export async function buildBrandedPdf(input: BrandedPdfInput, onProgress?: (p: BuildProgress) => void): Promise<BuiltPdf> {
  onProgress?.({ stage: "loading", message: "Loading PDF engine…" });
  const tLoad = performance.now();
  const pdfMake = await getPdfMake();
  const loadMs = performance.now() - tLoad;

  onProgress?.({ stage: "rendering", message: "Composing document…" });
  // Yield once so the React render cycle can paint the spinner
  // before pdfmake locks up the main thread for a few hundred ms.
  await new Promise((r) => setTimeout(r, 0));
  const tCompose = performance.now();
  const docDef = buildDocDefinition(input);
  const composeMs = performance.now() - tCompose;
  // Log the docDef byte size — a bloated docDef means one section
  // (usually plan text or a table) is dumping way more than it
  // should. If this > 5 MB, encode will almost certainly hang.
  try {
    const jsonBytes = JSON.stringify(docDef).length;
    console.warn(`[pdf] docDef ${(jsonBytes / 1024).toFixed(0)}KB · safeMode=${!!input.safeMode}`);
  } catch (e) {
    console.warn("[pdf] docDef stringify failed — likely a circular ref or bad Content shape:", e);
  }

  onProgress?.({ stage: "encoding", message: "Encoding PDF…" });
  return new Promise((resolve, reject) => {
    const tEncode = performance.now();
    let settled = false;

    // Fail loudly instead of spinning forever. pdfmake can hang if
    // the image data-URI is malformed or a font glyph is missing;
    // without this the "Encoding PDF…" button never resolves.
    const timer = window.setTimeout(() => {
      if (settled) return;
      settled = true;
      const msg = "PDF encode timed out after 45s (pdfmake didn't call back). Check console for errors.";
      console.error("[pdf]", msg);
      reject(new Error(msg));
    }, 45000);

    try {
      const doc = pdfMake.createPdf(docDef);
      doc.getBlob((blob: Blob) => {
        if (settled) return;
        settled = true;
        window.clearTimeout(timer);
        console.log(
          `[pdf] load ${loadMs.toFixed(0)}ms · compose ${composeMs.toFixed(0)}ms · ` +
          `encode ${(performance.now() - tEncode).toFixed(0)}ms · size ${(blob.size / 1024).toFixed(0)}KB`
        );
        const filename = `${slug(input.projectName)}-${slug(input.archName)}-brief.pdf`;
        resolve({ blob, filename });
      });
    } catch (e) {
      settled = true;
      window.clearTimeout(timer);
      console.error("[pdf] createPdf threw:", e);
      reject(e);
    }
  });
}

export function downloadBrandedPdf(input: BrandedPdfInput, onProgress?: (p: BuildProgress) => void): Promise<void> {
  return buildBrandedPdf(input, onProgress).then(({ blob, filename }) => {
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = filename;
    document.body.appendChild(a);
    a.click();
    a.remove();
    URL.revokeObjectURL(url);
  });
}

// ── docDefinition assembly ─────────────────────────────────────

function buildDocDefinition(input: BrandedPdfInput): TDocumentDefinitions {
  const { projectName, archName, cloud } = input;
  const cloudLabel = cloud === "aws" ? "AWS" : cloud === "gcp" ? "GCP" : "Azure";
  const regions = Array.from(new Set(input.arch.vnets.map((v) => v.region).filter(Boolean)));
  const safe = !!input.safeMode;

  const sections: Content[] = [
    // ── Cover ─────────────────────────────────────────────────
    coverPage({ projectName, archName, cloudLabel, regions: regions.join(", ") || "—" }),
    { text: "", pageBreak: "after" },

    // ── Contents (numbered like Wave-4) ───────────────────────
    { text: "Contents", style: "tocTitle" },
    {
      ol: [
        "Project Brief",
        "Executive Summary",
        ...(safe ? [] : ["The Plan"]),
        "Architecture",
        "Network Topology",
        "Security & Compliance",
        "Cost & Optimization",
        "Deployment Activity",
        "Operations & DR",
      ],
      style: "toc",
    },
    { text: "", pageBreak: "after" },

    // ── 1. Project Brief ──────────────────────────────────────
    sectionHeader("1. Project Brief", "What was asked"),
    briefBlock(input),
    { text: "", margin: [0, 16, 0, 0] },

    // ── 2. Executive Summary ──────────────────────────────────
    sectionHeader("2. Executive Summary", "Key numbers"),
    kpiGrid(input),
    { text: "", margin: [0, 12, 0, 0] },

    // ── 3. The Plan ───────────────────────────────────────────
    // Plan text is the section most likely to poison pdfmake —
    // it may contain markdown, unicode punctuation, or leaked
    // objects from earlier pipeline stages. Safe mode skips it.
    ...(!safe && input.plan?.content?.trim()
      ? [
          sectionHeader("3. The Plan", "What we're building"),
          planBlock(input.plan),
          { text: "", margin: [0, 16, 0, 0] } as Content,
        ]
      : []),

    // ── 4. Architecture ───────────────────────────────────────
    sectionHeader("4. Architecture", `${input.arch.vnets.length} ${cloud === "aws" ? "VPC" : "VNet"}${input.arch.vnets.length === 1 ? "" : "s"} · ${countServices(input.arch)} services`),
    ...architectureBlock(input),
    { text: "", margin: [0, 16, 0, 0] },

    // ── 5. Network Topology ───────────────────────────────────
    sectionHeader("5. Network Topology", "How traffic flows"),
    topologyTable(input.arch, cloud),
    { text: "", margin: [0, 16, 0, 0] },

    // ── 6. Security & Compliance ──────────────────────────────
    sectionHeader("6. Security & Compliance", `Score ${input.scanResult.score}/100 · Grade ${input.scanResult.grade}`),
    securityBlock(input),
    { text: "", margin: [0, 16, 0, 0] },

    // ── 7. Cost & Optimization ────────────────────────────────
    sectionHeader("7. Cost & Optimization", `${usd(input.costEstimate.totalMonthlyUsd)} / month`),
    costBlock(input),
    { text: "", margin: [0, 16, 0, 0] },

    // ── 8. Deployment Activity ────────────────────────────────
    sectionHeader("8. Deployment Activity", `${input.deployments.length} total`),
    deploymentsTable(input.deployments),
    { text: "", margin: [0, 16, 0, 0] },

    // ── 9. Operations & DR ────────────────────────────────────
    sectionHeader("9. Operations & DR", regions.length > 1 ? "Multi-region" : "Single-region"),
    operationsBlock(input.arch, regions),
  ];

  return {
    pageSize: "A4",
    pageMargins: [40, 70, 40, 60],
    info: {
      title: `${projectName} — Project Brief`,
      author: "Matrix Agentic DevOps",
      subject: "Auto-generated landing-zone brief",
      keywords: `Matrix, ${projectName}, ${cloudLabel}, landing zone, IaC`,
    },
    header: (currentPage) =>
      currentPage === 1
        ? ({ text: "", margin: [0, 0, 0, 0] } as Content)
        : ({
            margin: [40, 24, 40, 0],
            columns: [
              {
                width: "*",
                stack: [
                  { text: "MATRIX", style: "headerBrand" },
                  { text: "Agentic DevOps Platform", style: "headerSub" },
                ],
              },
              {
                width: "auto",
                alignment: "right",
                stack: [
                  { text: `${projectName} — Project Brief`, style: "headerTitle" },
                  { text: `${cloudLabel} · ${archName} · Generated: ${nowStamp()}`, style: "headerSub" },
                ],
              },
            ],
          } as Content),
    footer: (currentPage, pageCount) =>
      ({
        margin: [40, 12, 40, 0],
        columns: [
          { text: "Generated by Matrix Agentic DevOps", style: "footerLeft", width: "*" },
          { text: `${currentPage} / ${pageCount}`, style: "footerRight", width: "auto", alignment: "right" },
        ],
      } as Content),
    content: sections,
    defaultStyle: {
      font: "Roboto",
      fontSize: 9.5,
      color: COLOR.text,
      lineHeight: 1.35,
    },
    styles: {
      // Header / footer
      headerBrand: { fontSize: 10, bold: true, characterSpacing: 1, color: COLOR.text },
      headerSub: { fontSize: 7.5, color: COLOR.textMuted, characterSpacing: 0.2 },
      headerTitle: { fontSize: 9, color: COLOR.text },
      footerLeft: { fontSize: 8, color: COLOR.textMuted, italics: true },
      footerRight: { fontSize: 8, color: COLOR.textMuted },

      // Cover
      coverEyebrow: { fontSize: 9, color: COLOR.brand, characterSpacing: 2, bold: true },
      coverTitle: { fontSize: 32, bold: true, color: COLOR.text, margin: [0, 8, 0, 0] },
      coverSubtitle: { fontSize: 12, color: COLOR.textMuted, margin: [0, 6, 0, 0] },
      coverMeta: { fontSize: 9, color: COLOR.textMuted, margin: [0, 18, 0, 0] },
      coverBadge: { fontSize: 8, color: COLOR.text },

      // TOC
      tocTitle: { fontSize: 18, bold: true, margin: [0, 0, 0, 12], color: COLOR.text },
      toc: { fontSize: 11, lineHeight: 1.75, color: COLOR.text },

      // Sections
      sectionTitle: { fontSize: 16, bold: true, color: COLOR.text, margin: [0, 0, 0, 2] },
      sectionEyebrow: { fontSize: 9, color: COLOR.textMuted, margin: [0, 0, 0, 8] },

      // KPI cards
      kpiLabel: { fontSize: 7.5, color: COLOR.textMuted, characterSpacing: 1, bold: true },
      kpiValue: { fontSize: 18, bold: true, color: COLOR.text, margin: [0, 2, 0, 0] },
      kpiHint: { fontSize: 7.5, color: COLOR.textMuted, margin: [0, 1, 0, 0] },

      // Tables
      th: { fontSize: 7.5, color: COLOR.textMuted, characterSpacing: 1, bold: true },
      td: { fontSize: 9, color: COLOR.text },
      tdMuted: { fontSize: 9, color: COLOR.textMuted },
      tdMono: { fontSize: 8.5, color: COLOR.text },

      // Body
      body: { fontSize: 9.5, color: COLOR.text, lineHeight: 1.5 },
      quote: { fontSize: 10.5, italics: true, color: COLOR.text, lineHeight: 1.6 },
      label: { fontSize: 7.5, color: COLOR.textMuted, characterSpacing: 1, bold: true },
      callout: { fontSize: 8.5, color: COLOR.text, italics: true },

      // Status pills
      pillPass: { fontSize: 7.5, color: COLOR.pass, bold: true, characterSpacing: 1 },
      pillFail: { fontSize: 7.5, color: COLOR.fail, bold: true, characterSpacing: 1 },
      pillWarn: { fontSize: 7.5, color: COLOR.warning, bold: true, characterSpacing: 1 },
      pillInfo: { fontSize: 7.5, color: COLOR.info, bold: true, characterSpacing: 1 },
    },
  };
}

// ── Page builders ──────────────────────────────────────────────

function coverPage(o: { projectName: string; archName: string; cloudLabel: string; regions: string }): Content {
  return {
    stack: [
      { text: "", margin: [0, 80, 0, 0] },
      { text: "MATRIX  ·  AGENTIC DEVOPS PLATFORM", style: "coverEyebrow" },
      { text: "Project Brief", style: "coverTitle" },
      { text: o.projectName, fontSize: 22, color: COLOR.text, margin: [0, 18, 0, 0] },
      { text: `${o.archName} · ${o.cloudLabel} · ${o.regions}`, style: "coverSubtitle" },
      {
        margin: [0, 36, 0, 0],
        columns: [
          { width: 4, canvas: [{ type: "rect", x: 0, y: 0, w: 4, h: 90, color: COLOR.brand }] as CanvasElement[] },
          {
            width: "*",
            stack: [
              { text: "AUTO-GENERATED FROM THE LIVE CANVAS", fontSize: 7.5, color: COLOR.textMuted, characterSpacing: 1.5, bold: true },
              {
                text: "Architecture, governance, cost, security, deployment activity — all sourced from the same engines that gate deploys. Numbers here mirror the application UI in real time.",
                fontSize: 10, color: COLOR.text, margin: [0, 6, 0, 0], lineHeight: 1.5,
              },
            ],
            margin: [10, 0, 0, 0],
          },
        ],
      },
      { text: `Generated ${nowStamp()}`, style: "coverMeta" },
    ],
  };
}

function sectionHeader(title: string, eyebrow?: string): Content {
  const blocks: Content[] = [{ text: title, style: "sectionTitle" }];
  if (eyebrow) blocks.push({ text: eyebrow.toUpperCase(), style: "sectionEyebrow" });
  // Subtle separator line
  blocks.push({
    canvas: [{ type: "line", x1: 0, y1: 0, x2: 515, y2: 0, lineWidth: 0.5, lineColor: COLOR.border }] as CanvasElement[],
    margin: [0, 0, 0, 10],
  });
  return { stack: blocks };
}

function briefBlock(input: BrandedPdfInput): Content {
  const text = input.prompt?.trim() || input.plan?.objective?.trim() || "(no brief recorded — the project was created without a free-text objective.)";
  return {
    stack: [
      {
        columns: [
          { width: 3, canvas: [{ type: "rect", x: 0, y: 0, w: 3, h: 56, color: COLOR.brand }] as CanvasElement[] },
          {
            width: "*",
            margin: [10, 0, 0, 0],
            stack: [{ text, style: "quote" }],
          },
        ],
      },
      input.plan?.updatedAt
        ? { text: `Plan ${input.plan.locked ? "locked" : "drafted"} · ${new Date(input.plan.updatedAt).toLocaleDateString()}`, style: "callout", margin: [0, 8, 0, 0] }
        : ({ text: "", margin: [0, 0, 0, 0] } as Content),
    ],
  };
}

function kpiGrid(input: BrandedPdfInput): Content {
  const { scanResult, costEstimate, recommendations, deployments, enabledFrameworks } = input;
  const blockers = [...scanResult.findings, ...scanResult.tfFindings].filter((f) => f.severity === "critical" || f.severity === "high").length;
  const totalSavings = recommendations.reduce((s, r) => s + r.monthlySavingsUsd, 0);
  const successDeploys = deployments.filter((d) => d.status === "SUCCESS").length;
  const lastDeploy = deployments[0];

  type Accent = "pass" | "fail" | "warn" | "mute";
  const qaAccent: Accent = scanResult.score >= 85 ? "pass" : scanResult.score >= 70 ? "warn" : "fail";
  const findingsAccent: Accent = (scanResult.findings.length + scanResult.tfFindings.length) === 0 ? "pass" : "warn";
  const savingsAccent: Accent = totalSavings > 0 ? "pass" : "mute";
  const fwAccent: Accent = (enabledFrameworks?.length ?? 0) > 0 ? "pass" : "mute";
  const deployAccent: Accent = successDeploys > 0 ? "pass" : "mute";
  const lastDeployAccent: Accent = lastDeploy?.status === "SUCCESS" ? "pass" : lastDeploy?.status === "FAILED" ? "fail" : "mute";
  const tiles: Array<{ label: string; value: string; hint?: string; accent: Accent }> = [
    { label: "Monthly run-rate", value: usd(costEstimate.totalMonthlyUsd), hint: `Annual ${usd(costEstimate.totalAnnualUsd)}`, accent: "pass" },
    { label: "5-year TCO", value: usd(costEstimate.fiveYearTcoUsd), hint: "3% YoY escalation", accent: "pass" },
    { label: "Quality score", value: `${scanResult.score}/100`, hint: `Grade ${scanResult.grade}`, accent: qaAccent },
    { label: "Open findings", value: `${scanResult.findings.length + scanResult.tfFindings.length}`, hint: `${blockers} blockers`, accent: findingsAccent },
    { label: "Potential savings", value: `${usd(totalSavings)}/mo`, hint: `${recommendations.length} recommendations`, accent: savingsAccent },
    { label: "Compliance frameworks", value: `${enabledFrameworks?.length ?? 0}`, hint: (enabledFrameworks?.length ?? 0) > 0 ? "active" : "none enabled", accent: fwAccent },
    { label: "Successful deploys", value: `${successDeploys}`, hint: `${deployments.length} total`, accent: deployAccent },
    { label: "Last deploy", value: lastDeploy ? lastDeploy.status : "—", hint: lastDeploy ? formatRelative(lastDeploy.createdAt) : "no activity", accent: lastDeployAccent },
  ];

  // Render as a 4-col x 2-row grid using nested columns.
  const rows: Content[] = [];
  for (let i = 0; i < tiles.length; i += 4) {
    rows.push({
      columns: tiles.slice(i, i + 4).map((t) => kpiCard(t)),
      columnGap: 10,
      margin: [0, 0, 0, 10],
    });
  }
  return { stack: rows };
}

function kpiCard(t: { label: string; value: string; hint?: string; accent: "pass" | "fail" | "warn" | "mute" }): Content {
  const accentColor = t.accent === "pass" ? COLOR.pass : t.accent === "fail" ? COLOR.fail : t.accent === "warn" ? COLOR.warning : COLOR.textFaint;
  // Wave-4 pattern: top + bottom border with accent on the bottom edge.
  return {
    width: "*",
    stack: [
      {
        // Outer box: thin border, accent strip on the bottom via a
        // canvas rectangle at the end.
        table: {
          widths: ["*"],
          body: [
            [
              {
                stack: [
                  { text: t.label.toUpperCase(), style: "kpiLabel" },
                  { text: t.value, style: "kpiValue" },
                  ...(t.hint ? [{ text: t.hint, style: "kpiHint" }] : []),
                ],
                margin: [8, 6, 8, 6],
                fillColor: COLOR.card,
              } as TableCell,
            ],
          ],
        },
        layout: {
          hLineWidth: (i: number) => (i === 0 || i === 1 ? 0 : 0),
          vLineWidth: () => 0,
          paddingTop: () => 0,
          paddingBottom: () => 0,
          paddingLeft: () => 0,
          paddingRight: () => 0,
        },
      } as Content,
      // Accent line at the bottom — green for pass, red for fail, etc.
      {
        canvas: [
          { type: "rect", x: 0, y: 0, w: 120, h: 2, color: accentColor },
        ] as CanvasElement[],
        margin: [0, 0, 0, 0],
      },
      // Light gray border around the whole card
      {
        canvas: [
          { type: "line", x1: 0, y1: -56, x2: 120, y2: -56, lineWidth: 0.5, lineColor: COLOR.border },
          { type: "line", x1: 0, y1: -56, x2: 0, y2: 0, lineWidth: 0.5, lineColor: COLOR.border },
          { type: "line", x1: 120, y1: -56, x2: 120, y2: 0, lineWidth: 0.5, lineColor: COLOR.border },
        ] as CanvasElement[],
        absolutePosition: undefined,
      },
    ],
  } as Content;
}

function planBlock(plan: ProjectPlan): Content {
  // pdfmake doesn't render markdown; we walk the plan content line by
  // line and emit headings / bullets / paragraphs with basic style.
  const lines = (plan.content || "").split(/\r?\n/);
  const out: Content[] = [];
  for (const ln of lines) {
    const trimmed = ln.trim();
    if (!trimmed) { out.push({ text: " ", fontSize: 4 }); continue; }
    if (trimmed.startsWith("### ")) { out.push({ text: trimmed.slice(4), fontSize: 10.5, bold: true, margin: [0, 6, 0, 2] }); continue; }
    if (trimmed.startsWith("## ")) { out.push({ text: trimmed.slice(3), fontSize: 12, bold: true, margin: [0, 8, 0, 3] }); continue; }
    if (trimmed.startsWith("# ")) { out.push({ text: trimmed.slice(2), fontSize: 14, bold: true, margin: [0, 10, 0, 4] }); continue; }
    if (/^[-*]\s+/.test(trimmed)) { out.push({ ul: [trimmed.replace(/^[-*]\s+/, "")], style: "body", margin: [10, 0, 0, 0] } as Content); continue; }
    if (/^\d+\.\s+/.test(trimmed)) { out.push({ ol: [trimmed.replace(/^\d+\.\s+/, "")], style: "body", margin: [10, 0, 0, 0] } as Content); continue; }
    out.push({ text: trimmed, style: "body" });
  }
  return { stack: out };
}

function architectureBlock(input: BrandedPdfInput): Content[] {
  const blocks: Content[] = [];
  // Embed the canvas snapshot if the caller provided one. Falls back
  // to a textual summary otherwise. Guard the payload — pdfmake will
  // hang or throw on malformed data-URIs and can choke on payloads
  // over ~5MB. Below the threshold we embed; above, we drop and use
  // the table fallback so the user still gets a usable PDF.
  const dataUri = input.architectureImageDataUrl;
  const dataUriOk =
    typeof dataUri === "string" &&
    /^data:image\/(png|jpe?g|webp);base64,/.test(dataUri) &&
    dataUri.length < 2 * 1024 * 1024;
  if (dataUri && !dataUriOk) {
    console.warn(`[pdf] skipping arch image (invalid or ${(dataUri.length / 1024 / 1024).toFixed(1)}MB — over 2MB cap)`);
  }
  if (dataUriOk) {
    blocks.push({
      image: dataUri,
      fit: [515, 380],
      alignment: "center",
      margin: [0, 0, 0, 8],
    });
    blocks.push({
      text: "Rendered from the live canvas. To pan or zoom, open the Architecture Studio module.",
      style: "callout",
      alignment: "center",
    });
  } else {
    blocks.push({
      text: "Architecture summary (visual diagram available in the Matrix Architecture Studio):",
      style: "body",
      margin: [0, 0, 0, 6],
    });
    const arch = input.arch;
    const rows: TableCell[][] = arch.vnets.map((v) => [
      { text: v.name, bold: true, style: "td" },
      { text: v.region || "—", style: "tdMuted" },
      { text: v.cidr, style: "tdMono" },
      { text: `${v.subnets.length} subnet${v.subnets.length === 1 ? "" : "s"} · ${v.subnets.reduce((n, s) => n + s.services.length, 0)} svc`, style: "tdMuted" },
    ]);
    blocks.push(simpleTable(["VNet/VPC", "Region", "CIDR", "Contents"], rows));
  }
  return blocks;
}

function topologyTable(arch: NetworkArchitecture, cloud: Cloud): Content {
  const netLabel = cloud === "aws" ? "VPC" : "VNet";
  if (arch.vnets.length === 0) {
    return { text: `No ${netLabel}s drawn on the canvas yet.`, style: "callout" };
  }
  const rows: TableCell[][] = [];
  for (const v of arch.vnets) {
    const services = v.subnets.flatMap((s) => s.services).map((s) => s.name).join(", ") || "—";
    rows.push([
      { text: v.name, bold: true, style: "td" },
      { text: v.region || "—", style: "tdMuted" },
      { text: v.cidr, style: "tdMono" },
      { text: v.subnets.map((s) => `${s.name} (${s.cidr}) · ${s.purpose}`).join("\n"), style: "tdMuted" },
      { text: services, style: "tdMuted" },
    ]);
  }
  const table = simpleTable([netLabel, "Region", "CIDR", "Subnets", "Services"], rows);
  if (arch.connections.length === 0) return table;
  return {
    stack: [
      table,
      { text: "Connections", style: "label", margin: [0, 10, 0, 4] },
      {
        ul: arch.connections.map((c) =>
          `${c.from_vnet} ${c.bidirectional ? "↔" : "→"} ${c.to_vnet} · ${c.kind}${c.description ? " — " + c.description : ""}`,
        ),
        style: "body",
      } as Content,
    ],
  };
}

function securityBlock(input: BrandedPdfInput): Content {
  const sr = input.scanResult;
  const blockers = [...sr.findings, ...sr.tfFindings].filter((f) => f.severity === "critical" || f.severity === "high");
  const topFindings = [...sr.findings, ...sr.tfFindings].slice(0, 8);

  const score4 = [
    { label: "Overall", v: sr.score },
    { label: "Architecture", v: sr.iacScore },
    { label: "Terraform", v: sr.tfScore },
    { label: "CI/CD", v: sr.cicdScore },
  ];

  const blocks: Content[] = [
    {
      columns: score4.map((s) => ({
        width: "*",
        stack: [
          { text: s.label.toUpperCase(), style: "kpiLabel" },
          { text: `${s.v}/100`, style: "kpiValue", color: s.v >= 85 ? COLOR.pass : s.v >= 70 ? COLOR.warning : COLOR.fail },
        ],
        margin: [0, 0, 8, 0],
      })),
      margin: [0, 0, 0, 12],
    },
  ];

  if ((input.enabledFrameworks?.length ?? 0) > 0) {
    blocks.push({ text: "ACTIVE COMPLIANCE FRAMEWORKS", style: "label", margin: [0, 4, 0, 4] });
    blocks.push({ ul: input.enabledFrameworks!, style: "body" });
  }

  if (topFindings.length > 0) {
    blocks.push({ text: blockers.length > 0 ? "TOP OPEN FINDINGS" : "RECENT FINDINGS", style: "label", margin: [0, 10, 0, 4] });
    const rows: TableCell[][] = topFindings.map((f) => [
      { text: f.severity.toUpperCase(), style: f.severity === "critical" || f.severity === "high" ? "pillFail" : f.severity === "medium" ? "pillWarn" : "pillInfo" },
      { text: f.title, style: "td" },
      { text: f.framework, style: "tdMuted" },
    ]);
    blocks.push(simpleTable(["Sev", "Finding", "Framework"], rows));
  } else {
    blocks.push({ text: "No open findings — every gating rule passes.", style: "callout" });
  }
  return { stack: blocks };
}

function costBlock(input: BrandedPdfInput): Content {
  const { costEstimate, recommendations } = input;
  const blocks: Content[] = [];

  // Per-env breakdown
  const envEntries = Object.entries(costEstimate.perEnv);
  if (envEntries.length > 0) {
    blocks.push({
      columns: envEntries.map(([env, monthly]) => ({
        width: "*",
        stack: [
          { text: env.toUpperCase(), style: "kpiLabel" },
          { text: usd(monthly), style: "kpiValue" },
          { text: "/ month", style: "kpiHint" },
        ],
      })),
      columnGap: 10,
      margin: [0, 0, 0, 14],
    });
  }

  // Top expensive resources
  const byName = new Map<string, { name: string; type: string; total: number }>();
  for (const r of costEstimate.perResource) {
    const agg = byName.get(r.name) ?? { name: r.name, type: r.type, total: 0 };
    agg.total += r.monthlyUsd;
    byName.set(r.name, agg);
  }
  const top5 = [...byName.values()].sort((a, b) => b.total - a.total).slice(0, 5);
  if (top5.length > 0) {
    blocks.push({ text: "TOP EXPENSIVE RESOURCES", style: "label", margin: [0, 0, 0, 4] });
    const rows: TableCell[][] = top5.map((r) => [
      { text: r.name, style: "tdMono" },
      { text: r.type, style: "tdMuted" },
      { text: `${usd(r.total)}/mo`, style: "td", alignment: "right" },
    ]);
    blocks.push(simpleTable(["Resource", "Type", "Monthly"], rows, [220, "*", 70]));
  }

  // Recommendations
  if (recommendations.length > 0) {
    blocks.push({ text: "OPTIMIZATION RECOMMENDATIONS", style: "label", margin: [0, 12, 0, 4] });
    const rows: TableCell[][] = recommendations.slice(0, 8).map((r) => [
      { text: r.kind.replace(/_/g, " ").toUpperCase(), style: "pillInfo" },
      { text: r.resource, style: "tdMono" },
      { text: r.rationale, style: "tdMuted", fontSize: 8 },
      { text: `+${usd(r.monthlySavingsUsd)}/mo`, style: "td", color: COLOR.pass, bold: true, alignment: "right" },
    ]);
    blocks.push(simpleTable(["Kind", "Resource", "Why", "Saves"], rows, [80, 110, "*", 70]));
  }
  return { stack: blocks };
}

function deploymentsTable(deployments: Deployment[]): Content {
  if (deployments.length === 0) {
    return { text: "No deployments yet — push your first via the Approval Inbox or Push-to-Git.", style: "callout" };
  }
  const rows: TableCell[][] = deployments.slice(0, 10).map((d) => {
    const sev = d.status === "SUCCESS" ? "pillPass" : (d.status === "FAILED" || d.status === "DENIED") ? "pillFail" : d.status === "TIMEOUT" ? "pillWarn" : "pillInfo";
    return [
      { text: d.status, style: sev },
      { text: d.actionType, style: "td" },
      { text: d.target, style: "tdMono", fontSize: 8 },
      { text: formatRelative(d.createdAt), style: "tdMuted" },
    ];
  });
  return simpleTable(["Status", "Action", "Target", "When"], rows, [60, 100, "*", 80]);
}

function operationsBlock(arch: NetworkArchitecture, regions: string[]): Content {
  const multiRegion = regions.length > 1;
  return {
    stack: [
      { text: "RTO / RPO TARGETS", style: "label", margin: [0, 0, 0, 4] },
      multiRegion
        ? {
            ul: [
              "RTO: 15 minutes (automated failover)",
              "RPO: 5 minutes (sync replication)",
              "Paired region available for active-passive cutover",
            ],
            style: "body",
          }
        : {
            ul: [
              "RTO: 4–24 hours (rebuild from IaC)",
              "RPO: backup interval",
              "Single-region — no automated failover. Add a paired DR region for production workloads.",
            ],
            style: "body",
          },
      { text: "DAY-2 OWNERSHIP", style: "label", margin: [0, 12, 0, 4] },
      {
        ul: [
          "Approval Inbox gates every cloud-mutating action.",
          "GitOps Hub continuously compares live cloud against IaC.",
          "This brief regenerates from the live canvas on every visit.",
          "Rollback: POST /api/approvals/{id}/destroy via the Deploy Report.",
        ],
        style: "body",
      },
    ],
  };
}

// ── Helpers ─────────────────────────────────────────────────────

function simpleTable(headers: string[], rows: TableCell[][], widths?: (string | number)[]): Content {
  const headerRow: TableCell[] = headers.map((h) => ({ text: h.toUpperCase(), style: "th" }));
  return {
    table: {
      headerRows: 1,
      widths: widths ?? headers.map(() => "*"),
      body: [headerRow, ...rows],
    },
    layout: {
      hLineWidth: (i: number, node: { table: { body: unknown[][] } }) =>
        i === 0 || i === 1 || i === node.table.body.length ? 0.5 : 0.3,
      vLineWidth: () => 0,
      hLineColor: () => COLOR.border,
      paddingTop: (i: number) => (i === 0 ? 6 : 5),
      paddingBottom: (i: number) => (i === 0 ? 6 : 5),
      paddingLeft: () => 4,
      paddingRight: () => 4,
      fillColor: (rowIndex: number) => (rowIndex !== 0 && rowIndex % 2 === 0 ? COLOR.rowAlt : null),
    },
  };
}

function countServices(arch: NetworkArchitecture): number {
  return arch.vnets.reduce((n, v) => n + v.subnets.reduce((m, s) => m + s.services.length, 0), 0);
}

function formatRelative(iso?: string | null): string {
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
    return `${Math.round(hr / 24)}d ago`;
  } catch { return iso; }
}

function slug(s: string): string {
  return (s || "doc").toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "").slice(0, 48) || "doc";
}
