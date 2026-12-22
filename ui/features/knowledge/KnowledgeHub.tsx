// Knowledge Hub — the Q1 RAG/GraphRAG surface.
//
// Backend Phase 1a (commit 27343e2) shipped a mock retriever + the
// /api/knowledge/{search,connectors} routes. This UI lights them up
// end-to-end: connect a source (Phase 2/3+), run a search across the
// indexed corpus, browse the per-architecture knowledge graph (Phase 3+).
//
// v1 sub-tabs:
//   Search — full-text query against the indexed sources; returns
//            chunks with citations (source-icon, title, snippet,
//            click-through link, score bar).
//   Sources — connected sources (GitHub / Confluence / Jira) with
//            their last-indexed status + doc counts. "Connect" is
//            currently stubbed — real OAuth + per-tenant credential
//            storage lands in Phase 2.
//   Graph — Phase 3 placeholder. Renders an architecture's
//            knowledge graph (nodes + edges) once GraphRAG is wired.
import { useEffect, useMemo, useState } from "react";
import {
  BookOpen, Search, ScanLine, Network, Construction, Loader2,
  Github, ExternalLink, AlertTriangle, X, RefreshCw, Sparkles, Filter,
} from "lucide-react";
import { Card, CardContent } from "../../components/ui/card";
import { Badge } from "../../components/ui/badge";
import { Button } from "../../components/ui/button";
import { Input } from "../../components/ui/input";
import { ModuleShell, type ShellSection } from "../_shared/ModuleShell";
import { EmptyState } from "../../components/ui/empty-state";
import { searchKnowledge, listConnectors } from "../../lib/api/knowledge";
import {
  useConnectorOverrides, mergeWithOverrides, connectSource, disconnectSource, reindexSource,
} from "./connector-overrides";
import { useToast } from "../../components/ui/toast";
import { AnimatedModal } from "../../components/ui/animated-modal";
import { pushNotification } from "../notifications/notifications-store";
import type {
  KnowledgeResponse, ConnectorInfo, Chunk, SourceKind,
} from "./knowledge-types";

type Tab = "search" | "sources" | "graph";

const SECTIONS: ShellSection[] = [
  { id: "search",  label: "Search",  icon: Search,   group: "Knowledge" },
  { id: "sources", label: "Sources", icon: ScanLine, group: "Connect"  },
  { id: "graph",   label: "Graph",   icon: Network,  group: "Knowledge" },
];

const SOURCE_META: Record<SourceKind, { label: string; tone: string; icon: React.ComponentType<{ className?: string }> }> = {
  github:     { label: "GitHub",     tone: "text-foreground",     icon: Github },
  confluence: { label: "Confluence", tone: "text-[#0052CC]",       icon: BookOpen },
  jira:       { label: "Jira",       tone: "text-[#0052CC]",       icon: AlertTriangle },
};

export default function KnowledgeHub() {
  const [tab, setTab] = useState<Tab>("search");
  return (
    <div data-tour="knowledge" className="contents">
      <ModuleShell
        title="Knowledge"
        icon={BookOpen}
        sections={SECTIONS}
        active={tab}
        onSelect={(id) => setTab(id as Tab)}
      >
        {tab === "search"  && <SearchView />}
        {tab === "sources" && <SourcesView />}
        {tab === "graph"   && <GraphPlaceholder />}
      </ModuleShell>
    </div>
  );
}

