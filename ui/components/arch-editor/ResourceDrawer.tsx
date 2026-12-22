// Brainboard-style left palette. Lists every entry in the stencil catalog,
// grouped by ServiceKind, with a search box at the top. Each row is draggable
// onto the canvas; the editor's onDrop handler reads the catalog key from
// the drag payload and inserts a new service into the targeted subnet (or
// the currently-selected subnet if the drop misses a subnet).

import { Search, X, Boxes, BookMarked, Network, Layers, MapPin, Building2 } from "lucide-react";
import { useMemo, useState } from "react";

import { CLOUD_COLOR, CLOUD_LABEL, iconUrlFor, STENCIL_CATALOG, type StencilEntry } from "./stencil-catalog";
import type { Cloud, ServiceKind } from "./types";
import { BottomAccordions, TemplatesTab } from "./sidebar-extras";
import type { LibraryItem } from "../../features/architecture-studio/library";


// ── Container drag MIME (Designer redesign D1) ─────────────────────
//
// The unified palette lets the user drag VNet / Subnet / Region (and
// later Resource Group, in D3) onto the canvas exactly like services.
// We use a separate MIME from ``STENCIL_DRAG_MIME`` so the existing
// service-drop logic in ArchEditor stays intact + the new container
// drop logic can dispatch cleanly.
//
// The data attached to the drag is the container kind verbatim:
// ``"vnet" | "subnet" | "region" | "resource-group"``.

export const CONTAINER_DRAG_MIME = "application/x-mado-container-key";

export type ContainerKind = "vnet" | "subnet" | "region" | "resource-group";

/** Metadata for the palette + drag preview. */
export const CONTAINER_PALETTE: {
  kind: ContainerKind;
  label: string;
  sub: string;
  icon: React.ComponentType<{ className?: string }>;
  /** When set, the row only appears when the project's cloud matches.
   *  Resource Group lands in D3 with ``cloud: "azure"`` so it shows
   *  up only for Azure projects; the others are cloud-agnostic. */
  cloud?: Cloud;
}[] = [
  { kind: "region",         label: "Region",         sub: "Cloud region — top-level scope",     icon: MapPin },
  { kind: "vnet",           label: "VNet",           sub: "Virtual network / VPC",              icon: Network },
  { kind: "subnet",         label: "Subnet",         sub: "Address range inside a VNet",        icon: Layers },
  // Resource Group is a placeholder here; the D3 commit (next) makes
  // it a real, fully-wired container node + Terraform output.
  { kind: "resource-group", label: "Resource Group", sub: "Azure billing + tag scope",          icon: Building2, cloud: "azure" },
];

type CloudFilter = "all" | Cloud;
const CLOUD_TABS: CloudFilter[] = ["all", "azure", "aws", "gcp"];
const CLOUD_TAB_LABEL: Record<CloudFilter, string> = {
  all: "All",
  azure: CLOUD_LABEL.azure,
  aws: CLOUD_LABEL.aws,
  gcp: CLOUD_LABEL.gcp,
};

const KIND_ORDER: ServiceKind[] = [
  "compute", "data", "storage", "ai", "integration", "network", "security", "monitoring",
];

const KIND_LABEL: Record<ServiceKind, string> = {
  compute: "Compute", data: "Data", storage: "Storage", ai: "AI",
  integration: "Integration", network: "Networking", security: "Security",
  monitoring: "Monitoring",
};

export const STENCIL_DRAG_MIME = "application/x-mado-stencil-key";

