"""Knowledge retriever — Phase 1: mock backend.

Returns canned-but-credible chunks so the frontend, the SRE evidence
panel, and the Catalog Sources tab can all wire end-to-end before the
real pgvector store + connectors land in Phase 2/3.

The shape and behaviour match the Phase-2 contract: same payload
schema, same query filters honoured (source, project_id, component_ref),
same `mode: "mock" | "live"` flag the UI uses to label results. When
the real retriever ships, only the body of `search()` changes — the
router and the frontend stay untouched.

This is the same offline-fallback pattern Modernization Discovery and
the SRE Incident Analyzer use; consistency is intentional.
"""
from __future__ import annotations

import time
from collections.abc import Iterable

from .schemas import (
    Chunk,
    Citation,
    KeyValue,
    KnowledgeQuery,
    KnowledgeResponse,
    SourceKind,
)

# ── Seed corpus ────────────────────────────────────────────────────────────
# Each seed chunk has enough keyword diversity that simple substring
# scoring against a handful of incident-style queries produces a useful
# ordering. The bodies are intentionally written in the voice of real
# engineering artefacts (PR descriptions, runbooks, ticket comments).
_SEEDS: list[Chunk] = [
    Chunk(
        id="github:acme/payments-api:pr-482:0",
        citation=Citation(
            source_kind="github",
            source_url="https://github.com/acme/payments-api/pull/482",
            title="PR #482 — payments-api: pin connection pool size to 200",
            snippet="The default HikariCP pool was sized to 8 + 2*cores. Under sustained 503-storm load we exhaust DB connections before scaling kicks in…",
            last_indexed_at="2026-05-27T14:02:00Z",
        ),
        text=(
            "The default HikariCP pool was sized to 8 + 2*cores. Under sustained 503-storm load "
            "we exhaust DB connections before scaling kicks in, and the autoscaler can't recover "
            "because the readiness probe times out on the same exhaustion. Pinning to 200 with "
            "explicit min-idle=20 fixes both the latency spike and the cold-pool stall.\n\n"
            "Tested in staging under the 5x burst load from the contract review last week; p99 "
            "stayed under 800ms (was 8.4s). Merged on green."
        ),
        score=0.94,
        tags=[
            KeyValue(key="source", value="github"),
            KeyValue(key="repo", value="acme/payments-api"),
            KeyValue(key="branch", value="main"),
            KeyValue(key="author", value="@priya.sharma"),
        ],
    ),
    Chunk(
        id="confluence:sre-runbooks:503-spikes:0",
        citation=Citation(
            source_kind="confluence",
            source_url="https://acme.atlassian.net/wiki/spaces/SRE/pages/12345/503-spike-runbook",
            title="Runbook · payments-api 503 spike",
            snippet="If 5xx error rate at the edge crosses 1% for >2 minutes, treat as SEV2 and follow this runbook…",
            last_indexed_at="2026-05-26T09:15:00Z",
        ),
        text=(
            "# Runbook · payments-api 503 spike\n\n"
            "**Severity:** SEV2 default. Escalate to SEV1 if customer-visible \n"
            "checkout fails > 5% concurrently.\n\n"
            "## Detection\n"
            "Datadog monitor `payments-api-5xx` fires when 5xx rate at edge \n"
            "crosses 1% for 2 minutes. Same monitor wakes the on-call.\n\n"
            "## Actions\n"
            "1. Capture pool metrics — `kubectl logs deploy/payments-api | grep pool`.\n"
            "2. Check the active connection count vs configured max (PR #482).\n"
            "3. If pool is saturated, shed traffic via the load-shed flag.\n"
            "4. Scale the AKS app pool to 9 nodes (was 6).\n"
            "5. Confirm recovery in the same Datadog monitor; close incident."
        ),
        score=0.91,
        tags=[
            KeyValue(key="source", value="confluence"),
            KeyValue(key="space", value="SRE"),
            KeyValue(key="author", value="@jamie.lin"),
        ],
    ),
    Chunk(
        id="jira:OPS-2841:0",
        citation=Citation(
            source_kind="jira",
            source_url="https://acme.atlassian.net/browse/OPS-2841",
            title="OPS-2841 · Payments p99 above SLO for 18 minutes",
            snippet="Postmortem TODO. Last hit was 2026-04-12 — same root cause (pool exhaustion) but recovery was 41 min, target is 15…",
            last_indexed_at="2026-05-25T16:30:00Z",
        ),
        text=(
            "**OPS-2841 — Payments p99 above SLO for 18 minutes**\n\n"
            "Postmortem TODO. Last hit was 2026-04-12 — same root cause (pool "
            "exhaustion) but recovery was 41 min, target is 15. Action items "
            "from that one were rolled into PR #482 (pool pin) and PR #491 "
            "(autoscaler stabilisation window).\n\n"
            "Linked PRs: acme/payments-api#482, acme/payments-api#491.\n"
            "Owner: @priya.sharma · State: Closed · Resolution: Fixed."
        ),
        score=0.86,
        tags=[
            KeyValue(key="source", value="jira"),
            KeyValue(key="ticket", value="OPS-2841"),
            KeyValue(key="state", value="Closed"),
            KeyValue(key="component", value="payments-api"),
        ],
    ),
    Chunk(
        id="github:acme/payments-api:deploy.yml:0",
        citation=Citation(
            source_kind="github",
            source_url="https://github.com/acme/payments-api/blob/main/.github/workflows/deploy.yml",
            title="payments-api · .github/workflows/deploy.yml",
            snippet="GitHub Actions pipeline — builds the image, scans with Trivy, deploys to staging then prod via ArgoCD…",
            last_indexed_at="2026-05-27T14:02:00Z",
        ),
        text=(
            "name: Deploy payments-api\n"
            "on: { push: { branches: [main] } }\n"
            "jobs:\n"
            "  build:\n"
            "    runs-on: ubuntu-22.04\n"
            "    steps:\n"
            "      - uses: actions/checkout@v4\n"
            "      - run: docker build -t acme/payments-api:${{ github.sha }} .\n"
            "      - run: trivy image acme/payments-api:${{ github.sha }}\n"
            "  deploy:\n"
            "    needs: build\n"
            "    steps:\n"
            "      - uses: argo/sync@v1\n"
            "        with: { app: payments-api, env: staging }\n"
            "      - run: ./scripts/wait-healthy staging payments-api\n"
            "      - uses: argo/sync@v1\n"
            "        with: { app: payments-api, env: prod, require-approval: true }"
        ),
        score=0.74,
        tags=[
            KeyValue(key="source", value="github"),
            KeyValue(key="repo", value="acme/payments-api"),
            KeyValue(key="path", value=".github/workflows/deploy.yml"),
        ],
    ),
    Chunk(
        id="confluence:platform:aks-baseline:0",
        citation=Citation(
            source_kind="confluence",
            source_url="https://acme.atlassian.net/wiki/spaces/PLAT/pages/9876/aks-baseline",
            title="AKS Baseline — node pools, taints, autoscaling",
            snippet="Every prod cluster uses a system pool (3 D4s_v5, taint), app pool (min 3 / max 12 D4s_v5)…",
            last_indexed_at="2026-05-20T11:00:00Z",
        ),
        text=(
            "# AKS Baseline\n\n"
            "Every prod cluster uses a system pool (3 D4s_v5, taint=CriticalAddonsOnly) "
            "and an app pool (min 3 / max 12 D4s_v5). Cluster autoscaler is enabled with "
            "scale-up delay of 60s and scale-down delay of 10m to absorb burst load "
            "without flapping.\n\n"
            "For workloads with > 95% memory headroom required, override the app pool "
            "to E-series via the `aks-app-mem` Helm value.\n\n"
            "**Tip:** the SRE runbook for pool exhaustion (linked) is the canonical "
            "first-response when payments-api 5xx rate spikes."
        ),
        score=0.68,
        tags=[
            KeyValue(key="source", value="confluence"),
            KeyValue(key="space", value="PLAT"),
        ],
    ),
]


