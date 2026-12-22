// Software Templates — Backstage-style golden-path scaffolders.
//
// Browse tiles, filter by category + tag chips, click a tile to open
// the run modal. Each template's run() function calls into the
// existing project/architecture store mutators; nothing new gets
// invented here — the templates compose what already exists.
import { useMemo, useState } from "react";
import { Wand2, Search, X, Filter, RefreshCw, ArrowRight } from "lucide-react";
import { Card, CardContent } from "../../components/ui/card";
import { Badge } from "../../components/ui/badge";
import { Input } from "../../components/ui/input";
import { ModuleShell, type ShellSection } from "../_shared/ModuleShell";
import { pressableTile } from "../../lib/interaction";
import { TEMPLATES } from "./templates";
import { RunTemplateModal } from "./RunTemplateModal";
import type { Template, TemplateCategory } from "./template-types";
import { EmptyState } from "../../components/ui/empty-state";

type Tab = "all" | TemplateCategory;

const SECTIONS: ShellSection[] = [
  { id: "all",         label: "All templates", icon: Wand2, group: "Browse" },
  { id: "Project",     label: "Project",       icon: Wand2, group: "Category" },
  { id: "Architecture",label: "Architecture",  icon: Wand2, group: "Category" },
  { id: "Service",     label: "Service",       icon: Wand2, group: "Category" },
  { id: "Environment", label: "Environment",   icon: Wand2, group: "Category" },
];

export default function TemplatesHub() {
  const [tab, setTab] = useState<Tab>("all");
  const [query, setQuery] = useState("");
  const [tagFilter, setTagFilter] = useState<string | null>(null);
  const [running, setRunning] = useState<Template | null>(null);

  const filtered = useMemo(() => {
    let out = TEMPLATES;
    if (tab !== "all") out = out.filter((t) => t.category === tab);
    if (query.trim()) {
      const q = query.toLowerCase();
      out = out.filter((t) =>
        t.name.toLowerCase().includes(q)
        || t.description.toLowerCase().includes(q)
        || t.tags.some((tag) => tag.toLowerCase().includes(q))
      );
    }
    if (tagFilter) out = out.filter((t) => t.tags.includes(tagFilter));
    return out;
  }, [tab, query, tagFilter]);

  // Sidebar badges per category use unfiltered totals so the user sees
  // what's there before narrowing.
  const sections = useMemo<ShellSection[]>(() => SECTIONS.map((s) => {
    if (s.id === "all") return { ...s, badge: TEMPLATES.length };
    return { ...s, badge: TEMPLATES.filter((t) => t.category === s.id).length };
  }), []);

  const tagFacets = useMemo(() => {
    const counts = new Map<string, number>();
    for (const t of TEMPLATES) for (const tag of t.tags) counts.set(tag, (counts.get(tag) ?? 0) + 1);
    return Array.from(counts.entries()).sort((a, b) => b[1] - a[1]).slice(0, 10);
  }, []);

  const reset = () => { setQuery(""); setTagFilter(null); };
  const hasFilters = query.trim() || tagFilter;

  return (
    <ModuleShell
      title="Software Templates"
      icon={Wand2}
      sections={sections}
      active={tab}
      onSelect={(id) => { setTab(id as Tab); }}
    >
      <div className="flex flex-col gap-5 max-w-6xl">
        {/* Header */}
        <div>
          <h1 className="text-xl font-semibold tracking-tight">{tab === "all" ? "All templates" : `${tab} templates`}</h1>
          <p className="text-xs text-muted-foreground mt-0.5">
            Golden-path scaffolders — pick a template, fill in a small form, and the right pieces (project, architecture, service) materialise. Composes the existing project + architecture + stencil-catalog mutators; no new APIs introduced.
          </p>
        </div>

        {/* Toolbar */}
        <div className="flex flex-col gap-3">
          <div className="flex items-center gap-2">
            <div className="relative flex-1 max-w-md">
              <Search className="h-3.5 w-3.5 absolute left-2.5 top-1/2 -translate-y-1/2 text-muted-foreground" />
              <Input value={query} onChange={(e) => setQuery(e.target.value)} placeholder="Search templates…" className="pl-8 text-sm" />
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
          {tagFacets.length > 0 && (
            <div className="flex items-center gap-1.5 flex-wrap text-xs">
              <span className="text-[10px] uppercase tracking-wider text-muted-foreground inline-flex items-center gap-1"><Filter className="h-3 w-3" /> tag</span>
              {tagFacets.map(([tag, n]) => {
                const active = tagFilter === tag;
                return (
                  <button
                    key={tag}
                    onClick={() => setTagFilter(active ? null : tag)}
                    className={`text-[10px] px-2 py-0.5 rounded-full border ${active ? "border-status-purple bg-status-purple text-white" : "border-border bg-background text-muted-foreground hover:border-status-purple/40 hover:text-foreground"}`}
                  >
                    {tag} <span className="opacity-60">{n}</span>
                  </button>
                );
              })}
            </div>
          )}
        </div>

        {/* Tile grid */}
        {filtered.length === 0 ? (
          <Card>
            <CardContent>
              <EmptyState
                icon={Wand2}
                title="No templates match these filters"
                description="Reset the category or search query to see every available scaffolder."
                primaryAction={{ label: "Reset filters", onClick: reset, leadingIcon: RefreshCw }}
              />
            </CardContent>
          </Card>
        ) : (
          <div className="grid sm:grid-cols-2 lg:grid-cols-3 gap-3">
            {filtered.map((t) => (
              <button
                key={t.id}
                onClick={() => setRunning(t)}
                className={`${pressableTile} text-left rounded-md border border-border bg-card p-4 flex flex-col gap-2`}
              >
                <div className="flex items-center gap-2">
                  <span className="h-8 w-8 rounded-md bg-status-purple/10 text-status-purple flex items-center justify-center shrink-0">
                    <t.icon className="h-4 w-4" />
                  </span>
                  <span className="text-[10px] uppercase tracking-wider text-muted-foreground">{t.category}</span>
                </div>
                <div className="font-medium text-sm">{t.name}</div>
                <p className="text-xs text-muted-foreground leading-relaxed flex-1">{t.description}</p>
                <div className="flex gap-1 flex-wrap pt-1">
                  {t.tags.map((tag) => <Badge key={tag} variant="outline" className="text-[10px]">{tag}</Badge>)}
                </div>
                <div className="text-[11px] text-status-purple inline-flex items-center gap-1 mt-1">
                  Run template <ArrowRight className="h-3 w-3" />
                </div>
              </button>
            ))}
          </div>
        )}
      </div>

      {running && <RunTemplateModal template={running} onClose={() => setRunning(null)} />}
    </ModuleShell>
  );
}
