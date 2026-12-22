// Printable Executive Brief — HTML + browser-native print → PDF.
//
// Follows the pattern proven in the Autobacs code-quality report
// (see download-report-button.tsx / report.ts in that project):
//
//   1. Build a self-contained HTML string with inline CSS.
//   2. `window.open()` synchronously inside the click handler so
//      Chrome/Edge treat it as user-initiated (async work would kill
//      the popup even with no popup blocker on).
//   3. Write the HTML into that popup + a tiny <script> that calls
//      `window.print()` once fonts have loaded.
//   4. User clicks "Save as PDF" in the browser's native dialog.
//
// Why this replaced the pdfmake path:
//   • No font VFS, no fontkit, no client-side rasterization.
//   • Browser handles fonts (incl. CJK), page breaks, ligatures.
//   • Vector text — sharp, selectable, searchable.
//   • Never hangs. Print engine is the world's most battle-tested
//     PDF renderer, sitting inside every Chromium/WebKit/Gecko install.
//
// Contents included (per user requirement):
//   • Cover + metadata
//   • The prompt / brief
//   • The plan (project.plan.content)
//   • Architecture diagram (SVG snapshot of the live canvas)
//   • Topology table (fallback when SVG snapshot missing)
//   • Security, cost, deployments summary tables
//
// The architecture SVG is captured from the live canvas via
// html-to-image's `toSvg` (vector — much smaller than a rasterised
// PNG/JPEG and prints crisply at any zoom). If the capture fails,
// the report falls back to the plain topology table.

import type { NetworkArchitecture, Cloud } from "../../components/arch-editor/types";
import type { ScanResult } from "../code-quality/scan";
import type { CostEstimate, Recommendation } from "../cost-optimization";
import type { Deployment } from "../../lib/api/deployments";
import type { ProjectPlan } from "../../lib/projects";

export interface PrintableBriefInput {
  projectName: string;
  archName: string;
  cloud: Cloud;
  arch: NetworkArchitecture;
  plan?: ProjectPlan | null;
  /** Original brief prompt (falls back to plan.objective). */
  prompt?: string;
  scanResult: ScanResult;
  costEstimate: CostEstimate;
  recommendations: Recommendation[];
  deployments: Deployment[];
  enabledFrameworks?: string[];
  /** Optional inline SVG source (from html-to-image toSvg). When
   *  present it is embedded as an <img src="data:image/svg+xml;..."/>
   *  and prints as vector — infinite zoom, no rasterisation. */
  architectureSvgDataUrl?: string | null;
}

// ── HTML escape ────────────────────────────────────────────────

