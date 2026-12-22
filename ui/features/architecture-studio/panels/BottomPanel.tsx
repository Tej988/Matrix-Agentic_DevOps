import { useContext, useEffect, useLayoutEffect, useRef, useState } from "react";

import { FindingsContext } from "../../../components/arch-editor/validation-context";
import {
  FileCode, ShieldAlert, Sparkles, ChevronUp, ChevronDown,
  Table2, Download, DownloadCloud, Folder, FileText, LayoutDashboard, CheckCircle2, Brain,
  Shield, Lock, Wallet, AlertTriangle, Globe, Activity,
} from "lucide-react";
import { cn } from "../../../lib/utils";
import { CodeViewer } from "../../../components/ui/code-viewer";
import type { Cloud, NetworkArchitecture } from "../../../components/arch-editor/types";
import type { Analysis, Finding, Severity } from "../analyze";
import type { Suggestion } from "../copilot";
import type { IacBundle, IacFile } from "../iac-gen";
import type { PatternResult } from "../patterns";
import { IntelligenceTab } from "./IntelligenceTab";

// Studio trim 2026-06-25 — dropped the IaC/Terraform tab from the
// bottom panel. Operators have a dedicated Terraform surface (Infra
// Studio + the studio's "Open Editor" button that launches the
// Monaco editor), so showing rendered TF inline was redundant +
// took up the studio's visual budget. The bundle is still passed
// in case we bring an inline preview back behind a flag.
type Tab = "overview" | "intelligence" | "resources" | "validation";

type Tone = "pass" | "warning" | "fail" | "info" | "neutral";

// Recoloured 2026-06-25 — Bottom panel overview tiles used to scream
// in saturated red/orange/green like an alert console. The home +
// the Overview module page were re-themed to brand violet/indigo/
// fuchsia/emerald; these tiles now match. Tone is an accent hint,
// not a flashbang.
const TONE_ACCENT: Record<Tone, string> = {
  pass:    "var(--brand-emerald)",
  warning: "var(--brand-fuchsia)",
  fail:    "var(--brand-fuchsia)",   // attention-grabbing without alarm
  info:    "var(--brand-indigo)",
  neutral: "var(--brand-violet)",
};
const TONE_TEXT_COLOR: Record<Tone, string> = {
  pass:    "var(--brand-emerald)",
  warning: "var(--brand-fuchsia)",
  fail:    "var(--brand-fuchsia)",
  info:    "var(--brand-indigo)",
  neutral: "",
};

export function BottomPanel({
  iac, iacLabel, arch, cloud, analysis, suggestions, patterns, onApplyFix, onDownloadFile, onDownloadAll,
}: {
  iac: IacBundle;
  iacLabel: string;
  arch: NetworkArchitecture;
  cloud: Cloud;
  analysis: Analysis;
  suggestions: Suggestion[];
  patterns: PatternResult[];
  onApplyFix: (fix: NonNullable<Suggestion["fix"]>) => void;
  /** Deprecated — was the fallback list for the removed Deployment Plan
   *  tab. Kept as an optional prop so existing call sites don't break;
   *  remove the call-site argument in the next pass. */
  deploymentPlan?: string[];
  onDownloadFile: (file: IacFile) => void;
  onDownloadAll: () => void;
}) {
  const [tab, setTab] = useState<Tab>("overview");
  const [open, setOpen] = useState(true);

  const TABS: { id: Tab; label: string; icon: React.ComponentType<{ className?: string }> }[] = [
    { id: "overview", label: "Overview", icon: LayoutDashboard },
    { id: "intelligence", label: "Intelligence", icon: Brain },
    { id: "resources", label: "Resources", icon: Table2 },
    { id: "validation", label: "Validation", icon: ShieldAlert },
  ];

  return (
    <div className="border-t border-border bg-card shrink-0">
      <TabStrip
        tabs={TABS}
        active={tab}
        open={open}
        counts={{
          validation: analysis.findings.length,
          resources: analysis.resourceCount,
          intelligence: patterns.length + suggestions.length,
        }}
        onSelect={(id) => { setTab(id); setOpen(true); }}
        onToggleOpen={() => setOpen((o) => !o)}
      />

      {open && (
        <div className="h-64 border-t border-border overflow-hidden">
          {/* `key` on the wrapper restarts the enter animation per tab,
              so content fades + slides on every switch. */}
          <TabPane key={tab}>
            {tab === "overview" && <OverviewPanel arch={arch} analysis={analysis} suggestions={suggestions} />}
            {tab === "intelligence" && <IntelligenceTab patterns={patterns} suggestions={suggestions} onApplyFix={onApplyFix} />}
            {tab === "resources" && <ResourcesTable arch={arch} cloud={cloud} />}
            {tab === "validation" && <ValidationList findings={analysis.findings} />}
          </TabPane>
        </div>
      )}
    </div>
  );
}

