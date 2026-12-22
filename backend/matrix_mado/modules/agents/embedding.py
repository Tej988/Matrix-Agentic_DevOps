"""Embedding helper for proposal retrieval.

This is intentionally tiny — one function, `embed_texts()`, that talks to
whatever provider `settings.embedding_provider` points at. Today's options:

- `none`     — embeddings disabled. Caller should fall back to BM25-only.
- `azure_openai` — uses the same Azure OpenAI / Foundry endpoint as the
                   chat LLM, against the `MADO_DEPLOY_EMBED` deployment.

Why isolate this from the chat client? Embeddings have a different SDK
shape (no messages, no max_tokens), different pricing (one number per
1M input tokens), and may live on a different model family even when the
chat model swaps to Anthropic — Anthropic does not ship embeddings.
"""
from __future__ import annotations

import math

import structlog

from ...settings import settings

log: structlog.stdlib.BoundLogger = structlog.get_logger()


def embeddings_available() -> bool:
    """True iff embeddings are enabled and creds are present."""
    if settings.embedding_provider == "none":
        return False
    if settings.embedding_provider == "azure_openai":
        return bool(settings.azure_openai_endpoint and settings.azure_openai_api_key)
    return False


def embed_texts(texts: list[str]) -> list[list[float]]:
    """Embed a list of texts. Returns one vector per input.

    Raises `RuntimeError` if `embeddings_available()` is False — callers
    should check first and degrade to BM25-only retrieval rather than
    catching this exception.
    """
    if not embeddings_available():
        raise RuntimeError(
            f"Embeddings disabled (embedding_provider={settings.embedding_provider}). "
            "Set MADO_EMBEDDING_PROVIDER=azure_openai and ensure Azure OpenAI creds."
        )
    if settings.embedding_provider == "azure_openai":
        return _embed_azure_openai(texts)
    raise RuntimeError(f"Unknown embedding_provider: {settings.embedding_provider}")


def _embed_azure_openai(texts: list[str]) -> list[list[float]]:
    """Call Azure OpenAI's `embeddings` endpoint against `MADO_DEPLOY_EMBED`."""
    from openai import AzureOpenAI  # local import — same SDK as the chat client

    client = AzureOpenAI(
        azure_endpoint=settings.azure_openai_endpoint,
        api_key=settings.azure_openai_api_key,
        api_version=settings.azure_openai_api_version,
    )
    # Batch to stay under any per-request token limit on the deployment.
    # 64 inputs/request is conservative for text-embedding-3-large.
    BATCH = 64
    out: list[list[float]] = []
    for i in range(0, len(texts), BATCH):
        chunk = texts[i : i + BATCH]
        resp = client.embeddings.create(model=settings.deploy_embed, input=chunk)
        out.extend(d.embedding for d in resp.data)
    log.info("embed.done", n=len(out), provider="azure_openai", deployment=settings.deploy_embed)
    return out


def cosine_similarity(a: list[float], b: list[float]) -> float:
    """Standard cosine; assumes neither vector is zero (true for OpenAI embeddings)."""
    dot = sum(x * y for x, y in zip(a, b, strict=False))
    na = math.sqrt(sum(x * x for x in a))
    nb = math.sqrt(sum(y * y for y in b))
    if na == 0 or nb == 0:
        return 0.0
    return dot / (na * nb)