// ── Search ─────────────────────────────────────────────────────────────────
function SearchView() {
  const [query, setQuery] = useState("");
  const [submitted, setSubmitted] = useState("");
  const [response, setResponse] = useState<KnowledgeResponse | null>(null);
  const [loading, setLoading] = useState(false);
  const [sourceFilter, setSourceFilter] = useState<SourceKind | null>(null);

  const onSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    const q = query.trim();
    if (q.length < 2) return;
    setSubmitted(q);
    setLoading(true);
    try {
      const r = await searchKnowledge({
        query: q,
        sources: sourceFilter ? [sourceFilter] : [],
        top_k: 8,
      });
      setResponse(r);
    } finally {
      setLoading(false);
    }
  };

  const filtered = useMemo(() => {
    if (!response) return [] as Chunk[];
    if (!sourceFilter) return response.chunks;
    return response.chunks.filter((c) => c.citation.source_kind === sourceFilter);
  }, [response, sourceFilter]);

  return (
    <div className="flex flex-col gap-5 max-w-4xl">
      <div className="flex items-start gap-3">
        <div className="h-10 w-10 rounded-md bg-status-purple/10 text-status-purple flex items-center justify-center shrink-0">
          <Search className="h-5 w-5" />
        </div>
        <div className="flex-1 min-w-0">
          <h1 className="text-xl font-semibold tracking-tight">Knowledge search</h1>
          <p className="text-xs text-muted-foreground mt-0.5">
            Full-text + vector search across your connected sources. Phase 1a ships a deterministic mock retriever; Phase 2 swaps in the real pgvector store with GitHub / Confluence / Jira indexed corpora.
          </p>
        </div>
      </div>

      {/* Query box */}
      <form onSubmit={onSubmit}>
        <Card><CardContent className="p-4 flex flex-col gap-3">
          <div className="flex items-center gap-2">
            <div className="relative flex-1">
              <Search className="h-3.5 w-3.5 absolute left-2.5 top-1/2 -translate-y-1/2 text-muted-foreground" />
              <Input
                value={query}
                onChange={(e) => setQuery(e.target.value)}
                placeholder="e.g. 'payments-api 503 pool exhaustion'"
                className="pl-8 text-sm"
                autoFocus
              />
              {query && (
                <button type="button" onClick={() => setQuery("")} className="absolute right-2 top-1/2 -translate-y-1/2 text-muted-foreground hover:text-foreground">
                  <X className="h-3 w-3" />
                </button>
              )}
            </div>
            <Button type="submit" disabled={loading || query.trim().length < 2} className="bg-status-purple hover:bg-status-purple/90 text-white">
              {loading ? <><Loader2 className="h-3.5 w-3.5 mr-2 animate-spin" /> Searching…</> : <><Sparkles className="h-3.5 w-3.5 mr-2" /> Search</>}
            </Button>
          </div>
          {/* Source filter chips */}
          <div className="flex items-center gap-1.5 text-xs">
            <span className="text-[10px] uppercase tracking-wider text-muted-foreground inline-flex items-center gap-1"><Filter className="h-3 w-3" /> source</span>
            {(Object.keys(SOURCE_META) as SourceKind[]).map((sk) => {
              const meta = SOURCE_META[sk];
              const Icon = meta.icon;
              const active = sourceFilter === sk;
              return (
                <button
                  type="button"
                  key={sk}
                  onClick={() => setSourceFilter(active ? null : sk)}
                  className={`text-[10px] px-2 py-0.5 rounded-full border inline-flex items-center gap-1 ${active ? "border-status-purple bg-status-purple text-white" : "border-border bg-background text-muted-foreground hover:border-status-purple/40 hover:text-foreground"}`}
                >
                  <Icon className="h-2.5 w-2.5" /> {meta.label}
                </button>
              );
            })}
            {sourceFilter && (
              <button type="button" onClick={() => setSourceFilter(null)} className="text-[10px] text-muted-foreground hover:text-foreground inline-flex items-center gap-1">
                <RefreshCw className="h-2.5 w-2.5" /> reset
              </button>
            )}
          </div>
        </CardContent></Card>
      </form>

      {/* Empty / loading / results */}
      {!response && !loading && (
        <Card>
          <CardContent>
            <EmptyState
              icon={BookOpen}
              title="Ask the knowledge base"
              description="Type a query above to search across your indexed sources. Phase 1a's mock retriever serves a curated payments-platform corpus so you can see the shape of the results before real indexing lands in Phase 2."
            />
          </CardContent>
        </Card>
      )}

      {response && (
        <div className="flex flex-col gap-3">
          {/* Meta header */}
          <div className="flex items-center gap-2 text-xs text-muted-foreground">
            <span>{filtered.length} result{filtered.length === 1 ? "" : "s"} for "{submitted}"</span>
            <span>·</span>
            <span>{response.elapsed_ms}ms</span>
            <span>·</span>
            <Badge variant={response.mode === "live" ? "pass" : "warning"} className="text-[10px]">{response.mode === "live" ? "Live index" : "Mock retriever"}</Badge>
            {response.sources_queried.length > 0 && (
              <>
                <span>·</span>
                <span>across {response.sources_queried.join(", ")}</span>
              </>
            )}
          </div>

          {filtered.length === 0 ? (
            <Card>
              <CardContent>
                <EmptyState
                  icon={Search}
                  title="No results match this filter"
                  description="Try widening the source filter or simplifying the query."
                  compact
                />
              </CardContent>
            </Card>
          ) : filtered.map((c) => <ResultRow key={c.id} chunk={c} />)}
        </div>
      )}
    </div>
  );
}