// ── Tab strip with sliding underline ──────────────────────────────────────
// One DOM node tracks the active tab — we measure the active button's
// rect and translate the underline to it. This beats per-tab borders
// because the indicator visibly slides between tabs (220ms ease).
function TabStrip<T extends string>({
  tabs, active, open, counts, onSelect, onToggleOpen,
}: {
  tabs: { id: T; label: string; icon: React.ComponentType<{ className?: string }> }[];
  active: T;
  open: boolean;
  counts: Partial<Record<T, number>>;
  onSelect: (id: T) => void;
  onToggleOpen: () => void;
}) {
  const containerRef = useRef<HTMLDivElement | null>(null);
  const buttonRefs = useRef<Map<T, HTMLButtonElement>>(new Map());
  const [indicator, setIndicator] = useState<{ x: number; w: number } | null>(null);

  // Re-measure when the active tab changes or the layout settles.
  // useLayoutEffect avoids a one-frame flash where the underline is
  // mid-slide on first paint.
  useLayoutEffect(() => {
    const btn = buttonRefs.current.get(active);
    const container = containerRef.current;
    if (!btn || !container) return;
    const bRect = btn.getBoundingClientRect();
    const cRect = container.getBoundingClientRect();
    setIndicator({ x: bRect.left - cRect.left, w: bRect.width });
  }, [active, open, tabs.length]);

  return (
    <div
      ref={containerRef}
      className="relative flex items-center gap-1 px-2 h-10"
      // Subtle brand corner-glow on the tab strip so the bottom
      // panel reads as part of the same brand language as the
      // home + project header (violet TL, fuchsia TR).
      style={{
        background:
          "linear-gradient(180deg, color-mix(in oklab, var(--brand-violet) 4%, transparent) 0%, transparent 100%)",
      }}
    >
      {tabs.map((t) => {
        const isActive = t.id === active && open;
        const count = counts[t.id];
        return (
          <button
            key={t.id}
            ref={(el) => {
              if (el) buttonRefs.current.set(t.id, el);
              else buttonRefs.current.delete(t.id);
            }}
            onClick={() => onSelect(t.id)}
            className={cn(
              "flex items-center gap-1.5 px-3 py-1.5 text-xs rounded-md",
              "transition-colors duration-150",
              isActive
                ? "text-foreground font-semibold"
                : "text-muted-foreground hover:text-foreground hover:bg-secondary/50",
            )}
            style={
              isActive
                ? {
                    background:
                      "linear-gradient(135deg, color-mix(in oklab, var(--brand-violet) 8%, transparent) 0%, color-mix(in oklab, var(--brand-fuchsia) 6%, transparent) 100%)",
                  }
                : undefined
            }
          >
            <t.icon className="h-3.5 w-3.5" /> {t.label}
            {count != null && count > 0 && (
              <span
                className="text-[10px] px-1.5 py-0.5 rounded-full tabular-nums font-bold transition-colors"
                style={{
                  background: isActive
                    ? "color-mix(in oklab, var(--brand-violet) 18%, transparent)"
                    : "color-mix(in oklab, var(--color-muted-foreground) 14%, transparent)",
                  color: isActive ? "var(--brand-violet)" : "var(--color-muted-foreground)",
                }}
              >
                {count}
              </span>
            )}
          </button>
        );
      })}

      {/* Sliding indicator — gradient (violet → fuchsia), matches
          the brand language used by the project workspace's tab
          strip and the CommandCenter spotlight block. Hidden when
          the panel is collapsed so the bar doesn't sit under nothing. */}
      {open && indicator && (
        <span
          aria-hidden
          className="absolute bottom-0 h-[2px] rounded-full pointer-events-none"
          style={{
            transform: `translateX(${indicator.x}px)`,
            width: indicator.w,
            background:
              "linear-gradient(90deg, var(--brand-violet) 0%, var(--brand-fuchsia) 100%)",
            transition: "transform 220ms cubic-bezier(.2,.8,.2,1), width 220ms cubic-bezier(.2,.8,.2,1)",
          }}
        />
      )}

      <button
        onClick={onToggleOpen}
        className="ml-auto p-1.5 rounded-md text-muted-foreground hover:text-foreground hover:bg-secondary transition-colors"
        title={open ? "Collapse panel" : "Expand panel"}
      >
        {open ? <ChevronDown className="h-4 w-4" /> : <ChevronUp className="h-4 w-4" />}
      </button>
    </div>
  );
}