type Props = {
  onClose?: () => void;
  /** Adding via click — falls back to the selected/default subnet. */
  onAddService?: (entry: StencilEntry) => void;
  /** Click-to-add affordance (always on now; target is resolved by the editor). */
  canQuickAdd?: boolean;
  /** When set, scope the catalog to a single cloud and hide the cloud tabs.
   *  Each project is bound to one cloud (see lib/projects.ts). */
  lockCloud?: Cloud;
  // ── Brainboard-shape extras (C4b). All optional — the drawer still works
  //    standalone if the parent doesn't wire them.
  /** Variables / Locals / Outputs counts, derived in the parent from the
   *  generated IaC bundle so the strip stays read-only and live. */
  vloCounts?: { vars: number; locals: number; outputs: number };
  /** Templates tab "Use" handler — loads the library blueprint onto the canvas. */
  onUseLibraryItem?: (item: LibraryItem) => void;
  /** Bottom-accordion actions — wired to the existing canvas mutators. */
  onOpenLibrary?: () => void;
  onAddNote?: () => void;
  /** D4 — unified add-annotation hook used by the Design palette pickers.
   *  Replaces the old onAddShape / onAddLogo single-purpose props. */
  onAddAnnotation?: (patch: Partial<import("../../lib/projects").CanvasAnnotation> & { type: import("../../lib/projects").CanvasAnnotation["type"] }) => void;
  onAddVNet?: () => void;
  onAddSubnet?: () => void;
};

type TopTab = "resources" | "templates";

