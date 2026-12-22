"""Past-proposal corpus loader.

Reads `.md`, `.txt`, `.docx`, and `.pdf` files from a directory and emits
section-aware text chunks ready for retrieval scoring.

Why section-aware? Past Northwind proposals follow the same shape — exec
summary, scope, deliverables, timeline, risks, governance. Generating a
proposal that *matches that format* works best when the retriever returns
whole sections (so the LLM can mirror cadence + structure), not random
1.2k-char windows split mid-paragraph.

The chunker therefore:
1. Splits on Markdown / DOCX heading-style breaks first.
2. Falls back to paragraph boundaries when a section is too long.
3. Keeps the heading itself as part of the chunk's text — the LLM learns
   the section vocabulary that way.

DOCX and PDF imports are lazy so installs without `python-docx` / `pypdf`
still import this module (we degrade to .md/.txt only).
"""
from __future__ import annotations

import re
from dataclasses import dataclass
from pathlib import Path

import structlog

log: structlog.stdlib.BoundLogger = structlog.get_logger()

# Tune these together: smaller → more chunks, more retrieval precision,
# but a section that exceeds the budget gets split. ~1500 chars ≈ 350 tokens.
_TARGET_CHARS = 1500
_MAX_CHARS = 2500

# Heuristic: lines that are ≤80 chars and look like headings (all-caps,
# sentence-case-with-no-trailing-period, or Markdown #/##/### prefixed).
_MD_HEADING_RE = re.compile(r"^(#{1,4})\s+(.+?)\s*#*\s*$")
_PARA_BREAK_RE = re.compile(r"\n\s*\n+")


@dataclass(frozen=True)
class Chunk:
    """One retrievable excerpt — text plus where it came from."""

    text: str
    source: str  # relative path of the source file
    section: str  # nearest heading, or '' if none was found

    def with_header(self) -> str:
        """Return the chunk as the LLM should see it (section title + body)."""
        if not self.section:
            return self.text
        return f"## {self.section}\n\n{self.text}"


# ─── File-type loaders ───────────────────────────────────────────────


def _load_text(path: Path) -> str:
    return path.read_text(encoding="utf-8", errors="replace")


def _load_docx(path: Path) -> str:
    """DOCX → plain text preserving paragraph + heading structure.

    Headings are emitted as Markdown `## Heading` lines so the chunker
    can use the same code path as native Markdown files.
    """
    try:
        from docx import Document  # type: ignore[import-not-found]
    except ImportError:
        log.warning("corpus.docx.unavailable", path=str(path), hint="pip install python-docx")
        return ""

    doc = Document(str(path))
    lines: list[str] = []
    for para in doc.paragraphs:
        text = (para.text or "").strip()
        if not text:
            lines.append("")
            continue
        style = (para.style.name or "").lower() if para.style else ""
        if style.startswith("heading"):
            # 'Heading 1' → '#', 'Heading 2' → '##', else default to '##'.
            level = "".join(c for c in style if c.isdigit())
            depth = max(1, min(int(level) if level else 2, 4))
            lines.append(f"{'#' * depth} {text}")
        else:
            lines.append(text)
    return "\n".join(lines)


def _load_pdf(path: Path) -> str:
    """PDF → plain text. No OCR — scanned PDFs return empty."""
    try:
        from pypdf import PdfReader  # type: ignore[import-not-found]
    except ImportError:
        log.warning("corpus.pdf.unavailable", path=str(path), hint="pip install pypdf")
        return ""

    try:
        reader = PdfReader(str(path))
    except Exception as e:  # corrupted file, encrypted, etc.
        log.warning("corpus.pdf.read_failed", path=str(path), err=str(e))
        return ""

    pages: list[str] = []
    for i, page in enumerate(reader.pages):
        try:
            pages.append(page.extract_text() or "")
        except Exception as e:
            log.warning("corpus.pdf.page_failed", path=str(path), page=i, err=str(e))
    return "\n\n".join(pages)


_LOADERS = {
    ".md": _load_text,
    ".txt": _load_text,
    ".docx": _load_docx,
    ".pdf": _load_pdf,
}


def load_file(path: Path) -> str:
    """Dispatch to the right loader by extension. Returns '' on miss/failure."""
    loader = _LOADERS.get(path.suffix.lower())
    if loader is None:
        return ""
    try:
        return loader(path)
    except Exception as e:
        log.warning("corpus.load_failed", path=str(path), err=str(e))
        return ""


# ─── Chunker ─────────────────────────────────────────────────────────


def chunk_document(text: str, source: str) -> list[Chunk]:
    """Split a document into section-anchored chunks.

    Strategy:
    1. Walk lines; whenever we hit a Markdown-style heading, emit the
       buffered section (if any) and start a new one.
    2. If a section's body exceeds `_MAX_CHARS`, break it on paragraph
       boundaries into multiple chunks that share the same `section` field.
    """
    chunks: list[Chunk] = []
    current_section = ""
    buffer: list[str] = []

    def flush() -> None:
        body = "\n".join(buffer).strip()
        buffer.clear()
        if not body:
            return
        if len(body) <= _MAX_CHARS:
            chunks.append(Chunk(text=body, source=source, section=current_section))
            return
        # Section too big — split on paragraph boundaries, then collapse
        # adjacent paragraphs back together up to _TARGET_CHARS.
        paras = [p.strip() for p in _PARA_BREAK_RE.split(body) if p.strip()]
        cur: list[str] = []
        cur_len = 0
        for p in paras:
            if cur_len + len(p) > _TARGET_CHARS and cur:
                chunks.append(Chunk(
                    text="\n\n".join(cur), source=source, section=current_section
                ))
                cur, cur_len = [], 0
            cur.append(p)
            cur_len += len(p) + 2
        if cur:
            chunks.append(Chunk(
                text="\n\n".join(cur), source=source, section=current_section
            ))

    for raw_line in text.splitlines():
        line = raw_line.rstrip()
        m = _MD_HEADING_RE.match(line)
        if m:
            flush()
            current_section = m.group(2).strip()
            continue
        buffer.append(raw_line)
    flush()
    return chunks


def load_corpus(corpus_dir: Path) -> list[Chunk]:
    """Load every supported file under `corpus_dir` and return all chunks.

    Walks recursively. Silently skips unknown extensions. Returns [] if
    the directory doesn't exist (caller is expected to log and degrade).
    """
    if not corpus_dir.exists():
        log.warning("corpus.dir.missing", path=str(corpus_dir))
        return []
    chunks: list[Chunk] = []
    files_loaded = 0
    for path in sorted(corpus_dir.rglob("*")):
        if path.is_dir() or path.suffix.lower() not in _LOADERS:
            continue
        text = load_file(path)
        if not text.strip():
            continue
        files_loaded += 1
        rel = str(path.relative_to(corpus_dir))
        chunks.extend(chunk_document(text, source=rel))
    log.info(
        "corpus.loaded",
        dir=str(corpus_dir),
        files=files_loaded,
        chunks=len(chunks),
    )
    return chunks