// ── Tab pane: fade + 4px slide-up on mount ────────────────────────────────
// Plain CSS because the animation is one-shot, not orchestrated.
function TabPane({ children }: { children: React.ReactNode }) {
  const [mounted, setMounted] = useState(false);
  useEffect(() => {
    // rAF so the initial style commits before the transition target.
    const r = requestAnimationFrame(() => setMounted(true));
    return () => cancelAnimationFrame(r);
  }, []);
  return (
    <div
      className="h-full"
      style={{
        opacity: mounted ? 1 : 0,
        transform: mounted ? "translateY(0)" : "translateY(4px)",
        transition: "opacity 200ms ease-out, transform 200ms ease-out",
      }}
    >
      {children}
    </div>
  );
}

// ── Overview: everything at a glance ──────────────────────────────────────
function OverviewPanel({ arch, analysis, suggestions }: {
  arch: NetworkArchitecture; analysis: Analysis; suggestions: Suggestion[];
}) {
  const high = analysis.findings.filter((f) => f.severity === "high").length;

  // Tile data. Tone drives both the big number's color and the left
  // rail accent — the rail makes severity readable peripherally.
  const tiles: TileSpec[] = [
    {
      label: "Compliance",
      value: `${analysis.complianceScore}%`,
      icon: Shield,
      tone: analysis.complianceScore >= 90 ? "pass" : analysis.complianceScore >= 70 ? "warning" : "fail",
      sub: analysis.complianceScore >= 90 ? "CAF aligned" : `${100 - analysis.complianceScore} pt drift`,
    },
    {
      label: "Security",
      value: `${analysis.securityScore}%`,
      icon: Lock,
      tone: analysis.securityScore >= 85 ? "pass" : analysis.securityScore >= 60 ? "warning" : "fail",
      sub: analysis.securityScore >= 85 ? "Hardened" : "Review posture",
    },
    {
      label: "Cost / mo",
      value: `$${analysis.monthlyUsd.toLocaleString()}`,
      icon: Wallet,
      tone: "neutral",
      sub: "List price · USD",
    },
    {
      label: "Risks",
      value: String(analysis.findings.length),
      icon: AlertTriangle,
      tone: high > 0 ? "fail" : analysis.findings.length ? "warning" : "pass",
      sub: high > 0 ? `${high} high severity` : analysis.findings.length ? "Medium / low only" : "Clean",
    },
    {
      label: "DR readiness",
      value: analysis.drReadiness,
      icon: Globe,
      tone: analysis.drReadiness === "High" ? "pass" : analysis.drReadiness === "Low" ? "fail" : "warning",
      sub: `${analysis.regions.length || 0} region${analysis.regions.length === 1 ? "" : "s"}`,
    },
    {
      label: "AI tips",
      value: String(suggestions.length),
      icon: Sparkles,
      tone: suggestions.length ? "info" : "pass",
      sub: suggestions.length ? "Suggested fixes" : "Nothing to flag",
    },
  ];

  return (
    <div className="h-full overflow-y-auto px-3 py-3 flex flex-col gap-3">
      <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-6 gap-2">
        {tiles.map((t) => <MetricTile key={t.label} spec={t} />)}
      </div>

      <div className="grid sm:grid-cols-2 gap-3 min-h-0">
        <TopologyCard arch={arch} analysis={analysis} />
        <FindingsCard findings={analysis.findings} high={high} />
      </div>
    </div>
  );
}