export function ResourceDrawer({
  onClose, onAddService, canQuickAdd, lockCloud,
  vloCounts, onUseLibraryItem, onOpenLibrary, onAddNote, onAddAnnotation, onAddVNet, onAddSubnet,
}: Props) {
  const [topTab, setTopTab] = useState<TopTab>("resources");
  const [query, setQuery] = useState("");
  const [cloudFilter, setCloudFilter] = useState<CloudFilter>(() => {
    if (lockCloud) return lockCloud;
    try {
      const v = localStorage.getItem("mado.archEditor.cloudFilter");
      if (v === "azure" || v === "aws" || v === "gcp" || v === "all") return v;
    } catch { /* ignore */ }
    return "all";
  });
  const effectiveFilter: CloudFilter = lockCloud ?? cloudFilter;
  const onCloudFilterChange = (c: CloudFilter) => {
    setCloudFilter(c);
    try { localStorage.setItem("mado.archEditor.cloudFilter", c); } catch { /* ignore */ }
  };

  const grouped = useMemo(() => {
    const q = query.trim().toLowerCase();
    const matches = (e: StencilEntry) => {
      if (effectiveFilter !== "all" && e.cloud !== effectiveFilter) return false;
      if (!q) return true;
      return (
        e.display.toLowerCase().includes(q) ||
        e.key.includes(q) ||
        e.aliases.some((a) => a.includes(q))
      );
    };

    const out: Record<ServiceKind, StencilEntry[]> = {} as Record<ServiceKind, StencilEntry[]>;
    for (const k of KIND_ORDER) out[k] = [];
    for (const e of STENCIL_CATALOG) {
      if (matches(e)) out[e.kind].push(e);
    }
    return out;
  }, [query, effectiveFilter]);

  const totalMatches = KIND_ORDER.reduce((sum, k) => sum + grouped[k].length, 0);
  const totalForCloud = (c: CloudFilter) =>
    c === "all" ? STENCIL_CATALOG.length : STENCIL_CATALOG.filter((e) => e.cloud === c).length;

  return (
    <div className="flex flex-col h-full bg-card border-r border-border">
      {/* Top tabs — Resources | Templates (Brainboard parity, C4b). */}
      <div className="flex border-b border-border">
        <TopTabButton active={topTab === "resources"} onClick={() => setTopTab("resources")} icon={Boxes}     label="Resources" />
        <TopTabButton active={topTab === "templates"} onClick={() => setTopTab("templates")} icon={BookMarked} label="Templates" />
        {onClose && (
          <button
            type="button"
            onClick={onClose}
            className="p-2 text-muted-foreground hover:bg-secondary border-l border-border"
            title="Hide resources"
          >
            <X className="h-3.5 w-3.5" />
          </button>
        )}
      </div>

      {topTab === "templates" ? (
        <div className="flex-1 overflow-y-auto">
          <TemplatesTab lockCloud={lockCloud} onUseLibraryItem={onUseLibraryItem} />
        </div>
      ) : (
        <>
          {/* Cloud filter tabs — hidden when the project locks a single cloud */}
          {!lockCloud && (
          <div className="flex border-b border-border">
            {CLOUD_TABS.map((c) => {
              const active = c === cloudFilter;
              const accent = c === "all" ? "#475569" : CLOUD_COLOR[c];
              return (
                <button
                  key={c}
                  type="button"
                  onClick={() => onCloudFilterChange(c)}
                  className="flex-1 py-1.5 text-[11px] font-semibold uppercase tracking-wide transition-colors hover:bg-secondary"
                  style={{
                    color: active ? accent : undefined,
                    borderBottom: active ? `2px solid ${accent}` : "2px solid transparent",
                  }}
                >
                  {CLOUD_TAB_LABEL[c]}
                </button>
              );
            })}
          </div>
          )}

          <div className="p-2 border-b border-border">
            <div className="relative">
              <Search className="absolute left-2 top-1/2 -translate-y-1/2 h-3.5 w-3.5 text-muted-foreground" />
              <input
                value={query}
                onChange={(e) => setQuery(e.target.value)}
                placeholder={lockCloud ? `Search ${CLOUD_LABEL[lockCloud]} services...` : "Search services..."}
                className="w-full pl-7 pr-2 py-1.5 text-xs bg-background border border-border rounded focus:outline-none focus:ring-1 focus:ring-primary"
              />
            </div>
            {query && (
              <div className="text-[10px] text-muted-foreground mt-1.5">
                {totalMatches} match{totalMatches === 1 ? "" : "es"}
              </div>
            )}
          </div>

          {/* Studio trim — VLO strip removed. Variables/Locals/Outputs
              counts were a niche IaC-debugging widget; the IaC tab in
              the bottom panel + the dedicated Composer view cover the
              same data more thoroughly. The ``vloCounts`` prop stays
              accepted (optional) so existing call sites compile. */}

          <div className="flex-1 overflow-y-auto">
            {/* ── Containers section (D1) ─────────────────────────────
                Sits at the top of the resource list so dragging a
                VNet / Subnet / Region into the canvas is as natural
                as dragging a service. Resource Group filters by the
                project's locked cloud (Azure-only in D3). */}
            <ContainerSection lockCloud={lockCloud} />

            <div className="px-2 py-1 text-[10px] text-muted-foreground border-t border-border/60 mt-1">
              {totalForCloud(effectiveFilter)} services
            </div>
            {KIND_ORDER.map((kind) => {
              const items = grouped[kind];
              if (!items.length) return null;
              return (
                <div key={kind} className="py-1">
                  <div className="px-3 py-1 text-[10px] font-semibold uppercase tracking-wider text-muted-foreground sticky top-0 bg-card/95 backdrop-blur z-10">
                    {KIND_LABEL[kind]}
                  </div>
                  {items.map((e) => (
                    <ResourceRow
                      key={e.key}
                      entry={e}
                      onAdd={canQuickAdd ? () => onAddService?.(e) : undefined}
                    />
                  ))}
                </div>
              );
            })}
          </div>

          <BottomAccordions
            onOpenLibrary={onOpenLibrary}
            onAddNote={onAddNote}
            onAddVNet={onAddVNet}
            onAddSubnet={onAddSubnet}
            onAddAnnotation={onAddAnnotation}
          />

          <div className="p-2 border-t border-border text-[10px] text-muted-foreground leading-relaxed">
            Drag containers or services into the canvas. Drop a container
            onto another container to nest (Subnet → VNet, VNet → Region).
            Empty canvas? The drop scaffolds the parents you need.
          </div>
        </>
      )}
    </div>
  );
}

