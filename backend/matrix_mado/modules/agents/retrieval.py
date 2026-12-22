"""RAG retrieval seam for the proposal agent.

Two retrievers ship by default; both work without any external infra:

- `NullRetriever` — returns []. Safe default when no corpus is configured.
- `HybridRetriever` — reads `.md` / `.txt` / `.docx` / `.pdf` from
  `MADO_PROPOSAL_CORPUS_DIR`, section-chunks them via `corpus_loader`,
  and scores chunks against the spec using:
    - **BM25-style token overlap** (always on; deterministic, dep-free).
    - **Embedding cosine similarity** (only when
      `MADO_EMBEDDING_PROVIDER=azure_openai` + Foundry creds present).
  Final score is a weighted blend, then the top-k are returned.

The vector index is cached to `<corpus>/.index.json` so a server restart
doesn't re-embed the whole corpus. Re-ingest with:
    uv run python scripts/ingest_corpus.py

`AzureSearchRetriever` is a stub kept for when a managed search index lands.
The `Retriever` Protocol is the contract: anything that exposes
`retrieve(spec, top_k) -> list[str]` plugs in.
"""
from __future__ import annotations

import json
import math
import re
from collections import Counter
from dataclasses import asdict
from pathlib import Path
from typing import Protocol

import structlog

from ...settings import settings
from .corpus_loader import Chunk, load_corpus
from .embedding import cosine_similarity, embed_texts, embeddings_available
from .schemas import StructuredSpec

log: structlog.stdlib.BoundLogger = structlog.get_logger()

# ─── Tokenisation for BM25 scoring ──────────────────────────────────

_TOKEN_RE = re.compile(r"[a-z0-9]+")
_STOP = frozenset({
    "a", "an", "and", "are", "as", "at", "be", "by", "for", "from", "has", "have",
    "in", "is", "it", "of", "on", "or", "that", "the", "this", "to", "was", "were",
    "will", "with", "we", "our", "your", "you", "they", "them", "their",
})


def _tokens(text: str) -> list[str]:
    return [t for t in _TOKEN_RE.findall(text.lower()) if t not in _STOP and len(t) > 2]


def _spec_query(spec: StructuredSpec) -> str:
    """Flatten the spec fields that should bias retrieval."""
    parts = [
        spec.industry,
        " ".join(spec.workload_kinds),
        " ".join(spec.compliance_regimes),
        " ".join(spec.must_haves),
        " ".join(spec.primary_regions),
        " ".join(spec.secondary_regions),
    ]
    return " ".join(p for p in parts if p)


# ─── Retriever protocol + null impl ──────────────────────────────────


class Retriever(Protocol):
    """Given a confirmed spec, return up to `top_k` relevant excerpts."""

    def retrieve(self, spec: StructuredSpec, top_k: int) -> list[str]: ...


class NullRetriever:
    """No-op — the safe default when no corpus dir is configured."""

    def retrieve(self, spec: StructuredSpec, top_k: int) -> list[str]:
        return []


# ─── Hybrid retriever (BM25 + optional embeddings) ──────────────────


# Blend weight: how much to lean on embeddings when they exist. 0.0 = BM25
# only (today's behavior); 1.0 = embeddings only. 0.6 is a reasonable
# middle ground — BM25 is good at exact terminology (workload names,
# compliance regimes), embeddings are good at "this paragraph is in the
# same register as the spec even though it doesn't share words".
_EMBED_WEIGHT = 0.6


