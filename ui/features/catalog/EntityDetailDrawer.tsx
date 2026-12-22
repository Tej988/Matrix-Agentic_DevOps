// Entity detail panel — relations, annotations, owner, source location,
// plus any attached TechDocs (component-pinned markdown the SRE runbook
// flow + the user write to).
// Renders inside SoftwareCatalog as a right-hand drawer when a row is
// clicked. The detail page is intentionally not a separate route — it's
// always paired with the table next to it so users can sweep through
// related entities quickly.
import { useEffect, useState } from "react";
import { Link, useNavigate } from "react-router-dom";
import { motion } from "framer-motion";
import {
  X, Network, ServerCog, Tag, Building2, User as UserIcon, ExternalLink,
  CircleHelp, Workflow, BookOpen, Plus, Trash2, ChevronLeft, Save, Search,
  Github, AlertTriangle, ArrowRight,
} from "lucide-react";
import { Card, CardContent } from "../../components/ui/card";
import { Badge } from "../../components/ui/badge";
import { Button } from "../../components/ui/button";
import { useToast } from "../../components/ui/toast";
import { MarkdownView } from "../../components/ui/markdown-view";
import { MonacoEditor } from "../../components/ui/monaco-editor";
import { setActiveProjectId, setActiveArch, getProject, useProjectPath } from "../../lib/projects";
import type { CatalogEntity, EntityRelation } from "./catalog-types";
import { resolveRef } from "./catalog-store";
import { KIND_META, LIFECYCLE_TONE } from "./catalog-meta";
import { useTechDocs, upsertDoc, removeDoc, slugify, type TechDoc } from "./techdocs-store";
import { searchKnowledge } from "../../lib/api/knowledge";
import type { Chunk, SourceKind } from "../knowledge/knowledge-types";
import { markRecent } from "../../lib/recent";
import { CommentsThread } from "../../components/comments/CommentsThread";

const REL_LABEL: Record<EntityRelation["type"], string> = {
  ownedBy:     "Owned by",
  partOf:      "Part of",
  dependsOn:   "Depends on",
  providesApi: "Provides API",
  consumesApi: "Consumes API",
  hasPart:     "Has part",
};

type DrawerMode = { kind: "detail" } | { kind: "view-doc"; docId: string } | { kind: "edit-doc"; docId?: string };

