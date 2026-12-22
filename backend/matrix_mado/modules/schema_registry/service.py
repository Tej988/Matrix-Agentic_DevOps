"""Orchestrator: ``get_or_curate_schema(provider, version, type)``.

Three paths:

  1. Cache hit (validated)         → return immediately. Free.
  2. Cache hit (not yet validated) → return with a `validated=False`
     flag so the caller can decide whether to gate on it.
  3. Cache miss                    → 404 (Slice A). The Slice B work
     hooks the AI curator here.

Slice B (next slice) replaces the 404 path with:
    raw = provider_schema.extract_resource_schema(...)
    curated = await ai_curator.curate(raw, provider, version, type)
    log_text = validate_with_terraform(curated)
    storage.write_cached(curated)
    storage.mark_validated(..., success=…, log_text=log_text)
    return curated
"""
from __future__ import annotations

import structlog

from . import provider_schema, storage
from .schemas import CuratedSchema

log = structlog.get_logger(__name__)


def lookup_cached_schema(
    provider: str, provider_version: str, resource_type: str
) -> CuratedSchema | None:
    """Pure cache read — no provider fallback, no curator call."""
    return storage.lookup_cached(provider, provider_version, resource_type)


def get_or_curate_schema(
    provider: str,
    provider_version: str,
    resource_type: str,
    *,
    curate_on_miss: bool = True,
) -> CuratedSchema | None:
    """The public entry-point.

    Returns the cached curated schema if present (preferring validated
    rows but still returning un-validated rows with `validated=False`).
    On miss, returns ``None`` for now — Slice B wires the LLM curator
    into this branch.
    """
    cached = storage.lookup_cached(provider, provider_version, resource_type)
    if cached is not None:
        log.info(
            "schema_registry.cache.hit",
            provider=provider, version=provider_version, resource_type=resource_type,
            validated=cached.validated,
        )
        return cached

    if not curate_on_miss:
        log.info(
            "schema_registry.cache.miss.no_curate",
            provider=provider, version=provider_version, resource_type=resource_type,
        )
        return None

    # Cache miss → run the LLM curator against the vendored provider
    # schema, persist the result, return it. The output is NOT marked
    # validated=True until a follow-up `terraform validate` pass
    # confirms the generated TF parses (deferred to post-demo).
    try:
        blob = provider_schema.load_provider_schema(provider, provider_version)
        raw = provider_schema.extract_resource_schema(blob, provider, resource_type)
    except (FileNotFoundError, KeyError) as e:
        log.warning(
            "schema_registry.cache.miss.no_vendored_schema",
            provider=provider, version=provider_version, resource_type=resource_type,
            error=str(e),
        )
        return None

    log.info(
        "schema_registry.curator.invoking",
        provider=provider, version=provider_version, resource_type=resource_type,
        required_attrs=len(provider_schema.required_attributes(raw)),
        required_blocks=len(provider_schema.required_block_types(raw)),
    )
    try:
        from .curator import curate
        curated, usage = curate(provider, provider_version, resource_type, raw)
    except Exception as e:  # noqa: BLE001 — surface ANY curator failure
        log.error(
            "schema_registry.curator.failed",
            provider=provider, version=provider_version, resource_type=resource_type,
            error=str(e),
        )
        return None

    # Stamp telemetry + persist. validated stays False until a separate
    # `terraform validate` step (post-demo) signs off.
    curated.llm_tokens_in = usage.input_tokens
    curated.llm_tokens_out = usage.output_tokens
    storage.write_cached(curated)
    log.info(
        "schema_registry.curator.cached",
        provider=provider, version=provider_version, resource_type=resource_type,
        fields=len(curated.fields),
        extras=len(curated.extra_templates),
        tokens_in=usage.input_tokens,
        tokens_out=usage.output_tokens,
        cost_usd=usage.cost_usd,
    )
    return curated