function TopTabButton({ active, onClick, icon: Icon, label }: {
  active: boolean; onClick: () => void; icon: React.ComponentType<{ className?: string }>; label: string;
}) {
  return (
    <button
      type="button"
      onClick={onClick}
      className={`flex-1 flex items-center justify-center gap-1.5 py-2 text-[11px] font-semibold uppercase tracking-wide transition-colors ${active ? "bg-card text-foreground border-b-2 border-status-purple" : "text-muted-foreground hover:bg-secondary border-b-2 border-transparent"}`}
    >
      <Icon className="h-3 w-3" /> {label}
    </button>
  );
}

// ── Containers (D1) ───────────────────────────────────────────────


function ContainerSection({ lockCloud }: { lockCloud?: Cloud }) {
  const visible = CONTAINER_PALETTE.filter((c) => !c.cloud || c.cloud === lockCloud);
  return (
    <div className="py-1 border-b border-border/60">
      <div className="px-3 py-1 text-[10px] font-semibold uppercase tracking-wider text-muted-foreground sticky top-0 bg-card/95 backdrop-blur z-10">
        Containers
      </div>
      {visible.map((c) => (
        <ContainerRow key={c.kind} kind={c.kind} label={c.label} sub={c.sub} Icon={c.icon} />
      ))}
    </div>
  );
}


function ContainerRow({
  kind, label, sub, Icon,
}: {
  kind: ContainerKind;
  label: string;
  sub: string;
  Icon: React.ComponentType<{ className?: string }>;
}) {
  return (
    <div
      role="button"
      tabIndex={0}
      draggable
      onDragStart={(e) => {
        e.dataTransfer.effectAllowed = "copy";
        e.dataTransfer.setData(CONTAINER_DRAG_MIME, kind);
        e.dataTransfer.setData("text/plain", label);
      }}
      className="flex items-center gap-2 px-3 py-1.5 cursor-grab active:cursor-grabbing hover:bg-secondary text-xs"
      title={`Drag onto the canvas to add a ${label}. Drop onto an existing container to nest.`}
    >
      <span className="inline-flex h-5 w-5 items-center justify-center rounded bg-status-purple/15 text-status-purple shrink-0">
        <Icon className="h-3 w-3" />
      </span>
      <span className="flex flex-col leading-tight min-w-0 flex-1">
        <span className="font-medium text-foreground truncate">{label}</span>
        <span className="text-[10px] text-muted-foreground truncate">{sub}</span>
      </span>
    </div>
  );
}


function ResourceRow({
  entry, onAdd,
}: {
  entry: StencilEntry;
  onAdd?: () => void;
}) {
  const iconUrl = iconUrlFor(entry.key);
  return (
    <div
      role="button"
      tabIndex={0}
      draggable
      onDragStart={(e) => {
        e.dataTransfer.effectAllowed = "copy";
        e.dataTransfer.setData(STENCIL_DRAG_MIME, entry.key);
        e.dataTransfer.setData("text/plain", entry.display);
      }}
      onClick={onAdd}
      onKeyDown={(e) => { if (e.key === "Enter" && onAdd) onAdd(); }}
      className="flex items-center gap-2 px-3 py-1.5 cursor-grab active:cursor-grabbing hover:bg-secondary text-xs group"
      title={onAdd ? `Click or drag to add ${entry.display}` : `Drag onto canvas to add ${entry.display}`}
    >
      {iconUrl ? (
        <img src={iconUrl} alt="" className="w-5 h-5 shrink-0" draggable={false} />
      ) : (
        <div className="w-5 h-5 rounded bg-secondary shrink-0" />
      )}
      <span className="truncate flex-1">{entry.display}</span>
      <span
        className="px-1 rounded text-[8px] font-extrabold uppercase tracking-wider shrink-0"
        style={{ background: `${CLOUD_COLOR[entry.cloud]}1a`, color: CLOUD_COLOR[entry.cloud] }}
      >
        {entry.cloud}
      </span>
    </div>
  );
}
