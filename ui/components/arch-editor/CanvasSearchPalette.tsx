// Cmd-K / Ctrl-K search palette over the architecture (Designer A9).
// Searches across VNets, Subnets, and Services in the current arch.
// Picking a result selects the corresponding node + flies the
// viewport to it using ReactFlow's ``setCenter``.
//
// Keeps the dependency surface tiny — no command-bar library, just
// a controlled modal + an input + a filtered list. The match is a
// case-insensitive substring against the element name (extends to
// fuzzy match later if call sites ask).
import { useEffect, useMemo, useRef, useState } from "react";
import { Search, X, Network, Layers, Cpu } from "lucide-react";
import { useReactFlow } from "@xyflow/react";

import type { NetworkArchitecture, Selection } from "./types";


interface SearchHit {
  /** Unique id for keying the result list. */
  id: string;
  /** Display label — what the user sees. */
  label: string;
  /** "VNet" / "Subnet" / "Service" — surfaced as a chip. */
  kind: "vnet" | "subnet" | "service";
  /** Selection payload — what the caller sets when this row is picked. */
  selection: Selection;
  /** The DOM node id ReactFlow uses (for setCenter). */
  flowNodeId: string;
  /** Subtitle line — e.g. parent VNet/Subnet + cidr. */
  sub: string;
}


export interface CanvasSearchPaletteProps {
  open: boolean;
  onClose: () => void;
  arch: NetworkArchitecture;
  onPick: (selection: Selection) => void;
}


