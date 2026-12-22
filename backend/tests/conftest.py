"""Shared pytest fixtures.

The retriever cache leak is subtle and easy to re-introduce, so it
lives here rather than per-file:

`matrix_mado.modules.agents.retrieval.get_retriever()` memoises the
resolved retriever at module scope. The first test to call into the
RAG path (directly via `get_retriever()` in `test_retrieval.py`, or
indirectly via `generate_proposal()` in `test_proposal_retrieval.py`)
locks the cache to whatever the settings said at that moment, and
every subsequent test that monkey-patches `proposal_retriever` /
`proposal_corpus_dir` still gets the cached instance — including
stale `FilesystemRetriever`s pointing at long-dead pytest tmp_paths.

Invalidating before AND after each test means: no test can leak its
retriever forward, and the suite's natural module-import-time cache
state is restored on exit.
"""
from __future__ import annotations

from collections.abc import Iterator

import pytest

from matrix_mado.modules.agents.retrieval import invalidate_retriever_cache


@pytest.fixture(autouse=True)
def _reset_retriever_cache() -> Iterator[None]:
    invalidate_retriever_cache()
    yield
    invalidate_retriever_cache()
