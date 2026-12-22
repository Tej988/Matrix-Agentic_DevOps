// Typed client for the Knowledge Engine.
//
//   POST /api/knowledge/search    → KnowledgeResponse
//   GET  /api/knowledge/connectors → ConnectorList
//
// Mirrors lib/api/sre.ts. Falls back to a frontend-local mock when the
// backend is unreachable so the Knowledge Hub stays useful before the
// real pgvector indexer ships in Phase 2.
import type {
  KnowledgeQuery, KnowledgeResponse, ConnectorList, Chunk,
} from "../../features/knowledge/knowledge-types";

const API_BASE = "/api/knowledge";

export async function searchKnowledge(query: KnowledgeQuery): Promise<KnowledgeResponse> {
  try {
    const res = await fetch(`${API_BASE}/search`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(query),
    });
    if (!res.ok) throw new Error(`knowledge/search → ${res.status}`);
    return await res.json() as KnowledgeResponse;
  } catch {
    return synthesizeSearch(query);
  }
}

export async function listConnectors(): Promise<ConnectorList> {
  try {
    const res = await fetch(`${API_BASE}/connectors`);
    if (!res.ok) throw new Error(`knowledge/connectors → ${res.status}`);
    return await res.json() as ConnectorList;
  } catch {
    return SYNTH_CONNECTORS;
  }
}

// ── Offline synthesizer (mirrors backend retriever.py seed corpus) ─────────
const SYNTH_CHUNKS: Chunk[] = [
  {
    id: "github:acme/payments-api:pr-482:0",
    citation: {
      source_kind: "github",
      source_url: "https://github.com/acme/payments-api/pull/482",
      title: "PR #482 — payments-api: pin connection pool size to 200",
      snippet: "The default HikariCP pool was sized to 8 + 2*cores. Under sustained 503-storm load we exhaust DB connections before scaling kicks in…",
      last_indexed_at: "2026-05-27T14:02:00Z",
    },
    text: "The default HikariCP pool was sized to 8 + 2*cores. Under sustained 503-storm load we exhaust DB connections before scaling kicks in, and the autoscaler can't recover because the readiness probe times out on the same exhaustion. Pinning to 200 with explicit min-idle=20 fixes both the latency spike and the cold-pool stall.",
    score: 0.94,
    tags: [
      { key: "source", value: "github" },
      { key: "repo", value: "acme/payments-api" },
      { key: "author", value: "@priya.sharma" },
    ],
  },
  {
    id: "confluence:sre-runbooks:503-spikes:0",
    citation: {
      source_kind: "confluence",
      source_url: "https://acme.atlassian.net/wiki/spaces/SRE/pages/12345/503-spike-runbook",
      title: "Runbook · payments-api 503 spike",
      snippet: "If 5xx error rate at the edge crosses 1% for >2 minutes, treat as SEV2 and follow this runbook…",
      last_indexed_at: "2026-05-26T09:15:00Z",
    },
    text: "If 5xx error rate at the edge crosses 1% for >2 minutes, treat as SEV2. Capture pool metrics, check active connection count vs configured max (PR #482), shed traffic via the load-shed flag, scale the AKS app pool to 9 nodes.",
    score: 0.91,
    tags: [
      { key: "source", value: "confluence" },
      { key: "space", value: "SRE" },
    ],
  },
  {
    id: "jira:OPS-2841:0",
    citation: {
      source_kind: "jira",
      source_url: "https://acme.atlassian.net/browse/OPS-2841",
      title: "OPS-2841 · Payments p99 above SLO for 18 minutes",
      snippet: "Postmortem TODO. Last hit was 2026-04-12 — same root cause (pool exhaustion)…",
      last_indexed_at: "2026-05-25T16:30:00Z",
    },
    text: "Last hit was 2026-04-12 — same root cause (pool exhaustion) but recovery was 41 min, target is 15. Action items rolled into PR #482 (pool pin) and PR #491 (autoscaler stabilisation).",
    score: 0.86,
    tags: [
      { key: "source", value: "jira" },
      { key: "ticket", value: "OPS-2841" },
    ],
  },
];

function synthesizeSearch(q: KnowledgeQuery): KnowledgeResponse {
  // Same crude term-overlap × seed-score blend as the backend mock so
  // the offline behaviour matches what the user will see when the
  // backend is reachable. Honours source filters.
  const sources = q.sources?.length ? new Set(q.sources) : null;
  const terms = q.query.toLowerCase().split(/[^a-z0-9-]+/).filter(Boolean);
  let chunks = SYNTH_CHUNKS;
  if (sources) chunks = chunks.filter((c) => sources.has(c.citation.source_kind));
  if (terms.length) {
    chunks = chunks.map((c) => {
      const body = c.text.toLowerCase();
      const hits = terms.reduce((acc, t) => acc + (body.includes(t) ? 1 : 0), 0);
      const ratio = hits / terms.length;
      return { ...c, score: Number((c.score * 0.6 + ratio * 0.4).toFixed(3)) };
    });
  }
  const top = [...chunks].sort((a, b) => b.score - a.score).slice(0, q.top_k ?? 8);
  return {
    chunks: top,
    sources_queried: q.sources?.length ? q.sources : Array.from(new Set(top.map((c) => c.citation.source_kind))),
    elapsed_ms: 0,
    mode: "mock",
  };
}

const SYNTH_CONNECTORS: ConnectorList = {
  connectors: [
    { kind: "github",     label: "GitHub",     status: "disconnected", doc_count: 0, last_indexed_at: null,
      detail: "Connect a GitHub App to start indexing repos. Webhook-driven incremental." },
    { kind: "confluence", label: "Confluence", status: "disconnected", doc_count: 0, last_indexed_at: null,
      detail: "Connect via API token; scope by space. Poll-based incremental (5-minute cadence)." },
    { kind: "jira",       label: "Jira",       status: "disconnected", doc_count: 0, last_indexed_at: null,
      detail: "Connect via API token; scope by project + JQL. Poll-based incremental." },
  ],
};
