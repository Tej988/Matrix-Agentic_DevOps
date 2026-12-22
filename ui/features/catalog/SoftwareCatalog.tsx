// Software Catalog — Backstage-shaped index of every Component / System /
// API / Resource the platform knows about. Auto-derived from the active
// projects (every service becomes a Component, every project a System)
// plus any manually registered entities.
//
// Layout: ModuleShell with kind tabs on the left, table + detail drawer
// on the right. Detail drawer collapses when no row is selected so the
// table stays primary on first land.
import { useMemo, useState } from "react";
import { useLocation } from "react-router-dom";
import { AnimatePresence } from "framer-motion";
import {
  BookMarked, Boxes, Layers, Plug, Database, Search, X, Filter, RefreshCw, Plus, Trash2,
} from "lucide-react";
import { Card, CardContent } from "../../components/ui/card";
import { Badge } from "../../components/ui/badge";
import { Button } from "../../components/ui/button";
import { useToast } from "../../components/ui/toast";
import { ModuleShell, type ShellSection } from "../_shared/ModuleShell";
import type { CatalogEntity, EntityKind } from "./catalog-types";
import { useCatalogEntities, removeEntity } from "./catalog-store";
import { pressableRow } from "../../lib/interaction";
import { EntityDetailDrawer } from "./EntityDetailDrawer";
import { KIND_META, LIFECYCLE_TONE } from "./catalog-meta";
import { RegisterEntityModal } from "./RegisterEntityModal";
import { EmptyState } from "../../components/ui/empty-state";

type Tab = "all" | "Component" | "System" | "API" | "Resource";

const SECTIONS: ShellSection[] = [
  { id: "all",       label: "All entities", icon: BookMarked, group: "Browse" },
  { id: "Component", label: "Components",   icon: Boxes,      group: "Kind" },
  { id: "System",    label: "Systems",      icon: Layers,     group: "Kind" },
  { id: "API",       label: "APIs",         icon: Plug,       group: "Kind" },
  { id: "Resource",  label: "Resources",    icon: Database,   group: "Kind" },
];