export function EntityDetailDrawer({ entity, onClose, onPickRelation }: {
  entity: CatalogEntity;
  onClose: () => void;
  onPickRelation: (e: CatalogEntity) => void;
}) {
  const navigate = useNavigate();
  const pp = useProjectPath();
  const toast = useToast();
  const KindIcon = KIND_META[entity.kind].icon;
  const docs = useTechDocs(entity.id);
  const [mode, setMode] = useState<DrawerMode>({ kind: "detail" });

  // Knowledge sources for this entity — pulls the top-3 chunks
  // mentioning the entity name. Phase 1a mock retriever; once Phase 2
  // ships, these become real commits / runbooks / tickets from the
  // customer's indexed corpus.
  const [sources, setSources] = useState<Chunk[] | null>(null);
  useEffect(() => {
    let cancelled = false;
    (async () => {
      try {
        const res = await searchKnowledge({ query: entity.name, top_k: 3 });
        if (!cancelled) setSources(res.chunks);
      } catch { /* offline — leave null, the section is hidden */ }
    })();
    return () => { cancelled = true; };
  }, [entity.id, entity.name]);

  // Record this entity in the cross-cutting recents store so ⌘K's
  // "Recent" group can bring the user back. The project-scoped catalog
  // route is the natural landing.
  useEffect(() => {
    const projectId = entity.annotations?.["mado/project-id"];
    markRecent({
      id: `cat_${entity.id}`, kind: "catalog-entity", label: entity.name,
      subtitle: `${entity.kind}${entity.owner ? ` · ${entity.owner}` : ""}`,
      path: projectId ? `/p/${projectId}/catalog` : "/catalog",
    });
  }, [entity.id, entity.name, entity.kind, entity.owner, entity.annotations]);

  // If this is a derived component, give the user a fast path to its
  // architecture in the Studio.
  const archId = entity.annotations["mado/architecture-id"];
  const envId = entity.annotations["mado/environment-id"];
  const projectId = entity.annotations["mado/project-id"];
  const project = projectId ? getProject(projectId) : null;
  const openInStudio = () => {
    if (project && envId && archId) {
      setActiveProjectId(project.id);
      setActiveArch(project.id, envId, archId);
      navigate(pp("architecture"));
    }
  };

  // ── Doc view / edit branches ─────────────────────────────────────────────
  if (mode.kind === "view-doc") {
    const doc = docs.find((d) => d.id === mode.docId);
    if (!doc) { setMode({ kind: "detail" }); return null; }
    return (
      <DocFrame
        entity={entity}
        onClose={onClose}
        title={doc.title}
        subtitle={`${doc.source === "sre-runbook" ? "SRE runbook" : "Doc"} · updated ${new Date(doc.updatedAt).toLocaleString()}`}
        onBack={() => setMode({ kind: "detail" })}
        actions={
          <>
            <Button size="sm" variant="ghost" onClick={() => setMode({ kind: "edit-doc", docId: doc.id })}>Edit</Button>
            <Button size="sm" variant="ghost" onClick={() => {
              removeDoc(doc.id);
              toast.push({ kind: "info", title: "Doc removed", body: `${doc.title} unattached from ${entity.name}.` });
              setMode({ kind: "detail" });
            }}><Trash2 className="h-3.5 w-3.5" /></Button>
          </>
        }
      >
        <MarkdownView source={doc.content} />
      </DocFrame>
    );
  }
  if (mode.kind === "edit-doc") {
    return (
      <DocEditor
        entity={entity}
        existing={mode.docId ? docs.find((d) => d.id === mode.docId) : undefined}
        onCancel={() => setMode(mode.docId ? { kind: "view-doc", docId: mode.docId } : { kind: "detail" })}
        onSave={(saved) => {
          toast.push({ kind: "success", title: "Doc saved", body: `${saved.title} attached to ${entity.name}.` });
          setMode({ kind: "view-doc", docId: saved.id });
        }}
        onClose={onClose}
      />
    );
  }

  // ── Detail (default) ─────────────────────────────────────────────────────
  return (
    <motion.aside
      className="w-[420px] shrink-0 border-l border-border bg-card flex flex-col overflow-y-auto"
      initial={{ x: "100%", opacity: 0 }}
      animate={{ x: 0, opacity: 1 }}
      exit={{ x: "100%", opacity: 0 }}
      transition={{ duration: 0.22, ease: [0.4, 0, 0.2, 1] }}
    >
      <header className="px-4 py-3 border-b border-border flex items-start gap-3">
        <div className="h-9 w-9 rounded-md bg-status-purple/10 text-status-purple flex items-center justify-center shrink-0">
          <KindIcon className="h-4 w-4" />
        </div>
        <div className="flex-1 min-w-0">
          <div className="text-[10px] uppercase tracking-wider text-muted-foreground">{KIND_META[entity.kind].label}{entity.componentType ? ` · ${entity.componentType}` : ""}</div>
          <div className="font-semibold text-sm truncate">{entity.name}</div>
          {entity.description && <div className="text-xs text-muted-foreground mt-0.5">{entity.description}</div>}
        </div>
        <button onClick={onClose} className="p-1 rounded-md text-muted-foreground hover:bg-secondary hover:text-foreground shrink-0">
          <X className="h-3.5 w-3.5" />
        </button>
      </header>

      <div className="p-4 flex flex-col gap-4">
        {/* Identity */}
        <div className="grid grid-cols-2 gap-2 text-xs">
          {entity.owner && <Field label="Owner" icon={UserIcon}>{entity.owner}</Field>}
          {entity.domain && <Field label="Domain" icon={Building2}>{entity.domain}</Field>}
          {entity.lifecycle && (
            <Field label="Lifecycle"><Badge variant={LIFECYCLE_TONE[entity.lifecycle]} className="text-[10px] capitalize">{entity.lifecycle}</Badge></Field>
          )}
          <Field label="Source">
            <Badge variant={entity.source === "registered" ? "info" : entity.source === "discovered" ? "warning" : "outline"} className="text-[10px] capitalize">
              {entity.source}
            </Badge>
          </Field>
        </div>

        {/* Open in Studio */}
        {project && envId && archId && (
          <Card><CardContent className="p-3 flex items-center gap-3">
            <Network className="h-4 w-4 text-status-purple shrink-0" />
            <div className="text-xs flex-1 min-w-0">
              <div className="font-medium">{project.name} / {entity.annotations["mado/environment"]} / {entity.annotations["mado/architecture"]}</div>
              <div className="text-muted-foreground">{entity.annotations["mado/vnet"]}/{entity.annotations["mado/subnet"]}</div>
            </div>
            <Button size="sm" variant="outline" onClick={openInStudio}><ExternalLink className="h-3 w-3" /> Open in Studio</Button>
          </CardContent></Card>
        )}

        {/* Tags */}
        {entity.tags.length > 0 && (
          <div>
            <h3 className="text-[10px] font-semibold uppercase tracking-wider text-muted-foreground mb-1.5 flex items-center gap-1.5"><Tag className="h-3 w-3" /> Tags</h3>
            <div className="flex flex-wrap gap-1">{entity.tags.map((t) => <Badge key={t} variant="outline" className="text-[10px]">{t}</Badge>)}</div>
          </div>
        )}

        {/* Relations */}
        {entity.relations.length > 0 && (
          <div>
            <h3 className="text-[10px] font-semibold uppercase tracking-wider text-muted-foreground mb-1.5 flex items-center gap-1.5"><Workflow className="h-3 w-3" /> Relations</h3>
            <div className="flex flex-col gap-1.5">
              {entity.relations.map((r, i) => {
                const target = resolveRef(r.ref);
                const broken = !target;
                return (
                  <button
                    key={i}
                    onClick={() => target && onPickRelation(target)}
                    disabled={broken}
                    className={`text-left rounded-md border px-2.5 py-1.5 flex items-center gap-2 ${broken ? "border-status-warning/40 bg-status-warning/5 cursor-default" : "border-border hover:border-status-purple/40"}`}
                  >
                    <span className="text-[10px] uppercase tracking-wider text-muted-foreground shrink-0">{REL_LABEL[r.type]}</span>
                    {broken
                      ? <span className="text-xs text-status-warning inline-flex items-center gap-1 truncate"><CircleHelp className="h-3 w-3 shrink-0" /> {r.label ?? r.ref} <span className="text-[10px] text-muted-foreground">(unresolved)</span></span>
                      : <span className="text-xs truncate flex-1">{target.name}</span>}
                  </button>
                );
              })}
            </div>
          </div>
        )}

        {/* TechDocs */}
        <div>
          <h3 className="text-[10px] font-semibold uppercase tracking-wider text-muted-foreground mb-1.5 flex items-center justify-between">
            <span className="inline-flex items-center gap-1.5"><BookOpen className="h-3 w-3" /> TechDocs <span className="font-normal normal-case opacity-70">· {docs.length}</span></span>
            <button onClick={() => setMode({ kind: "edit-doc" })} className="text-[10px] text-status-purple hover:underline inline-flex items-center gap-1 normal-case">
              <Plus className="h-3 w-3" /> add
            </button>
          </h3>
          {docs.length === 0 ? (
            <div className="rounded-md border border-dashed border-border bg-card p-3 text-[11px] text-muted-foreground">
              No docs attached. Save the SRE runbook from Operations, or click "add" to write one.
            </div>
          ) : (
            <div className="flex flex-col gap-1">
              {docs.map((d) => (
                <button
                  key={d.id}
                  onClick={() => setMode({ kind: "view-doc", docId: d.id })}
                  className="text-left rounded-md border border-border bg-card hover:border-status-purple/40 px-2.5 py-1.5"
                >
                  <div className="text-xs font-medium truncate">{d.title}</div>
                  <div className="text-[10px] text-muted-foreground flex items-center gap-2">
                    <span className="capitalize">{d.source === "sre-runbook" ? "SRE runbook" : "manual"}</span>
                    <span>·</span>
                    <span>{new Date(d.updatedAt).toLocaleDateString()}</span>
                  </div>
                </button>
              ))}
            </div>
          )}
        </div>

        {/* Sources — knowledge results that mention this entity. Phase
            1a mock retriever; Phase 2 swaps in real GitHub / Confluence /
            Jira hits from the customer's indexed corpus. */}
        {sources && sources.length > 0 && (
          <div>
            <h3 className="text-[10px] font-semibold uppercase tracking-wider text-muted-foreground mb-1.5 flex items-center justify-between">
              <span className="inline-flex items-center gap-1.5"><Search className="h-3 w-3" /> Sources <span className="font-normal normal-case opacity-70">· {sources.length}</span></span>
              <Link to={pp("knowledge")} className="text-[10px] text-status-purple hover:underline inline-flex items-center gap-1 normal-case">
                search more <ArrowRight className="h-3 w-3" />
              </Link>
            </h3>
            <div className="flex flex-col gap-1">
              {sources.map((c) => {
                const SourceIcon = sourceIcon(c.citation.source_kind);
                return (
                  <a
                    key={c.id}
                    href={c.citation.source_url}
                    target="_blank"
                    rel="noreferrer"
                    className="text-left rounded-md border border-border bg-card hover:border-status-purple/40 p-2 flex items-start gap-2"
                  >
                    <SourceIcon className="h-3 w-3 text-muted-foreground shrink-0 mt-0.5" />
                    <div className="min-w-0 flex-1">
                      <div className="text-xs font-medium truncate">{c.citation.title}</div>
                      <div className="text-[10px] text-muted-foreground truncate">{c.citation.snippet}</div>
                    </div>
                    <ExternalLink className="h-2.5 w-2.5 text-muted-foreground shrink-0 mt-1" />
                  </a>
                );
              })}
            </div>
          </div>
        )}

        {/* Annotations */}
        {Object.keys(entity.annotations).length > 0 && (
          <div>
            <h3 className="text-[10px] font-semibold uppercase tracking-wider text-muted-foreground mb-1.5 flex items-center gap-1.5"><ServerCog className="h-3 w-3" /> Annotations</h3>
            <div className="rounded-md border border-border bg-secondary/30 p-2 space-y-0.5 max-h-48 overflow-y-auto">
              {Object.entries(entity.annotations).map(([k, v]) => (
                <div key={k} className="text-[10px] font-mono leading-relaxed grid grid-cols-[1fr_auto] gap-2">
                  <span className="text-muted-foreground truncate" title={k}>{k}</span>
                  <span className="text-foreground text-right truncate" title={v}>{v}</span>
                </div>
              ))}
            </div>
          </div>
        )}

        <div className="text-[10px] text-muted-foreground">Updated {new Date(entity.updatedAt).toLocaleString()}</div>

        {/* Comments thread — pinned to this entity. @-mentions create
            a notification in the bell badge so team coordination
            doesn't depend on switching to chat. */}
        <CommentsThread
          targetRef={`catalog-entity:${entity.id}`}
          title={`Comments · ${entity.name}`}
        />
      </div>
    </motion.aside>
  );
}