function escape(s: unknown): string {
  return String(s ?? "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

const usd = (n: number) =>
  new Intl.NumberFormat("en-US", { style: "currency", currency: "USD", maximumFractionDigits: 0 }).format(n);

const stamp = () => new Date().toLocaleString();

// ── Stylesheet ─────────────────────────────────────────────────
//
// Modeled on the reference report — clean sans-serif, subdued
// palette, KPI tiles with green accent, tables with alternating
// row shading, @page A4 with tight margins for print. `@media
// print` cranks down padding so on-screen the report is readable
// AND when printed it uses the full page width.

const CSS = `
*, *::before, *::after { box-sizing: border-box; }
html, body {
  margin: 0; padding: 0; background: #fff; color: #0f172a;
  font-family: 'Inter', system-ui, -apple-system, "Segoe UI", Arial, sans-serif;
  font-size: 11px; line-height: 1.45;
}
.report { max-width: 780px; margin: 0 auto; padding: 24px 28px; }
section { margin-top: 24px; }
section:first-of-type { margin-top: 0; }
section.page-break { margin-top: 36px; }
h1 { font-size: 22px; margin: 0 0 4px; font-weight: 700; }
h2 { font-size: 16px; margin: 0 0 8px; font-weight: 600; border-bottom: 1px solid #e2e8f0; padding-bottom: 4px; }
h3 { font-size: 13px; margin: 14px 0 6px; font-weight: 600; }
p  { margin: 4px 0; }
.muted { color: #64748b; }
.small { font-size: 10px; }
.mono  { font-family: ui-monospace, 'SF Mono', Menlo, monospace; }
.right { text-align: right; }
strong { font-weight: 600; }

/* Header — brand + doc meta */
.header {
  display: flex; align-items: center; justify-content: space-between;
  border-bottom: 2px solid #0f172a; padding-bottom: 10px; margin-bottom: 14px;
}
.brand { font-weight: 700; font-size: 14px; letter-spacing: 0.5px; }
.brand-sub { font-size: 10px; color: #64748b; }
.meta { text-align: right; font-size: 10px; color: #475569; }

/* Cover-ish top block */
.cover-title { font-size: 26px; font-weight: 700; margin: 6px 0; }
.cover-sub   { font-size: 12px; color: #475569; margin-bottom: 4px; }
.cover-meta  { font-size: 10px; color: #64748b; }

/* KPI grid — 4 tiles per row */
.kpi-grid { display: grid; grid-template-columns: repeat(4, 1fr); gap: 8px; margin: 10px 0 14px; }
.kpi { border: 1px solid #e2e8f0; border-radius: 6px; padding: 8px 10px; background: #fff; border-bottom: 3px solid #cbd5e1; }
.kpi.good    { border-bottom-color: #22c55e; }
.kpi.warning { border-bottom-color: #eab308; }
.kpi.danger  { border-bottom-color: #ef4444; }
.kpi-label   { font-size: 9px; text-transform: uppercase; letter-spacing: 0.05em; color: #64748b; }
.kpi-value   { font-size: 18px; font-weight: 700; margin-top: 2px; }
.kpi-hint    { font-size: 9px; color: #64748b; margin-top: 2px; }

/* Tables */
table { width: 100%; border-collapse: collapse; font-size: 10px; }
th, td { text-align: left; padding: 5px 6px; border-bottom: 1px solid #e2e8f0; vertical-align: top; }
th { color: #64748b; font-weight: 600; background: #f8fafc; white-space: nowrap; }
td.right, th.right { text-align: right; }
tr:nth-child(even) td { background: #fafbfc; }

/* Badges */
.badge { display: inline-block; padding: 1px 7px; border-radius: 999px; font-size: 9px; font-weight: 600; white-space: nowrap; }
.badge-pass { background: #dcfce7; color: #166534; }
.badge-fail { background: #fee2e2; color: #991b1b; }
.badge-warning { background: #ffedd5; color: #9a3412; }
.badge-info { background: #dbeafe; color: #1e40af; }
.badge-muted { background: #e2e8f0; color: #334155; }

/* Callout */
.callout {
  background: #f1f5f9; border-left: 3px solid #6366f1;
  padding: 8px 10px; border-radius: 4px; margin: 8px 0;
  font-size: 10px; color: #334155;
}

/* Plan text — parsed markdown-lite rendering */
.plan-body { font-size: 11px; line-height: 1.55; color: #1e293b; }
.plan-body h3 { font-size: 12px; font-weight: 600; margin: 14px 0 4px; color: #0f172a; }
.plan-body p { margin: 6px 0; }
.plan-body strong { color: #0f172a; font-weight: 600; }
.plan-body code { font-size: 10px; background: #f1f5f9; padding: 1px 4px; border-radius: 3px; color: #334155; }
.plan-bullets { margin: 4px 0 8px 0; padding-left: 18px; }
.plan-bullets li { margin: 2px 0; }

/* Architecture image — vector SVG that scales cleanly for print.
   The wrapper is a scroll container ON-SCREEN so a wide arch stays
   readable at native size (user scrolls horizontally). In print,
   the image shrinks to fit the printable width, preserving aspect
   ratio, and is allowed to split across pages if the resulting
   height still exceeds one page — better than getting cut off at
   a page break because of page-break-inside:avoid. */
.arch-image {
  display: block; margin: 12px 0;
  border: 1px solid #e2e8f0; border-radius: 6px;
  padding: 8px; background: #fff;
  overflow-x: auto; overflow-y: hidden;
  max-width: 100%;
}
.arch-image svg, .arch-image img {
  display: block;
  /* On-screen: honour intrinsic width so wide diagrams stay full
     size and become scrollable. The wrapper's overflow-x scrolls. */
  max-width: none;
  height: auto;
}
@media print {
  .arch-image {
    border-color: #cbd5e1; padding: 4px;
    overflow: visible;               /* no scroll containers in PDF */
  }
  .arch-image svg, .arch-image img {
    /* Shrink to page width in print, keep aspect ratio via height:auto.
       If the resulting height overflows one page, browsers will split
       gracefully — which is fine, users get "page 2" of the diagram. */
    width: 100%; max-width: 100%; height: auto;
  }
}

/* Footer */
footer.footer {
  margin-top: 36px; padding-top: 12px; border-top: 1px solid #e2e8f0;
  font-size: 9px; color: #64748b; display: flex; justify-content: space-between;
}

/* Print */
@page { size: A4; margin: 12mm 12mm 14mm 12mm; }
@media print {
  .report { padding: 0; max-width: none; margin: 0; }
  body { font-size: 10pt; line-height: 1.4; }
  h1 { font-size: 18pt; }
  h2 { font-size: 13pt; }
  h3 { font-size: 11pt; }
  section.page-break { page-break-before: always; break-before: page; margin-top: 0; }
  section { margin-top: 0; }
  h1, h2, h3 { page-break-after: avoid; break-after: avoid; }
  tr { page-break-inside: avoid; break-inside: avoid; }
  thead { display: table-header-group; }
}
`;

// ── Sections ───────────────────────────────────────────────────

function renderHeader(input: PrintableBriefInput): string {
  const cloudLabel = input.cloud === "aws" ? "AWS" : input.cloud === "gcp" ? "GCP" : "Azure";
  return `
    <div class="header">
      <div>
        <div class="brand">MATRIX</div>
        <div class="brand-sub">Agentic DevOps Platform</div>
      </div>
      <div class="meta">
        <div><strong>Project Brief</strong></div>
        <div>${escape(input.projectName)} · ${escape(input.archName)}</div>
        <div>${escape(cloudLabel)} · Generated ${escape(stamp())}</div>
      </div>
    </div>
  `;
}

function renderCover(input: PrintableBriefInput): string {
  const cloudLabel = input.cloud === "aws" ? "AWS" : input.cloud === "gcp" ? "GCP" : "Azure";
  const regions = Array.from(new Set(input.arch.vnets.map((v) => v.region).filter(Boolean)));
  return `
    <section>
      <div class="cover-title">${escape(input.projectName)}</div>
      <div class="cover-sub">${escape(input.archName)} · ${escape(cloudLabel)} · ${escape(regions.join(", ") || "—")}</div>
      <div class="cover-meta">Auto-generated from the live canvas · ${escape(stamp())}</div>
    </section>
  `;
}

function renderPromptSection(input: PrintableBriefInput): string {
  const text = input.prompt?.trim() || input.plan?.objective?.trim() || "(no brief recorded — the project was created without a free-text objective.)";
  return `
    <section>
      <h2>The Brief</h2>
      <div class="callout">${escape(text)}</div>
    </section>
  `;
}

function renderPlanSection(input: PrintableBriefInput): string {
  const content = input.plan?.content?.trim();
  if (!content) return "";
  // Render the plan text as markdown-lite:
  //   • `## Heading`  → <h3>Heading</h3>
  //   • `# Heading`   → <h3>Heading</h3>  (same class — plans rarely use h1/h2)
  //   • `- item`      → <li>item</li>  (grouped into <ul>)
  //   • `**bold**`    → <strong>bold</strong>
  //   • blank line    → paragraph break
  //   • everything else → paragraph
  const lines = content.split(/\r?\n/);
  const blocks: string[] = [];
  let paragraph: string[] = [];
  let bulletBuffer: string[] = [];

  const flushPara = () => {
    if (paragraph.length === 0) return;
    const joined = paragraph.join(" ");
    blocks.push(`<p>${renderInline(joined)}</p>`);
    paragraph = [];
  };
  const flushBullets = () => {
    if (bulletBuffer.length === 0) return;
    const items = bulletBuffer.map((b) => `<li>${renderInline(b)}</li>`).join("");
    blocks.push(`<ul class="plan-bullets">${items}</ul>`);
    bulletBuffer = [];
  };

  for (const raw of lines) {
    const line = raw.trim();
    if (!line) {
      flushPara();
      flushBullets();
      continue;
    }
    const h = /^(#{1,3})\s+(.+)$/.exec(line);
    if (h) {
      flushPara(); flushBullets();
      blocks.push(`<h3>${renderInline(h[2])}</h3>`);
      continue;
    }
    const b = /^[-*]\s+(.+)$/.exec(line);
    if (b) {
      flushPara();
      bulletBuffer.push(b[1]);
      continue;
    }
    flushBullets();
    paragraph.push(line);
  }
  flushPara(); flushBullets();

  return `
    <section>
      <h2>The Plan</h2>
      <div class="plan-body">${blocks.join("\n")}</div>
    </section>
  `;
}

/** Very small subset of markdown inline: **bold** and `code`. Anything
 *  else is escaped so accidental HTML in the plan text can't break
 *  the report layout. */
function renderInline(text: string): string {
  // Escape first, then re-apply bold / code by matching on the
  // already-escaped source — the `**` and backtick characters
  // aren't part of the escape set so they survive.
  const safe = escape(text);
  return safe
    .replace(/\*\*([^*]+)\*\*/g, "<strong>$1</strong>")
    .replace(/`([^`]+)`/g, `<code class="mono">$1</code>`);
}

function renderArchSection(input: PrintableBriefInput): string {
  const cloudLabel = input.cloud === "aws" ? "AWS" : input.cloud === "gcp" ? "GCP" : "Azure";
  // Every array access below tolerates missing sub-fields. Seed
  // data / older projects can arrive without .connections or with
  // .subnets missing .services, and the brief has to render even
  // then — this section is a summary, not a validator.
  const vnets = input.arch.vnets ?? [];
  const connections = input.arch.connections ?? [];
  const svcCount = vnets.reduce(
    (n, v) => n + (v.subnets ?? []).reduce((m, s) => m + (s.services?.length ?? 0), 0),
    0,
  );
  const netLabel = input.cloud === "aws" ? "VPC" : "VNet";
  const heading = `${vnets.length} ${netLabel}${vnets.length === 1 ? "" : "s"} · ${svcCount} services · ${escape(cloudLabel)}`;

  const svgBlock = input.architectureSvgDataUrl
    ? `<div class="arch-image"><img src="${input.architectureSvgDataUrl}" alt="Architecture diagram" /></div>`
    : "";

  const rows = vnets.map((v) => {
    const subnets = v.subnets ?? [];
    const services = subnets.flatMap((s) => s.services ?? []).map((s) => s.name).join(", ") || "—";
    return `
      <tr>
        <td><strong>${escape(v.name)}</strong></td>
        <td>${escape(v.region || "—")}</td>
        <td class="mono">${escape(v.cidr)}</td>
        <td>${escape(subnets.map((s) => `${s.name} (${s.cidr}) · ${s.purpose}`).join("\n"))}</td>
        <td>${escape(services)}</td>
      </tr>`;
  }).join("");

  const connectionsBlock = connections.length > 0
    ? `<h3>Connections</h3>
       <ul>${connections.map((c) =>
         `<li>${escape(c.from_vnet)} ${c.bidirectional ? "↔" : "→"} ${escape(c.to_vnet)} · ${escape(c.kind)}${c.description ? " — " + escape(c.description) : ""}</li>`,
       ).join("")}</ul>`
    : "";

  return `
    <section class="page-break">
      <h2>Architecture</h2>
      <div class="muted small">${heading}</div>
      ${svgBlock}
      <h3>Network topology</h3>
      <table>
        <thead>
          <tr>
            <th>${netLabel}</th>
            <th>Region</th>
            <th>CIDR</th>
            <th>Subnets</th>
            <th>Services</th>
          </tr>
        </thead>
        <tbody>${rows}</tbody>
      </table>
      ${connectionsBlock}
    </section>
  `;
}

function renderMetricsSection(input: PrintableBriefInput): string {
  const { scanResult: sr, costEstimate: ce, recommendations, deployments, enabledFrameworks } = input;
  // Same defensive pattern — a report is a summary, not a validator;
  // missing sub-fields fall back to zeros / empty lists.
  const findings = sr?.findings ?? [];
  const tfFindings = sr?.tfFindings ?? [];
  const recs = recommendations ?? [];
  const deploys = deployments ?? [];
  const blockers = [...findings, ...tfFindings].filter((f) => f.severity === "critical" || f.severity === "high").length;
  const totalSavings = recs.reduce((s, r) => s + (r.monthlySavingsUsd ?? 0), 0);
  const successDeploys = deploys.filter((d) => d.status === "SUCCESS").length;

  const tile = (label: string, value: string, hint: string, status: "good" | "warning" | "danger" | "") =>
    `<div class="kpi ${status}">
      <div class="kpi-label">${escape(label)}</div>
      <div class="kpi-value">${escape(value)}</div>
      <div class="kpi-hint">${escape(hint)}</div>
    </div>`;

  const score = sr?.score ?? 0;
  const qa: "good" | "warning" | "danger" = score >= 85 ? "good" : score >= 70 ? "warning" : "danger";
  const fCount = findings.length + tfFindings.length;
  const findingsTone: "good" | "warning" | "danger" = fCount === 0 ? "good" : blockers > 0 ? "danger" : "warning";
  const savings: "good" | "" = totalSavings > 0 ? "good" : "";
  const monthly = ce?.totalMonthlyUsd ?? 0;
  const annual = ce?.totalAnnualUsd ?? 0;
  const tco = ce?.fiveYearTcoUsd ?? 0;

  return `
    <section class="page-break">
      <h2>Key Metrics</h2>
      <div class="kpi-grid">
        ${tile("Monthly run-rate", usd(monthly), `Annual ${usd(annual)}`, "good")}
        ${tile("5-year TCO", usd(tco), "3% YoY escalation", "good")}
        ${tile("Quality score", `${score}/100`, `Grade ${sr?.grade ?? "—"}`, qa)}
        ${tile("Open findings", `${fCount}`, `${blockers} blockers`, findingsTone)}
        ${tile("Potential savings", `${usd(totalSavings)}/mo`, `${recs.length} recommendations`, savings)}
        ${tile("Frameworks", `${enabledFrameworks?.length ?? 0}`, (enabledFrameworks?.length ?? 0) > 0 ? "active" : "none enabled", "")}
        ${tile("Successful deploys", `${successDeploys}`, `${deploys.length} total`, "")}
        ${tile("Last deploy", deploys[0]?.status ?? "—", deploys[0] ? String(deploys[0].createdAt).slice(0, 10) : "no activity", "")}
      </div>
    </section>
  `;
}

function renderSecuritySection(input: PrintableBriefInput): string {
  const sr = input.scanResult;
  const findings = sr?.findings ?? [];
  const tfFindings = sr?.tfFindings ?? [];
  const top = [...findings, ...tfFindings].slice(0, 10);
  if (top.length === 0) {
    return `
      <section>
        <h2>Security &amp; Compliance</h2>
        <div class="callout"><strong>No open findings.</strong> Every gating rule passes at the current scan.</div>
      </section>
    `;
  }
  const rows = top.map((f) => {
    const sev = (f.severity ?? "info").toString();
    const sevClass = sev === "critical" || sev === "high" ? "badge-fail"
      : sev === "medium" ? "badge-warning"
      : "badge-info";
    return `
      <tr>
        <td><span class="badge ${sevClass}">${escape(sev.toUpperCase())}</span></td>
        <td>${escape(f.title ?? "—")}</td>
        <td class="muted">${escape(f.framework ?? "—")}</td>
      </tr>`;
  }).join("");
  return `
    <section>
      <h2>Security &amp; Compliance</h2>
      <div class="muted small">Score ${sr?.score ?? 0}/100 · Grade ${sr?.grade ?? "—"} · ${top.length} finding${top.length === 1 ? "" : "s"} shown</div>
      <table>
        <thead><tr><th>Sev</th><th>Finding</th><th>Framework</th></tr></thead>
        <tbody>${rows}</tbody>
      </table>
    </section>
  `;
}

function renderCostSection(input: PrintableBriefInput): string {
  const ce = input.costEstimate;
  const recs = input.recommendations ?? [];
  const perEnv = ce?.perEnv ?? {};
  const envRows = Object.entries(perEnv).map(([env, monthly]) => `
    <tr><td>${escape(env)}</td><td class="right mono">${escape(usd(monthly))}</td></tr>
  `).join("");

  const recRows = recs.slice(0, 6).map((r) => `
    <tr>
      <td>${escape((r.kind ?? "").toString().replace(/_/g, " "))}</td>
      <td class="mono">${escape(r.resource ?? "—")}</td>
      <td class="muted">${escape(r.rationale ?? "")}</td>
      <td class="right"><strong>+${escape(usd(r.monthlySavingsUsd ?? 0))}/mo</strong></td>
    </tr>
  `).join("");

  return `
    <section>
      <h2>Cost &amp; Optimization</h2>
      ${envRows ? `
        <h3>Per-environment monthly</h3>
        <table>
          <thead><tr><th>Environment</th><th class="right">Monthly</th></tr></thead>
          <tbody>${envRows}</tbody>
        </table>` : ""}
      ${recs.length > 0 ? `
        <h3>Recommendations</h3>
        <table>
          <thead><tr><th>Kind</th><th>Resource</th><th>Why</th><th class="right">Saves</th></tr></thead>
          <tbody>${recRows}</tbody>
        </table>
      ` : ""}
    </section>
  `;
}

function renderDeploymentsSection(input: PrintableBriefInput): string {
  const deploys = input.deployments ?? [];
  if (deploys.length === 0) return "";
  const rows = deploys.slice(0, 10).map((d) => {
    const cls = d.status === "SUCCESS" ? "badge-pass"
      : d.status === "FAILED" || d.status === "DENIED" ? "badge-fail"
      : d.status === "TIMEOUT" ? "badge-warning" : "badge-info";
    return `
      <tr>
        <td><span class="badge ${cls}">${escape(d.status ?? "—")}</span></td>
        <td>${escape(d.actionType ?? "—")}</td>
        <td class="mono">${escape(d.target ?? "—")}</td>
        <td class="muted">${escape(String(d.createdAt ?? "").slice(0, 19).replace("T", " "))}</td>
      </tr>`;
  }).join("");
  return `
    <section>
      <h2>Deployment Activity</h2>
      <div class="muted small">${deploys.length} total · showing the last ${Math.min(deploys.length, 10)}</div>
      <table>
        <thead><tr><th>Status</th><th>Action</th><th>Target</th><th>When</th></tr></thead>
        <tbody>${rows}</tbody>
      </table>
    </section>
  `;
}

function renderFooter(): string {
  return `
    <footer class="footer">
      <span>Generated by Matrix Agentic DevOps</span>
      <span>${escape(stamp())}</span>
    </footer>
  `;
}

// ── Public API ─────────────────────────────────────────────────

export function buildBriefHtml(input: PrintableBriefInput): string {
  const body = [
    renderHeader(input),
    renderCover(input),
    renderPromptSection(input),
    renderPlanSection(input),
    renderArchSection(input),
    renderMetricsSection(input),
    renderSecuritySection(input),
    renderCostSection(input),
    renderDeploymentsSection(input),
    renderFooter(),
  ].join("\n");
  return `<!doctype html>
<html lang="en">
<head>
  <meta charset="utf-8" />
  <title>${escape(input.projectName)} — Project Brief</title>
  <style>${CSS}</style>
</head>
<body>
  <div class="report">${body}</div>
</body>
</html>`;
}

/** Open the print window synchronously in the click handler. Chrome
 *  and Edge silently block popups triggered from async code even
 *  when the user hasn't set a popup blocker, so this MUST fire
 *  before any `await`. */
export function openPdfWindow(): Window | null {
  const win = window.open("", "_blank", "width=900,height=1200");
  if (!win) return null;
  win.document.open();
  win.document.write(`<!doctype html><html><head><title>Generating brief…</title>
    <style>
      body { font-family: system-ui, sans-serif; padding: 40px; color: #475569; text-align: center; }
      .spinner { width: 24px; height: 24px; border: 3px solid #e2e8f0; border-top-color: #0f172a;
        border-radius: 50%; animation: spin 0.8s linear infinite; margin: 0 auto 16px; }
      @keyframes spin { to { transform: rotate(360deg); } }
    </style></head>
    <body><div class="spinner"></div><div>Generating project brief…</div></body></html>`);
  win.document.close();
  return win;
}

/** Write the brief into a pre-opened window and auto-trigger the
 *  browser's print dialog once fonts are ready. */
export function writePdfToWindow(win: Window, html: string, filename: string): void {
  const clean = filename.endsWith(".pdf") ? filename.slice(0, -4) : filename;
  const printScript = `
    <script>
      (function () {
        function go() {
          if (document.fonts && document.fonts.ready) {
            document.fonts.ready.then(function () {
              setTimeout(function () { window.focus(); window.print(); }, 200);
            });
          } else {
            setTimeout(function () { window.focus(); window.print(); }, 400);
          }
        }
        if (document.readyState === 'complete') go();
        else window.addEventListener('load', go);
      })();
    <\/script>`;
  const titled = html.replace(/<title>[^<]*<\/title>/, `<title>${escape(clean)}</title>`);
  const withScript = titled.replace("</body>", `${printScript}</body>`);
  win.document.open();
  win.document.write(withScript);
  win.document.close();
}

/** Download the report as an .html file (no print dialog). */
export function downloadHtmlReport(html: string, filename: string): void {
  const blob = new Blob([html], { type: "text/html;charset=utf-8" });
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = filename.endsWith(".html") ? filename : `${filename}.html`;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 0);
}

export function briefFilename(projectName: string, archName: string): string {
  const slug = (s: string) => s.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "");
  const stamp = new Date().toISOString().replace(/[:.]/g, "-").slice(0, 16);
  return `matrix-${slug(projectName)}-${slug(archName)}-${stamp}`;
}