interface TileSpec {
  label: string;
  value: string;
  sub: string;
  tone: Tone;
  icon: React.ComponentType<{ className?: string }>;
}

function MetricTile({ spec }: { spec: TileSpec }) {
  const Icon = spec.icon;
  const accent = TONE_ACCENT[spec.tone];
  const valueColor = TONE_TEXT_COLOR[spec.tone];
  return (
    <div
      className="relative overflow-hidden rounded-lg card-premium lift-card stat-tile-glow px-3 py-2.5"
      style={{ "--tile-accent": accent } as React.CSSProperties}
    >
      {/* Left rail — peripheral severity signal. Now uses the brand
          accent (violet / indigo / fuchsia / emerald) rather than the
          saturated red/orange that used to scream from the panel. */}
      <span
        aria-hidden
        className="absolute left-0 top-2 bottom-2 w-[3px] rounded-r"
        style={{ background: accent, opacity: 0.85 }}
      />
      <div className="flex items-center justify-between gap-1.5">
        <div className="text-[10px] font-bold uppercase tracking-[0.18em] text-muted-foreground inline-flex items-center gap-1.5">
          <Icon className="h-3 w-3 opacity-80" />
          {spec.label}
        </div>
      </div>
      <div
        className="text-[22px] font-bold tabular-nums tracking-tight leading-none mt-1.5"
        style={{
          color: valueColor || undefined,
          transition: "color 150ms ease-out",
        }}
      >
        {spec.value}
      </div>
      <div className="text-[10px] text-muted-foreground mt-1 truncate">{spec.sub}</div>
    </div>
  );
}

function TopologyCard({ arch, analysis }: { arch: NetworkArchitecture; analysis: Analysis }) {
  const rows: { k: string; v: string }[] = [
    { k: "Pattern", v: arch.topology_pattern || "—" },
    { k: "Cloud", v: analysis.clouds.join(", ") || "—" },
    { k: "Regions", v: analysis.regions.join(", ") || "—" },
    { k: "Networks", v: String(arch.vnets.length) },
    { k: "Resources", v: String(analysis.resourceCount) },
    // IaC row stays REMOVED — Terraform file count lives in the
    // dedicated Terraform tab only.
  ];
  return (
    <section className="flex flex-col min-h-0">
      <header className="flex items-center justify-between mb-1.5">
        <div className="text-[10px] uppercase tracking-wider text-muted-foreground font-medium">
          Topology
        </div>
        <LivePulse />
      </header>
      <div className="rounded-md border border-border/70 bg-gradient-to-b from-card to-card/60 overflow-hidden">
        {rows.map((r, i) => (
          <div
            key={r.k}
            className={cn(
              "flex items-center justify-between gap-3 px-2.5 py-1.5 text-xs",
              i !== rows.length - 1 && "border-b border-border/40",
            )}
          >
            <span className="text-muted-foreground">{r.k}</span>
            <span className="font-medium text-right truncate capitalize tabular-nums">{r.v}</span>
          </div>
        ))}
      </div>
    </section>
  );
}