// ── Doc viewer / editor sub-frames (share the drawer footprint) ────────────
function DocFrame({ entity, onClose, onBack, title, subtitle, actions, children }: {
  entity: CatalogEntity;
  onClose: () => void;
  onBack: () => void;
  title: string;
  subtitle?: string;
  actions?: React.ReactNode;
  children: React.ReactNode;
}) {
  return (
    <aside className="w-[420px] shrink-0 border-l border-border bg-card flex flex-col overflow-hidden">
      <header className="px-4 py-3 border-b border-border flex items-center gap-2 shrink-0">
        <button onClick={onBack} className="p-1 rounded-md text-muted-foreground hover:bg-secondary hover:text-foreground" title="Back to entity"><ChevronLeft className="h-3.5 w-3.5" /></button>
        <div className="flex-1 min-w-0">
          <div className="text-[10px] uppercase tracking-wider text-muted-foreground truncate">{entity.name}</div>
          <div className="font-semibold text-sm truncate">{title}</div>
          {subtitle && <div className="text-[10px] text-muted-foreground truncate">{subtitle}</div>}
        </div>
        {actions}
        <button onClick={onClose} className="p-1 rounded-md text-muted-foreground hover:bg-secondary hover:text-foreground"><X className="h-3.5 w-3.5" /></button>
      </header>
      <div className="flex-1 min-h-0 overflow-y-auto p-4">{children}</div>
    </aside>
  );
}