function ResultRow({ chunk }: { chunk: Chunk }) {
  const meta = SOURCE_META[chunk.citation.source_kind];
  const Icon = meta.icon;
  const [expanded, setExpanded] = useState(false);
  const scorePct = Math.round(chunk.score * 100);
  return (
    <Card><CardContent className="p-4 flex flex-col gap-2">
      {/* Header — source + title + score */}
      <div className="flex items-start gap-2.5">
        <Icon className={`h-4 w-4 shrink-0 mt-0.5 ${meta.tone}`} />
        <div className="flex-1 min-w-0">
          <a href={chunk.citation.source_url} target="_blank" rel="noreferrer" className="text-sm font-medium hover:underline inline-flex items-center gap-1">
            {chunk.citation.title}
            <ExternalLink className="h-2.5 w-2.5 opacity-60" />
          </a>
          <div className="text-[10px] text-muted-foreground mt-0.5">
            {meta.label} · indexed {new Date(chunk.citation.last_indexed_at).toLocaleString()}
          </div>
        </div>
        <div className="text-[10px] uppercase tracking-wider text-status-purple shrink-0">
          {scorePct}%
        </div>
      </div>

      {/* Snippet / full text */}
      <button onClick={() => setExpanded((e) => !e)} className="text-left text-xs text-muted-foreground leading-relaxed hover:text-foreground">
        {expanded ? chunk.text : chunk.citation.snippet}
        {!expanded && chunk.text.length > chunk.citation.snippet.length && <span className="text-status-purple ml-1">… show more</span>}
      </button>

      {/* Tags */}
      {chunk.tags.length > 0 && (
        <div className="flex flex-wrap gap-1">
          {chunk.tags.map((t, i) => (
            <Badge key={i} variant="outline" className="text-[10px]">{t.key}: {t.value}</Badge>
          ))}
        </div>
      )}

      {/* Score bar */}
      <div className="h-1 w-full rounded bg-secondary overflow-hidden">
        <div className="h-full bg-status-purple" style={{ width: `${scorePct}%` }} />
      </div>
    </CardContent></Card>
  );
}