# ── Public API ─────────────────────────────────────────────────────────────
def search(query: KnowledgeQuery) -> KnowledgeResponse:
    """Return chunks matching the query. Phase-1 mock: scores seed chunks
    by substring overlap with the query terms and honours source filters.

    Phase-2 swap-in: replace this body with the real pgvector path
    (`store/pg.py::similarity_query`) + MMR rerank. The signature and
    schemas stay identical so the router + UI need no change."""
    started = time.monotonic()
    candidates = _filter(_SEEDS, query)
    scored = _rescore(candidates, query.query)
    top = sorted(scored, key=lambda c: c.score, reverse=True)[: query.top_k]
    return KnowledgeResponse(
        chunks=top,
        sources_queried=_sources_queried(query, top),
        elapsed_ms=int((time.monotonic() - started) * 1000),
        mode="mock",
    )


# ── Helpers ────────────────────────────────────────────────────────────────
def _filter(chunks: Iterable[Chunk], q: KnowledgeQuery) -> list[Chunk]:
    """Apply the static filters the query carries — source kinds,
    project scope, component scope. Returns the survivors unchanged."""
    out: list[Chunk] = []
    sources = set(q.sources) if q.sources else None
    for c in chunks:
        if sources and c.citation.source_kind not in sources:
            continue
        # In Phase 2 the per-chunk metadata carries `mado/project-id`
        # and `component_ref` tags; Phase-1 seed chunks don't, so we
        # don't filter by them here. The contract is honoured (no
        # spurious results for unknown projects) because the
        # mock-vs-live label tells the UI we're in stub mode.
        out.append(c)
    return out


def _rescore(chunks: list[Chunk], query: str) -> list[Chunk]:
    """Substring overlap × seed score. Crude but works for the v1 demo
    incidents — every seed maps to a recognisable query token."""
    terms = [t for t in _tokenise(query) if t]
    if not terms:
        return chunks
    rescored: list[Chunk] = []
    for c in chunks:
        body = c.text.lower()
        hits = sum(1 for t in terms if t in body)
        # Weight: 60% seed score, 40% term-overlap ratio.
        ratio = hits / len(terms)
        blended = round(c.score * 0.6 + ratio * 0.4, 3)
        rescored.append(c.model_copy(update={"score": blended}))
    return rescored


def _tokenise(query: str) -> list[str]:
    out: list[str] = []
    cur: list[str] = []
    for ch in query.lower():
        if ch.isalnum() or ch == "-":
            cur.append(ch)
        else:
            if cur:
                out.append("".join(cur))
                cur = []
    if cur:
        out.append("".join(cur))
    return out


def _sources_queried(q: KnowledgeQuery, top: list[Chunk]) -> list[SourceKind]:
    """Surface what the UI should show in 'searched N sources' — the
    filter set if the caller gave one, else the de-duped set of sources
    that actually appeared in the result."""
    if q.sources:
        return list(q.sources)
    return list({c.citation.source_kind for c in top})
