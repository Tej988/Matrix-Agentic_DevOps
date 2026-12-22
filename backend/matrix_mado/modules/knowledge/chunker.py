"""Token-aware text chunker for the Knowledge Engine.

Splits raw text (markdown / code / ticket bodies) into ~600-token chunks
with ~80-token overlap, preferring paragraph + sentence boundaries.

We avoid pulling in tiktoken (extra dep) by using a 4-chars-per-token
heuristic that's good enough for English + code at v1 quality. When the
eval harness in Phase 5 surfaces specific quality regressions tied to
chunking, we'll swap in a real tokenizer in one place.

Pure functions — no I/O, no globals. Trivially unit-testable.
"""
from __future__ import annotations

from dataclasses import dataclass

# Approximate. text-embedding-3-small averages ~4 chars/token for English
# prose, ~3.5 for code-heavy text. Erring slightly on the conservative
# side means chunks fit inside the model's 8191-token input cap with room.
_CHARS_PER_TOKEN = 4
DEFAULT_CHUNK_TOKENS = 600
DEFAULT_OVERLAP_TOKENS = 80


@dataclass(frozen=True)
class ChunkSpan:
    """One chunk's text + the (start, end) char offsets in the source
    document, so the UI can highlight the slice when the user clicks
    through to the citation."""

    text: str
    start_char: int
    end_char: int


def chunk_text(
    text: str,
    *,
    chunk_tokens: int = DEFAULT_CHUNK_TOKENS,
    overlap_tokens: int = DEFAULT_OVERLAP_TOKENS,
) -> list[ChunkSpan]:
    """Split text into overlapping chunks at sensible boundaries.

    Boundary preference (most to least preferred):
      1. Double-newline (paragraph)
      2. Single-newline
      3. Sentence end (`.` / `!` / `?` followed by space or EOL)
      4. Word boundary (whitespace)
      5. Hard char split (last resort)

    Empty / whitespace-only input → returns []. Single short input
    (< chunk size) → returns one chunk spanning the whole text.
    """
    if not text or not text.strip():
        return []

    chunk_chars = chunk_tokens * _CHARS_PER_TOKEN
    overlap_chars = overlap_tokens * _CHARS_PER_TOKEN
    stride = max(1, chunk_chars - overlap_chars)
    n = len(text)

    if n <= chunk_chars:
        return [ChunkSpan(text=text, start_char=0, end_char=n)]

    out: list[ChunkSpan] = []
    start = 0
    while start < n:
        # Tentative end at hard-chunk boundary.
        end = min(start + chunk_chars, n)
        # Try to back off to a softer boundary inside the last 20% of the
        # chunk so chunks don't slice mid-paragraph more often than needed.
        if end < n:
            soft_window = text[end - chunk_chars // 5 : end]
            adjusted = _find_soft_boundary(soft_window)
            if adjusted is not None:
                end = (end - chunk_chars // 5) + adjusted
        out.append(ChunkSpan(text=text[start:end], start_char=start, end_char=end))
        if end >= n:
            break
        start = max(start + stride, end - overlap_chars)
    return out


def _find_soft_boundary(s: str) -> int | None:
    """Within a window, find the right-most boundary (paragraph >
    newline > sentence > word). Returns the offset *after* the boundary
    character so the next chunk starts cleanly. None when no boundary
    found in the window."""
    # 1. Paragraph break.
    idx = s.rfind("\n\n")
    if idx != -1:
        return idx + 2
    # 2. Single newline.
    idx = s.rfind("\n")
    if idx != -1:
        return idx + 1
    # 3. Sentence end.
    for sep in (". ", "! ", "? ", ".\n", "!\n", "?\n"):
        i = s.rfind(sep)
        if i != -1:
            return i + len(sep)
    # 4. Word boundary.
    idx = s.rfind(" ")
    if idx != -1:
        return idx + 1
    return None


# ── Tag derivation helpers ─────────────────────────────────────────────────
def derive_tags(*, source_kind: str, **meta: str) -> list[dict[str, str]]:
    """Build the tag list a Chunk carries. Filters None / empty values so
    the UI doesn't render placeholder rows."""
    tags: list[dict[str, str]] = [{"key": "source", "value": source_kind}]
    for k, v in meta.items():
        if v:
            tags.append({"key": k, "value": str(v)})
    return tags