function FindingsCard({ findings, high }: { findings: Finding[]; high: number }) {
  return (
    <section className="flex flex-col min-h-0">
      <header className="flex items-center gap-1.5 mb-1.5 text-[10px] uppercase tracking-wider text-muted-foreground font-medium">
        Top findings
        {high > 0 && <span className="text-status-fail normal-case tracking-normal">· {high} high</span>}
      </header>
      {findings.length === 0 ? (
        <div className="rounded-md border border-status-pass/30 bg-status-pass/5 px-2.5 py-2 flex items-center gap-2 text-xs text-status-pass">
          <CheckCircle2 className="h-4 w-4 shrink-0" />
          No findings — architecture is clean.
        </div>
      ) : (
        <div className="flex flex-col gap-1.5">
          {findings.slice(0, 3).map((f) => <FindingRow key={f.id} finding={f} />)}
          {findings.length > 3 && (
            <div className="text-[10px] text-muted-foreground pl-2">
              + {findings.length - 3} more in the Validation tab
            </div>
          )}
        </div>
      )}
    </section>
  );
}

function FindingRow({ finding }: { finding: Finding }) {
  // Severity-tinted left border — same vocabulary as the metric tiles
  // so the data dashboard reads as one system.
  const border =
    finding.severity === "high" ? "border-l-status-fail" :
    finding.severity === "medium" ? "border-l-status-warning" :
    "border-l-status-info";
  return (
    <div
      className={cn(
        "rounded-md border border-border/70 border-l-[3px] bg-gradient-to-b from-card to-card/60 px-2.5 py-1.5",
        border,
      )}
    >
      <div className="text-xs leading-snug">{finding.message}</div>
      <div className="text-[10px] text-muted-foreground mt-0.5">
        {finding.framework}{finding.where ? ` · ${finding.where}` : ""}
      </div>
    </div>
  );
}

// Liveness indicator. Confirms the panel is reactive to canvas edits
// without claiming "live data" — these numbers recompute on every
// React render of the studio, which IS effectively real-time.
function LivePulse() {
  return (
    <div className="inline-flex items-center gap-1 text-[10px] text-muted-foreground">
      <span className="relative inline-flex h-1.5 w-1.5">
        <span className="absolute inset-0 rounded-full bg-status-pass animate-subtle-pulse" />
        <span className="absolute inset-0 rounded-full bg-status-pass" />
      </span>
      <Activity className="h-2.5 w-2.5 opacity-60" />
      <span>Live</span>
    </div>
  );
}

// ── IaC explorer: file tree (left) + viewer (right) ───────────────────────
function IacExplorer({ iac, onDownloadFile, onDownloadAll }: {
  iac: IacBundle; onDownloadFile: (f: IacFile) => void; onDownloadAll: () => void;
}) {
  const [selected, setSelected] = useState(iac.primary);
  // Keep selection valid when the format/bundle changes.
  useEffect(() => {
    if (!iac.files.some((f) => f.path === selected)) setSelected(iac.primary);
  }, [iac, selected]);
  const file = iac.files.find((f) => f.path === selected) ?? iac.files[0];

  return (
    <div className="h-full flex">
      <div className="w-56 shrink-0 border-r border-border overflow-y-auto py-1">
        <div className="px-3 py-1.5 flex items-center justify-between">
          <span className="text-[10px] uppercase tracking-wider text-muted-foreground inline-flex items-center gap-1">
            <Folder className="h-3 w-3" /> {iac.files.length} files
          </span>
          <button
            onClick={onDownloadAll}
            className="text-[10px] text-muted-foreground hover:text-foreground inline-flex items-center gap-1 transition-colors"
            title="Download all files"
          >
            <DownloadCloud className="h-3 w-3" /> all
          </button>
        </div>
        {iac.files.map((f) => (
          <button
            key={f.path}
            onClick={() => setSelected(f.path)}
            className={cn(
              "w-full text-left px-3 py-1 text-[11px] font-mono flex items-center gap-1.5 transition-colors",
              f.path === selected ? "bg-secondary text-foreground" : "text-muted-foreground hover:text-foreground",
            )}
            title={f.path}
          >
            <FileText className="h-3 w-3 shrink-0 opacity-60" />
            <span className="truncate">{f.path}</span>
          </button>
        ))}
      </div>
      <div className="flex-1 min-w-0 overflow-auto p-2">
        {file && (
          <div className="flex flex-col gap-1.5">
            <div className="flex items-center justify-end">
              <button
                onClick={() => onDownloadFile(file)}
                className="text-[11px] text-muted-foreground hover:text-foreground inline-flex items-center gap-1 transition-colors"
              >
                <Download className="h-3 w-3" /> Download {file.path.split("/").pop()}
              </button>
            </div>
            <CodeViewer code={file.content} language={file.language} filename={file.path} maxHeight={196} />
          </div>
        )}
      </div>
    </div>
  );
}