// ── Sources ────────────────────────────────────────────────────────────────
function SourcesView() {
  const [backendConnectors, setBackendConnectors] = useState<ConnectorInfo[]>([]);
  const [loading, setLoading] = useState(true);
  const overrides = useConnectorOverrides();
  const toast = useToast();
  // Merge backend list + local overrides every render so connect /
  // disconnect propagates instantly without re-fetching.
  const connectors = useMemo(() => mergeWithOverrides(backendConnectors, overrides), [backendConnectors, overrides]);
  const [connectKind, setConnectKind] = useState<SourceKind | null>(null);

  const refresh = async () => {
    setLoading(true);
    try {
      const list = await listConnectors();
      setBackendConnectors(list.connectors);
    } finally {
      setLoading(false);
    }
  };
  useEffect(() => { void refresh(); }, []);

  return (
    <div className="flex flex-col gap-5 max-w-4xl">
      <div className="flex items-start gap-3">
        <div className="h-10 w-10 rounded-md bg-status-purple/10 text-status-purple flex items-center justify-center shrink-0">
          <ScanLine className="h-5 w-5" />
        </div>
        <div className="flex-1 min-w-0">
          <h1 className="text-xl font-semibold tracking-tight">Indexed sources</h1>
          <p className="text-xs text-muted-foreground mt-0.5">
            Connect GitHub, Confluence, and Jira so MATRIX can ground every AI agent in your real engineering knowledge. Phase 1a status: connectors documented + endpoints in place; real OAuth + indexing lands in Phase 2.
          </p>
        </div>
        <Button size="sm" variant="outline" onClick={() => void refresh()} title="Refresh"><RefreshCw className="h-3 w-3" /></Button>
      </div>

      {/* Phase-1 banner */}
      <Card className="border-status-info/30 bg-status-info/5"><CardContent className="p-3 flex items-start gap-3">
        <Sparkles className="h-4 w-4 text-status-info shrink-0 mt-0.5" />
        <div className="text-xs leading-relaxed">
          <span className="font-medium">Phase 1a status:</span> the backend ships a deterministic mock retriever so the UI works end-to-end before real indexing. Phase 2 wires the GitHub App + webhook crawler + pgvector store; Phase 3 adds Confluence + Jira + GraphRAG over your architectures.
        </div>
      </CardContent></Card>

      {loading && <div className="text-xs text-muted-foreground inline-flex items-center gap-1.5"><Loader2 className="h-3 w-3 animate-spin" /> Loading sources…</div>}
      {!loading && connectors.length === 0 && (
        <Card>
          <CardContent>
            <EmptyState
              icon={ScanLine}
              title="No sources connected yet"
              description="Connect GitHub, Confluence or Jira so MATRIX can index your engineering knowledge and ground every AI agent in real context."
            />
          </CardContent>
        </Card>
      )}
      {!loading && connectors.length > 0 && (
        <div className="flex flex-col gap-2">
          {connectors.map((c) => {
            const meta = SOURCE_META[c.kind];
            const Icon = meta.icon;
            const connected = c.status === "connected";
            return (
              <Card key={c.kind}><CardContent className="p-4 flex items-start gap-3">
                <Icon className={`h-5 w-5 shrink-0 mt-0.5 ${meta.tone}`} />
                <div className="flex-1 min-w-0">
                  <div className="flex items-center gap-2 flex-wrap">
                    <span className="text-sm font-medium">{c.label}</span>
                    <Badge variant={connected ? "pass" : c.status === "error" ? "fail" : "outline"} className="text-[10px] capitalize">{c.status}</Badge>
                    {c.doc_count > 0 && <span className="text-[10px] text-muted-foreground">{c.doc_count.toLocaleString()} docs indexed</span>}
                    {c.last_indexed_at && <span className="text-[10px] text-muted-foreground">· last sync {new Date(c.last_indexed_at).toLocaleString()}</span>}
                  </div>
                  {c.detail && <div className="text-xs text-muted-foreground mt-1">{c.detail}</div>}
                </div>
                <div className="flex items-center gap-1.5 shrink-0">
                  {connected ? (
                    <>
                      <Button
                        size="sm"
                        variant="ghost"
                        onClick={() => {
                          const o = reindexSource(c.kind);
                          if (o) toast.push({ kind: "success", title: `${c.label} re-indexed`, body: `${o.docCount} documents now indexed.` });
                        }}
                        title="Re-index from source"
                      >
                        <RefreshCw className="h-3 w-3" /> Re-index
                      </Button>
                      <Button
                        size="sm"
                        variant="outline"
                        onClick={() => {
                          if (confirm(`Disconnect ${c.label}?`)) {
                            disconnectSource(c.kind);
                            toast.push({ kind: "info", title: `${c.label} disconnected`, body: "Index cleared — AI agents won't ground answers in this source." });
                          }
                        }}
                      >
                        Disconnect
                      </Button>
                    </>
                  ) : (
                    <Button size="sm" variant="outline" onClick={() => setConnectKind(c.kind)}>
                      Connect
                    </Button>
                  )}
                </div>
              </CardContent></Card>
            );
          })}
        </div>
      )}

      {connectKind && (
        <ConnectSourceModal
          kind={connectKind}
          defaultLabel={connectors.find((c) => c.kind === connectKind)?.label ?? SOURCE_META[connectKind].label}
          onClose={() => setConnectKind(null)}
        />
      )}
    </div>
  );
}