export function CanvasSearchPalette({
  open, onClose, arch, onPick,
}: CanvasSearchPaletteProps) {
  const [query, setQuery] = useState("");
  const [cursor, setCursor] = useState(0);
  const inputRef = useRef<HTMLInputElement>(null);
  const { setCenter, getNode } = useReactFlow();

  // Build the search index from the architecture. Cheap — we don't
  // memoise across closes because a fresh open should see the latest
  // arch with no stale references.
  const allHits = useMemo<SearchHit[]>(() => {
    const hits: SearchHit[] = [];
    for (const v of arch.vnets) {
      hits.push({
        id: `vnet::${v.name}`,
        label: v.name,
        kind: "vnet",
        selection: { kind: "vnet", vnetName: v.name },
        flowNodeId: `vnet::${v.name}`,
        sub: `VNet · ${v.cidr} · ${v.region}`,
      });
      for (const s of v.subnets) {
        hits.push({
          id: `subnet::${v.name}::${s.name}`,
          label: s.name,
          kind: "subnet",
          selection: { kind: "subnet", vnetName: v.name, subnetName: s.name },
          flowNodeId: `subnet::${v.name}::${s.name}`,
          sub: `Subnet · ${v.name} · ${s.cidr}`,
        });
        s.services.forEach((svc, k) => {
          hits.push({
            id: `svc::${v.name}::${s.name}::${k}`,
            label: svc.name,
            kind: "service",
            selection: { kind: "service", vnetName: v.name, subnetName: s.name, serviceIndex: k },
            flowNodeId: `svc::${v.name}::${s.name}::${k}`,
            sub: `Service · ${v.name} / ${s.name}`,
          });
        });
      }
    }
    return hits;
  }, [arch]);

  const filtered = useMemo(() => {
    const q = query.trim().toLowerCase();
    if (!q) return allHits.slice(0, 24);
    return allHits
      .filter((h) => h.label.toLowerCase().includes(q) || h.sub.toLowerCase().includes(q))
      .slice(0, 24);
  }, [allHits, query]);

  // Reset cursor + focus input on open.
  useEffect(() => {
    if (open) {
      setQuery("");
      setCursor(0);
      // Defer focus to after the modal mounts.
      window.setTimeout(() => inputRef.current?.focus(), 16);
    }
  }, [open]);

  // Keep cursor in bounds when the filtered list shrinks.
  useEffect(() => {
    if (cursor >= filtered.length) setCursor(Math.max(0, filtered.length - 1));
  }, [filtered.length, cursor]);

  if (!open) return null;

  const onPickHit = (hit: SearchHit): void => {
    onPick(hit.selection);
    // Fly to the node — ``setCenter`` animates the viewport so the
    // node lands at the centre. The ``zoom`` argument is held at the
    // current zoom level (read via getNode → position is the world
    // coord; we use a fixed 1.2 for a nice "I'm focused on this" feel).
    const node = getNode(hit.flowNodeId);
    if (node) {
      const { position } = node;
      // Add half the node's width/height when measured is available so
      // the centre lands on the node centre rather than top-left.
      const cx = position.x + (node.measured?.width ?? node.width ?? 0) / 2;
      const cy = position.y + (node.measured?.height ?? node.height ?? 0) / 2;
      setCenter(cx, cy, { zoom: 1.2, duration: 400 });
    }
    onClose();
  };

  const onKeyDown = (e: React.KeyboardEvent): void => {
    if (e.key === "ArrowDown") {
      e.preventDefault();
      setCursor((c) => Math.min(c + 1, filtered.length - 1));
    } else if (e.key === "ArrowUp") {
      e.preventDefault();
      setCursor((c) => Math.max(c - 1, 0));
    } else if (e.key === "Enter") {
      e.preventDefault();
      const hit = filtered[cursor];
      if (hit) onPickHit(hit);
    } else if (e.key === "Escape") {
      e.preventDefault();
      onClose();
    }
  };

  return (
    <div
      className="fixed inset-0 z-50 flex items-start justify-center pt-24 px-4 bg-black/40 backdrop-blur-sm"
      onClick={onClose}
      role="dialog"
      aria-modal="true"
      aria-label="Architecture search"
    >
      <div
        onClick={(e) => e.stopPropagation()}
        className="w-full max-w-xl rounded-xl border border-border bg-card shadow-2xl overflow-hidden"
      >
        <div className="flex items-center gap-2 px-4 py-3 border-b border-border">
          <Search className="h-4 w-4 text-muted-foreground" />
          <input
            ref={inputRef}
            value={query}
            onChange={(e) => { setQuery(e.target.value); setCursor(0); }}
            onKeyDown={onKeyDown}
            placeholder="Find a VNet, subnet, or service…"
            className="flex-1 bg-transparent outline-none text-[14px]"
          />
          <button
            type="button"
            onClick={onClose}
            className="text-muted-foreground hover:text-foreground"
            aria-label="Close"
          >
            <X className="h-4 w-4" />
          </button>
        </div>

        {filtered.length === 0 ? (
          <div className="px-4 py-10 text-center text-sm text-muted-foreground">
            {query ? "No matches." : "Add nodes to the canvas to search them."}
          </div>
        ) : (
          <ul className="max-h-80 overflow-y-auto py-1">
            {filtered.map((hit, i) => (
              <li key={hit.id}>
                <button
                  type="button"
                  onClick={() => onPickHit(hit)}
                  onMouseEnter={() => setCursor(i)}
                  className={
                    "w-full flex items-center gap-3 px-4 py-2 text-left text-[13px] " +
                    (i === cursor ? "bg-secondary" : "hover:bg-secondary/60")
                  }
                >
                  <KindIcon kind={hit.kind} />
                  <span className="flex flex-col min-w-0 flex-1">
                    <span className="font-medium truncate">{hit.label}</span>
                    <span className="text-[11px] text-muted-foreground truncate">{hit.sub}</span>
                  </span>
                  <KindChip kind={hit.kind} />
                </button>
              </li>
            ))}
          </ul>
        )}

        <div className="flex items-center justify-between px-4 py-2 border-t border-border text-[10.5px] text-muted-foreground">
          <span className="inline-flex items-center gap-2">
            <kbd className="px-1 rounded bg-secondary border border-border font-mono">↑</kbd>
            <kbd className="px-1 rounded bg-secondary border border-border font-mono">↓</kbd>
            navigate
          </span>
          <span className="inline-flex items-center gap-2">
            <kbd className="px-1 rounded bg-secondary border border-border font-mono">⏎</kbd>
            select · fly to
          </span>
          <span className="inline-flex items-center gap-2">
            <kbd className="px-1 rounded bg-secondary border border-border font-mono">Esc</kbd>
            close
          </span>
        </div>
      </div>
    </div>
  );
}


function KindIcon({ kind }: { kind: SearchHit["kind"] }) {
  const Icon = kind === "vnet" ? Network : kind === "subnet" ? Layers : Cpu;
  return (
    <span className="inline-flex h-7 w-7 items-center justify-center rounded-md bg-status-purple/15 text-status-purple shrink-0">
      <Icon className="h-3.5 w-3.5" />
    </span>
  );
}


function KindChip({ kind }: { kind: SearchHit["kind"] }) {
  const label = kind === "vnet" ? "VNet" : kind === "subnet" ? "Subnet" : "Service";
  return (
    <span className="text-[10px] uppercase tracking-wider text-muted-foreground shrink-0">
      {label}
    </span>
  );
}