// ── Resources table: real naming / CIDR / region / tier ───────────────────
const NET_LABEL: Record<Cloud, { net: string; subnet: string }> = {
  azure: { net: "Virtual Network", subnet: "Subnet" },
  aws: { net: "VPC", subnet: "Subnet" },
  gcp: { net: "VPC Network", subnet: "Subnetwork" },
};

function ResourcesTable({ arch, cloud }: { arch: NetworkArchitecture; cloud: Cloud }) {
  const labels = NET_LABEL[cloud];
  type Row = { indent: number; name: string; type: string; region: string; cidr: string; tier: string };
  const rows: Row[] = [];
  for (const vnet of arch.vnets) {
    rows.push({ indent: 0, name: vnet.name, type: labels.net, region: vnet.region, cidr: vnet.cidr, tier: vnet.role });
    for (const subnet of vnet.subnets) {
      rows.push({ indent: 1, name: subnet.name, type: labels.subnet, region: vnet.region, cidr: subnet.cidr, tier: subnet.purpose });
      for (const svc of subnet.services) {
        rows.push({ indent: 2, name: svc.name, type: svc.kind, region: vnet.region, cidr: svc.private_endpoint ? "private endpoint" : "—", tier: subnet.purpose });
      }
    }
  }
  if (rows.length === 0) return <Empty text="No resources yet — add components to the canvas." />;
  return (
    <div className="h-full overflow-auto">
      <table className="w-full text-xs">
        <thead className="sticky top-0 bg-card z-10">
          <tr className="text-left text-[10px] uppercase tracking-wider text-muted-foreground border-b border-border">
            <th className="font-medium px-3 py-2">Resource</th>
            <th className="font-medium px-3 py-2">Type</th>
            <th className="font-medium px-3 py-2">Region</th>
            <th className="font-medium px-3 py-2">CIDR / Address</th>
            <th className="font-medium px-3 py-2">Tier</th>
          </tr>
        </thead>
        <tbody>
          {rows.map((r, i) => (
            <tr key={i} className="border-b border-border/40 hover:bg-secondary/30 transition-colors">
              <td className="px-3 py-1.5" style={{ paddingLeft: 12 + r.indent * 16 }}>
                <span className={r.indent === 0 ? "font-medium" : r.indent === 2 ? "text-muted-foreground" : ""}>{r.name}</span>
              </td>
              <td className="px-3 py-1.5 capitalize text-muted-foreground">{r.type}</td>
              <td className="px-3 py-1.5 text-muted-foreground">{r.region}</td>
              <td className="px-3 py-1.5 font-mono text-[11px]">{r.cidr}</td>
              <td className="px-3 py-1.5 text-muted-foreground capitalize">{r.tier}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

function dotColor(s: Severity) {
  return s === "high" ? "bg-status-fail" : s === "medium" ? "bg-status-warning" : "bg-status-info";
}

function ValidationList({ findings }: { findings: Finding[] }) {
  // AS C1 close-out (A2) — surface the streaming validation findings
  // from ``useValidationStream`` ALONGSIDE the analyze.ts findings.
  // Two sections so the user knows which engine each finding came
  // from + can act on them separately.
  const liveFindings = useContext(FindingsContext).findings;

  const empty = findings.length === 0 && liveFindings.length === 0;
  if (empty) return <Empty text="No validation findings — architecture looks clean." />;

  return (
    <div className="h-full overflow-y-auto p-3 flex flex-col gap-3 text-sm">
      {liveFindings.length > 0 && (
        <section>
          <header className="flex items-center gap-1.5 mb-1.5 text-[10px] uppercase tracking-wider text-muted-foreground font-medium">
            Live · server validator
            <span className="px-1 rounded bg-secondary tabular-nums">{liveFindings.length}</span>
          </header>
          <div className="flex flex-col gap-1.5">
            {liveFindings.map((f, i) => {
              const border =
                f.severity === "error" ? "border-l-status-fail" :
                f.severity === "warning" ? "border-l-status-warning" :
                "border-l-status-info";
              return (
                <div
                  key={`live-${i}`}
                  className={cn(
                    "rounded-md border border-border/70 border-l-[3px] bg-gradient-to-b from-card to-card/60 px-2.5 py-2",
                    border,
                  )}
                >
                  <div className="text-xs leading-snug">{f.message}</div>
                  <div className="text-[10px] text-muted-foreground mt-0.5 inline-flex items-center gap-1">
                    <span className="font-mono">{f.code}</span>
                    <span>·</span>
                    <span>
                      {f.target.kind === "vnet" && `vnet: ${f.target.vnet}`}
                      {f.target.kind === "subnet" && `subnet: ${f.target.vnet} / ${f.target.subnet}`}
                      {f.target.kind === "service" && `service: ${f.target.vnet} / ${f.target.subnet} / ${f.target.service}`}
                      {f.target.kind === "connection" && `connection #${f.target.connection_index}`}
                      {f.target.kind === "global" && "global"}
                    </span>
                  </div>
                </div>
              );
            })}
          </div>
        </section>
      )}

      {findings.length > 0 && (
        <section>
          <header className="flex items-center gap-1.5 mb-1.5 text-[10px] uppercase tracking-wider text-muted-foreground font-medium">
            Client-side · CAF / Well-Architected lint
            <span className="px-1 rounded bg-secondary tabular-nums">{findings.length}</span>
          </header>
          <div className="flex flex-col gap-1.5">
            {findings.map((f) => {
              const border =
                f.severity === "high" ? "border-l-status-fail" :
                f.severity === "medium" ? "border-l-status-warning" :
                "border-l-status-info";
              return (
                <div
                  key={f.id}
                  className={cn(
                    "rounded-md border border-border/70 border-l-[3px] bg-gradient-to-b from-card to-card/60 px-2.5 py-2",
                    border,
                  )}
                >
                  <div className="flex items-start gap-2">
                    <span className={cn("h-2 w-2 rounded-full mt-1 shrink-0", dotColor(f.severity))} />
                    <div className="min-w-0">
                      <div className="text-xs leading-snug">{f.message}</div>
                      <div className="text-[10px] text-muted-foreground mt-0.5">
                        {f.framework}{f.where ? ` · ${f.where}` : ""}
                      </div>
                    </div>
                  </div>
                </div>
              );
            })}
          </div>
        </section>
      )}
    </div>
  );
}

// Removed in the Studio trim:
//   • AiList — now rendered inside IntelligenceTab as a SuggestionCard section
//   • Logs — empty placeholder; no real agent-trace integration yet
//   • Plan — Deployment Plan tab; project plan lives in AI Workspace

function Empty({ text }: { text: string }) {
  return <div className="h-full flex items-center justify-center text-xs text-muted-foreground">{text}</div>;
}