export default function SoftwareCatalog() {
  const entities = useCatalogEntities();
  const location = useLocation();
  const toast = useToast();
  const [tab, setTab] = useState<Tab>("all");
  const [query, setQuery] = useState("");
  const [tagFilter, setTagFilter] = useState<string | null>(null);
  const [ownerFilter, setOwnerFilter] = useState<string | null>(null);
  // Honour ?focus=<entityId> on first land — used by SRE TriageView's
  // "View in catalog" deep-link so the row is preselected.
  const [selectedId, setSelectedId] = useState<string | null>(() => {
    const url = new URLSearchParams(location.search);
    return url.get("focus");
  });
  const [registerOpen, setRegisterOpen] = useState(false);

  const filtered = useMemo(() => {
    let out = entities;
    if (tab !== "all") out = out.filter((e) => e.kind === tab);
    if (query.trim()) {
      const q = query.trim().toLowerCase();
      out = out.filter((e) =>
        e.name.toLowerCase().includes(q)
        || e.description?.toLowerCase().includes(q)
        || e.tags.some((t) => t.toLowerCase().includes(q))
        || e.owner?.toLowerCase().includes(q),
      );
    }
    if (tagFilter) out = out.filter((e) => e.tags.includes(tagFilter));
    if (ownerFilter) out = out.filter((e) => e.owner === ownerFilter);
    return out;
  }, [entities, tab, query, tagFilter, ownerFilter]);

  // Sidebar badges per kind reflect *unfiltered* totals so the user can
  // see what's there before narrowing.
  const sections = useMemo<ShellSection[]>(() => SECTIONS.map((s) => {
    if (s.id === "all") return { ...s, badge: entities.length };
    return { ...s, badge: entities.filter((e) => e.kind === s.id).length };
  }), [entities]);

  // Top-10 tags + owners (by frequency) — drives the filter chips above the table.
  const facets = useMemo(() => {
    const tags = new Map<string, number>();
    const owners = new Map<string, number>();
    for (const e of entities) {
      for (const t of e.tags) tags.set(t, (tags.get(t) ?? 0) + 1);
      if (e.owner) owners.set(e.owner, (owners.get(e.owner) ?? 0) + 1);
    }
    return {
      tags: Array.from(tags.entries()).sort((a, b) => b[1] - a[1]).slice(0, 10),
      owners: Array.from(owners.entries()).sort((a, b) => b[1] - a[1]).slice(0, 6),
    };
  }, [entities]);

  const selected = selectedId ? entities.find((e) => e.id === selectedId) ?? null : null;

  const reset = () => { setQuery(""); setTagFilter(null); setOwnerFilter(null); };
  const hasFilters = query.trim() || tagFilter || ownerFilter;

  return (
    <ModuleShell
      title="Software Catalog"
      icon={BookMarked}
      sections={sections}
      active={tab}
      onSelect={(id) => { setTab(id as Tab); setSelectedId(null); }}
    >
      <div className="flex flex-col h-full">
        <div className="flex items-start gap-3 mb-4">
          <div className="flex-1">
            <h1 className="text-xl font-semibold tracking-tight">{tab === "all" ? "All entities" : `${tab}s`}</h1>
            <p className="text-muted-foreground text-sm mt-0.5">
              {filtered.length === entities.length
                ? `${entities.length} entity${entities.length === 1 ? "" : "ies"} across every project. Components are auto-derived from the Architecture Studio.`
                : <>{filtered.length} of {entities.length} shown. <button onClick={reset} className="text-status-purple hover:underline">Reset filters</button></>}
            </p>
          </div>
          <Button size="sm" onClick={() => setRegisterOpen(true)}>
            <Plus className="h-3.5 w-3.5" /> Register entity
          </Button>
          {selected?.source === "registered" && (
            <Button size="sm" variant="outline" onClick={() => {
              removeEntity(selected.id);
              setSelectedId(null);
              toast.push({ kind: "info", title: "Entity removed", body: `${selected.name} unregistered from the catalog.` });
            }}>
              <Trash2 className="h-3.5 w-3.5" /> Unregister
            </Button>
          )}
        </div>

        {/* Toolbar — search + filter chips */}
        <div className="flex flex-col gap-3 mb-3">
          <div className="flex items-center gap-2">
            <div className="relative flex-1 max-w-md">
              <Search className="h-3.5 w-3.5 absolute left-2.5 top-1/2 -translate-y-1/2 text-muted-foreground" />
              <input
                value={query}
                onChange={(e) => setQuery(e.target.value)}
                placeholder="Search by name, description, tag, owner…"
                className="w-full rounded-md border border-border bg-background px-8 py-1.5 text-sm focus:outline-none focus:ring-2 focus:ring-status-purple/40"
              />
              {query && (
                <button onClick={() => setQuery("")} className="absolute right-2 top-1/2 -translate-y-1/2 text-muted-foreground hover:text-foreground">
                  <X className="h-3 w-3" />
                </button>
              )}
            </div>
            {hasFilters && (
              <button onClick={reset} className="text-xs text-muted-foreground hover:text-foreground inline-flex items-center gap-1">
                <RefreshCw className="h-3 w-3" /> reset
              </button>
            )}
          </div>

          {(facets.tags.length > 0 || facets.owners.length > 0) && (
            <div className="flex items-start gap-3 flex-wrap text-xs">
              {facets.tags.length > 0 && (
                <div className="flex items-center gap-1.5 flex-wrap">
                  <span className="text-[10px] uppercase tracking-wider text-muted-foreground inline-flex items-center gap-1"><Filter className="h-3 w-3" /> tag</span>
                  {facets.tags.map(([t, n]) => (
                    <button
                      key={t}
                      onClick={() => setTagFilter(tagFilter === t ? null : t)}
                      className={`text-[10px] px-2 py-0.5 rounded-full border transition-colors ${tagFilter === t ? "border-status-purple bg-status-purple text-white" : "border-border bg-background text-muted-foreground hover:border-status-purple/40 hover:text-foreground"}`}
                    >
                      {t} <span className="opacity-60">{n}</span>
                    </button>
                  ))}
                </div>
              )}
              {facets.owners.length > 0 && (
                <div className="flex items-center gap-1.5 flex-wrap">
                  <span className="text-[10px] uppercase tracking-wider text-muted-foreground">owner</span>
                  {facets.owners.map(([o, n]) => (
                    <button
                      key={o}
                      onClick={() => setOwnerFilter(ownerFilter === o ? null : o)}
                      className={`text-[10px] px-2 py-0.5 rounded-full border transition-colors ${ownerFilter === o ? "border-status-purple bg-status-purple text-white" : "border-border bg-background text-muted-foreground hover:border-status-purple/40 hover:text-foreground"}`}
                    >
                      {o} <span className="opacity-60">{n}</span>
                    </button>
                  ))}
                </div>
              )}
            </div>
          )}
        </div>

        {/* Body — table + drawer */}
        <div className="flex-1 flex gap-0 min-h-0 -mx-6 -mb-6 lg:-mx-8 lg:-mb-8 border-t border-border">
          <div className="flex-1 min-w-0 overflow-y-auto">
            {filtered.length === 0
              ? <CatalogEmpty hasFilters={!!hasFilters} entityCount={entities.length} onReset={reset} />
              : <EntityTable entities={filtered} selectedId={selectedId} onSelect={setSelectedId} />}
          </div>
          <AnimatePresence>
            {selected && (
              <EntityDetailDrawer
                key={selected.id}
                entity={selected}
                onClose={() => setSelectedId(null)}
                onPickRelation={(e) => setSelectedId(e.id)}
              />
            )}
          </AnimatePresence>
        </div>
      </div>
      {registerOpen && <RegisterEntityModal onClose={() => setRegisterOpen(false)} />}
    </ModuleShell>
  );
}