// ── Connect source modal — mock OAuth ─────────────────────────────
function ConnectSourceModal({ kind, defaultLabel, onClose }: {
  kind: SourceKind;
  defaultLabel: string;
  onClose: () => void;
}) {
  const meta = SOURCE_META[kind];
  const toast = useToast();
  const [label, setLabel] = useState(defaultLabel);
  const [endpoint, setEndpoint] = useState(ENDPOINT_HINTS[kind] ?? "");
  const [account, setAccount] = useState("");
  const [connecting, setConnecting] = useState(false);

  const onConnect = async () => {
    if (!endpoint.trim()) return;
    setConnecting(true);
    // Mock the OAuth round-trip so the button feels like real work.
    // Real impl will redirect to the source's OAuth screen.
    await new Promise((r) => setTimeout(r, 900));
    const o = connectSource({ kind, label, endpoint, account });
    toast.push({
      kind: "success",
      title: `${meta.label} connected`,
      body: `Indexed ${o.docCount} documents · grounding AI answers now.`,
    });
    pushNotification({
      channel: "ai",
      title: `${meta.label} connected to Knowledge`,
      body: `${o.docCount} docs indexed from ${endpoint}.`,
    });
    setConnecting(false);
    onClose();
  };

  return (
    <AnimatedModal open onClose={onClose}>
      <div className="bg-card border border-border rounded-xl shadow-2xl overflow-hidden flex flex-col w-[480px] max-w-[calc(100vw-2rem)]">
        <header className="px-5 py-3 border-b border-border flex items-center gap-2 shrink-0">
          <Sparkles className="h-4 w-4 text-status-purple" />
          <div>
            <div className="text-sm font-semibold">Connect {meta.label}</div>
            <div className="text-[11px] text-muted-foreground">Mock-OAuth · real redirect ships in Phase 2. Endpoint + service-account label only.</div>
          </div>
        </header>
        <div className="p-5 flex flex-col gap-3">
          <div>
            <label className="text-[10px] uppercase tracking-wider text-muted-foreground">Label</label>
            <Input value={label} onChange={(e) => setLabel(e.target.value)} className="mt-1 text-sm" />
          </div>
          <div>
            <label className="text-[10px] uppercase tracking-wider text-muted-foreground">Endpoint</label>
            <Input value={endpoint} onChange={(e) => setEndpoint(e.target.value)} placeholder={ENDPOINT_HINTS[kind]} className="mt-1 text-sm font-mono" autoFocus />
          </div>
          <div>
            <label className="text-[10px] uppercase tracking-wider text-muted-foreground">Service account / token name</label>
            <Input value={account} onChange={(e) => setAccount(e.target.value)} placeholder="matrix-bot token" className="mt-1 text-sm font-mono" />
          </div>
        </div>
        <footer className="px-5 py-3 border-t border-border flex items-center justify-end gap-2 shrink-0">
          <Button size="sm" variant="ghost" onClick={onClose}>Cancel</Button>
          <Button size="sm" onClick={onConnect} disabled={!endpoint.trim() || connecting}>
            {connecting ? "Connecting…" : "Connect"}
          </Button>
        </footer>
      </div>
    </AnimatedModal>
  );
}

const ENDPOINT_HINTS: Record<SourceKind, string> = {
  github: "https://github.com/yourcorp",
  confluence: "https://yourcorp.atlassian.net/wiki",
  jira: "https://yourcorp.atlassian.net",
};

// ── Graph placeholder ──────────────────────────────────────────────────────
function GraphPlaceholder() {
  return (
    <div className="max-w-3xl">
      <Card><CardContent className="p-6 flex flex-col items-start gap-3">
        <div className="h-10 w-10 rounded-md bg-status-warning/10 text-status-warning flex items-center justify-center">
          <Construction className="h-5 w-5" />
        </div>
        <div>
          <h2 className="text-base font-semibold inline-flex items-center gap-2">
            Knowledge graph
            <span className="text-[10px] uppercase tracking-wider px-1.5 py-0.5 rounded bg-status-warning/10 text-status-warning border border-status-warning/30">Phase 3 · coming</span>
          </h2>
          <p className="text-sm text-muted-foreground mt-1 leading-relaxed">
            GraphRAG over every architecture — Components, Systems, APIs, Resources, and the relations between them (partOf, dependsOn, providesApi, consumesApi, ownedBy). Click a node → see its dependents + dependencies + relevant search hits. Backend schema (KnowledgeGraph, GraphNode, GraphEdge) is already in the Phase-1a Pydantic models.
          </p>
        </div>
      </CardContent></Card>
    </div>
  );
}