function DocEditor({ entity, existing, onCancel, onSave, onClose }: {
  entity: CatalogEntity;
  existing?: TechDoc;
  onCancel: () => void;
  onSave: (doc: TechDoc) => void;
  onClose: () => void;
}) {
  const [title, setTitle] = useState(existing?.title ?? "");
  const [content, setContent] = useState(existing?.content ?? `# ${entity.name} — `);
  const canSave = title.trim().length > 0 && content.trim().length > 0;
  const save = () => {
    if (!canSave) return;
    const slug = existing?.slug ?? slugify(title);
    const saved = upsertDoc({
      id: existing?.id,
      entityRef: entity.id,
      slug,
      title: title.trim(),
      content,
      source: existing?.source ?? "manual",
    });
    onSave(saved);
  };
  return (
    <DocFrame
      entity={entity}
      onClose={onClose}
      onBack={onCancel}
      title={existing ? `Editing · ${existing.title}` : "New doc"}
      actions={
        <Button size="sm" onClick={save} disabled={!canSave}>
          <Save className="h-3.5 w-3.5" /> Save
        </Button>
      }
    >
      <div className="flex flex-col gap-3 h-full">
        <input
          value={title}
          onChange={(e) => setTitle(e.target.value)}
          placeholder="Doc title (e.g. 503-spike runbook)"
          className="w-full rounded-md border border-border bg-background px-3 py-1.5 text-sm focus:outline-none focus:ring-2 focus:ring-status-purple/40"
        />
        <MonacoEditor value={content} language="markdown" onChange={setContent} height={400} />
      </div>
    </DocFrame>
  );
}

function Field({ label, icon: Icon, children }: { label: string; icon?: React.ComponentType<{ className?: string }>; children: React.ReactNode }) {
  return (
    <div>
      <div className="text-[10px] uppercase tracking-wider text-muted-foreground mb-0.5 inline-flex items-center gap-1">
        {Icon && <Icon className="h-3 w-3" />} {label}
      </div>
      <div className="text-xs">{children}</div>
    </div>
  );
}

function sourceIcon(kind: SourceKind): React.ComponentType<{ className?: string }> {
  switch (kind) {
    case "github":     return Github;
    case "confluence": return BookOpen;
    case "jira":       return AlertTriangle;
  }
}
