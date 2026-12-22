"""Build / refresh the past-proposal retrieval index.

Usage:
    cd backend
    uv run python scripts/ingest_corpus.py

What it does:
    1. Reads MADO_PROPOSAL_CORPUS_DIR from settings (default
       <repo>/_workspace/corpus/proposals/).
    2. Loads every .md/.txt/.docx/.pdf via `corpus_loader`.
    3. Section-chunks them.
    4. If MADO_EMBEDDING_PROVIDER=azure_openai, computes embeddings and
       writes them to `<corpus>/.index.json` so the running backend
       doesn't have to re-embed on startup.
    5. Prints a summary so you can see what landed.

When Foundry is down (or you haven't pointed embeddings at a working
endpoint yet), this script still loads + chunks the corpus — it just
skips the embedding step and the backend falls back to BM25-only
retrieval, which is still useful.
"""
from __future__ import annotations

import sys
from pathlib import Path

# Allow `python scripts/ingest_corpus.py` from anywhere; add backend/ to path
sys.path.insert(0, str(Path(__file__).resolve().parents[1]))

from matrix_mado.modules.agents.corpus_loader import load_corpus  # noqa: E402
from matrix_mado.modules.agents.embedding import (  # noqa: E402
    embed_texts,
    embeddings_available,
)
from matrix_mado.modules.agents.retrieval import HybridRetriever  # noqa: E402
from matrix_mado.settings import settings  # noqa: E402


def main() -> int:
    corpus_dir = settings.proposal_corpus_dir
    if corpus_dir is None:
        print("✗ MADO_PROPOSAL_CORPUS_DIR is not set.", file=sys.stderr)
        return 2
    if not corpus_dir.exists():
        print(f"✗ Corpus dir does not exist: {corpus_dir}", file=sys.stderr)
        print(
            "  Create it and drop your past proposals (.md / .txt / .docx / .pdf)",
            file=sys.stderr,
        )
        return 2

    print(f"▶ Loading corpus from {corpus_dir}")
    chunks = load_corpus(corpus_dir)
    if not chunks:
        print("! No chunks extracted. Check that supported files exist in the corpus dir.")
        return 1

    print(f"✓ Loaded {len(chunks)} chunks from {len(set(c.source for c in chunks))} files")
    sections = sorted({c.section for c in chunks if c.section})
    if sections:
        preview = sections[:10]
        print(f"  Sections sampled: {', '.join(preview)}"
              + (f"  (+{len(sections) - 10} more)" if len(sections) > 10 else ""))

    if embeddings_available():
        print(f"▶ Embedding {len(chunks)} chunks via {settings.embedding_provider} "
              f"(deployment: {settings.deploy_embed})")
        try:
            vectors = embed_texts([c.with_header() for c in chunks])
            retriever = HybridRetriever(corpus_dir)
            retriever._chunks = chunks  # type: ignore[attr-defined]
            retriever._persist_index(vectors)  # type: ignore[attr-defined]
            print(f"✓ Wrote {len(vectors)}-vector index to {retriever.index_path}")
        except Exception as e:
            print(f"✗ Embedding failed: {e}", file=sys.stderr)
            print("  Index NOT written. Backend will fall back to BM25-only.", file=sys.stderr)
            return 1
    else:
        print("! Embeddings disabled (MADO_EMBEDDING_PROVIDER=none).")
        print("  Backend will use BM25-only retrieval on this corpus — that's fine; "
              "set MADO_EMBEDDING_PROVIDER=azure_openai once Foundry is back to "
              "upgrade to hybrid retrieval.")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