function EntityTable({ entities, selectedId, onSelect }: {
  entities: CatalogEntity[];
  selectedId: string | null;
  onSelect: (id: string) => void;
}) {
  return (
    <table className="w-full text-sm">
      <thead className="text-[10px] uppercase tracking-wider text-muted-foreground sticky top-0 bg-background z-10">
        <tr className="border-b border-border">
          <th className="text-left font-medium px-4 py-2">Name</th>
          <th className="text-left font-medium px-4 py-2 w-28">Kind</th>
          <th className="text-left font-medium px-4 py-2 hidden md:table-cell">Owner</th>
          <th className="text-left font-medium px-4 py-2 hidden lg:table-cell">Tags</th>
          <th className="text-left font-medium px-4 py-2 w-28">Lifecycle</th>
        </tr>
      </thead>
      <tbody>
        {entities.map((e) => {
          const KindIcon = KIND_META[e.kind as EntityKind].icon;
          const active = selectedId === e.id;
          return (
            <tr
              key={e.id}
              onClick={() => onSelect(e.id)}
              className={`${pressableRow} border-b border-border/60 ${active ? "bg-status-purple/5" : ""}`}
            >
              <td className="px-4 py-2">
                <div className="flex items-center gap-2 min-w-0">
                  <KindIcon className="h-3.5 w-3.5 text-status-purple shrink-0" />
                  <div className="min-w-0">
                    <div className="font-medium truncate">{e.name}</div>
                    {e.description && <div className="text-[11px] text-muted-foreground truncate">{e.description}</div>}
                  </div>
                </div>
              </td>
              <td className="px-4 py-2 text-xs text-muted-foreground">{KIND_META[e.kind as EntityKind].label}{e.componentType ? ` · ${e.componentType}` : ""}</td>
              <td className="px-4 py-2 text-xs hidden md:table-cell">{e.owner ?? <span className="text-muted-foreground/60">—</span>}</td>
              <td className="px-4 py-2 hidden lg:table-cell">
                <div className="flex gap-1 flex-wrap">{e.tags.slice(0, 3).map((t) => <Badge key={t} variant="outline" className="text-[10px]">{t}</Badge>)}{e.tags.length > 3 && <span className="text-[10px] text-muted-foreground self-center">+{e.tags.length - 3}</span>}</div>
              </td>
              <td className="px-4 py-2">
                {e.lifecycle
                  ? <Badge variant={LIFECYCLE_TONE[e.lifecycle]} className="text-[10px] capitalize">{e.lifecycle}</Badge>
                  : <span className="text-[10px] text-muted-foreground/60">—</span>}
              </td>
            </tr>
          );
        })}
      </tbody>
    </table>
  );
}

// Catalog-local thin wrapper around the shared <EmptyState>. Renamed
// to CatalogEmpty so the local symbol doesn't shadow the shared
// primitive's name on import; behaviour is unchanged.
function CatalogEmpty({ hasFilters, entityCount, onReset }: { hasFilters: boolean; entityCount: number; onReset: () => void }) {
  return (
    <div className="p-8">
      <Card>
        <CardContent>
          {hasFilters ? (
            <EmptyState
              icon={Search}
              title="No entities match these filters"
              description={`Showing 0 of ${entityCount} entities. Loosen the search query or clear the tag/owner chips.`}
              primaryAction={{ label: "Reset filters", onClick: onReset, leadingIcon: RefreshCw }}
            />
          ) : (
            <EmptyState
              icon={BookMarked}
              title="Catalog is empty"
              description={<>Create a project and an architecture in the Studio — every service becomes a Component here automatically. Register additional entities via <span className="font-mono">catalog-info.yaml</span>.</>}
            />
          )}
        </CardContent>
      </Card>
    </div>
  );
}
