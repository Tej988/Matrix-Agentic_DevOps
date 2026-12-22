"""DB CRUD over the ``schema_cache`` table.

Three-stage path: ``lookup_cached(...)`` → ``write_cached(...)`` →
``mark_validated(...)``. The service layer (``service.py``) orchestrates
when to call each.
"""
from __future__ import annotations

from datetime import UTC, datetime

import structlog
from sqlalchemy import select

from ...db import SessionLocal
from ...db.models import SchemaCache as SchemaCacheRow
from .schemas import CuratedField, CuratedSchema, ExtraTemplate, SanitizeRules

log = structlog.get_logger(__name__)


def _row_to_schema(row: SchemaCacheRow) -> CuratedSchema:
    """Hydrate a DB row back into a CuratedSchema."""
    raw = dict(row.curated_schema_json or {})
    # Lift block / extra / sanitize from their own columns. Stored
    # separately because we may want to query them without unpacking
    # the JSON blob (cheap drift/validation passes).
    raw["provider"] = row.provider
    raw["provider_version"] = row.provider_version
    raw["resource_type"] = row.resource_type
    raw["block_template"] = row.block_template
    raw["extra_templates"] = [
        ExtraTemplate.model_validate(t) for t in (row.extra_templates_json or [])
    ]
    if row.sanitize_rules_json:
        raw["sanitize_rules"] = SanitizeRules.model_validate(row.sanitize_rules_json)
    raw["validated"] = row.validated
    raw["validation_attempts"] = row.validation_attempts
    raw["validation_log"] = row.validation_log
    raw["llm_tokens_in"] = row.llm_tokens_in
    raw["llm_tokens_out"] = row.llm_tokens_out
    # Field list may be stored as raw dicts; re-validate so the caller
    # gets a fully-typed CuratedSchema with CuratedField models.
    if "fields" in raw and isinstance(raw["fields"], list):
        raw["fields"] = [CuratedField.model_validate(f) for f in raw["fields"]]
    return CuratedSchema.model_validate(raw)


def lookup_cached(
    provider: str, provider_version: str, resource_type: str
) -> CuratedSchema | None:
    """Return the cached schema for the (provider, version, type) tuple
    or None if absent. Both validated AND not-yet-validated rows are
    returned — the caller chooses what to do with un-validated rows."""
    with SessionLocal() as db:
        row = db.execute(
            select(SchemaCacheRow).where(
                SchemaCacheRow.provider == provider,
                SchemaCacheRow.provider_version == provider_version,
                SchemaCacheRow.resource_type == resource_type,
            )
        ).scalar_one_or_none()
        if row is None:
            return None
        return _row_to_schema(row)


def write_cached(schema: CuratedSchema) -> None:
    """Insert or update a cached schema. Idempotent on the (provider,
    provider_version, resource_type) tuple."""
    cache_id = f"{schema.provider}-{schema.provider_version}-{schema.resource_type}"
    with SessionLocal() as db:
        row = db.get(SchemaCacheRow, cache_id)
        # Serialize without lifted columns — those go to their own cols.
        body = schema.model_dump(
            mode="json",
            exclude={
                "provider", "provider_version", "resource_type",
                "block_template", "extra_templates", "sanitize_rules",
                "validated", "validation_attempts", "validation_log",
                "llm_tokens_in", "llm_tokens_out",
            },
        )
        extras = [t.model_dump(mode="json") for t in schema.extra_templates]
        sanitize = (
            schema.sanitize_rules.model_dump(mode="json")
            if schema.sanitize_rules else None
        )
        if row is None:
            row = SchemaCacheRow(
                id=cache_id,
                provider=schema.provider,
                provider_version=schema.provider_version,
                resource_type=schema.resource_type,
                curated_schema_json=body,
                block_template=schema.block_template,
                extra_templates_json=extras,
                sanitize_rules_json=sanitize,
                validated=schema.validated,
                validation_attempts=schema.validation_attempts,
                validation_log=schema.validation_log,
                llm_tokens_in=schema.llm_tokens_in,
                llm_tokens_out=schema.llm_tokens_out,
            )
            db.add(row)
        else:
            row.curated_schema_json = body
            row.block_template = schema.block_template
            row.extra_templates_json = extras
            row.sanitize_rules_json = sanitize
            row.validated = schema.validated
            row.validation_attempts = schema.validation_attempts
            row.validation_log = schema.validation_log
            row.llm_tokens_in = schema.llm_tokens_in
            row.llm_tokens_out = schema.llm_tokens_out
            row.updated_at = datetime.now(UTC)
        db.commit()
    log.info(
        "schema_registry.cache.write",
        provider=schema.provider,
        version=schema.provider_version,
        resource_type=schema.resource_type,
        validated=schema.validated,
    )


def mark_validated(
    provider: str, provider_version: str, resource_type: str,
    *, success: bool, log_text: str,
) -> None:
    """Flip the ``validated`` column + append to the validation log."""
    cache_id = f"{provider}-{provider_version}-{resource_type}"
    with SessionLocal() as db:
        row = db.get(SchemaCacheRow, cache_id)
        if row is None:
            return
        row.validated = success
        row.validation_attempts = (row.validation_attempts or 0) + 1
        row.validation_log = log_text
        row.updated_at = datetime.now(UTC)
        db.commit()


def list_cached(provider: str | None = None) -> list[CuratedSchema]:
    """Return all cached schemas, optionally filtered by provider.
    Used by the diagnostic / admin endpoint to see what's been curated."""
    with SessionLocal() as db:
        stmt = select(SchemaCacheRow)
        if provider is not None:
            stmt = stmt.where(SchemaCacheRow.provider == provider)
        return [_row_to_schema(r) for r in db.execute(stmt).scalars()]


def delete_cached(provider: str, provider_version: str, resource_type: str) -> bool:
    """Force-purge a cache entry — used on manual "re-curate this"
    requests from the admin UI. Returns True if a row was deleted."""
    cache_id = f"{provider}-{provider_version}-{resource_type}"
    with SessionLocal() as db:
        row = db.get(SchemaCacheRow, cache_id)
        if row is None:
            return False
        db.delete(row)
        db.commit()
    log.info(
        "schema_registry.cache.delete",
        provider=provider, version=provider_version, resource_type=resource_type,
    )
    return True