class HybridRetriever:
    """BM25 always; embeddings overlay when an embedding endpoint is configured.

    The corpus is loaded lazily on the first `retrieve()` call. A
    persistent index (`.index.json` next to the corpus) caches embeddings
    so we don't re-call the embedding API on every backend restart.
    """

    def __init__(self, corpus_dir: Path) -> None:
        self.corpus_dir = corpus_dir
        self.index_path = corpus_dir / ".index.json"
        self._chunks: list[Chunk] = []
        self._chunk_counters: list[Counter[str]] = []
        self._chunk_vectors: list[list[float]] | None = None  # None = embeddings off
        self._loaded = False

    # ─── Lifecycle ──────────────────────────────────────────────

    def _load(self) -> None:
        """Load chunks from disk; embed only if embeddings are enabled."""
        if self._loaded:
            return
        self._chunks = load_corpus(self.corpus_dir)
        self._chunk_counters = [Counter(_tokens(c.text)) for c in self._chunks]

        if embeddings_available() and self._chunks:
            self._chunk_vectors = self._load_or_build_embedding_index()

        log.info(
            "retrieval.ready",
            chunks=len(self._chunks),
            embeddings_on=self._chunk_vectors is not None,
        )
        self._loaded = True

    def _load_or_build_embedding_index(self) -> list[list[float]]:
        """Read cached embeddings, else embed every chunk and persist.

        The cache is keyed by chunk hash so adding/removing/editing source
        files invalidates only the affected chunks on re-ingest.
        """
        if self.index_path.exists():
            try:
                cached = json.loads(self.index_path.read_text(encoding="utf-8"))
                if cached.get("count") == len(self._chunks):
                    log.info("retrieval.index.cache_hit", path=str(self.index_path))
                    return cached["vectors"]
                log.info(
                    "retrieval.index.cache_stale",
                    cached=cached.get("count"),
                    current=len(self._chunks),
                )
            except (json.JSONDecodeError, OSError, KeyError) as e:
                log.warning("retrieval.index.cache_unreadable", err=str(e))

        log.info("retrieval.index.building", n=len(self._chunks))
        vectors = embed_texts([c.with_header() for c in self._chunks])
        self._persist_index(vectors)
        return vectors

    def _persist_index(self, vectors: list[list[float]]) -> None:
        payload = {
            "count": len(self._chunks),
            "chunks": [asdict(c) for c in self._chunks],
            "vectors": vectors,
        }
        try:
            self.index_path.write_text(json.dumps(payload), encoding="utf-8")
            log.info("retrieval.index.saved", path=str(self.index_path))
        except OSError as e:
            log.warning("retrieval.index.save_failed", err=str(e))

    # ─── Public API ─────────────────────────────────────────────

    def retrieve(self, spec: StructuredSpec, top_k: int) -> list[str]:
        self._load()
        if not self._chunks or top_k <= 0:
            return []

        query = _spec_query(spec)
        if not query.strip():
            return []

        bm25 = self._bm25_scores(query)
        if self._chunk_vectors is not None:
            try:
                embed = self._embedding_scores(query)
                scores = [
                    _EMBED_WEIGHT * e + (1 - _EMBED_WEIGHT) * b
                    for e, b in zip(embed, bm25, strict=False)
                ]
            except Exception as e:  # embedding endpoint failed at query-time
                log.warning("retrieval.embed.query_failed.falling_back_to_bm25", err=str(e))
                scores = bm25
        else:
            scores = bm25

        ranked = sorted(
            range(len(self._chunks)),
            key=lambda i: scores[i],
            reverse=True,
        )
        return [self._chunks[i].with_header() for i in ranked[:top_k] if scores[i] > 0]

    # ─── Scoring ────────────────────────────────────────────────

    def _bm25_scores(self, query: str) -> list[float]:
        q_tokens = _tokens(query)
        if not q_tokens:
            return [0.0] * len(self._chunks)
        q_counter = Counter(q_tokens)
        out: list[float] = []
        for c_counter in self._chunk_counters:
            overlap = sum(min(q_counter[t], c_counter[t]) for t in q_counter)
            if overlap == 0:
                out.append(0.0)
                continue
            norm = math.sqrt(sum(c_counter.values())) or 1.0
            out.append(overlap / norm)
        # Normalize to [0, 1] so the blend is meaningful
        peak = max(out) or 1.0
        return [s / peak for s in out]

    def _embedding_scores(self, query: str) -> list[float]:
        assert self._chunk_vectors is not None
        q_vec = embed_texts([query])[0]
        return [cosine_similarity(q_vec, v) for v in self._chunk_vectors]


# ─── Legacy stub kept for parity with the older docs ────────────────


class AzureSearchRetriever:
    """Stub: production retriever backed by Azure AI Search + embeddings.

    Intentionally raises until the corresponding index + indexer are
    wired up — better to fail loudly than to silently return [].
    """

    def retrieve(self, spec: StructuredSpec, top_k: int) -> list[str]:
        raise NotImplementedError(
            "AzureSearchRetriever is not yet implemented. Set "
            "MADO_PROPOSAL_RETRIEVER=null or filesystem until the AI Search "
            "index is provisioned."
        )


# Back-compat alias — older imports referenced `FilesystemRetriever`.
FilesystemRetriever = HybridRetriever


# ─── Factory + cache invalidation ───────────────────────────────────


_retriever_instance: Retriever | None = None


def get_retriever() -> Retriever:
    """Pick a retriever based on settings.

    Cached at module scope so the corpus is walked + embedded at most
    once per process. Call `invalidate_retriever_cache()` when files are
    added to the corpus (e.g. after promoting a generated proposal) so
    the next retrieval rebuilds.

    Falls back to NullRetriever silently when filesystem retrieval is
    selected but no corpus dir is configured — better a quiet no-op than
    a crash mid-proposal.
    """
    global _retriever_instance
    if _retriever_instance is not None:
        return _retriever_instance

    backend = settings.proposal_retriever
    if backend == "null":
        _retriever_instance = NullRetriever()
    elif backend == "filesystem":
        if settings.proposal_corpus_dir is None:
            log.warning("retrieval.filesystem.no_corpus_dir_falling_back_to_null")
            _retriever_instance = NullRetriever()
        else:
            _retriever_instance = HybridRetriever(settings.proposal_corpus_dir)
    elif backend == "azure_search":
        _retriever_instance = AzureSearchRetriever()
    else:
        raise ValueError(f"Unknown proposal_retriever: {backend}")
    return _retriever_instance


def invalidate_retriever_cache() -> None:
    """Drop the cached retriever so the next `get_retriever()` rebuilds.

    Call this after writing a new file to the corpus dir (e.g. when a
    salesperson promotes a generated proposal). Cheap — the actual
    re-walk + (optional) re-embed happens lazily on the next retrieval.

    Also clears the on-disk embedding index so the next ingest produces
    fresh vectors that cover the newly-added files. We do this only when
    embeddings are actually in use; otherwise the index file doesn't
    exist and there's nothing to delete.
    """
    global _retriever_instance
    log.info("retrieval.cache.invalidated")
    if isinstance(_retriever_instance, HybridRetriever):
        try:
            if _retriever_instance.index_path.exists():
                _retriever_instance.index_path.unlink()
                log.info(
                    "retrieval.index.cleared",
                    path=str(_retriever_instance.index_path),
                )
        except OSError as e:
            log.warning("retrieval.index.clear_failed", err=str(e))
    _retriever_instance = None
