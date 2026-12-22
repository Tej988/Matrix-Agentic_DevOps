"""Schema overrides JSON-file store.

File path: ``backend/data/schema_overrides.json``. Created on demand,
locked during writes (file-level lock — single uvicorn process so a
threading.Lock is enough).

Format (v1):

    {
      "_format": "matrix-schema-overrides-v1",
      "overrides": [
        { ...SchemaOverride... },
        ...
      ]
    }

When the schema needs to evolve, bump `_format` and add a migration
in `_load_raw()`.
"""
from __future__ import annotations

import json
import os
import tempfile
import threading
from datetime import datetime
from pathlib import Path
from typing import Any

import structlog

from .schemas import SchemaOverride, StructuralHintInput

log = structlog.get_logger(__name__)


# Resolve store path. Default lives next to the backend's runtime
# data (mado.db, .matrix-dev.key); operators can point elsewhere
# via env var. The directory is created on first write.
_STORE_PATH = Path(
    os.environ.get(
        "MADO_SCHEMA_OVERRIDES_PATH",
        str(Path(__file__).resolve().parent.parent.parent.parent / "data" / "schema_overrides.json"),
    )
)
_LOCK = threading.Lock()
_FORMAT = "matrix-schema-overrides-v1"


def _load_raw() -> dict[str, Any]:
    """Read the file or return an empty store. Never raises — a
    missing or malformed file degrades to an empty store so the
    rest of the request flow keeps moving (overrides are an
    enhancement, not load-bearing)."""
    if not _STORE_PATH.exists():
        return {"_format": _FORMAT, "overrides": []}
    try:
        with _STORE_PATH.open("r", encoding="utf-8") as f:
            data = json.load(f)
        if not isinstance(data, dict) or data.get("_format") != _FORMAT:
            log.warning(
                "schema_overrides.load.unknown_format",
                got=data.get("_format") if isinstance(data, dict) else "<not-a-dict>",
            )
            return {"_format": _FORMAT, "overrides": []}
        return data
    except Exception as e:
        log.warning("schema_overrides.load.failed", error=str(e)[:200])
        return {"_format": _FORMAT, "overrides": []}


def _save_raw(data: dict[str, Any]) -> None:
    """Atomic write — write to a sibling tmp, then rename. Avoids
    half-written files if uvicorn crashes mid-write."""
    _STORE_PATH.parent.mkdir(parents=True, exist_ok=True)
    fd, tmp_path = tempfile.mkstemp(
        prefix=".schema_overrides.",
        suffix=".tmp",
        dir=str(_STORE_PATH.parent),
    )
    try:
        with os.fdopen(fd, "w", encoding="utf-8") as f:
            json.dump(data, f, indent=2, default=str)
        os.replace(tmp_path, _STORE_PATH)
    except Exception:
        try:
            os.unlink(tmp_path)
        except Exception:
            pass
        raise


def list_overrides() -> list[SchemaOverride]:
    """Read all current overrides. Cheap — call freely per request."""
    with _LOCK:
        raw = _load_raw()
    overrides = []
    for entry in raw.get("overrides", []):
        try:
            overrides.append(SchemaOverride.model_validate(entry))
        except Exception as e:
            log.warning("schema_overrides.skip_invalid_entry", error=str(e)[:200])
    return overrides


def get_override(resource_type: str) -> SchemaOverride | None:
    """Look up a single override by resource_type. Returns None if
    nothing's stored for that type."""
    for override in list_overrides():
        if override.resource_type == resource_type:
            return override
    return None


def set_override(override: SchemaOverride) -> SchemaOverride:
    """Insert or replace by `resource_type`. Returns the stored row
    (with updated_at refreshed)."""
    with _LOCK:
        raw = _load_raw()
        existing = [SchemaOverride.model_validate(e) for e in raw.get("overrides", [])]
        # Drop any prior entry for this resource_type — one per type.
        kept = [e for e in existing if e.resource_type != override.resource_type]
        override.updated_at = datetime.utcnow()
        kept.append(override)
        raw["overrides"] = [e.model_dump(mode="json") for e in kept]
        _save_raw(raw)
    log.info(
        "schema_overrides.set",
        resource_type=override.resource_type,
        kind=override.kind,
        source=override.source,
        hint_count=override.hint_count,
    )
    return override


def delete_override(resource_type: str) -> bool:
    """Remove the override for `resource_type`. Returns True if one
    was removed, False if there wasn't one."""
    with _LOCK:
        raw = _load_raw()
        existing = raw.get("overrides", [])
        kept = [e for e in existing if e.get("resource_type") != resource_type]
        if len(kept) == len(existing):
            return False
        raw["overrides"] = kept
        _save_raw(raw)
    log.info("schema_overrides.delete", resource_type=resource_type)
    return True


def record_structural_hint(hint: StructuralHintInput) -> SchemaOverride:
    """Called from the IaC fixer when it produces a structural hint.

    Behaviour:
      • If no override exists for this resource_type → create one with
        hint_count=1.
      • If an override already exists → bump hint_count and refresh
        rationale / patch_text from the latest hint (the more recent
        observation usually has better patch text).

    Auto-applies on the FIRST hint today (no N-threshold). Bias
    toward demo speed; tighten later if we get false-positives.
    """
    existing = get_override(hint.resource_type)
    if existing is None:
        # Synthesise patch_text from the hint if the fixer didn't
        # provide one. The fixer's `proposed_fix_summary` is the
        # best signal we have — operator can refine later.
        patch_text = hint.patch_text or f"# Matrix structural hint: {hint.proposed_fix_summary}\n# (manually flesh out — auto-derived from a fixer observation)"
        return set_override(SchemaOverride(
            resource_type=hint.resource_type,
            kind="augment_block",
            patch_text=patch_text,
            rationale=hint.bug_pattern,
            source="iac_fixer",
            hint_count=1,
        ))
    # Bump the count; refresh rationale + patch_text if the new hint
    # carried concrete patch text the old one didn't.
    return set_override(SchemaOverride(
        resource_type=existing.resource_type,
        kind=existing.kind,
        patch_text=hint.patch_text or existing.patch_text,
        rationale=hint.bug_pattern,
        source=existing.source,
        hint_count=existing.hint_count + 1,
        created_at=existing.created_at,
    ))
